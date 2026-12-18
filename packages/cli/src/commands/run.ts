import { type ChildProcess, spawn } from "node:child_process";
import { constants } from "node:os";
import { readHolderExit, type SpawnedHolder, spawnHolder } from "@pifi/pi-runtime";
import { type RawTerminalOptions, runRawTerminal } from "@pifi/terminal";
import type { AttachInfo } from "../clients/driver.js";
import { detectPane, type PaneHere } from "../clients/registry.js";
import { registerView } from "../clients/views.js";
import { CliError } from "../config.js";
import type { Ctx } from "../context.js";
import { accepts, markedSession, runtimeDir } from "../local-holder.js";
import type { Env } from "../paths.js";
import { ensureClientDaemon } from "./client.js";
import { DETACHED_MESSAGE, paneViewArgv, terminalViewer, tuiResumeArgv } from "./tui.js";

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
}

/**
 * Why `pifi run` hands `piArgs` to plain `pi`, or null when it starts a holder: no terminal,
 * `PIFI_RUN=0`, no host agent on this machine, or a Pi command or flag with no session to hold.
 */
export function passThroughReason(
  piArgs: string[],
  env: Record<string, string | undefined>,
  tty: boolean,
): string | null {
  if (!tty) return "not a terminal";
  if (env.PIFI_RUN === "0") return "PIFI_RUN=0";
  if (!runtimeDir(env)) return "no host agent here";
  if (piArgs[0] !== undefined && PI_COMMANDS.includes(piArgs[0])) return `pi ${piArgs[0]}`;
  const flag = piArgs.find((a) => PI_FLAGS.some((f) => a === f || a.startsWith(`${f}=`)));
  return flag ? `pi ${flag}` : null;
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
 * quitting Pi ends `pifi run` with Pi's exit code. Where a holder makes no sense (see
 * `passThroughReason`) or cannot start, it runs plain `pi` instead.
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
    ctx.err(`PiFi could not start a holder (${(err as Error).message}); starting Pi without it.`);
    exitWith(await passThrough(piBin, piArgs, spawnPi));
    return;
  }
  const { socketPath } = holder;
  const ready = await within(HOLDER_START_MS, deps.pollMs ?? 100, () =>
    (deps.accepts ?? accepts)(socketPath, 1000),
  );
  if (!ready) {
    holder.kill();
    ctx.err(`PiFi could not start a holder (${holder.logPath}); starting Pi without it.`);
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
  // The host agent marks the session once it adopts the holder, and again after a `/new` in Pi:
  // the resume command follows the marker.
  const onResume: RawTerminalOptions["onResume"] = (set) => {
    let last: string | null = null;
    const check = () => {
      const id = markedSession(socketPath);
      if (!id || id === last) return;
      last = id;
      follow(id);
      const argv = tuiResumeArgv(id, env, process.argv[1], process.execPath);
      set(argv ? { argv, cwd } : null);
    };
    check();
    markerTimer = setInterval(check, deps.markerPollMs ?? MARKER_POLL_MS);
    markerTimer.unref();
  };
  let result: Awaited<ReturnType<typeof runRawTerminal>>;
  try {
    result = await (deps.run ?? runRawTerminal)({
      local: { socketPath },
      viewer,
      onResume,
      onStatus: status,
    });
  } finally {
    clearInterval(markerTimer);
    status(null);
    unregister?.();
    await module?.onLeave?.(env).catch(() => {});
  }
  if (result.reason === "detached") {
    // The marker names the session now: a `/new` in Pi makes it another one.
    const id = markedSession(socketPath);
    ctx.err(id ? `${DETACHED_MESSAGE} Reattach: pifi tui ${id}` : DETACHED_MESSAGE);
    return;
  }
  const exit = readHolderExit(socketPath);
  // Lost without Pi's exit on record (the holder itself went away): say so.
  if (!exit) ctx.err(`pifi: ${result.message}`);
  exitWith(exit?.code ?? 0);
}
