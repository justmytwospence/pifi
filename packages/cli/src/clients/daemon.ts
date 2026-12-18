import { type FSWatcher, mkdirSync, readFileSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { liveTerminal, type OpenReportRow, type OpenStatus, type Session } from "@pifi/protocol";
import type { Bound } from "../mirror/binding.js";
import {
  followedFrom,
  followedSessions,
  isActive,
  LIVE_RUNTIMES,
  type MirrorState,
  mirroredSessions,
  NEW_SESSION_GRACE_MS,
  PENDING_MS,
  paneSession,
  placedIn,
  projectOfKey,
  spaceKey,
  spaceLabel,
  wantedSessions,
  worktreeOfKey,
} from "../mirror/state.js";
import type { Env } from "../paths.js";
import { type ClientDriver, NotAttached, type OpenRequest } from "./driver.js";
import { type Dismissal, dismissal, planViews, readDismissal, viewTitle } from "./plan.js";
import { listViews, type View, viewProcessMatches, viewsDir } from "./views.js";

const CLOSING_MS = 10_000;
/** Opens of a session that never registered a view before the daemon stops opening it. */
const MAX_OPENS = 2;
/** Views one pass opens at most; the rest open on the next pass. */
export const MAX_OPENS_PER_PASS = 6;
/** When a pass left sessions to open, the next one runs this soon. */
const NEXT_PASS_MS = 2_000;
/** The multiplexer session is gone once this many passes in a row, over at least `GONE_MS`, found it gone. */
const GONE_PASSES = 4;
const GONE_MS = 60_000;
/** Watching the driver again after its stream ended: 1 s, doubling up to 30 s. */
const WATCH_RETRY_MS = 1_000;
const WATCH_RETRY_MAX_MS = 30_000;
const REASON_MAX = 120;

export interface ClientDaemonDeps {
  driver: ClientDriver;
  module: { kind: string; noun: "tab" | "window" };
  clientId: string;
  /** The multiplexer session it serves (for its log). */
  name?: string;
  /** The multiplexer session is gone: the daemon stopped, and its process should exit. */
  onGone?: () => void;
  /** PiFi's state, null until the first sync. */
  state: () => MirrorState | null;
  onStateChange: (fn: () => void) => () => void;
  /** What it mirrors: a scope, null for everything, "off" for nothing. */
  binding: () => Bound;
  /** `<state>/<session>`: state.json. */
  stateDir: string;
  /** How a command runs this CLI (`sh <launcher>`), before `tui <id>`. */
  launcher: string[];
  log: (line: string) => void;
  /** The host agent on this machine: its sessions' paths mean something here. */
  hostId?: string | null;
  /** After each pass, the sessions this client shows. */
  onShows?: (sessionIds: string[]) => void;
  /** Focus changed in the multiplexer, or the views did (presence checks again). */
  onFocus?: () => void;
  /** Whether this daemon still holds its lock; once it does not, it stops and calls `onLost`. */
  owns?: () => boolean;
  onLost?: () => void;
  /** Environment for the views directory (default `process.env`). */
  env?: Env;
  /** This client's live views (default: the views directory). */
  views?: () => View[];
  kill?: (pid: number) => void;
  /** Whether a view's pid still runs that view, right before it is closed (default: `ps`). */
  verify?: (view: View) => boolean;
  now?: () => number;
  /** Debounce for passes after a change (default 250 ms; tests use 0). */
  debounceMs?: number;
  /** Safety-net pass interval (default 30 s; 0 disables). */
  intervalMs?: number;
  /** How long Open in… waits for a view to register (default 10 s), and how often it looks. */
  confirmMs?: number;
  pollMs?: number;
}

/**
 * Keeps a multiplexer session showing what its client mirrors: a view per active branch, opened
 * through the driver. Closing a view never ends its session; the daemon closes only views it
 * opened (`--auto`) whose branch went inactive, and a view you closed keeps its session from
 * opening again until it is unread after that.
 */
export class ClientDaemon {
  private dismissed = new Map<string, Dismissal>();
  private readonly pending = new Map<string, number>();
  private readonly closing = new Map<number, number>();
  private lastSeen = new Map<number, string>();
  private readonly titles = new Map<string, string>();
  /** Session id -> opens that registered no view yet, at its `unreadSince`. */
  private readonly opens = new Map<string, { count: number; at: string | null; logged: boolean }>();
  private unsubscribeState: (() => void) | null = null;
  private watcher: FSWatcher | null = null;
  private driverWatch: { close(): void } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private interval: NodeJS.Timeout | null = null;
  /** A pass at the earliest time something waiting may open (pending or new-session grace). */
  private wake: { at: number; timer: NodeJS.Timeout } | null = null;
  private started = false;
  /** Passes in a row that found the multiplexer gone, and when the first of them ran. */
  private gone: { passes: number; since: number } | null = null;
  private watchRetryMs = WATCH_RETRY_MS;
  private running: Promise<string[]> | null = null;
  private turn: Promise<unknown> = Promise.resolve();
  private again = false;
  private stopped = false;
  private notAttachedLogged = false;
  private idleLogged = false;

  constructor(private readonly deps: ClientDaemonDeps) {
    this.load();
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private views(): View[] {
    return this.deps.views?.() ?? listViews(this.deps.clientId, this.deps.env ?? process.env);
  }

  private get stateFile(): string {
    return join(this.deps.stateDir, "state.json");
  }

  private load(): void {
    try {
      const raw = JSON.parse(readFileSync(this.stateFile, "utf8"));
      for (const [sid, d] of Object.entries(raw.dismissed ?? {})) {
        const read = readDismissal(d);
        if (read) this.dismissed.set(sid, read);
      }
    } catch {
      // first start
    }
  }

  private save(): void {
    mkdirSync(this.deps.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      this.stateFile,
      `${JSON.stringify({ dismissed: Object.fromEntries(this.dismissed) }, null, 2)}\n`,
      { mode: 0o600 },
    );
  }

  start(): void {
    this.started = true;
    this.unsubscribeState = this.deps.onStateChange(() => this.schedule());
    if (!this.deps.views) {
      const dir = viewsDir(this.deps.env ?? process.env);
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        this.watcher = watch(dir, () => this.schedule());
        this.watcher.on("error", () => {});
      } catch (err) {
        this.deps.log(`cannot watch ${dir}: ${(err as Error).message}`);
      }
    }
    this.watchDriver();
    const every = this.deps.intervalMs ?? 30_000;
    if (every > 0) {
      this.interval = setInterval(() => this.schedule(), every);
      this.interval.unref?.();
    }
    this.schedule();
  }

  private watchDriver(): void {
    if (this.stopped || !this.deps.driver.watch) return;
    this.driverWatch = this.deps.driver.watch(
      () => {
        this.watchRetryMs = WATCH_RETRY_MS;
        this.deps.onFocus?.();
        this.schedule();
      },
      () => {
        if (this.stopped) return;
        // A stream that keeps ending (the multiplexer is gone or restarting) is retried less often,
        // and each end is a pass: one that finds the multiplexer gone counts towards stopping.
        const wait = this.watchRetryMs;
        this.watchRetryMs = Math.min(wait * 2, WATCH_RETRY_MAX_MS);
        setTimeout(() => this.watchDriver(), wait).unref?.();
        this.schedule();
      },
    );
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribeState?.();
    this.watcher?.close();
    this.driverWatch?.close();
    if (this.timer) clearTimeout(this.timer);
    if (this.interval) clearInterval(this.interval);
    if (this.wake) clearTimeout(this.wake.timer);
    this.wake = null;
  }

  /** Run a pass at `at` (the daemon's clock), unless one is due earlier. */
  private wakeAt(at: number): void {
    if (!this.started || this.stopped) return;
    if (this.wake && this.wake.at <= at) return;
    if (this.wake) clearTimeout(this.wake.timer);
    const timer = setTimeout(
      () => {
        this.wake = null;
        this.schedule();
      },
      Math.max(0, at - this.now()) + 50,
    );
    timer.unref?.();
    this.wake = { at, timer };
  }

  /** Wait for any running or scheduled pass (tests). */
  async idle(): Promise<void> {
    for (let i = 0; i < 50 && (this.running || this.timer); i++) {
      await (this.running ?? new Promise<void>((r) => setTimeout(() => r(), 5)));
    }
  }

  schedule(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.reconcile().catch((err) =>
        this.deps.log(`reconcile failed: ${(err as Error).message}`),
      );
    }, this.deps.debounceMs ?? 250);
  }

  /** One serialized comparison and repair. Returns what it did. */
  reconcile(): Promise<string[]> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      const done: string[] = [];
      try {
        do {
          this.again = false;
          done.push(...(await this.exclusive(() => this.reconcileOnce())));
        } while (this.again && !this.stopped);
      } finally {
        this.running = null;
      }
      return done;
    })();
    return this.running;
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.turn.then(fn, fn);
    this.turn = next.catch(() => {});
    return next;
  }

  private localHost(st: MirrorState): string | null {
    return this.deps.hostId ?? st.clients?.find((c) => c.id === this.deps.clientId)?.hostId ?? null;
  }

  /** Where a session's view goes. */
  private request(st: MirrorState, s: Session, auto: boolean): OpenRequest {
    const local = this.localHost(st);
    const key = spaceKey(s);
    const wt = worktreeOfKey(key, st, local);
    const here = local !== null && s.hostId === local;
    const w = s.workspaceId ? st.workspaces.find((x) => x.id === s.workspaceId) : undefined;
    return {
      // A view names its client: the environment it starts in may look like another one's.
      // Options before `--`, the id after it: an id is never read as an option.
      argv: [
        ...this.deps.launcher,
        "tui",
        ...(auto ? ["--auto"] : []),
        "--client",
        this.deps.clientId,
        "--",
        s.id,
      ],
      title: viewTitle(s),
      cwd: here ? (w?.path ?? s.cwd) : null,
      group: {
        key,
        label: wt?.branch ?? spaceLabel(key, st),
        checkoutPath: here && w ? w.path : null,
        repoPath: wt?.root ?? null,
        project: projectOfKey(key, st),
      },
      auto,
    };
  }

  /** Sessions started from one this client shows (by hand, or in a view here). */
  private followed(st: MirrorState, views: View[]): Set<string> {
    const out = followedSessions(st, this.deps.clientId);
    for (const id of followedFrom(st, new Set(views.map((v) => v.sessionId)))) out.add(id);
    return out;
  }

  /** Whether the multiplexer answers now. */
  private async reachable(): Promise<boolean> {
    const { driver } = this.deps;
    if (driver.alive) return driver.alive().catch(() => false);
    return driver.focus().then(
      () => true,
      () => false,
    );
  }

  private async reconcileOnce(): Promise<string[]> {
    const { driver, log } = this.deps;
    if (this.stopped) return [];
    if (this.deps.owns && !this.deps.owns()) {
      log("another daemon holds the lock now; exiting");
      this.stop();
      this.deps.onLost?.();
      return [];
    }
    const st = this.deps.state();
    if (!st) return [];
    const done: string[] = [];
    const note = (line: string) => {
      done.push(line);
      log(line);
    };
    const now = this.now();
    for (const [pid, at] of this.closing) if (now - at > CLOSING_MS) this.closing.delete(pid);
    // A snapshot: closing a view during the pass does not change what this pass saw.
    const views = [...this.views()];
    const pids = new Set(views.map((v) => v.pid));
    const went = [...this.lastSeen.keys()].some((p) => !pids.has(p));
    // A view registered or went (also one the daemon closed): the focused session may have changed.
    if (went || views.some((v) => !this.lastSeen.has(v.pid))) this.deps.onFocus?.();
    const reachable = await this.reachable();
    if (reachable) this.gone = null;
    else {
      this.gone ??= { passes: 0, since: now };
      this.gone.passes++;
      if (this.gone.passes >= GONE_PASSES && now - this.gone.since >= GONE_MS) {
        log(
          `${this.deps.module.kind} session ${this.deps.name ?? this.deps.clientId} is gone; stopping`,
        );
        this.stop();
        this.deps.onGone?.();
        return [];
      }
    }
    const bound = this.deps.binding();
    const followed = this.followed(st, views);
    const wanted = new Map(
      wantedSessions(st, bound, now, this.deps.clientId).map((s) => [s.id, s]),
    );
    for (const s of mirroredSessions(st)) {
      if (!followed.has(s.id) || wanted.has(s.id) || placedIn(s) === this.deps.clientId) continue;
      if (isActive(s, now)) wanted.set(s.id, s);
    }
    // A view shows work in hand: a session that is not live has one only while it is unread.
    for (const [sid, s] of wanted) {
      if (!LIVE_RUNTIMES.includes(s.runtime) && !s.unreadSince) wanted.delete(sid);
    }
    if (bound === "off" && wanted.size === 0 && views.length === 0) {
      if (!this.idleLogged) log("mirrors nothing; idle");
      this.idleLogged = true;
    } else {
      this.idleLogged = false;
    }
    const input = {
      now,
      wanted: [...wanted.values()],
      sessions: new Map(st.sessions.map((s) => [s.id, s])),
      here: views,
      focusedPaneIds: [] as string[],
      dismissed: this.dismissed,
      pending: this.pending,
      closing: new Set(this.closing.keys()),
      lastSeen: this.lastSeen,
      reachable,
    };
    let plan = planViews(input);
    if (plan.open.length > 0 && driver.heldViews) {
      // Views the multiplexer restored but has not started yet are there: not opened twice.
      const held = await driver.heldViews().catch(() => [] as string[]);
      if (held.length > 0) plan = planViews({ ...input, held: new Set(held) });
    }
    if (plan.close.length > 0) {
      // Never close the view you are in; when the focused pane is unknown, close nothing.
      const f = await driver.focus().catch(() => null);
      plan = f
        ? {
            ...plan,
            close: planViews({
              ...input,
              focusedPaneIds: f.paneIds ?? (f.paneId ? [f.paneId] : []),
            }).close,
          }
        : { ...plan, close: [] };
    }

    for (const sid of plan.dismiss) {
      const s = input.sessions.get(sid);
      if (s) this.dismissed.set(sid, dismissal(s));
      note(`${sid} was closed here: not reopened until it is unread again`);
    }
    for (const sid of plan.undismiss) this.dismissed.delete(sid);
    if (plan.dismiss.length > 0 || plan.undismiss.length > 0) this.save();

    for (const v of plan.close) {
      // Its pid may run something else by now.
      if (!(this.deps.verify ?? viewProcessMatches)(v)) {
        log(`not closing pid ${v.pid}: it no longer shows ${v.sessionId}`);
        continue;
      }
      this.closing.set(v.pid, now);
      try {
        (this.deps.kill ?? ((pid) => process.kill(pid, "SIGTERM")))(v.pid);
        note(`closed the view of ${v.sessionId}`);
      } catch (err) {
        note(`could not close the view of ${v.sessionId}: ${(err as Error).message}`);
      }
    }

    // A session whose opens never registered a view (its view fails at once) is not opened again
    // until it is unread again, or a view of it registers.
    const shownNow = new Set(plan.shows);
    for (const [sid, o] of this.opens) {
      if (shownNow.has(sid) || (input.sessions.get(sid)?.unreadSince ?? null) !== o.at)
        this.opens.delete(sid);
    }
    // Nothing opens into a multiplexer that does not answer.
    const toOpen = (reachable ? plan.open : []).filter((s) => {
      const tries = this.opens.get(s.id);
      if (!tries || tries.count < MAX_OPENS) return true;
      if (!tries.logged)
        log(
          `${s.id} did not register a view after ${MAX_OPENS} opens; not opening it again until it is unread again`,
        );
      tries.logged = true;
      return false;
    });
    // A few at a time: a multiplexer asked for dozens of tabs at once chokes on them.
    if (toOpen.length > MAX_OPENS_PER_PASS) {
      log(`${toOpen.length - MAX_OPENS_PER_PASS} more sessions open on the next pass`);
      this.wakeAt(now + NEXT_PASS_MS);
    }
    for (const s of toOpen.slice(0, MAX_OPENS_PER_PASS)) {
      const tries = this.opens.get(s.id);
      try {
        await driver.open(this.request(st, s, true));
        this.opens.set(s.id, {
          count: (tries?.count ?? 0) + 1,
          at: s.unreadSince ?? null,
          logged: false,
        });
        this.notAttachedLogged = false;
        note(`opened a ${this.deps.module.noun} for ${s.id}`);
      } catch (err) {
        if (err instanceof NotAttached) {
          if (!this.notAttachedLogged) log(`not opening ${s.id} yet: ${err.message}`);
          this.notAttachedLogged = true;
          break; // nothing opens until someone attaches
        }
        note(`could not open ${s.id}: ${(err as Error).message}`);
      }
      this.pending.set(s.id, now);
    }

    if (driver.rename) {
      for (const r of plan.rename) {
        if (this.titles.get(r.paneId) === r.title) continue;
        this.titles.set(r.paneId, r.title);
        await driver
          .rename(r.paneId, r.title)
          .catch((err: Error) => log(`rename of ${r.paneId} failed: ${err.message}`));
      }
    }

    // Bookkeeping.
    const shown = new Set(plan.shows);
    for (const [sid, at] of this.pending) {
      if (shown.has(sid) || now - at >= PENDING_MS * 4) this.pending.delete(sid);
    }
    const panes = new Set(views.map((v) => v.paneId));
    for (const p of this.titles.keys()) if (!panes.has(p)) this.titles.delete(p);
    this.lastSeen = new Map(views.map((v) => [v.pid, v.sessionId]));
    // What waits now (an open not registered yet, a session just started) opens once it may.
    for (const s of input.wanted) {
      if (shown.has(s.id) || this.dismissed.has(s.id)) continue;
      const p = this.pending.get(s.id);
      if (p !== undefined && now - p < PENDING_MS) this.wakeAt(p + PENDING_MS);
      const grace = Date.parse(s.createdAt) + NEW_SESSION_GRACE_MS;
      if (grace > now) this.wakeAt(grace);
    }
    this.deps.onShows?.(plan.shows);
    return done;
  }

  /** The session in the pane focused in this client, while someone is attached. */
  async focusedSession(): Promise<string | null> {
    const f = await this.deps.driver.focus();
    if (!f.attached || !f.paneId) return null;
    const v = this.views().find((x) => x.paneId === f.paneId);
    if (v) return v.sessionId;
    // A Pi you started by hand in that pane.
    const st = this.deps.state();
    return st ? paneSession(st, this.deps.clientId, f.paneId) : null;
  }

  /**
   * Open in…: preview (read-only) or open these sessions here once, outside what the client
   * mirrors, as views it never closes. Opening takes its turn with passes; confirmation (each view
   * registering) waits outside it.
   */
  async openOnce(
    phase: "preview" | "open",
    sessionIds: string[],
    signal: AbortSignal,
    deadline: number,
  ): Promise<OpenReportRow[]> {
    const ids = [...new Set(sessionIds)];
    const st = this.deps.state();
    if (!st) return ids.map((sid) => row(sid, "unavailable", "PiFi is not in sync here"));
    const rows = new Map<string, OpenReportRow>();
    const toOpen: string[] = [];
    const views = this.views();
    const eligible = new Set(mirroredSessions(st).map((s) => s.id));
    const now = this.now();
    for (const sid of ids) {
      const s = st.sessions.find((x) => x.id === sid);
      if (!s) rows.set(sid, row(sid, "unavailable", "Not known to this client"));
      else if (views.some((v) => v.sessionId === sid))
        rows.set(sid, row(sid, "already", "Already open here"));
      else if (placedIn(s) === this.deps.clientId && LIVE_RUNTIMES.includes(s.runtime))
        rows.set(sid, row(sid, "already", "Running in a pane here"));
      else if (!eligible.has(sid) || !liveTerminal(s))
        rows.set(sid, row(sid, "unavailable", "Not running in a terminal"));
      else if (now - (this.pending.get(sid) ?? -Infinity) < PENDING_MS)
        rows.set(sid, row(sid, "already", "Opening already"));
      else {
        rows.set(sid, row(sid, "open"));
        toOpen.push(sid);
      }
    }
    if (phase === "preview") return ids.map((sid) => rows.get(sid)!);

    const launched = await this.exclusive(async () => {
      const out: string[] = [];
      for (const sid of toOpen) {
        if (signal.aborted) {
          rows.set(
            sid,
            row(
              sid,
              "failed",
              signal.reason === "disconnected"
                ? "Disconnected before it opened"
                : "The request expired before it opened",
            ),
          );
          continue;
        }
        // The session may have stopped while earlier views opened.
        const s = this.deps.state()?.sessions.find((x) => x.id === sid);
        if (!s || !liveTerminal(s)) {
          rows.set(sid, row(sid, "unavailable", "It stopped before it opened"));
          continue;
        }
        try {
          await this.deps.driver.open(this.request(st, s, false));
          this.pending.set(sid, this.now());
          out.push(sid);
          this.deps.log(`opened a view of ${sid}`);
        } catch (err) {
          this.deps.log(`could not open ${sid}: ${(err as Error).message}`);
          rows.set(sid, row(sid, "failed", (err as Error).message));
        }
      }
      return out;
    });

    const until = Math.min(deadline, this.now() + (this.deps.confirmMs ?? 10_000));
    const waiting = new Set(launched);
    for (;;) {
      for (const v of this.views()) {
        if (waiting.delete(v.sessionId)) rows.set(v.sessionId, row(v.sessionId, "opened"));
      }
      if (waiting.size === 0 || this.now() + (this.deps.pollMs ?? 250) > until) break;
      await new Promise((r) => setTimeout(r, this.deps.pollMs ?? 250));
    }
    for (const sid of waiting) {
      rows.set(
        sid,
        row(
          sid,
          "unconfirmed",
          `Its ${this.deps.module.noun} opened, but it has not shown the session yet`,
        ),
      );
    }
    this.schedule();
    return ids.map((sid) => rows.get(sid) ?? row(sid, "failed", "Not opened"));
  }
}

function row(sessionId: string, status: OpenStatus, reason?: string): OpenReportRow {
  return { sessionId, status, ...(reason ? { reason: reason.slice(0, REASON_MAX) } : {}) };
}
