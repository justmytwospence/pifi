import { type ChildProcess, spawn } from "node:child_process";
import type { CheckResult, ChecksResult } from "@pifi/protocol";

export const CHECK_TIMEOUT_MS = 30 * 60 * 1000;
export const OUTPUT_TAIL_BYTES = 8 * 1024;

/** Grace between SIGTERM and SIGKILL when a command times out or is aborted. */
export const KILL_GRACE_MS = 3000;
/** How long to wait for stdio to close after the shell exits (grandchildren may hold it open). */
const CLOSE_GRACE_MS = 1000;
/** How long after the SIGKILL to wait for a process group to be gone (zombies nobody reaps stay). */
const GROUP_GONE_MS = 500;

/** Shell commands running now, so the agent's shutdown can end them (see `stopAllShells`). */
const running = new Set<ChildProcess>();

/** Signal a command's whole process group (the shell and everything it started). */
function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // already gone
    }
  }
}

/** Whether anything is left of a command's process group. */
function groupAlive(child: ChildProcess): boolean {
  if (child.pid === undefined) return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stop every running check and setup command: SIGTERM to each process group, then SIGKILL for
 * whatever has not exited after `graceMs`. Returns how many were running.
 */
export async function stopAllShells(graceMs = KILL_GRACE_MS): Promise<number> {
  const children = [...running];
  for (const child of children) killGroup(child, "SIGTERM");
  const deadline = Date.now() + graceMs;
  const alive = () => children.some((c) => c.exitCode === null && c.signalCode === null);
  while (alive() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  for (const child of children) killGroup(child, "SIGKILL");
  return children.length;
}

/** Keep the last `maxBytes` bytes of `text`, cut at a UTF-8 character boundary. */
export function tailBytes(text: string, maxBytes: number): string {
  if (text.length <= maxBytes / 4) return text;
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString("utf8");
}

export interface ShellOutcome {
  /** Exit code, or null when killed by a signal, timed out or failed to spawn. */
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  /** Spawn error, if the shell could not be started. */
  error: Error | null;
  /** Set when `signal` ended the command, or kept it from starting. */
  aborted?: true;
}

export interface ShellOptions {
  timeoutMs: number;
  /** Merged over the host's own environment, unless `replaceEnv` is set. */
  env?: NodeJS.ProcessEnv;
  onChunk: (chunk: string) => void;
  /** Ends the command as a timeout does; already aborted, nothing is started. */
  signal?: AbortSignal;
  /** Give the command `env` alone, so nothing of the host's own environment reaches it. */
  replaceEnv?: boolean;
  /**
   * When the shell exits, also end what it left in its process group (SIGTERM, then SIGKILL after
   * 3 s) and resolve only once the group is gone.
   */
  cleanupGroup?: boolean;
}

/**
 * Run an owner-configured command line with `/bin/sh -c` in `cwd`, streaming interleaved
 * stdout and stderr to `onChunk`. The command runs in its own process group: on timeout the
 * group gets SIGTERM, then SIGKILL after 3 s, so background children die with it. A command that
 * exits on its own leaves its background processes alone (daemons started on purpose), unless
 * `cleanupGroup` is set.
 */
export function spawnShell(cwd: string, cmd: string, opts: ShellOptions): Promise<ShellOutcome> {
  const { signal: abort, cleanupGroup = false } = opts;
  if (abort?.aborted)
    return Promise.resolve({
      code: null,
      signal: null,
      timedOut: false,
      error: null,
      aborted: true,
    });
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    /** With `cleanupGroup`: stdio closed while the rest of the group was still ending. */
    let closed = false;
    let groupGone = !cleanupGroup;
    let exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    let killTimer: NodeJS.Timeout | undefined;
    let closeTimer: NodeJS.Timeout | undefined;

    const child = spawn("/bin/sh", ["-c", cmd], {
      cwd,
      env: opts.replaceEnv ? { ...opts.env } : { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    running.add(child);

    const finish = (outcome: ShellOutcome) => {
      if (settled) return;
      settled = true;
      running.delete(child);
      clearTimeout(timeout);
      abort?.removeEventListener("abort", onAbort);
      // After a timeout the SIGKILL must still reach stragglers in the group.
      if (cleanupGroup || !(timedOut || aborted)) clearTimeout(killTimer);
      clearTimeout(closeTimer);
      resolve(aborted ? { ...outcome, aborted: true } : outcome);
    };

    const endGroup = () => {
      killGroup(child, "SIGTERM");
      killTimer = setTimeout(() => killGroup(child, "SIGKILL"), KILL_GRACE_MS);
      killTimer.unref();
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      endGroup();
    }, opts.timeoutMs);
    const onAbort = () => {
      // A command that already exited, or is already being ended, keeps its own outcome.
      if (exit || timedOut) return;
      aborted = true;
      clearTimeout(timeout);
      endGroup();
    };
    abort?.addEventListener("abort", onAbort, { once: true });

    const ended = (code: number | null, signal: NodeJS.Signals | null) =>
      finish({ code: timedOut || aborted ? null : code, signal, timedOut, error: null });
    // Stdio normally closes right after exit; a backgrounded grandchild may keep it open.
    const awaitClose = (code: number | null, signal: NodeJS.Signals | null) => {
      closeTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        ended(code, signal);
      }, CLOSE_GRACE_MS);
    };
    const awaitGroup = async () => {
      if (groupAlive(child) && !timedOut && !aborted) endGroup();
      const deadline = Date.now() + KILL_GRACE_MS + GROUP_GONE_MS;
      while (groupAlive(child) && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 20));
      groupGone = true;
    };

    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        if (!settled) opts.onChunk(chunk);
      });
    }

    child.on("error", (error) => {
      finish({ code: null, signal: null, timedOut, error });
    });
    child.on("exit", (code, signal) => {
      exit = { code, signal };
      if (!cleanupGroup) {
        awaitClose(code, signal);
        return;
      }
      clearTimeout(timeout);
      void awaitGroup().then(() => (closed ? ended(code, signal) : awaitClose(code, signal)));
    });
    child.on("close", (code, signal) => {
      closed = true;
      if (groupGone) ended(exit?.code ?? code, exit?.signal ?? signal);
    });
  });
}

/** Run each command in turn (all of them, regardless of failures) and collect exit codes and output tails. */
export async function runChecks(
  path: string,
  commands: string[],
  opts: {
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
    onOutput?: (command: string, chunk: string) => void;
  } = {},
): Promise<ChecksResult> {
  const timeoutMs = opts.timeoutMs ?? CHECK_TIMEOUT_MS;
  const results: CheckResult[] = [];
  for (const command of commands) {
    let tail = "";
    const outcome = await spawnShell(path, command, {
      timeoutMs,
      env: opts.env,
      onChunk: (chunk) => {
        tail = tailBytes(tail + chunk, OUTPUT_TAIL_BYTES);
        opts.onOutput?.(command, chunk);
      },
    });
    if (outcome.error) {
      results.push({ command, exitCode: null, outputTail: outcome.error.message });
      continue;
    }
    if (outcome.timedOut) tail += `\n[timed out after ${timeoutMs} ms]`;
    results.push({ command, exitCode: outcome.code, outputTail: tail });
  }
  return { results };
}
