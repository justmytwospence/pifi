import { execFile } from "node:child_process";
import { readdir, readFile, readlink, realpath, stat } from "node:fs/promises";
import { basename, join, sep } from "node:path";

const IDLE_SHELLS = new Set(["zsh", "bash", "sh", "fish", "dash", "ksh", "tcsh", "nu"]);

/**
 * The first process of a host's own process tree; anything else is a container's. A container
 * without `pid: host` has a pid namespace of its own (pid 1 is its own init, or `docker-init` with
 * `init: true`) and cannot see the host's processes, so it may not vouch that nobody works in a
 * worktree. With `pid: host`, pid 1 is the host's `systemd` and the check passes.
 */
const HOST_INITS = new Set(["systemd", "init", "launchd"]);

/** Where processes are read from; tests stub a Linux `/proc`. */
export interface ProcSource {
  platform?: NodeJS.Platform;
  /** Linux: the proc filesystem (default `/proc`). */
  procRoot?: string;
  /** Linux: this process's user id (default `process.getuid()`). */
  uid?: number;
}

export interface CwdUsersOptions {
  /**
   * Process trees to leave out: each pid, its descendants and its direct parent (PiFi's own Pi
   * sessions: the Pi, the tools it runs, and the terminal holder that runs it).
   */
  ignoreTrees?: number[];
}

interface ProcTable {
  /** pid -> working directory and name, for every process whose directory could be read. */
  procs: Map<number, { cwd: string; name: string }>;
  /** pid -> parent pid, for every process whose parent could be read. */
  parents: Map<number, number>;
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

/** The parent pid in a `/proc/<pid>/stat` line (`pid (comm) state ppid ...`). */
function parentOfStat(line: string): number | undefined {
  const fields = line
    .slice(line.lastIndexOf(")") + 1)
    .trim()
    .split(/\s+/);
  const ppid = Number(fields[1]);
  return Number.isInteger(ppid) && ppid >= 0 ? ppid : undefined;
}

/**
 * Linux: every process from `/proc`; null when this host cannot see every process (a `/proc`
 * whose pid 1 is not the host's init, or one of this user's own processes whose directory it may
 * not read). Other users' processes it may not read are left out: a host agent that is not root
 * cannot read them, and they are not the user's programs.
 */
async function linuxProcesses(
  procRoot: string,
  uid: number | undefined,
): Promise<ProcTable | null> {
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
  const procs = new Map<number, { cwd: string; name: string }>();
  const parents = new Map<number, number>();
  let blind = false;
  await Promise.all(
    entries
      .filter((e) => /^\d+$/.test(e))
      .map(async (e) => {
        const pid = Number(e);
        try {
          const ppid = parentOfStat(await readFile(join(procRoot, e, "stat"), "utf8"));
          if (ppid !== undefined) parents.set(pid, ppid);
        } catch {
          // Gone, or no stat: its parent is unknown, so it is never part of an ignored tree.
        }
        let cwd: string;
        try {
          cwd = await readlink(join(procRoot, e, "cwd"));
        } catch (err) {
          // Gone (or a zombie, which has no cwd) since the listing.
          if (errCode(err) === "ENOENT" || errCode(err) === "ESRCH") return;
          let owner: number;
          try {
            owner = (await stat(join(procRoot, e))).uid;
          } catch {
            return;
          }
          // One of this user's own processes hides a program that may work in the worktree.
          if (uid === undefined || owner === uid) blind = true;
          return;
        }
        let name = "unknown";
        try {
          name = (await readFile(join(procRoot, e, "comm"), "utf8")).trim() || name;
        } catch {
          // Gone since: it still counts, by pid.
        }
        procs.set(pid, { cwd, name });
      }),
  );
  return blind ? null : { procs, parents };
}

/** macOS: every process from lsof and ps; null when they cannot be run. */
async function lsofProcesses(): Promise<ProcTable | null> {
  const out = await run("lsof", ["-a", "-d", "cwd", "-Fpn"]);
  if (out === null) return null;
  const ps = await run("ps", ["-axo", "pid=,ppid=,comm="]);
  if (ps === null) return null;
  const names = new Map<number, string>();
  const parents = new Map<number, number>();
  for (const line of ps.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    names.set(Number(m[1]), m[3]!);
    parents.set(Number(m[1]), Number(m[2]));
  }
  const procs = new Map<number, { cwd: string; name: string }>();
  let pid: number | null = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== null && Number.isInteger(pid))
      procs.set(pid, { cwd: line.slice(1), name: names.get(pid) ?? "unknown" });
  }
  return { procs, parents };
}

/** Every pid in `roots`, their descendants, and each root's direct parent. */
function ignoredPids(roots: number[], parents: Map<number, number>): Set<number> {
  const valid = roots.filter((p) => Number.isInteger(p) && p > 0);
  if (valid.length === 0) return new Set();
  const children = new Map<number, number[]>();
  for (const [pid, ppid] of parents) {
    const list = children.get(ppid);
    if (list) list.push(pid);
    else children.set(ppid, [pid]);
  }
  const tree = new Set<number>();
  const stack = [...valid];
  while (stack.length > 0) {
    const pid = stack.pop()!;
    if (tree.has(pid)) continue;
    tree.add(pid);
    for (const child of children.get(pid) ?? []) stack.push(child);
  }
  const ignored = new Set(tree);
  for (const root of valid) {
    const parent = parents.get(root);
    // The holder that runs a terminal Pi; never pid 1, whatever was re-parented to it.
    if (parent !== undefined && parent > 1) ignored.add(parent);
  }
  return ignored;
}

/**
 * Processes, other than this one, idle shells and the trees in `opts.ignoreTrees`, whose working
 * directory is `path` or below it; null when this host cannot see every process.
 */
export async function cwdUsers(
  path: string,
  source: ProcSource = {},
  opts: CwdUsersOptions = {},
): Promise<{ pid: number; name: string }[] | null> {
  const platform = source.platform ?? process.platform;
  const table =
    platform === "linux"
      ? await linuxProcesses(source.procRoot ?? "/proc", source.uid ?? process.getuid?.())
      : await lsofProcesses();
  if (table === null) return null;
  const ignored = ignoredPids(opts.ignoreTrees ?? [], table.parents);
  let real = path;
  try {
    real = await realpath(path);
  } catch {
    // Use the path as given.
  }
  const users: { pid: number; name: string }[] = [];
  for (const [pid, { cwd, name }] of table.procs) {
    if (pid === process.pid || ignored.has(pid)) continue;
    if (cwd !== real && !cwd.startsWith(real.endsWith(sep) ? real : real + sep)) continue;
    if (IDLE_SHELLS.has(basename(name).replace(/^-/, ""))) continue;
    users.push({ pid, name });
  }
  return users.sort((a, b) => a.pid - b.pid);
}

/** Who keeps `path` in use: null when nobody does, else a short description. */
export async function inUseBy(
  path: string,
  source: ProcSource = {},
  opts: CwdUsersOptions = {},
): Promise<string | null> {
  const users = await cwdUsers(path, source, opts);
  if (users === null) return "a program PiFi could not identify";
  const first = users[0];
  return first ? `${first.name} (pid ${first.pid})` : null;
}
