import { createHash } from "node:crypto";
import {
  type EventEnvelope,
  type FormFactor,
  type Notice,
  type PushPayload,
  waitingNotices,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";
import type { PushService } from "../push.js";

export const RETRY_AFTER_MS = 60_000;
const BASELINE_KEY = "notifications.baseline";
/** Notice tag -> the notice id someone has seen on a device; persists until the notice ends. */
const SEEN_KEY = "notifications.seen";

const WATCHED_EVENTS = new Set([
  "session.updated",
  "attention.updated",
  "task.updated",
  "project.updated",
  "device.updated",
]);

function digest(n: Notice): string {
  return createHash("sha256")
    .update(JSON.stringify([n.kind, n.title, n.body, n.url]))
    .digest("base64url")
    .slice(0, 22);
}

/**
 * Projects what is waiting on you (`waitingNotices`) onto OS notifications: one per session per
 * push subscription, updated in place and cleared when the wait ends. It compares what each
 * subscription should show with what it last received (`notification_deliveries`) and sends the
 * difference. Desktops always receive; phones and tablets only while nobody is at a desktop (also
 * for a new wait replacing one a phone still shows), and nothing new for a session someone is
 * watching. A notice seen on any device (the session open in the foreground with input after the
 * wait began) is cleared everywhere and not sent again until a new wait replaces it. A held notice is re-evaluated by one timer, set for the moment presence
 * would change by the clock alone.
 */
export class NotificationReconciler {
  private unsubscribe: (() => void)[] = [];
  private scheduled = false;
  private running = false;
  private again = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly retryAt = new Map<string, number>();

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
    const { store, presence } = this.ctx;
    const now = store.now().getTime();
    const all = this.notices();
    const badge = all.length;
    const baseline = Date.parse(store.getSetting<string | null>(BASELINE_KEY, null) ?? "") || 0;
    const away = !presence.isAtDesktop(now);
    const viewed = (n: Notice) => n.sessionId !== null && presence.isViewed(n.sessionId, now);
    const tags = new Set(all.map((n) => n.tag));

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
      for (const sub of store.listPushSubscriptions(device.id)) {
        if ((this.retryAt.get(sub.endpoint) ?? 0) > now) continue;
        const mobile = factorOf(sub.formFactor) === "mobile";
        const rows = delivered.get(sub.endpoint) ?? new Map();
        const since = Math.max(baseline, Date.parse(sub.createdAt) || 0);

        const send = async (payload: PushPayload, after: () => void): Promise<boolean> => {
          const r = await this.push.send(sub, payload);
          if (r === "sent") {
            after();
            return true;
          }
          if (r === "failed") this.retryAt.set(sub.endpoint, now + RETRY_AFTER_MS);
          return false;
        };

        let ok = true;
        for (const n of all) {
          if (!ok) break;
          const row = rows.get(n.tag);
          if (seen(n)) {
            if (row) {
              ok = await send({ type: "clear", tag: n.tag, badge, reason: "seen" }, () =>
                store.deleteDelivery(sub.endpoint, n.tag),
              );
            }
            continue;
          }
          const d = digest(n);
          const base = {
            type: "show" as const,
            title: n.title,
            body: n.body,
            tag: n.tag,
            url: n.url,
            timestamp: Date.parse(n.at),
            badge,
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
            if (row.noticeId === n.id && row.digest === d) continue;
            if (mobile && !away && row.noticeId !== n.id) {
              // A new wait replaces one a phone still shows while you are at a computer: hold it,
              // like any other, until you step away. The phone keeps the old one meanwhile.
              held = true;
              continue;
            }
            const renotify = row.noticeId !== n.id && !viewed(n);
            ok = await send({ ...base, renotify }, record);
            continue;
          }
          if (Date.parse(n.at) < since) continue;
          if (viewed(n) || (mobile && !away)) {
            held = true;
            continue;
          }
          ok = await send({ ...base, renotify: true }, record);
        }
        for (const tag of rows.keys()) {
          if (!ok) break;
          if (tags.has(tag)) continue;
          ok = await send({ type: "clear", tag, badge }, () =>
            store.deleteDelivery(sub.endpoint, tag),
          );
        }
      }
    }

    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const wakes: number[] = [];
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
