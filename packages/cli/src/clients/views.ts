import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, uptime } from "node:os";
import { join } from "node:path";
import { SAFE_ID } from "@pifi/protocol";
import type { Env } from "../paths.js";

/*
 * The local view registry: every `pifi tui` on this machine writes `<pid>.json` here for as long as
 * it runs, saying which session it shows and in which client pane. Client daemons read it to know
 * what their multiplexer shows; nothing reads multiplexer metadata for that.
 */

export interface View {
  pid: number;
  sessionId: string;
  /** `<kind>:<session>@<machine>`; null in a terminal outside any client module. */
  clientId: string | null;
  paneId: string | null;
  /** Opened by a client daemon for what it mirrors (it may close it again). */
  auto: boolean;
  /** When it registered (ms since the epoch; 0 when unknown). */
  startedAt: number;
  /**
   * Its command line as `ps` showed it when it registered, for a view whose command line does not
   * name its session (the picker, `pifi run`); null otherwise.
   */
  args: string | null;
}

/** How the registry checks that a view's process is still that view. Injectable for tests. */
export interface ProcessProbe {
  /** Whether the process exists and is ours (`kill(pid, 0)`; EPERM is someone else's: gone). */
  alive(pid: number): boolean;
  /** The command lines of those of `pids` that run (one `ps` call); null when `ps` cannot run. */
  args(pids: number[]): Map<number, string> | null;
  /** Seconds since this machine booted. */
  uptime(): number;
  now(): number;
}

/** Entries from before this machine booted are stale; allow for clock and uptime skew. */
const BOOT_SLACK_MS = 60_000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // ESRCH: gone. EPERM: the pid belongs to another user's process now.
    return false;
  }
}

/** `ps -o pid=,args= -p a,b,c`: the command lines of those that run. */
export function psArgs(pids: number[]): Map<number, string> | null {
  const out = new Map<number, string>();
  if (pids.length === 0) return out;
  let stdout: string;
  try {
    stdout = execFileSync("ps", ["-o", "pid=,args=", "-p", pids.join(",")], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (err) {
    // ps exits 1 when some pid does not run, after printing the others.
    const e = err as { status?: number | null; stdout?: string | Buffer };
    if (typeof e.status !== "number") return null;
    stdout = String(e.stdout ?? "");
  }
  for (const line of stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), m[2]!);
  }
  return out;
}

export const defaultProbe: ProcessProbe = {
  alive,
  args: psArgs,
  uptime,
  now: Date.now,
};

/** `${XDG_STATE_HOME:-~/.local/state}/pifi-views` */
export function viewsDir(env: Env = process.env, home = homedir()): string {
  const xdg = env.XDG_STATE_HOME?.trim();
  return join(xdg || join(home, ".local", "state"), "pifi-views");
}

/**
 * Whether `args` (a process's command line) is still `view`'s: it names the session as a whole
 * word (`ses_1` is not in `ses_12`), or is exactly the command line it registered with.
 */
function argsMatch(view: Pick<View, "sessionId" | "args">, args: string): boolean {
  if (view.args !== null && args === view.args) return true;
  return SAFE_ID.test(view.sessionId) && args.split(/\s+/).includes(view.sessionId);
}

/**
 * Whether `view`'s pid still runs that view, by its command line: checked right before a daemon
 * closes it, so a reused pid is never signalled. False when `ps` cannot tell.
 */
export function viewProcessMatches(
  view: Pick<View, "pid" | "sessionId" | "args">,
  probe: ProcessProbe = defaultProbe,
): boolean {
  const args = probe.args([view.pid])?.get(view.pid);
  return args !== undefined && argsMatch(view, args);
}

/**
 * Register this process as a view; returns its remover (idempotent). Best effort: a registry that
 * cannot be written never stops the view, and nothing is printed to its terminal.
 */
export function registerView(
  v: { sessionId: string; clientId: string | null; paneId: string | null; auto: boolean },
  env: Env = process.env,
  pid = process.pid,
  probe: ProcessProbe = defaultProbe,
): () => void {
  let file: string | null = null;
  try {
    const dir = viewsDir(env);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const target = join(dir, `${pid}.json`);
    // A command line that does not name the session (the picker, `pifi run`) is recorded instead.
    const named = pid === process.pid && process.argv.includes(v.sessionId);
    const args = named ? null : (probe.args([pid])?.get(pid) ?? null);
    const view: View = { pid, ...v, startedAt: probe.now(), args };
    const tmp = join(dir, `.${pid}.json.tmp`);
    writeFileSync(tmp, `${JSON.stringify(view)}\n`, { mode: 0o600 });
    renameSync(tmp, target);
    file = target;
  } catch {
    // best effort
  }
  let removed = false;
  return () => {
    if (removed || !file) return;
    removed = true;
    try {
      rmSync(file, { force: true });
    } catch {
      // best effort
    }
  };
}

function startedAtOf(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  // Before startedAt was a number.
  if (typeof raw === "string") {
    const t = Date.parse(raw);
    if (Number.isFinite(t)) return t;
  }
  return 0;
}

/**
 * The live views on this machine, of one client when `clientId` is given (null: views outside any
 * client). Entries whose process is gone, that predate this boot, or whose pid now runs something
 * else (its command line no longer names the session) are deleted.
 */
export function listViews(
  clientId?: string | null,
  env: Env = process.env,
  probe: ProcessProbe = defaultProbe,
): View[] {
  const dir = viewsDir(env);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const drop = (file: string) => rmSync(file, { force: true });
  const bootedAt = probe.now() - probe.uptime() * 1000 - BOOT_SLACK_MS;
  const found: { view: View; file: string }[] = [];
  for (const name of names) {
    const m = /^(\d+)\.json$/.exec(name);
    if (!m) continue;
    const file = join(dir, name);
    const pid = Number(m[1]);
    if (!probe.alive(pid)) {
      drop(file);
      continue;
    }
    let v: Partial<Record<keyof View, unknown>>;
    try {
      v = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (typeof v.sessionId !== "string" || !v.sessionId) continue;
    const view: View = {
      pid,
      sessionId: v.sessionId,
      clientId: typeof v.clientId === "string" ? v.clientId : null,
      paneId: typeof v.paneId === "string" ? v.paneId : null,
      auto: v.auto === true,
      startedAt: startedAtOf(v.startedAt),
      args: typeof v.args === "string" ? v.args : null,
    };
    if (view.startedAt > 0 && view.startedAt < bootedAt) {
      drop(file);
      continue;
    }
    if (clientId !== undefined && view.clientId !== clientId) continue;
    found.push({ view, file });
  }
  // A pid the system gave to another process since: its command line no longer names the session.
  const args = found.length > 0 ? probe.args(found.map((f) => f.view.pid)) : null;
  const out: View[] = [];
  for (const { view, file } of found) {
    if (args) {
      const a = args.get(view.pid);
      if (a === undefined || !argsMatch(view, a)) {
        drop(file);
        continue;
      }
    }
    out.push(view);
  }
  return out.sort((a, b) => a.pid - b.pid);
}
