import { createHash } from "node:crypto";
import {
  type EventEnvelope,
  type FormFactor,
  iconBadgeCount,
  type Notice,
  noticeCounts,
  noticeSummary,
  PUSH_FEATURE,
  type PushPayload,
  plainLine,
  waitingNotices,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";
import type { PushService } from "../push.js";

export const RETRY_AFTER_MS = 60_000;
/** How long a phone's badge must disagree before a quiet refresh push corrects it. */
export const BADGE_SETTLE_MS = 30_000;
/** The tag of the summary notification a badge refresh shows when the tray has nothing else. */
const SUMMARY_TAG = "pifi-summary";
const BASELINE_KEY = "notifications.baseline";
/** Notice tag -> the notice id someone has seen on a device; persists until the notice ends. */
const SEEN_KEY = "notifications.seen";
/** Delivery rows of waits shown in the app instead of as a notification carry this digest prefix. */
const IN_APP = "inapp:";
const CAPABILITY = "notifications.inapp.v1";
/** How many starter links up the family root is looked for (a root, a child, a grandchild). */
const FAMILY_DEPTH = 4;

const WATCHED_EVENTS = new Set([
  "session.updated",
  "attention.updated",
  "task.updated",
  "project.updated",
  "device.updated",
]);

/**
 * What a delivered notification showed. The family is part of it, so a session that joins one (a
 * root starting its first session) or leaves it is sent again, quietly, and its device regroups it.
 * Only when there is one: other sessions' digests stay as they were.
 */
function digest(n: Notice, family: { group: string } | null): string {
  const shown: unknown[] = [n.kind, n.title, n.body, n.url];
  if (family) shown.push(family.group);
  return createHash("sha256").update(JSON.stringify(shown)).digest("base64url").slice(0, 22);
}

/**
 * Projects what is waiting on you (`waitingNotices`) onto OS notifications: one per session per
 * push subscription, updated in place and cleared when the wait ends. A session in a family
 * (started by another session, or having started one) also carries its root's id as `group`, which
 * the service worker uses to collapse the family into one notification; tag and delivery rows stay
 * per session. It compares what each
 * subscription should show with what it last received (`notification_deliveries`) and sends the
 * difference. Desktops always receive; phones and tablets only while nobody is at a desktop (also
 * for a new wait replacing one a phone still shows), and nothing new for a session someone is
 * watching. A notice seen on any device (the session open in the foreground with input after the
 * wait began) is cleared everywhere and not sent again until a new wait replaces it. A held notice is re-evaluated by one timer, set for the moment presence
 * would change by the clock alone.
 *
 * A device whose app is open and focused gets no notification at all: the app shows the wait
 * itself. A notification that ends is closed by the device's running app when it has one
 * (`notifications.close`); otherwise it cannot vanish (a push must show something), so it is
 * quietly replaced by the session's name and the last thing it said, without alerting.
 *
 * The app icon badge is the number of sessions that need a look (`iconBadgeCount`: waiting on you
 * or finished and unread, never running) for subscriptions whose web app reports `badge.v2`, else
 * every notice. A phone's app is frozen once it leaves the
 * screen, so its socket does not count as running: ended notifications are cleared by push unless
 * it holds a foreground lease. A pushed badge carries a revision (the coordinator clock) so a late
 * push cannot overwrite a newer one. When a sleeping phone's last delivered badge stays wrong for
 * `BADGE_SETTLE_MS` while input is needed (and the difference is not just a held notification),
 * a `badge` push re-shows its newest notification or one summary with the right number.
 */
export class NotificationReconciler {
  private unsubscribe: (() => void)[] = [];
  private scheduled = false;
  private running = false;
  private again = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly retryAt = new Map<string, number>();
  /** Push endpoint -> when its badge was first seen to disagree. */
  private readonly badgeSince = new Map<string, number>();

  constructor(
    private readonly ctx: CoordinatorContext,
    private readonly push: PushService,
  ) {}

  start(): void {
    const { store, hub } = this.ctx;
    if (!store.getSetting<string | null>(BASELINE_KEY, null)) {
      store.setSetting(BASELINE_KEY, store.nowIso());
    }
    const onEvent = (e: EventEnvelope) => {
      if (WATCHED_EVENTS.has(e.type)) this.schedule();
    };
    const wake = () => this.schedule();
    hub.on("event", onEvent);
    hub.on("presence.changed", wake);
    hub.on("device.revoked", wake);
    this.unsubscribe.push(
      () => hub.off("event", onEvent),
      () => hub.off("presence.changed", wake),
      () => hub.off("device.revoked", wake),
    );
    this.schedule();
  }

  stop(): void {
    for (const u of this.unsubscribe) u();
    this.unsubscribe = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Run a reconcile soon; calls made meanwhile coalesce into one more run. */
  schedule(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    if (this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      void this.reconcile();
    });
  }

  notices(): Notice[] {
    const { store } = this.ctx;
    return waitingNotices({
      attention: store.attention.list("resolved_at IS NULL", [], "created_at"),
      sessions: store.sessions.list(
        "archived_at IS NULL AND json_extract(json, '$.unreadSince') IS NOT NULL",
        [],
      ),
      session: (id) => store.sessions.get(id),
      task: (id) => store.tasks.get(id),
      project: (id) => store.projects.get(id),
    });
  }

  /** What a session's notification quietly becomes once it no longer needs you: its name and last words. */
  private settled(tag: string): { title?: string; body?: string; url?: string } {
    if (!tag.startsWith("session-")) return {};
    const { store } = this.ctx;
    const s = store.sessions.get(tag.slice("session-".length));
    if (!s) return {};
    const project = s.projectId ? store.projects.get(s.projectId) : undefined;
    const name = s.title || "PiFi";
    const body = plainLine(s.lastAssistantText);
    return {
      title: project ? `${project.name} · ${name}` : name,
      ...(body ? { body } : {}),
      url: `/code/${s.id}`,
    };
  }

  /**
   * The family a session's notification belongs to: the root session (the first ancestor without a
   * session starter, found by walking `startedBy` up the store) and its notification title. Null for
   * a session that neither was started by a session nor started one. Per-session delivery tracking
   * is unaffected: the family only rides along in the payload.
   */
  private family(sessionId: string): { group: string; groupTitle: string } | null {
    const { store } = this.ctx;
    const own = store.sessions.get(sessionId);
    if (!own) return null;
    let root = own;
    for (let i = 0; i < FAMILY_DEPTH && root.startedBy?.kind === "session"; i++) {
      const up = store.sessions.get(root.startedBy.sessionId);
      if (!up || up.id === own.id) break;
      root = up;
    }
    const inFamily =
      own.startedBy?.kind === "session" ||
      store.sessions.list(
        "archived_at IS NULL AND json_extract(json, '$.startedBy.kind') = 'session' AND json_extract(json, '$.startedBy.sessionId') = ?",
        [root.id],
      ).length > 0;
    if (!inFamily) return null;
    const project = root.projectId ? store.projects.get(root.projectId) : undefined;
    const name = root.title || "PiFi";
    return { group: root.id, groupTitle: project ? `${project.name} · ${name}` : name };
  }

  async reconcile(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.again = false;
        await this.pass();
      } while (this.again);
    } catch (err) {
      this.ctx.log.warn({ err }, "notification reconcile failed");
    } finally {
      this.running = false;
    }
  }

  private async pass(): Promise<void> {
    const { store, presence, clientHub } = this.ctx;
    const now = store.now().getTime();
    const all = this.notices();
    const counts = noticeCounts(all);
    const legacyBadge = all.length;
    const badgeRev = now;
    const visited = new Set<string>();
    const badgeWakes: number[] = [];
    const baseline = Date.parse(store.getSetting<string | null>(BASELINE_KEY, null) ?? "") || 0;
    const away = !presence.isAtDesktop(now);
    const viewed = (n: Notice) => n.sessionId !== null && presence.isViewed(n.sessionId, now);
    const tags = new Set(all.map((n) => n.tag));
    const families = new Map<string, { group: string; groupTitle: string } | null>();
    const familyOf = (n: Notice) => {
      if (n.sessionId === null) return null;
      if (!families.has(n.sessionId)) families.set(n.sessionId, this.family(n.sessionId));
      return families.get(n.sessionId) ?? null;
    };

    const stored = store.getSetting<Record<string, string>>(SEEN_KEY, {});
    const seenIds: Record<string, string> = {};
    for (const n of all) {
      const at = n.sessionId === null ? null : presence.seenAt(n.sessionId, now);
      if (stored[n.tag] === n.id || (at !== null && at >= Date.parse(n.at))) seenIds[n.tag] = n.id;
    }
    if (JSON.stringify(seenIds) !== JSON.stringify(stored)) store.setSetting(SEEN_KEY, seenIds);
    const seen = (n: Notice) => seenIds[n.tag] === n.id;

    const delivered = new Map<string, Map<string, { noticeId: string; digest: string }>>();
    for (const r of store.listDeliveries()) {
      const m = delivered.get(r.endpoint) ?? new Map();
      delivered.set(r.endpoint, m);
      m.set(r.tag, { noticeId: r.noticeId, digest: r.digest });
    }

    let held = false;
    for (const device of store.devices.list("revoked_at IS NULL AND is_admin = 0")) {
      const factorOf = (f: FormFactor | null): FormFactor =>
        f ?? (device.kind === "pwa" ? "mobile" : "desktop");
      // A running app on the device closes its notifications itself, and shows new waits in-app
      // while it is focused.
      const live = clientHub.deviceHas(device.id, CAPABILITY);
      const inApp = live && presence.isInApp(device.id, now);
      const foreground = presence.isForeground(device.id, now);
      const closeTags = new Set<string>();
      for (const sub of store.listPushSubscriptions(device.id)) {
        if ((this.retryAt.get(sub.endpoint) ?? 0) > now) continue;
        const mobile = factorOf(sub.formFactor) === "mobile";
        visited.add(sub.endpoint);
        const v2 = sub.features.includes(PUSH_FEATURE.badge);
        const badge = v2 ? iconBadgeCount(counts) : legacyBadge;
        const rev = v2 ? { badgeRev } : {};
        // A computer's app runs in the background; a phone's is frozen once it leaves the screen.
        const appRuns = live && (!mobile || foreground);
        let lastBadge = sub.badge;
        let heldHere = false;
        const rows = delivered.get(sub.endpoint) ?? new Map();
        const since = Math.max(baseline, Date.parse(sub.createdAt) || 0);

        const send = async (payload: PushPayload, after: () => void): Promise<boolean> => {
          const r = await this.push.send(sub, payload);
          if (r === "sent") {
            if ("badge" in payload && payload.badge !== undefined) {
              store.setSubscriptionBadge(sub.endpoint, payload.badge);
              lastBadge = payload.badge;
            }
            after();
            return true;
          }
          if (r === "failed") this.retryAt.set(sub.endpoint, now + RETRY_AFTER_MS);
          return false;
        };
        const forget = (tag: string) => store.deleteDelivery(sub.endpoint, tag);
        /** Take a notification down: the app closes it, or it quietly turns into the latest news. */
        const takeDown = async (
          tag: string,
          row: { digest: string },
          reason?: "seen",
        ): Promise<boolean> => {
          if (row.digest.startsWith(IN_APP)) {
            forget(tag);
            return true;
          }
          if (appRuns) {
            closeTags.add(tag);
            forget(tag);
            return true;
          }
          return send(
            {
              type: "clear",
              tag,
              badge,
              ...rev,
              ...(reason ? { reason } : {}),
              ...this.settled(tag),
            },
            () => forget(tag),
          );
        };
        const recordInApp = (n: Notice, d: string) =>
          store.putDelivery({
            endpoint: sub.endpoint,
            tag: n.tag,
            noticeId: n.id,
            digest: `${IN_APP}${d}`,
            sentAt: store.nowIso(),
          });

        let ok = true;
        for (const n of all) {
          if (!ok) break;
          const row = rows.get(n.tag);
          if (seen(n)) {
            if (row) ok = await takeDown(n.tag, row, "seen");
            continue;
          }
          const family = familyOf(n);
          const d = digest(n, family);
          const base = {
            type: "show" as const,
            title: n.title,
            body: n.body,
            tag: n.tag,
            url: n.url,
            timestamp: Date.parse(n.at),
            badge,
            ...rev,
            ...family,
          };
          const record = () =>
            store.putDelivery({
              endpoint: sub.endpoint,
              tag: n.tag,
              noticeId: n.id,
              digest: d,
              sentAt: store.nowIso(),
            });
          if (row) {
            if (row.noticeId === n.id && (row.digest === d || row.digest.startsWith(IN_APP)))
              continue;
            if (inApp) {
              // A new wait while you are in the app: the app shows it, and the old notification goes.
              if (row.noticeId !== n.id) {
                if (!row.digest.startsWith(IN_APP)) closeTags.add(n.tag);
                recordInApp(n, d);
              }
              continue;
            }
            if (mobile && !away && row.noticeId !== n.id) {
              // A new wait replaces one a phone still shows while you are at a computer: hold it,
              // like any other, until you step away. The phone keeps the old one meanwhile.
              held = true;
              heldHere = true;
              continue;
            }
            const renotify = row.noticeId !== n.id && !viewed(n);
            ok = await send({ ...base, renotify }, record);
            continue;
          }
          if (Date.parse(n.at) < since) continue;
          if (inApp) {
            recordInApp(n, d);
            continue;
          }
          if (viewed(n) || (mobile && !away)) {
            held = true;
            heldHere = true;
            continue;
          }
          ok = await send({ ...base, renotify: true }, record);
        }
        for (const [tag, row] of rows) {
          if (!ok) break;
          if (tags.has(tag)) continue;
          ok = await takeDown(tag, row);
        }
        if (ok && v2 && sub.features.includes(PUSH_FEATURE.appBadge)) {
          if (appRuns) {
            // The running app sets the icon itself; only note what it shows.
            if (lastBadge !== badge) store.setSubscriptionBadge(sub.endpoint, badge);
            this.badgeSince.delete(sub.endpoint);
          } else {
            const stale =
              lastBadge !== null && lastBadge !== badge && !(badge > lastBadge && heldHere);
            // Even a silent Web Push can show a banner. With nothing waiting, let the next
            // real push or foreground visit correct the badge instead of sending an all-clear.
            if (!stale || counts.waiting === 0) this.badgeSince.delete(sub.endpoint);
            else {
              const since = this.badgeSince.get(sub.endpoint) ?? now;
              this.badgeSince.set(sub.endpoint, since);
              if (now - since >= BADGE_SETTLE_MS) {
                await send(
                  {
                    type: "badge",
                    tag: SUMMARY_TAG,
                    badge,
                    badgeRev,
                    title: "PiFi",
                    body: noticeSummary(counts),
                    url: "/code",
                  },
                  () => this.badgeSince.delete(sub.endpoint),
                );
              } else badgeWakes.push(since + BADGE_SETTLE_MS);
            }
          }
        }
      }
      if (closeTags.size)
        clientHub.sendToDevice(device.id, CAPABILITY, {
          type: "notifications.close",
          tags: [...closeTags],
        });
    }

    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const endpoint of this.badgeSince.keys()) {
      if (!visited.has(endpoint)) this.badgeSince.delete(endpoint);
    }
    const wakes: number[] = [...badgeWakes];
    if (held) {
      const next = presence.nextChangeAt(now);
      if (next !== null) wakes.push(next);
    }
    for (const t of this.retryAt.values()) if (t > now) wakes.push(t);
    if (wakes.length) {
      const delay = Math.max(0, Math.min(...wakes) - now) + 250;
      this.timer = setTimeout(() => this.schedule(), delay);
      this.timer.unref();
    }
  }
}
