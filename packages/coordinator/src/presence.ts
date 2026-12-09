import { type Device, type FormFactor, NotificationSettings, type Presence } from "@pifi/protocol";
import type { EventHub } from "./event-hub.js";
import type { PresenceRow, Store } from "./store.js";

export const AWAY_AFTER_MS = 5 * 60_000;
const SETTINGS_KEY = "notificationSettings";

/**
 * Where the owner is: presence leases from clients, and system-wide input idle time reported by
 * hosts. "At a desktop" means a computer saw input within the away time (a setting); phones are
 * notified only once nobody is at a desktop.
 */
export class PresenceService {
  /** Host id -> when its machine last saw input (ms since epoch). */
  private hostInput = new Map<string, number>();
  /** Device id -> whether its own client last said its window has the focus (absent: not reported). */
  private focused = new Map<string, boolean>();
  private readonly onHostGone = ({ hostId }: { hostId: string }) => this.forgetHost(hostId);

  constructor(
    private readonly store: Store,
    private readonly hub: EventHub,
    private readonly opts: {
      foregroundLeaseMs: number;
      defaultAwayAfterMs: number;
      /** Called with every client presence report (the Time ledger keeps its history). */
      onReport?: (deviceId: string, p: Presence, now: Date) => void;
    },
  ) {}

  start(): void {
    this.hub.on("host.disconnected", this.onHostGone);
  }

  stop(): void {
    this.hub.off("host.disconnected", this.onHostGone);
  }

  // ---- settings ---------------------------------------------------------------------------

  settings(): NotificationSettings {
    const stored = NotificationSettings.safeParse(this.store.getSetting(SETTINGS_KEY, null));
    if (stored.success) return stored.data;
    return {
      awayAfterMinutes: Math.min(
        120,
        Math.max(1, Math.round(this.opts.defaultAwayAfterMs / 60_000)),
      ),
    };
  }

  updateSettings(patch: Partial<NotificationSettings>): NotificationSettings {
    const next = NotificationSettings.parse({ ...this.settings(), ...patch });
    this.store.setSetting(SETTINGS_KEY, next);
    this.hub.emit("presence.changed");
    return next;
  }

  awayAfterMs(): number {
    const stored = NotificationSettings.safeParse(this.store.getSetting(SETTINGS_KEY, null));
    return stored.success ? stored.data.awayAfterMinutes * 60_000 : this.opts.defaultAwayAfterMs;
  }

  // ---- reports ----------------------------------------------------------------------------

  /** A client presence frame. */
  report(deviceId: string, p: Presence): void {
    const now = this.store.now();
    if (!(p.clientId ?? p.terminalId)) {
      if (p.focused === undefined) this.focused.delete(deviceId);
      else this.focused.set(deviceId, p.focused);
    }
    this.store.upsertPresence({
      deviceId,
      clientId: p.clientId ?? p.terminalId ?? null,
      foregroundUntil: p.foreground
        ? new Date(now.getTime() + this.opts.foregroundLeaseMs).toISOString()
        : null,
      interactedAt: p.interactedAt,
      viewingSessionId: p.viewing?.sessionId ?? null,
      formFactor: p.formFactor ?? null,
      updatedAt: now.toISOString(),
    });
    if (p.foreground && p.viewing?.sessionId) {
      const s = this.store.sessions.get(p.viewing.sessionId);
      if (s?.unreadSince) {
        this.store.tx(() => this.store.putSession({ ...s, unreadSince: null }));
      }
    }
    try {
      this.opts.onReport?.(deviceId, p, now);
    } catch {
      // the ledger never blocks presence
    }
    this.hub.emit("presence.changed");
  }

  noteHostActivity(hostId: string, idleMs: number): void {
    this.hostInput.set(hostId, this.store.now().getTime() - Math.max(0, idleMs));
    this.hub.emit("presence.changed");
  }

  forgetHost(hostId: string): void {
    if (this.hostInput.delete(hostId)) this.hub.emit("presence.changed");
  }

  // ---- queries ----------------------------------------------------------------------------

