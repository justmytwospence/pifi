import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, readlink, realpath } from "node:fs/promises";
import { basename, join, sep } from "node:path";

const IDLE_SHELLS = new Set(["zsh", "bash", "sh", "fish", "dash", "ksh", "tcsh", "nu"]);

/** The first process of a host's own process tree; anything else is a container's. */
const HOST_INITS = new Set(["systemd", "init", "launchd"]);

/** Where processes are read from; tests stub a Linux `/proc`. */
export interface ProcSource {
  platform?: NodeJS.Platform;
  /** Linux: the proc filesystem (default `/proc`). */
  procRoot?: string;
  /** Linux: present in a Docker container (default `/.dockerenv`). */
  dockerenv?: string;
}

function run(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: 5000, maxBuffer: 32 * 1024 * 1024, encoding: "utf8" },
      (err, stdout) => resolve(err ? null : stdout),
    );
  });
}

const errCode = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

/**
 * Linux: pid -> { cwd, name } for every process, from `/proc`; null when this host cannot see
 * every process (in a container, a `/proc` whose pid 1 is not the host's init, or another user's
 * process it may not read).
 */
async function linuxProcesses(
  procRoot: string,
  dockerenv: string,
): Promise<Map<number, { cwd: string; name: string }> | null> {
  if (existsSync(dockerenv)) return null;
  try {
    const init = (await readFile(join(procRoot, "1", "comm"), "utf8")).trim();
    if (!HOST_INITS.has(init)) return null;
  } catch {
    return null;
  }
  let entries: string[];
  try {
    entries = await readdir(procRoot);
  } catch {
    return null;
  }
  const result = new Map<number, { cwd: string; name: string }>();
  let blind = false;
  await Promise.all(
    entries
      .filter((e) => /^\d+$/.test(e))
      .map(async (e) => {
        let cwd: string;
        try {
          cwd = await readlink(join(procRoot, e, "cwd"));
        } catch (err) {
          // Gone (or a zombie, which has no cwd) since the listing; anything else hides it.
          if (errCode(err) !== "ENOENT" && errCode(err) !== "ESRCH") blind = true;
          return;
        }
        let name = "unknown";
        try {
          name = (await readFile(join(procRoot, e, "comm"), "utf8")).trim() || name;
        } catch {
          // Gone since: it still counts, by pid.
        }
        result.set(Number(e), { cwd, name });
      }),
  );
  return blind ? null : result;
}

/** macOS: pid -> { cwd, name } from lsof and ps; null when they cannot be run. */
async function lsofProcesses(): Promise<Map<number, { cwd: string; name: string }> | null> {
  const out = await run("lsof", ["-a", "-d", "cwd", "-Fpn"]);
  if (out === null) return null;
  const ps = await run("ps", ["-axo", "pid=,comm="]);
  if (ps === null) return null;
  const names = new Map<number, string>();
  for (const line of ps.split("\n")) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) names.set(Number(m[1]), m[2]!);
  }
  const result = new Map<number, { cwd: string; name: string }>();
  let pid: number | null = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== null && Number.isInteger(pid))
      result.set(pid, { cwd: line.slice(1), name: names.get(pid) ?? "unknown" });
  }
  return result;
}

/**
 * Processes, other than this one and idle shells, whose working directory is `path` or below it;
 * null when this host cannot see every process.
 */
export async function cwdUsers(
  path: string,
  source: ProcSource = {},
): Promise<{ pid: number; name: string }[] | null> {
  const platform = source.platform ?? process.platform;
  const procs =
    platform === "linux"
      ? await linuxProcesses(source.procRoot ?? "/proc", source.dockerenv ?? "/.dockerenv")
      : await lsofProcesses();
  if (procs === null) return null;
  let real = path;
  try {
    real = await realpath(path);
  } catch {
    // Use the path as given.
  }
  const users: { pid: number; name: string }[] = [];
  for (const [pid, { cwd, name }] of procs) {
    if (pid === process.pid) continue;
    if (cwd !== real && !cwd.startsWith(real.endsWith(sep) ? real : real + sep)) continue;
    if (IDLE_SHELLS.has(basename(name).replace(/^-/, ""))) continue;
    users.push({ pid, name });
  }
  return users.sort((a, b) => a.pid - b.pid);
}

/** Who keeps `path` in use: null when nobody does, else a short description. */
export async function inUseBy(path: string, source: ProcSource = {}): Promise<string | null> {
  const users = await cwdUsers(path, source);
  if (users === null) return "a program PiFi could not identify";
  const first = users[0];
  return first ? `${first.name} (pid ${first.pid})` : null;
}
