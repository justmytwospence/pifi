import type { EventEnvelope, Session } from "@pifi/protocol";
import type { CoordinatorContext } from "./context.js";
import { sessionLifecycleSettings, sessionsWithOpenInteraction } from "./session-retention.js";
import { canWorkOnProject } from "./work-projects.js";
import { PREVIEW_INERT_SETTING } from "./workspace-lifecycle.js";

/**
 * Sleep idle held sessions: a terminal session the host holds that is idle, has no viewer (no
 * `pifi tui`, client tab or web terminal), no background or waiting work a plugin holds and no open
 * question is stopped once `sleepIdleAfterMinutes` pass since its last activity or since its last
 * viewer left, whichever is later. It is not archived: opening or prompting it resumes it.
 *
 * Task, subagent and Ask PiFi sessions are never put to sleep. When the last viewer left is kept
 * in memory only; a coordinator restart starts every clock again, so it never sleeps a session
 * at once. A host that does not report viewers (older than viewers) keeps its sessions awake.
 */
export class SessionSleepService {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  /** Since when each session has had no viewer (ms), seen by this process. */
  private readonly unviewedSince = new Map<string, number>();
  private readonly onEvent = (ev: EventEnvelope) => {
    if (ev.type === "session.updated") this.note(ev.data as Session);
  };

  constructor(
    private readonly ctx: CoordinatorContext,
    private readonly opts: { tickMs: number },
  ) {}

  start(): void {
    const now = this.now();
    for (const s of this.ctx.store.sessions.list("archived_at IS NULL")) this.note(s, now);
    this.ctx.hub.on("event", this.onEvent);
    if (this.opts.tickMs <= 0) return;
    this.timer = setInterval(() => void this.tick(), this.opts.tickMs);
    this.timer.unref();
  }

  stop(): void {
    this.ctx.hub.off("event", this.onEvent);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private now(): number {
    return this.ctx.store.now().getTime();
  }

  private note(s: Session, now = this.now()): void {
    if (!s?.id) return;
    if (s.archivedAt !== null || !Array.isArray(s.viewers) || s.viewers.length > 0) {
      this.unviewedSince.delete(s.id);
    } else if (!this.unviewedSince.has(s.id)) {
      this.unviewedSince.set(s.id, now);
    }
  }

  async tick(now?: number): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.runTick(now ?? this.now());
    } finally {
      this.ticking = false;
    }
  }

  private async runTick(now: number): Promise<void> {
    const { store, hostHub, log } = this.ctx;
    for (const id of [...this.unviewedSince.keys()]) {
      if (store.sessions.get(id)?.archivedAt !== null) this.unviewedSince.delete(id);
    }
    const minutes = sessionLifecycleSettings(store).sleepIdleAfterMinutes;
    // A backend preview's sessions are copies of the real ones: it leaves them alone.
    if (minutes <= 0 || store.getSetting<unknown>(PREVIEW_INERT_SETTING, false) === true) return;
    const waiting = sessionsWithOpenInteraction(store);
    for (const id of [...this.unviewedSince.keys()]) {
      // Read again: an earlier stop was awaited, and anything may have changed meanwhile.
      const s = store.sessions.get(id);
      const since = this.unviewedSince.get(id);
      if (!s || since === undefined || !this.sleeps(s, since, now, minutes, waiting)) continue;
      try {
        await hostHub.request(s.hostId, { type: "session.stop", sessionId: s.id });
        const idle = Math.floor((now - Math.max(Date.parse(s.lastActivityAt), since)) / 60_000);
        log.info({ sessionId: s.id, idleMinutes: idle }, "slept idle session");
      } catch (err) {
        log.warn({ err, sessionId: s.id }, "could not put an idle session to sleep");
      }
    }
  }

  private sleeps(
    s: Session,
    since: number,
    now: number,
    minutes: number,
    waiting: Set<string>,
  ): boolean {
    if (s.terminal !== true || s.runtime !== "idle" || s.archivedAt !== null) return false;
    if (s.taskId !== null || s.provenance === "subagent" || s.role === "overseer") return false;
    if (!Array.isArray(s.viewers) || s.viewers.length > 0) return false;
    if ((s.background ?? 0) > 0 || s.compacting === true) return false;
    if (s.queue.steering.length > 0 || s.queue.followUp.length > 0) return false;
    if (waiting.has(s.id)) return false;
    if (!this.ctx.hostHub.isConnected(s.hostId)) return false;
    if (s.projectId && !canWorkOnProject(this.ctx, s.projectId)) return false;
    const last = Math.max(Date.parse(s.lastActivityAt) || 0, since);
    return now - last >= minutes * 60_000;
  }
}
