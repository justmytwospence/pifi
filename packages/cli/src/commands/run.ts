import { type ChildProcess, spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { constants } from "node:os";
import {
  LAUNCH_ENV_NAMES,
  readHolderExit,
  redirectPath,
  type SpawnedHolder,
  spawnHolder,
  specPath,
  writeSpec,
} from "@pifi/pi-runtime";
import { type RawTerminalOptions, runRawTerminal } from "@pifi/terminal";
import type { AttachInfo } from "../clients/driver.js";
import { detectPane, type PaneHere } from "../clients/registry.js";
import { paneViewArgv, resumeArgv } from "../clients/resume.js";
import { registerView } from "../clients/views.js";
import { CliError } from "../config.js";
import type { Ctx } from "../context.js";
import {
  accepts,
  findLocalHolder,
  hostAgentAlive,
  markedSession,
  type Redirect,
  readRedirect,
  runtimeDir,
} from "../local-holder.js";
import type { Env } from "../paths.js";
import { ensureClientDaemon } from "./client.js";
import { DETACHED_MESSAGE, exitOnSignal, terminalViewer, tuiCommand } from "./tui.js";

/** Pi subcommands that manage Pi itself and never start a session. */
const PI_COMMANDS = ["install", "remove", "uninstall", "update", "list", "config", "auth", "mcp"];
/** Pi flags that print and exit, run without the TUI, or keep no session file to adopt. */
const PI_FLAGS = [
  "-p",
  "--print",
  "--mode",
  "--export",
  "--list-models",
  "-h",
  "--help",
  "-v",
  "--version",
  "--no-session",
];
/** How long a new holder has to accept a connection before Pi starts without it. */
const HOLDER_START_MS = 10_000;
/** How often to read the session marker while attached (for the resume command). */
const MARKER_POLL_MS = 1000;
/** How long to look for the holder of a session that PiFi restarted after Pi ended. */
const RESTART_WAIT_MS = 3000;

export interface RunDeps {
  /** Whether stdin and stdout are both terminals (default: the process's). */
  tty?: boolean;
  spawnPi?: (bin: string, args: string[]) => ChildProcess;
  spawnHolder?: typeof spawnHolder;
  run?: (opts: RawTerminalOptions) => ReturnType<typeof runRawTerminal>;
  accepts?: (socketPath: string, timeoutMs: number) => Promise<boolean>;
  /** Pause between connection attempts to a new holder (default 100 ms). */
  pollMs?: number;
  /** Pause between reads of the session marker while attached (default 1 s). */
  detect?: (env: Env) => Promise<PaneHere | null>;
  ensureDaemon?: (kind: string, name: string, env: Env) => void;
  register?: typeof registerView;
  markerPollMs?: number;
  /** Whether the host agent runs here (default `hostAgentAlive`). */
  hostAlive?: (env: Env) => Promise<boolean>;
  /** Whether a pid runs (default `kill(pid, 0)`). */
  alive?: (pid: number) => boolean;
  findLocal?: typeof findLocalHolder;
  /** How `pifi run` continues as `pifi tui <id>` (default `tuiCommand`). */
  tui?: (ctx: Ctx, sessionId: string) => Promise<void>;
  /** How long to look for a restarted holder after Pi ended (default 3 s). */
  restartWaitMs?: number;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it runs, under another user.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Why `pifi run` hands `piArgs` to plain `pi`, or null when it starts a holder: no terminal,
 * `PIFI_RUN=0`, inside a PiFi session (an agent's shell must not start a session of its own), no
 * host agent on this machine, or a Pi command or flag with no session to hold. Only arguments
 * before `--` are Pi's options; what follows is a message.
 */
export function passThroughReason(
  piArgs: string[],
  env: Record<string, string | undefined>,
  tty: boolean,
): string | null {
  if (!tty) return "not a terminal";
  if (env.PIFI_RUN === "0") return "PIFI_RUN=0";
  if (env.PIFI_INSIDE_SESSION === "1") return "inside a PiFi session";
  const end = piArgs.indexOf("--");
  const options = end < 0 ? piArgs : piArgs.slice(0, end);
  if (options[0] !== undefined && PI_COMMANDS.includes(options[0])) return `pi ${options[0]}`;
  const flag = options.find((a) => PI_FLAGS.some((f) => a === f || a.startsWith(`${f}=`)));
  if (flag) return `pi ${flag}`;
  return runtimeDir(env) ? null : "no host agent here";
}

/**
 * Run plain `pi` in this terminal and resolve with its exit code. SIGTERM and SIGHUP are
 * forwarded; Ctrl+C's SIGINT already reaches Pi in the terminal's foreground process group, so
 * this process only ignores it and waits for Pi.
 */
function passThrough(
  bin: string,
  args: string[],
  spawnPi: (bin: string, args: string[]) => ChildProcess,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawnPi(bin, args);
    const forward = (sig: NodeJS.Signals) => {
      try {
        child.kill(sig);
      } catch {
        // already gone
      }
    };
    const ignore = () => {};
    const signals = ["SIGTERM", "SIGHUP"] as const;
    for (const sig of signals) process.on(sig, forward);
    process.on("SIGINT", ignore);
    const done = () => {
      for (const sig of signals) process.off(sig, forward);
      process.off("SIGINT", ignore);
    };
    child.once("error", (err) => {
      done();
      reject(new CliError(`Cannot run ${bin}: ${err.message}`, 127));
    });
    child.once("exit", (code, signal) => {
      done();
      resolve(code ?? (signal ? 128 + (constants.signals[signal] ?? 0) : 1));
    });
  });
}

/**
 * Beside the holder's socket, how this Pi was launched, so the host agent can start the session
 * again the same way when it wakes from sleep or restarts (it copies the file when it adopts the
 * holder). The terminal's resume token and PiFi's own launch variables belong to this process
 * only and are left out. Best effort: without it the session starts again as an ordinary one.
 */
export function writeLaunchSpec(
  socketPath: string,
  launch: { argv: string[]; cwd: string; env: Env; piBin: string },
): void {
  const env: Record<string, string> = {};
  const drop = new Set(["OSC7577_TOKEN", ...LAUNCH_ENV_NAMES]);
  for (const [k, v] of Object.entries(launch.env)) if (v !== undefined && !drop.has(k)) env[k] = v;
  try {
    writeSpec(specPath(socketPath), {
      argv: [...launch.argv],
      cwd: launch.cwd,
      env,
      piBin: launch.piBin,
    });
  } catch {
    // the session still runs; it starts again as an ordinary one
  }
}

/** Resolve when `cond` does within `ms`, polling every `pollMs`. */
async function within(ms: number, pollMs: number, cond: () => Promise<boolean>): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await cond()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** End `pifi run` with `code`: nothing more to print, so a failure is silent. */
function exitWith(code: number): void {
  if (code !== 0) throw new CliError("", code, true);
}

/**
 * `pifi run [pi args...]`: start Pi here, held by PiFi. A terminal holder runs Pi with this
 * shell's environment and arguments, this terminal attaches to it directly, and the local host
 * agent adopts it as a session (`launch: "terminal"`). Ctrl+] detaches and leaves Pi running;
 * quitting Pi ends `pifi run` with Pi's exit code (1 when the holder vanished), unless PiFi
 * restarted the session, which it then keeps showing. When Pi opened a session that is already
 * running or that PiFi manages, the host agent redirects it: this Pi is stopped and the terminal
 * shows that session instead. Where a holder makes no sense (see `passThroughReason`), no host
 * agent runs or a holder cannot start, it runs plain `pi` instead.
 */
export async function runCommand(ctx: Ctx, piArgs: string[], deps: RunDeps = {}): Promise<void> {
  const env = ctx.env;
  const piBin = env.PIFI_PI_BIN?.trim() || "pi";
  const spawnPi =
    deps.spawnPi ??
    ((bin: string, args: string[]) => spawn(bin, args, { stdio: "inherit", env: process.env }));
  const tty = deps.tty ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
  const reason = passThroughReason(piArgs, env, tty);
  const dir = runtimeDir(env);
  if (reason || !dir) {
    if (reason === "no host agent here") ctx.err(`Local Pi only · ${reason}`);
    exitWith(await passThrough(piBin, piArgs, spawnPi));
    return;
  }
  // A runtime directory only says a host agent ran here once: nobody would adopt the holder.
  if (!(await (deps.hostAlive ?? hostAgentAlive)(env))) {
    ctx.err("Local Pi only · PiFi's host agent is not running here");
    exitWith(await passThrough(piBin, piArgs, spawnPi));
    return;
  }
  let holder: SpawnedHolder;
  try {
    holder = (deps.spawnHolder ?? spawnHolder)({
      piBin,
      cwd: process.cwd(),
      args: piArgs,
      env,
      runtimeDir: dir,
      cols: process.stdout.columns,
      rows: process.stdout.rows,
      launch: "terminal",
    });
  } catch (err) {
    ctx.err(`Local Pi only · could not start a holder (${(err as Error).message.split("\n")[0]})`);
    exitWith(await passThrough(piBin, piArgs, spawnPi));
    return;
  }
  const { socketPath } = holder;
  writeLaunchSpec(socketPath, { argv: piArgs, cwd: process.cwd(), env, piBin });
  const alive = deps.alive ?? processAlive;
  // A holder that died (Pi missing, a bad argument) is not waited for.
  const holderGone = () => holder.pid !== undefined && !alive(holder.pid);
  const ready = await within(
    HOLDER_START_MS,
    deps.pollMs ?? 100,
    async () => holderGone() || (deps.accepts ?? accepts)(socketPath, 1000),
  );
  if (!ready || holderGone()) {
    holder.kill();
    rmSync(specPath(socketPath), { force: true });
    ctx.err(`Local Pi only · holder did not start (${holder.logPath})`);
    exitWith(await passThrough(piBin, piArgs, spawnPi));
    return;
  }
  const cwd = process.cwd();
  // Like `pifi tui`, this terminal is a view of its session: in a multiplexer pane it registers
  // with the client, reports to the pane and starts the client's daemon.
  const pane = await (deps.detect ?? detectPane)(env).catch(() => null);
  const module = pane?.module ?? null;
  if (pane?.module) (deps.ensureDaemon ?? ensureClientDaemon)(pane.module.kind, pane.name, env);
  const viewer = terminalViewer(pane);
  let current: string | null = null;
  let unregister = null as (() => void) | null;
  const info = (): AttachInfo => ({
    sessionId: current ?? "",
    title: "session",
    argv: paneViewArgv(module, current ?? "", env, ["--no-resume"]),
    cwd,
    host: viewer.machine,
  });
  const follow = (id: string) => {
    unregister?.();
    unregister = (deps.register ?? registerView)(
      { sessionId: id, clientId: viewer.clientId, paneId: viewer.paneId, auto: false },
      env,
    );
    current = id;
    void module?.onAttach?.(env, info()).catch(() => {});
  };
  const status = (s: { state: string; msg?: string } | null) => {
    if (current) void module?.onStatus?.(env, info(), s).catch(() => {});
  };
  let markerTimer: NodeJS.Timeout | undefined;
  /** Where the host agent sent this Pi instead of adopting it (its session is already held). */
  let redirect: Redirect | null = null;
  const redirected = (): Redirect | null => {
    redirect ??= readRedirect(socketPath);
    return redirect;
  };
  // The host agent marks the session once it adopts the holder, and again after a `/new` in Pi:
  // the resume command follows the marker. When it redirects instead, this Pi is not needed.
  const onResume: RawTerminalOptions["onResume"] = (set) => {
    let last: string | null = null;
    const started = Date.now();
    let waitingShown = false;
    const check = () => {
      if (redirect) return;
      if (redirected()) {
        holder.kill();
        return;
      }
      const id = markedSession(socketPath);
      if (!id && !last && !waitingShown && Date.now() - started >= 5000 && !holderGone()) {
        waitingShown = true;
        ctx.err("Waiting for PiFi on this host");
      }
      if (!id || id === last) return;
      last = id;
      follow(id);
      const argv = resumeArgv(ctx, id, {}, module);
      set(argv ? { argv, cwd } : null);
    };
    check();
    markerTimer = setInterval(check, deps.markerPollMs ?? MARKER_POLL_MS);
    markerTimer.unref();
  };
  const leave = () => module?.onLeave?.(env);
  const off = exitOnSignal(() => {
    clearInterval(markerTimer);
    unregister?.();
  }, leave);
  let result: Awaited<ReturnType<typeof runRawTerminal>>;
  try {
    result = await (deps.run ?? runRawTerminal)({
      local: { socketPath },
      viewer,
      onResume,
      onStatus: status,
    });
  } finally {
    off();
    clearInterval(markerTimer);
    status(null);
    unregister?.();
    await Promise.resolve(leave()).catch(() => {});
  }
  const tui = deps.tui ?? ((c: Ctx, id: string) => tuiCommand(c, id, {}));
  if (redirected()) {
    const r = redirect!;
    holder.kill();
    rmSync(redirectPath(socketPath), { force: true });
    ctx.err(
      `${r.reason === "live" ? "That session is already running" : "PiFi manages that session"}; opening it instead.`,
    );
    await tui(ctx, r.sessionId);
    return;
  }
  if (result.reason === "detached") {
    // The marker names the session now: a `/new` in Pi makes it another one.
    const id = markedSession(socketPath);
    ctx.err(id ? `${DETACHED_MESSAGE} Reattach: pifi tui ${id}` : DETACHED_MESSAGE);
    return;
  }
  const exit = readHolderExit(socketPath);
  if (!exit) {
    // Lost without Pi's exit on record (the holder itself went away): say so.
    ctx.err(`pifi: ${result.message}`);
    exitWith(1);
    return;
  }
  // PiFi may have restarted the session (Restart in the web app): its new holder shows up here.
  // Only when Pi was stopped from outside: after a quit, /new, /resume or /fork nothing restarts it.
  const stopped = !exit.shutdown || exit.shutdown.signal !== null;
  const id = current as string | null;
  if (id && stopped) {
    const find = deps.findLocal ?? findLocalHolder;
    const restarted = await within(deps.restartWaitMs ?? RESTART_WAIT_MS, 250, async () => {
      const path = await find(id, env);
      return path !== null && path !== socketPath;
    });
    if (restarted) {
      await tui(ctx, id);
      return;
    }
  }
  exitWith(exit.code ?? (exit.signal ? 1 : 0));
}
