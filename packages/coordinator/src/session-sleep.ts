import { type EventEnvelope, type Session, SessionSleepResult } from "@pifi/protocol";
import type { CoordinatorContext } from "./context.js";
import { parse } from "./http.js";
import { getService } from "./services.js";
import { sessionLifecycleSettings, sessionsWithOpenInteraction } from "./session-retention.js";
import { LIVE_RUNTIMES } from "./sessions/service.js";
import { canWorkOnProject } from "./work-projects.js";
import { PREVIEW_INERT_SETTING } from "./workspace-lifecycle.js";

/** When this process last saw a session change with nobody watching it. */
interface Unwatched {
  /** Coordinator clock (ms): since when it has been idle and unwatched, as far as we know. */
  since: number;
  /** The host's `lastActivityAt` when `since` was set; a different one starts the clock again. */
  activity: string;
}

/**
 * Sleep idle held sessions: a terminal session the host holds that is idle, that no person has
 * open (no `pifi tui`, web terminal or tab they opened; views a mirror opened on its own do not
 * count), with no background or waiting work a plugin holds, no open question, no wait in the
 * terminal and no orchestration in flight (a reply it awaits, a session it started that still
 * works, a message waiting for it) is put to sleep once `sleepIdleAfterMinutes` pass on the
 * coordinator's clock since it last changed. It is not archived: opening it, prompting it or a
 * message to it wakes it.
 *
 * The coordinator only asks: `session.sleep` is decided on the host, which also refuses with an
 * unsent draft or an open dialog, things only it can see. Hosts without `session.sleep.v1` are
 * never asked. Task, subagent and Ask PiFi sessions never sleep. The clocks are kept in memory:
 * a coordinator restart starts every one again, so it never sleeps a session at once.
 */
export class SessionSleepService {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private readonly unwatched = new Map<string, Unwatched>();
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
    if (s.archivedAt !== null || !Array.isArray(s.viewers) || s.viewers.some(watching)) {
      this.unwatched.delete(s.id);
      return;
    }
    const cur = this.unwatched.get(s.id);
    if (!cur || cur.activity !== s.lastActivityAt) {
      this.unwatched.set(s.id, { since: now, activity: s.lastActivityAt });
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
    for (const id of [...this.unwatched.keys()]) {
      if (store.sessions.get(id)?.archivedAt !== null) this.unwatched.delete(id);
    }
    const minutes = sessionLifecycleSettings(store).sleepIdleAfterMinutes;
    // A backend preview's sessions are copies of the real ones: it leaves them alone.
    if (minutes <= 0 || store.getSetting<unknown>(PREVIEW_INERT_SETTING, false) === true) return;
    const waiting = sessionsWithOpenInteraction(store);
    for (const [id, entry] of [...this.unwatched]) {
      // Read again: an earlier sleep was awaited, and anything may have changed meanwhile.
      const s = store.sessions.get(id);
      if (!s || this.unwatched.get(id) !== entry) continue;
      if (now - entry.since < minutes * 60_000 || !this.sleeps(s, waiting)) continue;
      try {
        const result = parse(
          SessionSleepResult,
          await hostHub.request(s.hostId, { type: "session.sleep", sessionId: s.id }),
        );
        const idleMinutes = Math.floor((now - entry.since) / 60_000);
        if (result.slept) log.info({ sessionId: s.id, idleMinutes }, "slept idle session");
        else
          log.debug(
            { sessionId: s.id, idleMinutes, reason: result.reason ?? null },
            "host kept an idle session awake",
          );
      } catch (err) {
        log.warn({ err, sessionId: s.id }, "could not put an idle session to sleep");
      }
    }
  }

  private sleeps(s: Session, waiting: Set<string>): boolean {
    const { store, hostHub } = this.ctx;
    if (s.terminal !== true || s.runtime !== "idle" || s.archivedAt !== null) return false;
    if (s.taskId !== null || s.provenance === "subagent" || s.role === "overseer") return false;
    if (!Array.isArray(s.viewers) || s.viewers.some(watching)) return false;
    if ((s.background ?? 0) > 0 || s.compacting === true) return false;
    if (s.queue.steering.length > 0 || s.queue.followUp.length > 0) return false;
    if (s.terminalWait != null) return false;
    if (waiting.has(s.id)) return false;
    if (!hostHub.isConnected(s.hostId) || !hostHub.supportsSessionSleep(s.hostId)) return false;
    if (s.projectId && !canWorkOnProject(this.ctx, s.projectId)) return false;
    // It awaits a reply from another session, or from one it started.
    if (
      store.st
        .get(`SELECT 1 FROM session_subscriptions WHERE resolved_at IS NULL
          AND subscriber_kind = 'session' AND subscriber_id = ? LIMIT 1`)
        .get(s.id) !== undefined
    )
      return false;
    // A session it started still works: its reply or finish notice would wake it at once.
    const started = store.sessions.list(
      "archived_at IS NULL AND json_extract(json, '$.startedBy.kind') = 'session' AND json_extract(json, '$.startedBy.sessionId') = ?",
      [s.id],
    );
    if (started.some((c) => LIVE_RUNTIMES.includes(c.runtime))) return false;
    if (getService(this.ctx, "messages")?.hasPendingFor(s.id) === true) return false;
    return true;
  }
}

/** A view a person opened; a mirror's own (`auto`) views do not keep a session awake. */
function watching(v: { auto?: boolean }): boolean {
  return v.auto !== true;
}