  private rows(): { row: PresenceRow; factor: FormFactor }[] {
    const devices = new Map<string, Device>();
    const out: { row: PresenceRow; factor: FormFactor }[] = [];
    for (const row of this.store.listPresence()) {
      let d = devices.get(row.deviceId);
      if (!d) {
        d = this.store.devices.get(row.deviceId);
        if (d) devices.set(d.id, d);
      }
      if (!d || d.revokedAt !== null) continue;
      out.push({ row, factor: row.formFactor ?? (d.kind === "pwa" ? "mobile" : "desktop") });
    }
    return out;
  }

  /**
   * The device's own app is on screen and in use: its foreground lease holds and its window has
   * the focus (a phone or tablet that does not report focus counts when it is in the foreground).
   * A wait is shown there in the app, not as a notification.
   */
  isInApp(deviceId: string, now = this.store.now().getTime()): boolean {
    for (const { row, factor } of this.rows()) {
      if (row.deviceId !== deviceId || row.clientId !== null) continue;
      if (row.foregroundUntil === null || Date.parse(row.foregroundUntil) <= now) continue;
      const focused = this.focused.get(deviceId);
      if (focused === true || (focused === undefined && factor === "mobile")) return true;
    }
    return false;
  }

  /** The device's own app holds a foreground lease (visible, focused or not). */
  isForeground(deviceId: string, now = this.store.now().getTime()): boolean {
    const until = this.store.getPresence(deviceId)?.foregroundUntil;
    return !!until && Date.parse(until) > now;
  }

  /** The latest input on any computer: a desktop client's own input, or a host machine's. */
  desktopActiveAt(): number | null {
    let best: number | null = null;
    for (const { row, factor } of this.rows()) {
      if (factor !== "desktop" || !row.interactedAt) continue;
      const t = Date.parse(row.interactedAt);
      if (best === null || t > best) best = t;
    }
    for (const t of this.hostInput.values()) if (best === null || t > best) best = t;
    return best;
  }

  isAtDesktop(now = this.store.now().getTime()): boolean {
    const at = this.desktopActiveAt();
    return at !== null && now - at <= this.awayAfterMs();
  }

  /** A client has the session open in the foreground, and someone is still at a computer. */
  isViewed(sessionId: string, now = this.store.now().getTime()): boolean {
    const away = this.awayAfterMs();
    const desktop = this.desktopActiveAt();
    for (const { row } of this.rows()) {
      if (row.viewingSessionId !== sessionId) continue;
      if (row.foregroundUntil === null || Date.parse(row.foregroundUntil) <= now) continue;
      const at = row.interactedAt ? Date.parse(row.interactedAt) : desktop;
      if (at === null || now - at <= away) return true;
    }
    return false;
  }

  /**
   * The latest input, within the away time, while a foreground client shows the session (for a
   * terminal focus report, a computer's input); null when nobody is looking at it now. A wait that
   * began at or before this has been seen.
   */
  seenAt(sessionId: string, now = this.store.now().getTime()): number | null {
    const away = this.awayAfterMs();
    const desktop = this.desktopActiveAt();
    let best: number | null = null;
    for (const { row } of this.rows()) {
      if (row.viewingSessionId !== sessionId) continue;
      if (row.foregroundUntil === null || Date.parse(row.foregroundUntil) <= now) continue;
      const raw = row.interactedAt ? Date.parse(row.interactedAt) : desktop;
      if (raw === null || Number.isNaN(raw) || now - raw > away) continue;
      const at = Math.min(raw, now);
      if (best === null || at > best) best = at;
    }
    return best;
  }

  /** The next moment `isAtDesktop` or `isViewed` can change by the clock alone. */
  nextChangeAt(now = this.store.now().getTime()): number | null {
    const away = this.awayAfterMs();
    const times: number[] = [];
    const desktop = this.desktopActiveAt();
    if (desktop !== null) times.push(desktop + away);
    for (const { row } of this.rows()) {
      if (row.foregroundUntil) times.push(Date.parse(row.foregroundUntil));
      if (row.interactedAt) times.push(Date.parse(row.interactedAt) + away);
    }
    const future = times.filter((t) => t > now);
    return future.length ? Math.min(...future) : null;
  }
}
