import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { appendFile, copyFile, lstat, mkdir, readFile, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import {
  branchSlug,
  type CheckoutInfo,
  DEFAULT_WORKTREE_DIR,
  type DiffFile,
  type DiffResult,
  type DiffRev,
  type DiscoveredWorktree,
  type GitCommit,
  type GitState,
  type GraphCommit,
  type GraphRef,
  type GraphResult,
  type GraphScope,
  type LogResult,
  type PathsResult,
  PiFiError,
  type WorkspaceRebaseResult,
  WorktreeDir,
} from "@pifi/protocol";
import { spawnShell, tailBytes } from "./checks.js";
import { mapLimit } from "./concurrency.js";

const MAX_BUFFER = 64 * 1024 * 1024;
/** Git's well-known empty tree, the diff base for a repository without commits. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const MAX_UNTRACKED_CONTENT_BYTES = 1024 * 1024;
const UNTRACKED_READ_CONCURRENCY = 8;
const SETUP_LOG_BYTES = 64 * 1024;
const SETUP_TIMEOUT_MS = 30 * 60 * 1000;

export interface GitResult {
  stdout: string;
  stderr: string;
  code: number;
}

/**
 * Run git (never through a shell). Throws `internal` with git's stderr on failure unless
 * `allowFail`. With `timeoutMs`, git runs in its own process group and the whole group is killed
 * when time is up: a transport helper or ssh it started must not outlive it.
 */
export function runGit(
  cwd: string,
  args: string[],
  opts: { allowFail?: boolean; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<GitResult> {
  const env = { ...process.env, ...opts.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  const settle = (result: GitResult): GitResult => {
    if (result.code !== 0 && !opts.allowFail) {
      throw new PiFiError(
        "internal",
        result.stderr.trim() || `git ${args[0] ?? ""} failed (${result.code})`,
      );
    }
    return result;
  };
  if (opts.timeoutMs) return runGitBounded(cwd, args, env, opts.timeoutMs).then(settle);
  return new Promise<GitResult>((resolvePromise) => {
    execFile(
      "git",
      args,
      { cwd, env, maxBuffer: MAX_BUFFER, encoding: "utf8" },
      (err, stdout, stderr) => {
        if (!err) {
          resolvePromise({ stdout, stderr, code: 0 });
          return;
        }
        const raw = (err as { code?: unknown }).code;
        resolvePromise({
          stdout: stdout ?? "",
          stderr: stderr || err.message,
          code: typeof raw === "number" ? raw : -1,
        });
      },
    );
  }).then(settle);
}

/** How long a timed-out git has to clean up (lock files, its ssh) after SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 2_000;

/**
 * git in its own process group, the whole group stopped after `timeoutMs`: SIGTERM first, so git
 * removes its lock files, then SIGKILL for whatever is left after a grace period.
 */
function runGitBounded(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<GitResult> {
  return new Promise((resolvePromise) => {
    const child = spawn("git", args, {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let bytes = 0;
    let failure: string | null = null;
    let closed = false;
    let expired = false;
    let exited: number | null | undefined;
    let grace: NodeJS.Timeout | undefined;
    const signal = (sig: NodeJS.Signals) => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, sig);
      } catch {
        // The process group is already gone.
      }
    };
    const kill = () => {
      if (closed || grace) return;
      signal("SIGTERM");
      // The group can outlive git itself (an ssh that ignores SIGTERM): kill it even after close.
      grace = setTimeout(() => signal("SIGKILL"), KILL_GRACE_MS);
      grace.unref();
    };
    const finish = (code: number | null | undefined) => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      // A descendant that left the process group (setsid, a daemonized ssh) can hold the pipes
      // open long after git exited: stop reading them rather than wait for it.
      child.stdout.destroy();
      child.stderr.destroy();
      const stderr = Buffer.concat(err).toString("utf8");
      resolvePromise({
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: failure ?? stderr,
        code: failure === null && typeof code === "number" ? code : -1,
      });
    };
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_BUFFER) {
        failure ??= `git ${args[0] ?? ""} output exceeded ${MAX_BUFFER} bytes`;
        kill();
      } else {
        into.push(chunk);
      }
    };
    child.stdout.on("data", collect(out));
    child.stderr.on("data", collect(err));
    const timer = setTimeout(() => {
      expired = true;
      // git is done and only its pipes are still held: its result stands.
      if (exited !== undefined) return finish(exited);
      failure ??= `git ${args[0] ?? ""} timed out after ${timeoutMs} ms`;
      kill();
    }, timeoutMs);
    child.on("error", (e) => {
      failure ??= e.message;
    });
    child.on("exit", (code) => {
      exited = code;
      // Past the deadline, git's own exit ends the wait even when its pipes stay open.
      if (expired) finish(code);
    });
    child.on("close", (code) => finish(code));
  });
}

/** Isolated Git for checkout inspection and provisioning. It never captures Git diagnostics. */
export function runCheckoutGit(
  cwd: string,
  args: string[],
  opts: { config?: [string, string][]; httpsOnly?: boolean; timeoutMs?: number } = {},
): Promise<{ stdout: string; code: number | null; timedOut: boolean }> {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_ALLOW_PROTOCOL: opts.httpsOnly ? "https" : "",
    // A configured checkout root can itself be inside a repo. Do not let clone see its config.
    ...(opts.httpsOnly ? { GIT_CEILING_DIRECTORIES: dirname(cwd) } : {}),
  };
  if (opts.config) {
    env.GIT_CONFIG_COUNT = String(opts.config.length);
    for (const [i, [key, value]] of opts.config.entries()) {
      env[`GIT_CONFIG_KEY_${i}`] = key;
      env[`GIT_CONFIG_VALUE_${i}`] = value;
    }
  }
  return new Promise((resolvePromise) => {
    const child = spawn("git", ["--no-pager", ...args], {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let timedOut = false;
    let overflow = false;
    let failed = false;
    // git may start a transport helper. Don't let it outlive a timed-out clone.
    const kill = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The process group may already be gone.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs ?? 3_000);
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 1024 * 1024) {
        overflow = true;
        kill();
      } else {
        chunks.push(chunk);
      }
    });
    child.on("error", () => {
      failed = true;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const ok = !timedOut && !overflow && !failed;
      resolvePromise({
        stdout: ok ? Buffer.concat(chunks).toString() : "",
        code: ok ? code : null,
        timedOut,
      });
    });
  });
}

/** Normalize a remote URL to a comparable identity: `https://host/path` with a lowercase host. */
export function normalizeRemote(url: string): string {
  let u = url.trim();
  const stripTail = () => {
    u = u.replace(/\/+$/, "");
    if (u.endsWith(".git")) u = u.slice(0, -4);
    u = u.replace(/\/+$/, "");
  };
  stripTail();
  const scheme =
    /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^/:]+)(?::(\d+))?(\/.*)?$/i.exec(u);
  if (scheme) {
    const proto = scheme[1]!.toLowerCase();
    const host = scheme[2]!.toLowerCase();
    const port = scheme[3];
    const path = scheme[4] ?? "";
    if (proto === "http" || proto === "https") {
      return `${proto}://${host}${port ? `:${port}` : ""}${path}`;
    }
    if (proto === "file") return u;
    // ssh://, git://, git+ssh://: the same repository over https.
    return `https://${host}${path}`;
  }
  // scp-like syntax: [user@]host:path
  const scp = /^(?:[^@/]+@)?([^/:]+):(?!\/\/)(.+)$/.exec(u);
  if (scp) {
    const path = scp[2]!.replace(/^\/+/, "");
    return `https://${scp[1]!.toLowerCase()}/${path}`;
  }
  return u;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function realpathOr(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

/** `git rev-parse --git-common-dir` in `path`, absolute and realpath'd. */
async function commonDirOf(path: string): Promise<string> {
  const { stdout } = await runGit(path, ["rev-parse", "--git-common-dir"]);
  return realpathOr(resolve(path, stdout.trim()));
}

function notARepo(path: string): PiFiError {
  return new PiFiError("not_a_git_repo", `${path} is not a git repository`);
}

/** How long a network query of origin may take, and how often a checkout's default is refreshed. */
const REMOTE_HEAD_TIMEOUT_MS = 5_000;
const REMOTE_HEAD_INTERVAL_MS = 10 * 60_000;
const remoteHeadCheckedAt = new Map<string, number>();

/**
 * Environment for git commands that reach a remote, so an unreachable SSH host fails fast. An ssh
 * command the user configured (`core.sshCommand`: a deploy key, a specific identity) keeps its
 * options with the timeout added; a wrapper that is not ssh, or GIT_SSH_COMMAND / GIT_SSH in the
 * environment, is left alone.
 */
async function networkEnv(root: string): Promise<NodeJS.ProcessEnv> {
  if (process.env.GIT_SSH_COMMAND || process.env.GIT_SSH) return {};
  const options = "-o BatchMode=yes -o ConnectTimeout=5";
  const configured = await runGit(root, ["config", "--get", "core.sshCommand"], {
    allowFail: true,
  });
  const command = configured.code === 0 ? configured.stdout.trim() : "";
  if (command === "") return { GIT_SSH_COMMAND: `ssh ${options}` };
  const program = command.split(/\s+/)[0]!.replace(/^['"]|['"]$/g, "");
  if (basename(program) !== "ssh") return {};
  // ssh keeps the first value it is given for an option, so the user's own settings win.
  return { GIT_SSH_COMMAND: `${command} ${options}` };
}

/** Whether the checkout has ever fetched from origin (a remote added and never used has not). */
async function fetchedFromOrigin(root: string): Promise<boolean> {
  const tracked = await runGit(
    root,
    ["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes/origin"],
    { allowFail: true },
  );
  return tracked.code === 0 && tracked.stdout.trim() !== "";
}

/**
 * Point `origin/HEAD` at origin's current default branch, best effort and bounded: `git fetch`
 * creates a missing `origin/HEAD` but never moves an existing one, so a default branch switched
 * upstream after the clone would otherwise never be seen. Only a branch already fetched is
 * adopted. At most once per `REMOTE_HEAD_INTERVAL_MS` per repository.
 */
async function refreshRemoteHead(root: string, commonDir: string): Promise<void> {
  const now = Date.now();
  const last = remoteHeadCheckedAt.get(commonDir);
  if (last !== undefined && now - last < REMOTE_HEAD_INTERVAL_MS) return;
  remoteHeadCheckedAt.set(commonDir, now);
  if (!(await fetchedFromOrigin(root))) return;
  const res = await runGit(root, ["ls-remote", "--symref", "origin", "HEAD"], {
    allowFail: true,
    timeoutMs: REMOTE_HEAD_TIMEOUT_MS,
    env: await networkEnv(root),
  });
  if (res.code !== 0) return;
  const named = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(res.stdout)?.[1];
  if (!named) return;
  const target = `refs/remotes/origin/${named}`;
  if (!(await refResolves(root, target))) return;
  const current = await runGit(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], {
    allowFail: true,
  });
  if (current.code === 0 && current.stdout.trim() === target) return;
  await runGit(root, ["symbolic-ref", "refs/remotes/origin/HEAD", target], { allowFail: true });
}

/**
 * Describe the checkout containing `path`: root, common git dir, repository identity, default
 * branch. `refreshDefault` first asks origin for its current default branch (a network query).
 */
export async function inspectCheckout(
  path: string,
  opts: { refreshDefault?: boolean } = {},
): Promise<CheckoutInfo> {
  try {
    if (!(await stat(path)).isDirectory()) throw notARepo(path);
  } catch {
    throw notARepo(path);
  }
  const top = await runGit(path, ["rev-parse", "--show-toplevel"], { allowFail: true });
  if (top.code !== 0 || top.stdout.trim() === "") throw notARepo(path);
  const root = await realpathOr(top.stdout.trim());
  let commonDir: string;
  try {
    commonDir = await commonDirOf(path);
  } catch {
    throw notARepo(path);
  }

  let repoIdentity: string;
  const remote = await runGit(root, ["remote", "get-url", "origin"], { allowFail: true });
  if (remote.code === 0 && remote.stdout.trim() !== "") {
    repoIdentity = normalizeRemote(remote.stdout.trim());
  } else {
    const roots = await runGit(root, ["rev-list", "--max-parents=0", "HEAD"], { allowFail: true });
    const first = roots.code === 0 ? roots.stdout.split("\n")[0]!.trim() : "";
    repoIdentity = first ? `local:${first}` : `local:${root}`;
  }

  if (opts.refreshDefault) await refreshRemoteHead(root, commonDir);
  let defaultBranch = "main";
  const head = await runGit(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], {
    allowFail: true,
  });
  const ref = head.code === 0 ? head.stdout.trim() : "";
  if (ref) defaultBranch = ref.startsWith("origin/") ? ref.slice("origin/".length) : ref;

  return { root, commonDir, repoIdentity, defaultBranch };
}

export interface PorcelainWorktree {
  path: string;
  head: string | null;
  branch: string | null;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
}

/** Parse `git worktree list --porcelain -z`. */
export function parseWorktreePorcelain(out: string): PorcelainWorktree[] {
  const result: PorcelainWorktree[] = [];
  let cur: PorcelainWorktree | null = null;
  for (const field of out.split("\0")) {
    if (field === "") {
      if (cur) result.push(cur);
      cur = null;
      continue;
    }
    const space = field.indexOf(" ");
    const key = space === -1 ? field : field.slice(0, space);
    const value = space === -1 ? "" : field.slice(space + 1);
    if (key === "worktree") {
      if (cur) result.push(cur);
      cur = {
        path: value,
        head: null,
        branch: null,
        bare: false,
        detached: false,
        locked: false,
        prunable: false,
      };
      continue;
    }
    if (!cur) continue;
    switch (key) {
      case "HEAD":
        cur.head = value || null;
        break;
      case "branch":
        cur.branch = value.startsWith("refs/heads/") ? value.slice("refs/heads/".length) : value;
        break;
      case "bare":
        cur.bare = true;
        break;
      case "detached":
        cur.detached = true;
        break;
      case "locked":
        cur.locked = true;
        break;
      case "prunable":
        cur.prunable = true;
        break;
    }
  }
  if (cur) result.push(cur);
  return result;
}

function isUnder(parent: string, child: string): boolean {
  return child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

async function listWorktrees(root: string): Promise<(PorcelainWorktree & { real: string })[]> {
  const { stdout } = await runGit(root, ["worktree", "list", "--porcelain", "-z"]);
  return Promise.all(
    parseWorktreePorcelain(stdout).map(async (w) => ({ ...w, real: await realpathOr(w.path) })),
  );
}

/**
 * Check that `target.path` is a worktree of its checkout, on the branch the caller expects, and
 * return its real root and HEAD. Anything that writes into a worktree or runs a command in it
 * asks this first: the coordinator's record may be older than what is on disk.
 */
export async function verifyWorktree(target: {
  path: string;
  checkoutPath: string;
  branch: string | null;
}): Promise<{ root: string; commonDir: string; head: string | null }> {
  if (!isAbsolute(target.path) || !isAbsolute(target.checkoutPath))
    throw new PiFiError("invalid_request", "Workspace paths must be absolute");
  let root: string;
  try {
    root = await realpath(target.path);
  } catch {
    throw new PiFiError("not_found", "This worktree no longer exists on the host");
  }
  const found = (await listWorktrees(target.checkoutPath)).find((w) => w.real === root);
  if (!found || found.bare || found.prunable)
    throw new PiFiError("conflict", "This folder is not a worktree of its checkout anymore");
  if (found.branch !== target.branch)
    throw new PiFiError(
      "conflict",
      `The worktree is on ${found.branch ?? "no branch"} now, not ${target.branch ?? "a detached commit"}`,
    );
  return { root, commonDir: await commonDirOf(root), head: found.head };
}

/** All worktrees of the checkout at `checkoutPath`, with provenance and (optionally) git status. */
export async function discoverWorktrees(
  checkoutPath: string,
  opts: { withStatus?: boolean; base?: string | null; worktreeDir?: string } = {},
): Promise<DiscoveredWorktree[]> {
  const worktreeDir = checkWorktreeDir(opts.worktreeDir ?? DEFAULT_WORKTREE_DIR);
  const info = await inspectCheckout(checkoutPath);
  const withStatus = opts.withStatus ?? true;
  const base = opts.base ?? info.defaultBranch;
  const managedDir = join(info.root, worktreeDir);
  const worktrees = await listWorktrees(info.root);
  return Promise.all(
    worktrees.map(async (w): Promise<DiscoveredWorktree> => {
      const provenance: DiscoveredWorktree["provenance"] =
        w.real === info.root ? "main" : isUnder(managedDir, w.real) ? "managed" : "discovered";
      let git: GitState | null = null;
      if (withStatus && !w.bare && !w.prunable) {
        git = await worktreeStatus(w.real, base).catch(() => null);
      }
      return {
        path: w.real,
        head: w.head,
        branch: w.branch,
        bare: w.bare,
        detached: w.detached,
        locked: w.locked,
        prunable: w.prunable,
        provenance,
        git,
      };
    }),
  );
}

/** Reject names git would not accept as a branch. */
export async function validateBranch(name: string, root?: string): Promise<void> {
  const invalid = () => new PiFiError("branch_invalid", `Invalid branch name: ${name}`);
  if (name === "" || name.startsWith("-") || name.includes("\0")) throw invalid();
  const res = await runGit(tmpdir(), ["check-ref-format", "--branch", name], { allowFail: true });
  if (res.code !== 0 || res.stdout.trim() !== name) throw invalid();
  if (root === undefined) return;
  // A local branch named `origin/x` makes `origin/x` ambiguous in the whole repository (git
  // picks the local branch), so every later use of the remote branch gets the wrong commit.
  const remotes = await runGit(root, ["remote"], { allowFail: true });
  const names = new Set(["origin", ...remotes.stdout.split("\n").filter(Boolean)]);
  const remote = [...names].find((r) => name.startsWith(`${r}/`));
  if (remote) {
    throw new PiFiError(
      "branch_invalid",
      `Invalid branch name: ${name} names a branch of the remote ${remote}; use ${name.slice(remote.length + 1)}`,
    );
  }
}

/** Re-validate a project's worktree folder: a plain relative path inside the checkout. */
export function checkWorktreeDir(worktreeDir: string): string {
  const parsed = WorktreeDir.safeParse(worktreeDir);
  if (!parsed.success) {
    const reason = parsed.error.issues[0]?.message ?? "invalid";
    throw new PiFiError(
      "invalid_request",
      `Invalid worktree folder ${JSON.stringify(worktreeDir)}: ${reason}`,
    );
  }
  return parsed.data;
}

/** Where PiFi creates the worktree for `branch`. */
export function managedWorktreePath(
  root: string,
  branch: string,
  worktreeDir: string = DEFAULT_WORKTREE_DIR,
): string {
  return join(root, checkWorktreeDir(worktreeDir), branchSlug(branch));
}

/** Make sure `<worktreeDir>/` is ignored through the repository's `info/exclude`. */
async function ensureExcluded(commonDir: string, worktreeDir: string): Promise<void> {
  const infoDir = join(commonDir, "info");
  const excludePath = join(infoDir, "exclude");
  await mkdir(infoDir, { recursive: true });
  let current = "";
  try {
    current = await readFile(excludePath, "utf8");
  } catch {
    current = "";
  }
  const lines = current.split(/\r?\n/).map((l) => l.trim());
  const line = `/${worktreeDir}/`;
  if (lines.includes(line) || (!worktreeDir.includes("/") && lines.includes(`${worktreeDir}/`))) {
    return;
  }
  const prefix = current !== "" && !current.endsWith("\n") ? "\n" : "";
  await appendFile(excludePath, `${prefix}${line}\n`);
}

export const WORKTREE_INCLUDE_LIMIT = 10_000;

/**
 * Copy the files matching `<root>/.worktreeinclude` (gitignore syntax) that git also ignores
 * (`.env`, local config) into a new worktree. Existing files are kept; the managed worktree
 * folder itself is skipped. Returns the number copied.
 */
export async function copyWorktreeIncludes(
  root: string,
  dest: string,
  worktreeDir: string,
  limit: number = WORKTREE_INCLUDE_LIMIT,
): Promise<number> {
  if (!(await exists(join(root, ".worktreeinclude")))) return 0;
  const list = async (extra: string) =>
    (await runGit(root, ["ls-files", "-z", "--others", "--ignored", extra])).stdout
      .split("\0")
      .filter(Boolean);
  const ignored = new Set(await list("--exclude-standard"));
  const matched = await list("--exclude-from=.worktreeinclude");
  const files = matched.filter((f) => ignored.has(f) && !f.startsWith(`${worktreeDir}/`));
  if (files.length > limit) {
    throw new PiFiError(
      "invalid_request",
      `.worktreeinclude matches ${files.length} files; the limit is ${limit}`,
    );
  }
  let copied = 0;
  for (const rel of files) {
    const src = join(root, rel);
    const st = await lstat(src).catch(() => null);
    if (!st?.isFile()) continue;
    const dst = join(dest, rel);
    await mkdir(dirname(dst), { recursive: true });
    try {
      await copyFile(src, dst, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
      copied += 1;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  return copied;
}

/**
 * Create a managed worktree for `branch` (from `base` when the branch does not exist yet).
 * `requireNew` refuses (`branch_exists`) a branch that exists already, as a local branch, as a
 * worktree or on origin, instead of checking it out; a remote that cannot be reached cannot
 * contradict it, and a tracking ref left by an earlier fetch counts.
 */
export async function createWorktree(
  checkoutPath: string,
  branch: string,
  base: string,
  worktreeDir: string = DEFAULT_WORKTREE_DIR,
  opts: { requireNew?: boolean } = {},
): Promise<{ path: string; branch: string; baseBranch: string; root: string }> {
  const dir = checkWorktreeDir(worktreeDir);
  const info = await inspectCheckout(checkoutPath);
  await validateBranch(branch, info.root);
  if (base === "" || base.startsWith("-")) {
    throw new PiFiError("invalid_request", `Invalid base: ${base}`);
  }
  const path = managedWorktreePath(info.root, branch, dir);
  // A worktree whose folder was deleted by hand stays registered (prunable) until git prunes
  // it, and keeps its branch and path taken: it does not count, and is pruned before the add.
  // A locked one is kept on purpose (a removable disk) and still counts.
  const listed = await listWorktrees(info.root);
  const stale = listed.some((w) => w.prunable && !w.locked);
  const trees = listed.filter((w) => !w.prunable || w.locked);
  if (opts.requireNew) {
    const there = trees.find((w) => w.branch === branch);
    if (there) {
      throw new PiFiError(
        "branch_exists",
        `Branch ${branch} is already checked out at ${there.real}`,
      );
    }
  }
  if (await exists(path)) throw new PiFiError("path_collision", `${path} already exists`);

  const slug = branchSlug(branch);
  for (const w of trees) {
    if (w.real === path || w.path === path) {
      throw new PiFiError("path_collision", `${path} already exists`);
    }
    if (w.branch === branch) {
      throw new PiFiError("path_collision", `Branch ${branch} is already checked out at ${w.real}`);
    }
    if (w.branch !== null && branchSlug(w.branch) === slug) {
      throw new PiFiError(
        "path_collision",
        `Branch ${w.branch} at ${w.real} already maps to ${path}`,
      );
    }
  }

  const known = await runGit(
    info.root,
    ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
    {
      allowFail: true,
    },
  );
  if (opts.requireNew && known.code === 0) {
    throw new PiFiError("branch_exists", `Branch ${branch} already exists in this checkout`);
  }

  await ensureExcluded(info.commonDir, dir);
  if (stale) await runGit(info.root, ["worktree", "prune"], { allowFail: true });

  // Network fetches below share one budget, kept well inside the host command's timeout.
  const deadline = Date.now() + FETCH_BUDGET_MS;
  const fetched = known.code === 0 ? null : await fetchBranch(info.root, branch, deadline);
  const tracked =
    known.code !== 0 &&
    fetched !== "missing" &&
    (await refResolves(info.root, `refs/remotes/origin/${branch}`));
  // A tracking ref left by an earlier fetch counts against a branch that must be new, even when
  // origin cannot be reached to confirm it.
  if (tracked && opts.requireNew) {
    throw new PiFiError("branch_exists", `Branch ${branch} already exists on the remote`);
  }
  if (known.code === 0) {
    await runGit(info.root, ["worktree", "add", "--", path, branch]);
  } else if (tracked && fetched === "ok") {
    // The branch exists on the remote only (an open pull request, work pushed from elsewhere):
    // check it out and track it. Recreating it from the base would lose that work, and a push
    // from the new branch would be rejected or overwrite it. Only a fetch that answered says
    // so: a tracking ref an unreachable origin cannot confirm may be a branch deleted since
    // (a merged pull request), whose old work the session would start on.
    await runGit(info.root, [
      "worktree",
      "add",
      "--track",
      "-b",
      branch,
      "--",
      path,
      `refs/remotes/origin/${branch}`,
    ]);
  } else {
    // A new branch starts from the freshest base, without an upstream of its own. Only a base
    // origin has (a branch fetched from it before) is refreshed: a local branch, tag or commit
    // has nothing to fetch, and an origin that just failed to answer is not asked again.
    const remoteBase = base.startsWith("origin/") ? base.slice("origin/".length) : base;
    if (
      fetched !== "failed" &&
      (await refResolves(info.root, `refs/remotes/origin/${remoteBase}`))
    ) {
      await fetchBranch(info.root, remoteBase, deadline);
    }
    const start = (await resolveBaseRef(info.root, base, null)) ?? base;
    await runGit(info.root, ["worktree", "add", "--no-track", "-b", branch, "--", path, start]);
  }

  let created: string;
  let commonDir: string | null = null;
  try {
    created = await realpath(path);
    commonDir = await commonDirOf(created);
  } catch {
    created = path;
  }
  if (commonDir !== info.commonDir) {
    await runGit(info.root, ["worktree", "remove", "--force", path], { allowFail: true });
    throw new PiFiError(
      "repo_mismatch",
      `Worktree at ${path} does not belong to the repository at ${info.root}`,
    );
  }
  try {
    await copyWorktreeIncludes(info.root, created, dir);
  } catch (err) {
    await runGit(info.root, ["worktree", "remove", "--force", path], { allowFail: true });
    if (known.code !== 0) await runGit(info.root, ["branch", "-D", branch], { allowFail: true });
    throw new PiFiError(
      err instanceof PiFiError ? err.code : "internal",
      `Could not copy .worktreeinclude files: ${(err as Error).message}`,
    );
  }
  return { path: created, branch, baseBranch: base, root: info.root };
}

/** How long best-effort fetches may take together: worktree creation runs inside a host command timeout. */
const FETCH_BUDGET_MS = 12_000;
/** How long a fetch the user asked for may take (it still runs inside a host command timeout). */
const STRICT_FETCH_TIMEOUT_MS = 20_000;

/**
 * Fetch one branch from origin, best effort and bounded: "ok", "missing" (the remote has no such
 * branch) or "failed" (offline, no remote, timed out).
 */
async function fetchBranch(
  root: string,
  name: string,
  deadline: number,
): Promise<"ok" | "missing" | "failed"> {
  if (name === "" || name.startsWith("-") || name.includes("..")) return "failed";
  const timeoutMs = deadline - Date.now();
  if (timeoutMs < 500) return "failed";
  // A checkout that never fetched from origin (no remote, or one added and never used) has
  // nothing to refresh, and is not worth a network round trip.
  if (!(await fetchedFromOrigin(root))) return "failed";
  const branch = name.startsWith("origin/") ? name.slice("origin/".length) : name;
  const res = await runGit(
    root,
    [
      "fetch",
      "--no-tags",
      "--no-recurse-submodules",
      "origin",
      "--",
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ],
    {
      allowFail: true,
      timeoutMs,
      env: await networkEnv(root),
    },
  );
  if (res.code === 0) return "ok";
  return /couldn't find remote ref/i.test(res.stderr) ? "missing" : "failed";
}

async function refResolves(cwd: string, ref: string): Promise<boolean> {
  if (ref === "" || ref.startsWith("-")) return false;
  const res = await runGit(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    allowFail: true,
  });
  return res.code === 0;
}

/**
 * The ref a branch's base names. A base has a local branch and a remote-tracking one (its
 * configured upstream, else `origin/<base>`), and they can differ:
 * - local behind the remote (a stale local branch): the remote, so a diff is not inflated;
 * - local ahead of it (unpushed base work): the local branch;
 * - diverged (a fork's patch stack on top of an upstream that moved, a base rebased locally): the
 *   one `head` was built on, i.e. whose merge base with `head` is the later commit; without a
 *   `head` (a worktree about to be created), the local branch, which is what the user works on.
 * Falls back to whichever exists, then to `base` as git resolves it, else null.
 */
export async function resolveBaseRef(
  cwd: string,
  base: string,
  head: string | null = "HEAD",
): Promise<string | null> {
  if (base === "" || base.startsWith("-")) return null;
  const local = `refs/heads/${base}`;
  const hasLocal = await refResolves(cwd, local);
  let remote = `refs/remotes/origin/${base}`;
  if (hasLocal) {
    const upstream = await runGit(cwd, ["for-each-ref", "--format=%(upstream)", local], {
      allowFail: true,
    });
    const ref = upstream.stdout.trim();
    if (upstream.code === 0 && ref.startsWith("refs/remotes/")) remote = ref;
  }
  const hasRemote = await refResolves(cwd, remote);
  if (hasRemote && hasLocal) {
    const isAncestor = async (a: string, b: string) =>
      (await runGit(cwd, ["merge-base", "--is-ancestor", a, b], { allowFail: true })).code === 0;
    if (await isAncestor(remote, local)) return local;
    if (await isAncestor(local, remote)) return remote;
    if (head === null || !(await refResolves(cwd, head))) return local;
    const mergeBase = async (ref: string) => {
      const res = await runGit(cwd, ["merge-base", ref, head], { allowFail: true });
      return res.code === 0 ? res.stdout.trim() : "";
    };
    const [onLocal, onRemote] = await Promise.all([mergeBase(local), mergeBase(remote)]);
    if (!onLocal || !onRemote) return onLocal ? local : remote;
    if (onLocal !== onRemote && (await isAncestor(onRemote, onLocal))) return local;
    return remote;
  }
  if (hasRemote) return remote;
  if (hasLocal) return local;
  return (await refResolves(cwd, base)) ? base : null;
}

const LANDED_FETCH_INTERVAL_MS = 300_000;
const landedFetchedAt = new Map<string, number>();

/**
 * Whether the checked-out branch has landed: it has commits of its own (a commit, cherry-pick,
 * revert or am in its reflog, so a fresh branch or one only brought up to date does not count) and
 * HEAD is contained in `origin/<base>`. The base is fetched at most every five minutes per
 * repository when `opts.fetch`. `undefined` when origin's base ref is unknown; `false` on a
 * detached HEAD, and for the base or default branch itself.
 */
export async function branchLanded(
  path: string,
  base: string | null,
  opts: { fetch: boolean },
): Promise<boolean | undefined> {
  const info = await inspectCheckout(path);
  const given = base ?? info.defaultBranch;
  const baseName = given.startsWith("origin/") ? given.slice("origin/".length) : given;
  const remote = `refs/remotes/origin/${baseName}`;
  if (opts.fetch) {
    // Worktrees of one repository share its remote refs: one fetch serves them all.
    const key = `${info.commonDir}\0${baseName}`;
    const last = landedFetchedAt.get(key);
    if (last === undefined || Date.now() - last > LANDED_FETCH_INTERVAL_MS) {
      await fetchBranch(info.root, baseName, Date.now() + 10_000);
      landedFetchedAt.set(key, Date.now());
    }
  }
  if (!(await refResolves(path, remote))) return undefined;
  const sym = await runGit(path, ["symbolic-ref", "--quiet", "--short", "HEAD"], {
    allowFail: true,
  });
  if (sym.code !== 0) return false;
  const branch = sym.stdout.trim();
  if (branch === baseName || branch === info.defaultBranch) return false;
  const reflog = await runGit(path, ["reflog", "show", "--format=%gs", `refs/heads/${branch}`], {
    allowFail: true,
  });
  const hasWork = reflog.stdout
    .split("\n")
    .some((l) => /^(commit|cherry-pick|revert|am)\b/.test(l));
  if (!hasWork) return false;
  const anc = await runGit(path, ["merge-base", "--is-ancestor", "HEAD", remote], {
    allowFail: true,
  });
  return anc.code === 0;
}

/**
 * Dirty state, change count, upstream ahead/behind, whether HEAD has commits not in `base`, and
 * where HEAD left that base (`mergeBase`); with `opts.landed`, whether the branch has landed.
 */
export async function worktreeStatus(
  path: string,
  base: string | null,
  opts: { landed?: boolean } = {},
): Promise<GitState> {
  const { stdout } = await runGit(path, ["status", "--porcelain=v2", "--branch", "-z"], {
    env: { GIT_OPTIONAL_LOCKS: "0" },
  });
  let changedFiles = 0;
  let ahead = 0;
  let behind = 0;
  const fields = stdout.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]!;
    if (f === "") continue;
    if (f.startsWith("# ")) {
      const ab = /^# branch\.ab \+(\d+) -(\d+)/.exec(f);
      if (ab) {
        ahead = Number(ab[1]);
        behind = Number(ab[2]);
      }
      continue;
    }
    changedFiles++;
    if (f.startsWith("2 ")) i++; // rename/copy entries carry the original path as an extra field
  }

  const baseRef = base ?? (await inspectCheckout(path)).defaultBranch;
  let unmerged = false;
  let mergeBase = "";
  const resolvedBase = await resolveBaseRef(path, baseRef);
  if (resolvedBase !== null) {
    const cherry = await runGit(path, ["cherry", resolvedBase, "HEAD"], { allowFail: true });
    unmerged = cherry.code === 0 && cherry.stdout.split("\n").some((l) => l.startsWith("+"));
    const fork = await runGit(path, ["merge-base", "HEAD", resolvedBase], { allowFail: true });
    if (fork.code === 0) mergeBase = fork.stdout.trim();
  }
  const rev = await runGit(path, ["rev-parse", "--verify", "--quiet", "HEAD"], {
    allowFail: true,
  });
  const head = rev.stdout.trim();
  const landed = opts.landed ? await branchLanded(path, base, { fetch: true }) : undefined;
  return {
    dirty: changedFiles > 0,
    changedFiles,
    ahead,
    behind,
    unmerged,
    ...(rev.code === 0 && /^[0-9a-f]{40}$/.test(head) ? { head } : {}),
    ...(/^[0-9a-f]{40}$/.test(mergeBase) ? { mergeBase } : {}),
    ...(landed !== undefined ? { landed } : {}),
  };
}

function parseNumstat(
  out: string,
): Map<string, { oldPath: string | null; added: number | null; deleted: number | null }> {
  const result = new Map<
    string,
    { oldPath: string | null; added: number | null; deleted: number | null }
  >();
  const fields = out.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]!;
    if (f === "") continue;
    const t1 = f.indexOf("\t");
    const t2 = t1 === -1 ? -1 : f.indexOf("\t", t1 + 1);
    if (t2 === -1) continue;
    const a = f.slice(0, t1);
    const d = f.slice(t1 + 1, t2);
    let path = f.slice(t2 + 1);
    let oldPath: string | null = null;
    if (path === "") {
      oldPath = fields[++i] ?? "";
      path = fields[++i] ?? "";
    }
    result.set(path, {
      oldPath,
      added: a === "-" ? null : Number(a),
      deleted: d === "-" ? null : Number(d),
    });
  }
  return result;
}

function parseNameStatus(
  out: string,
): Map<string, { status: DiffFile["status"]; oldPath: string | null }> {
  const result = new Map<string, { status: DiffFile["status"]; oldPath: string | null }>();
  const fields = out.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const code = fields[i]!;
    if (code === "") continue;
    const letter = code[0];
    if (letter === "R" || letter === "C") {
      const oldPath = fields[++i] ?? "";
      const path = fields[++i] ?? "";
      result.set(path, {
        status: letter === "R" ? "renamed" : "added",
        oldPath: letter === "R" ? oldPath : null,
      });
      continue;
    }
    const path = fields[++i] ?? "";
    const status: DiffFile["status"] =
      letter === "A" ? "added" : letter === "D" ? "deleted" : "modified";
    result.set(path, { status, oldPath: null });
  }
  return result;
}

function countLines(text: string): number {
  if (text === "") return 0;
  let n = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return text.endsWith("\n") ? n : n + 1;
}

interface UntrackedFile {
  path: string;
  lines: number;
  patch: string;
}

/** Line count and a synthesized "new file" patch for an untracked file. */
async function describeUntracked(top: string, rel: string): Promise<UntrackedFile> {
  const header = (mode: string) => `diff --git a/${rel} b/${rel}\nnew file mode ${mode}\n`;
  let st: Awaited<ReturnType<typeof lstat>>;
  try {
    st = await lstat(join(top, rel));
  } catch {
    return { path: rel, lines: 0, patch: header("100644") };
  }
  if (st.isSymbolicLink()) return { path: rel, lines: 0, patch: header("120000") };
  const mode = (Number(st.mode) & 0o111) !== 0 ? "100755" : "100644";
  if (!st.isFile() || Number(st.size) > MAX_UNTRACKED_CONTENT_BYTES) {
    return { path: rel, lines: 0, patch: header(mode) };
  }
  let buf: Buffer;
  try {
    buf = await readFile(join(top, rel));
  } catch {
    return { path: rel, lines: 0, patch: header(mode) };
  }
  if (buf.subarray(0, 8000).includes(0)) {
    return {
      path: rel,
      lines: 0,
      patch: `${header(mode)}Binary files /dev/null and b/${rel} differ\n`,
    };
  }
  const text = buf.toString("utf8");
  const lines = countLines(text);
  if (lines === 0) return { path: rel, lines: 0, patch: header(mode) };
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  let patch = `${header(mode)}--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1${lines === 1 ? "" : `,${lines}`} @@\n`;
  patch += `${body
    .split("\n")
    .map((l) => `+${l}`)
    .join("\n")}\n`;
  if (!text.endsWith("\n")) patch += "\\ No newline at end of file\n";
  return { path: rel, lines, patch };
}

/** The worktree root, its base branch and the commit the branch left it at (`HEAD` or the empty tree when unknown). */
async function branchPoint(
  path: string,
  base: string | null,
): Promise<{ top: string; baseRef: string; mergeBase: string }> {
  const top = await realpathOr(
    (await runGit(path, ["rev-parse", "--show-toplevel"])).stdout.trim(),
  );
  const baseRef = base ?? (await inspectCheckout(top)).defaultBranch;
  let mergeBase: string;
  const ref = await resolveBaseRef(top, baseRef);
  const mb =
    ref !== null ? await runGit(top, ["merge-base", ref, "HEAD"], { allowFail: true }) : null;
  if (mb && mb.code === 0 && mb.stdout.trim() !== "") mergeBase = mb.stdout.trim();
  else mergeBase = (await refResolves(top, "HEAD")) ? "HEAD" : EMPTY_TREE;
  return { top, baseRef, mergeBase };
}

/**
 * Changes of the worktree at `path` against its merge base with `base`: committed and uncommitted
 * changes plus untracked files. `file` limits the patch to one path and reads only that file: the
 * list still names every change, but other untracked files report `added: 0`. `rev` narrows it to
 * uncommitted work (against HEAD) or to one commit on a branch or tag (against its first parent).
 */
export async function diffWorkspace(
  path: string,
  base: string | null,
  file: string | null,
  rev: DiffRev | null = null,
): Promise<DiffResult> {
  const { top, baseRef, mergeBase } = await branchPoint(path, base);
  let range: string[] = [mergeBase];
  let label = baseRef;
  let withUntracked = true;
  if (rev === "uncommitted") {
    range = [(await refResolves(top, "HEAD")) ? "HEAD" : EMPTY_TREE];
    label = "HEAD";
  } else if (rev !== null) {
    const exists = await runGit(top, ["cat-file", "-e", `${rev}^{commit}`], { allowFail: true });
    let reachable = false;
    if (exists.code === 0) {
      const ancestor = await runGit(top, ["merge-base", "--is-ancestor", rev, "HEAD"], {
        allowFail: true,
      });
      reachable = ancestor.code === 0;
      if (!reachable) {
        const named = await runGit(
          top,
          [
            "for-each-ref",
            "--count=1",
            "--contains",
            rev,
            "--format=%(refname)",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
          ],
          { allowFail: true },
        );
        reachable = named.code === 0 && named.stdout.trim() !== "";
      }
    }
    if (!reachable) {
      throw new PiFiError("not_found", "That commit is not on any branch or tag");
    }
    range = [(await refResolves(top, `${rev}^`)) ? `${rev}^` : EMPTY_TREE, rev];
    label = `${rev.slice(0, 7)}^`;
    withUntracked = false;
  }

  const [numstatOut, nameStatusOut, untrackedOut] = await Promise.all([
    runGit(top, ["diff", "--no-color", "-M", "--numstat", "-z", ...range, "--"]),
    runGit(top, ["diff", "--no-color", "-M", "--name-status", "-z", ...range, "--"]),
    withUntracked
      ? runGit(top, ["ls-files", "--others", "--exclude-standard", "-z"])
      : Promise.resolve({ stdout: "", stderr: "", code: 0 }),
  ]);
  const numstat = parseNumstat(numstatOut.stdout);
  const nameStatus = parseNameStatus(nameStatusOut.stdout);

  const files: DiffFile[] = [];
  for (const [p, n] of numstat) {
    const ns = nameStatus.get(p);
    const binary = n.added === null || n.deleted === null;
    files.push({
      path: p,
      oldPath: n.oldPath ?? ns?.oldPath ?? null,
      added: binary ? 0 : n.added!,
      deleted: binary ? 0 : n.deleted!,
      status: binary ? "binary" : (ns?.status ?? "modified"),
    });
  }
  const untrackedPaths = untrackedOut.stdout.split("\0").filter((p) => p !== "");
  const wanted = file === null ? untrackedPaths : untrackedPaths.filter((p) => p === file);
  const described = await mapLimit(wanted, UNTRACKED_READ_CONCURRENCY, (p) =>
    describeUntracked(top, p),
  );
  const untracked = new Map(wanted.map((p, i) => [p, described[i]!] as const));
  for (const p of untrackedPaths) {
    files.push({
      path: p,
      oldPath: null,
      added: untracked.get(p)?.lines ?? 0,
      deleted: 0,
      status: "untracked",
    });
  }

  const diffArgs = ["--literal-pathspecs", "diff", "--no-color", "-M", ...range, "--"];
  if (file !== null) diffArgs.push(file);
  let patch = (await runGit(top, diffArgs)).stdout;
  for (const p of wanted) patch += untracked.get(p)!.patch;
  const limitPatch = file === null && Buffer.byteLength(patch, "utf8") > MAX_PATCH_BYTES;
  return { base: label, files, patch: limitPatch ? null : patch };
}

/** Commits of the worktree's branch since its base, newest first; HEAD's latest when it has none of its own. */
export async function logWorkspace(
  path: string,
  base: string | null,
  limit: number,
): Promise<LogResult> {
  const { top, baseRef, mergeBase } = await branchPoint(path, base);
  const uncommitted = (await worktreeStatus(top, baseRef)).changedFiles;
  if (!(await refResolves(top, "HEAD"))) {
    return { base: baseRef, scope: "branch", commits: [], truncated: false, uncommitted };
  }
  const own =
    mergeBase !== "HEAD" && mergeBase !== EMPTY_TREE
      ? Number((await runGit(top, ["rev-list", "--count", `${mergeBase}..HEAD`])).stdout.trim())
      : 0;
  const range = own > 0 ? `${mergeBase}..HEAD` : "HEAD";
  const out = await runGit(top, [
    "log",
    "-z",
    "--no-color",
    "--format=%H%x1f%an%x1f%aI%x1f%s",
    "-n",
    String(limit + 1),
    range,
  ]);
  const rows = out.stdout
    .split("\0")
    .map((r) => r.replace(/^\n+/, ""))
    .filter((r) => r !== "")
    .map((r) => r.split("\x1f"));
  const truncated = rows.length > limit;

  let upstream: string | null = null;
  const up = await runGit(top, ["rev-parse", "--verify", "--quiet", "@{u}"], { allowFail: true });
  if (up.code === 0 && up.stdout.trim() !== "") upstream = up.stdout.trim();
  else {
    const br = await runGit(top, ["symbolic-ref", "--quiet", "--short", "HEAD"], {
      allowFail: true,
    });
    const name = br.code === 0 ? br.stdout.trim() : "";
    if (name && (await refResolves(top, `refs/remotes/origin/${name}`))) {
      upstream = `refs/remotes/origin/${name}`;
    }
  }
  const unpushed = upstream
    ? new Set(
        (await runGit(top, ["rev-list", `${upstream}..HEAD`])).stdout
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean),
      )
    : null;

  const commits: GitCommit[] = rows
    .slice(0, limit)
    .map(([sha = "", author = "", at = "", subject = ""]) => ({
      sha,
      subject: subject.slice(0, 300),
      author: author.slice(0, 200),
      authoredAt: at,
      pushed: unpushed ? !unpushed.has(sha) : false,
    }));
  return { base: baseRef, scope: own > 0 ? "branch" : "recent", commits, truncated, uncommitted };
}

const MAX_PATHS = 50000;

/** Every tracked and untracked (not ignored) file of the worktree, relative to its root. */
export async function pathsWorkspace(path: string): Promise<PathsResult> {
  const top = (await runGit(path, ["rev-parse", "--show-toplevel"])).stdout.trim();
  const out = await runGit(top, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const all = [...new Set(out.stdout.split("\0").filter(Boolean))].sort();
  return { paths: all.slice(0, MAX_PATHS), truncated: all.length > MAX_PATHS };
}

/** The ref HEAD's branch tracks: its configured upstream, else `origin/<branch>` when that exists. */
async function upstreamRef(top: string): Promise<string | null> {
  const up = await runGit(top, ["rev-parse", "--symbolic-full-name", "@{u}"], { allowFail: true });
  const name = up.stdout.trim();
  if (up.code === 0 && name.startsWith("refs/")) return name;
  const br = await runGit(top, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFail: true });
  const branch = br.code === 0 ? br.stdout.trim() : "";
  if (branch && (await refResolves(top, `refs/remotes/origin/${branch}`))) {
    return `refs/remotes/origin/${branch}`;
  }
  return null;
}

/**
 * The commit graph around the worktree's HEAD: this branch, its upstream and its base, or every
 * branch and tag, newest first in topological order, with the refs that point at them.
 */
export async function graphWorkspace(
  path: string,
  base: string | null,
  scope: GraphScope,
  limit: number,
  file: string | null = null,
): Promise<GraphResult> {
  const { top, baseRef, mergeBase } = await branchPoint(path, base);
  const uncommitted = (await worktreeStatus(top, baseRef)).changedFiles;
  const headOut = await runGit(top, ["rev-parse", "--verify", "--quiet", "HEAD"], {
    allowFail: true,
  });
  const headSha = /^[0-9a-f]{40}$/.test(headOut.stdout.trim()) ? headOut.stdout.trim() : null;
  const branchOut = await runGit(top, ["symbolic-ref", "--quiet", "--short", "HEAD"], {
    allowFail: true,
  });
  const branch =
    branchOut.code === 0 && branchOut.stdout.trim() !== "" ? branchOut.stdout.trim() : null;

  const up = headSha ? await upstreamRef(top) : null;
  let upstream: GraphResult["upstream"] = null;
  if (up && headSha) {
    const upSha = (await runGit(top, ["rev-parse", up])).stdout.trim();
    const counts = (
      await runGit(top, ["rev-list", "--left-right", "--count", `HEAD...${up}`])
    ).stdout
      .trim()
      .split(/\s+/)
      .map(Number);
    upstream = {
      name: up.replace(/^refs\/(remotes|heads)\//, ""),
      sha: upSha,
      ahead: counts[0] ?? 0,
      behind: counts[1] ?? 0,
    };
  }
  const result = (commits: GraphCommit[], refs: GraphRef[], truncated: boolean): GraphResult => ({
    base: baseRef,
    mergeBase: mergeBase === "HEAD" || mergeBase === EMPTY_TREE ? null : mergeBase,
    head: { sha: headSha, branch },
    upstream,
    refs,
    commits,
    truncated,
    uncommitted,
  });

  const starts =
    scope === "all"
      ? ["--branches", "--remotes", "--tags", ...(headSha ? ["HEAD"] : [])]
      : [
          ...(headSha ? ["HEAD"] : []),
          ...(upstream && up ? [up] : []),
          ...(await resolveBaseRef(top, baseRef).then((ref) => (ref === null ? [] : [ref]))),
        ];
  if (starts.length === 0) return result([], [], false);

  const out = await runGit(top, [
    ...(file !== null ? ["--literal-pathspecs"] : []),
    "log",
    "-z",
    "--no-color",
    "--topo-order",
    "--format=%H%x1f%P%x1f%an%x1f%aI%x1f%s%x1f%b",
    "-n",
    String(limit + 1),
    ...starts,
    "--",
    ...(file !== null ? [file] : []),
  ]);
  const rows = out.stdout
    .split("\0")
    .map((r) => r.replace(/^\n+/, ""))
    .filter((r) => r !== "")
    .map((r) => r.split("\x1f"));
  const truncated = rows.length > limit;
  const commits: GraphCommit[] = rows
    .slice(0, limit)
    .map(([sha = "", parents = "", author = "", at = "", subject = "", ...rest]) => ({
      sha,
      parents: parents.split(" ").filter(Boolean).slice(0, 64),
      subject: subject.slice(0, 300),
      body: rest.join("\x1f").trim().slice(0, 1000),
      author: author.slice(0, 200),
      authoredAt: at,
    }));
  const listed = new Set(commits.map((c) => c.sha));

  const refOut = await runGit(top, [
    "for-each-ref",
    "--format=%(refname)%1f%(objectname)%1f%(*objectname)",
    "refs/heads",
    "refs/remotes",
    "refs/tags",
  ]);
  const refs: GraphRef[] = [];
  for (const line of refOut.stdout.split("\n")) {
    const [full = "", obj = "", peeled = ""] = line.split("\x1f");
    const sha = peeled !== "" ? peeled : obj;
    if (!full || !listed.has(sha)) continue;
    if (full.startsWith("refs/heads/")) {
      refs.push({ name: full.slice(11).slice(0, 255), kind: "branch", sha });
    } else if (full.startsWith("refs/remotes/")) {
      if (full.endsWith("/HEAD")) continue;
      refs.push({ name: full.slice(13).slice(0, 255), kind: "remote", sha });
    } else if (full.startsWith("refs/tags/")) {
      refs.push({ name: full.slice(10).slice(0, 255), kind: "tag", sha });
    }
    if (refs.length >= 1000) break;
  }
  return result(commits, refs, truncated);
}

/**
 * Remove a worktree of the checkout (never the main checkout, never the branch). Refuses when
 * sessions are active, or when dirty or unmerged unless forced.
 */
export async function removeWorktree(opts: {
  path: string;
  checkoutPath: string;
  base: string | null;
  force: { dirty: boolean; unmerged: boolean };
  hasActiveSession?: (path: string) => boolean;
  /** Who, other than an idle shell, works in the worktree (null: nobody); refuses when set. */
  inUse?: (path: string) => Promise<string | null>;
  /** Also delete the worktree's local branch once the worktree is gone. */
  deleteBranch?: boolean;
  /**
   * The HEAD the caller checked: refuse when the worktree's HEAD moved since, and delete the
   * branch only while it still points there.
   */
  expectHead?: string;
}): Promise<void> {
  let real: string;
  try {
    real = await realpath(opts.path);
  } catch {
    throw new PiFiError("not_found", `Workspace not found: ${opts.path}`);
  }
  const info = await inspectCheckout(opts.checkoutPath);
  const worktrees = await listWorktrees(info.root);
  // The first entry of `git worktree list` is always the main worktree.
  if (real === info.root || real === worktrees[0]?.real) {
    throw new PiFiError("forbidden", "Cannot remove the main checkout");
  }
  const wt = worktrees.find((w) => w.real === real);
  if (!wt) {
    throw new PiFiError("not_found", `${opts.path} is not a worktree of ${info.root}`);
  }
  if (opts.hasActiveSession?.(real)) {
    throw new PiFiError(
      "workspace_active_sessions",
      "Stop the sessions in this workspace before removing it",
    );
  }
  const who = await opts.inUse?.(real);
  if (who) throw new PiFiError("conflict", `Workspace is in use by ${who}`);
  const base = opts.base ?? info.defaultBranch;
  const status = await worktreeStatus(real, base);
  if (status.dirty && !opts.force.dirty) {
    throw new PiFiError("workspace_dirty", "Workspace has uncommitted changes");
  }
  if (status.unmerged && !opts.force.unmerged) {
    throw new PiFiError("workspace_unmerged", `Workspace has commits not merged into ${base}`);
  }
  if (opts.expectHead !== undefined) {
    const now = await runGit(real, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      allowFail: true,
    });
    if (now.code !== 0 || now.stdout.trim() !== opts.expectHead) {
      throw new PiFiError("conflict", "Workspace HEAD moved");
    }
  }
  const args = ["worktree", "remove"];
  if (status.dirty) args.push("--force");
  args.push(real);
  await runGit(info.root, args);
  if (opts.deleteBranch && wt.branch) {
    // With an expected head, a branch that moved meanwhile (from another worktree) is kept.
    await runGit(
      info.root,
      opts.expectHead !== undefined
        ? ["update-ref", "-d", `refs/heads/${wt.branch}`, opts.expectHead]
        : ["branch", "-D", "--", wt.branch],
      { allowFail: true },
    );
  }
}

/** Run the owner-configured setup command in a new workspace; resolves with its outcome and the last 64 KB of output. */
export async function runSetup(
  path: string,
  cmd: string,
  opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<{ state: "succeeded" | "failed"; log: string }> {
  const timeoutMs = opts.timeoutMs ?? SETUP_TIMEOUT_MS;
  let log = "";
  const outcome = await spawnShell(path, cmd, {
    timeoutMs,
    env: opts.env,
    onChunk: (chunk) => {
      log = tailBytes(log + chunk, SETUP_LOG_BYTES);
    },
  });

  let state: "succeeded" | "failed";
  if (outcome.error) {
    state = "failed";
    const nl = log && !log.endsWith("\n") ? "\n" : "";
    log = tailBytes(`${log}${nl}${outcome.error.message}`, SETUP_LOG_BYTES);
  } else if (outcome.code === 0 && !outcome.timedOut) {
    state = "succeeded";
  } else {
    state = "failed";
    const nl = log && !log.endsWith("\n") ? "\n" : "";
    const reason = outcome.timedOut
      ? `timed out after ${timeoutMs} ms\nexit code ${outcome.signal ?? "null"}`
      : `exit code ${outcome.code ?? outcome.signal}`;
    log = tailBytes(`${log}${nl}${reason}`, SETUP_LOG_BYTES);
  }
  return { state, log };
}

/**
 * Make a remote branch available locally: fetch it from origin and create a tracking branch when
 * there is no local one yet.
 */
export async function assertLocalBranchAbsent(checkoutPath: string, branch: string): Promise<void> {
  const info = await inspectCheckout(checkoutPath);
  await validateBranch(branch);
  const local = await runGit(
    info.root,
    ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
    {
      allowFail: true,
    },
  );
  if (local.code === 0) throw new PiFiError("conflict", `Local branch ${branch} already exists`);
  if (local.code !== 1)
    throw new PiFiError("internal", local.stderr.trim() || "git show-ref failed");
}

export async function prepareTrackingBranch(
  checkoutPath: string,
  branch: string,
  strict = false,
): Promise<void> {
  const info = await inspectCheckout(checkoutPath);
  await validateBranch(branch);
  await runGit(
    info.root,
    strict
      ? [
          "fetch",
          "--no-tags",
          "--no-recurse-submodules",
          "origin",
          "--",
          `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
        ]
      : ["fetch", "--no-tags", "--no-recurse-submodules", "origin", "--", branch],
    { timeoutMs: STRICT_FETCH_TIMEOUT_MS, env: await networkEnv(info.root) },
  );
  const known = await runGit(
    info.root,
    ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
    {
      allowFail: true,
    },
  );
  if (known.code !== 0) {
    await runGit(info.root, ["branch", "--track", "--", branch, `origin/${branch}`]);
  } else if (strict) {
    const upstream = await runGit(info.root, [
      "for-each-ref",
      "--format=%(upstream:remotename)%00%(upstream:remoteref)",
      `refs/heads/${branch}`,
    ]);
    const [remote, ref] = upstream.stdout.trim().split("\0");
    const tip = await runGit(info.root, ["rev-parse", "--verify", `refs/remotes/origin/${branch}`]);
    if (
      !(remote === "origin" && ref === `refs/heads/${branch}`) &&
      known.stdout.trim() !== tip.stdout.trim()
    ) {
      throw new PiFiError("conflict", `Local branch ${branch} does not match origin/${branch}`);
    }
  }
}

/**
 * The files a merge of two commits would conflict in (`git merge-tree`, no checkout touched): []
 * when it merges cleanly, null when it cannot be predicted (an unknown commit, an old git).
 */
export async function predictConflicts(
  checkoutPath: string,
  ours: string,
  theirs: string,
): Promise<string[] | null> {
  const res = await runGit(
    checkoutPath,
    ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", ours, theirs],
    { allowFail: true },
  );
  const fields = res.stdout.split("\0");
  if (!/^[0-9a-f]{40,64}$/.test(fields[0] ?? "")) return null;
  if (res.code === 0) return [];
  if (res.code !== 1) return null;
  return [...new Set(fields.slice(1).filter((f) => f !== ""))].slice(0, 200);
}

/**
 * Push a worktree's branch to `origin` with the host's own git credentials, setting it as the
 * upstream. Never forced: a non-fast-forward push fails, unless `lease` names the remote head the
 * push may replace (`--force-with-lease`, never a plain force). With `absent` (a new branch's
 * first publish) the remote must not have the branch, so an existing one is never extended;
 * a remote branch already at HEAD (a retry after a lost result) counts as pushed. The worktree
 * must be on `branch` and clean.
 */
export async function pushBranch(
  path: string,
  branch: string,
  lease?: string,
  absent?: boolean,
): Promise<{ head: string; branch: string }> {
  await validateBranch(branch);
  const current = (await runGit(path, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  if (current !== branch) {
    throw new PiFiError("conflict", `The worktree is on ${current}, not ${branch}`);
  }
  const status = await runGit(path, ["status", "--porcelain"]);
  if (status.stdout.trim()) {
    throw new PiFiError("conflict", "The worktree has uncommitted changes");
  }
  const env = await networkEnv(path);
  const expectAbsent = absent === true && !lease;
  if (expectAbsent) {
    const listed = await runGit(path, ["ls-remote", "origin", "--", `refs/heads/${branch}`], {
      timeoutMs: 120_000,
      allowFail: true,
      env,
    });
    const remoteSha = listed.code === 0 ? (listed.stdout.trim().split(/\s/)[0] ?? "") : "";
    if (remoteSha) {
      const head = (await runGit(path, ["rev-parse", "HEAD"])).stdout.trim();
      if (remoteSha !== head) {
        throw new PiFiError("conflict", `Branch ${branch} already exists on the remote`);
      }
      // Already published (a retry): record the upstream as the push would have.
      await runGit(
        path,
        ["fetch", "origin", "--", `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
        { timeoutMs: 120_000, allowFail: true, env },
      );
      await runGit(path, ["branch", `--set-upstream-to=origin/${branch}`, branch], {
        allowFail: true,
      });
      return { head, branch };
    }
  }
  const pushed = await runGit(
    path,
    [
      "push",
      "--porcelain",
      ...(lease ? [`--force-with-lease=refs/heads/${branch}:${lease}`] : []),
      ...(expectAbsent ? [`--force-with-lease=refs/heads/${branch}:`] : []),
      "--set-upstream",
      "origin",
      `HEAD:refs/heads/${branch}`,
    ],
    { timeoutMs: 120_000, allowFail: true, env },
  );
  if (pushed.code !== 0) {
    if (expectAbsent && /stale info/i.test(pushed.stderr + pushed.stdout)) {
      throw new PiFiError("conflict", `Branch ${branch} already exists on the remote`);
    }
    const line =
      pushed.stderr
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .at(-1) ?? `git push failed (${pushed.code})`;
    throw new PiFiError("conflict", line.slice(0, 300));
  }
  const head = (await runGit(path, ["rev-parse", "HEAD"])).stdout.trim();
  return { head, branch };
}

async function requireOnBranch(path: string, branch: string): Promise<void> {
  const current = (await runGit(path, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  if (current !== branch) {
    throw new PiFiError("conflict", `The worktree is on ${current}, not ${branch}`);
  }
}

async function resolveCommit(path: string, rev: string): Promise<string | null> {
  if (rev.startsWith("-")) return null;
  const res = await runGit(path, ["rev-parse", "--verify", "-q", `${rev}^{commit}`], {
    allowFail: true,
  });
  const sha = res.stdout.trim();
  return res.code === 0 && sha ? sha : null;
}

async function isAncestor(path: string, ancestor: string, descendant: string): Promise<boolean> {
  const res = await runGit(path, ["merge-base", "--is-ancestor", ancestor, descendant], {
    allowFail: true,
  });
  return res.code === 0;
}

/**
 * Bring a clean worktree's branch up to date with `origin/<onto>`: fetch, fast-forward to the
 * remote branch when it only moved ahead, then rebase. `upstream` is the base commit the branch
 * was last built on, for a base that was itself rewritten (`git rebase --onto`). A conflict aborts
 * the rebase and reports the branch's head (the remote branch's, when it fast-forwarded).
 */
export async function rebaseBranch(
  path: string,
  branch: string,
  onto: string,
  upstream?: string,
): Promise<WorkspaceRebaseResult> {
  await validateBranch(branch);
  await validateBranch(onto);
  await requireOnBranch(path, branch);
  const before = (await runGit(path, ["rev-parse", "HEAD"])).stdout.trim();
  const status = await runGit(path, ["status", "--porcelain"]);
  if (status.stdout.trim()) {
    return {
      status: "dirty",
      before,
      head: before,
      base: null,
      remote: null,
      files: [],
      landed: false,
    };
  }
  const fetchEnv = await networkEnv(path);
  // Explicit refspecs: a single-branch or narrowed clone's configured one would not update the
  // remote-tracking refs read below.
  const track = (name: string) => `+refs/heads/${name}:refs/remotes/origin/${name}`;
  await runGit(path, ["fetch", "origin", "--", track(onto)], {
    timeoutMs: 120_000,
    env: fetchEnv,
  });
  // A branch that was never pushed has no remote ref.
  await runGit(path, ["fetch", "origin", "--", track(branch)], {
    timeoutMs: 120_000,
    allowFail: true,
    env: fetchEnv,
  });
  const remote = await resolveCommit(path, `refs/remotes/origin/${onto}`);
  if (!remote) throw new PiFiError("conflict", `Base ${onto} is not on origin`);
  // The base the branch follows is the remote one, unless HEAD already stands on a commit only
  // the local base has (merge-base(HEAD, local) is not on the remote): then the local branch.
  // Unpushed local base commits the work does not contain are never pulled into it.
  let base = remote;
  const localBase = await resolveCommit(path, `refs/heads/${onto}`);
  if (localBase) {
    const fork = await runGit(path, ["merge-base", "HEAD", localBase], { allowFail: true });
    const forkSha = fork.code === 0 ? fork.stdout.trim() : "";
    if (forkSha && !(await isAncestor(path, forkSha, remote))) base = localBase;
  }
  const result = { before, base, remote, files: [] as string[] };

  const remoteBranch = await resolveCommit(path, `refs/remotes/origin/${branch}`);
  if (remoteBranch && remoteBranch !== before) {
    if (await isAncestor(path, "HEAD", remoteBranch)) {
      await runGit(path, ["merge", "--ff-only", remoteBranch]);
    } else if (!(await isAncestor(path, remoteBranch, "HEAD"))) {
      return { ...result, status: "diverged", head: before, landed: false };
    }
  }

  const landed = async (): Promise<boolean> => {
    const cherry = await runGit(path, ["cherry", base, "HEAD"]);
    return !cherry.stdout.split("\n").some((l) => l.startsWith("+"));
  };
  const current = (await runGit(path, ["rev-parse", "HEAD"])).stdout.trim();
  if (await isAncestor(path, base, "HEAD")) {
    return { ...result, status: "current", head: current, landed: await landed() };
  }

  const upstreamSha = upstream ? await resolveCommit(path, upstream) : null;
  const args =
    upstreamSha && (await isAncestor(path, upstreamSha, "HEAD"))
      ? ["rebase", "--onto", base, upstreamSha]
      : ["rebase", base];
  const rebased = await runGit(path, args, {
    allowFail: true,
    timeoutMs: 300_000,
    env: { GIT_EDITOR: "true" },
  });
  if (rebased.code !== 0) {
    const files = (
      await runGit(path, ["diff", "--name-only", "--diff-filter=U"], { allowFail: true })
    ).stdout
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 200);
    await runGit(path, ["rebase", "--abort"], { allowFail: true });
    // HEAD is back where the rebase started, which a fast-forward above may have moved.
    const head = (await runGit(path, ["rev-parse", "HEAD"])).stdout.trim();
    return { ...result, status: "conflict", head, files, landed: false };
  }
  const head = (await runGit(path, ["rev-parse", "HEAD"])).stdout.trim();
  return { ...result, status: "rebased", head, landed: await landed() };
}

/** Whether a rebase of `branch` is in progress in this worktree. */
async function rebasingBranch(path: string, branch: string): Promise<boolean> {
  for (const dir of ["rebase-merge", "rebase-apply"]) {
    const p = await runGit(path, ["rev-parse", "--path-format=absolute", "--git-path", dir], {
      allowFail: true,
    });
    if (p.code !== 0) continue;
    try {
      const name = (await readFile(join(p.stdout.trim(), "head-name"), "utf8")).trim();
      if (name === `refs/heads/${branch}`) return true;
    } catch {
      // no rebase of this kind in progress
    }
  }
  return false;
}

/**
 * Put a worktree's branch back on a commit it was on before (undo a rebase): aborts any rebase in
 * progress (one left by a crash detaches HEAD), then hard-resets. The worktree must then be on
 * `branch` and clean: uncommitted changes are never discarded.
 */
export async function restoreBranch(
  path: string,
  branch: string,
  to: string,
): Promise<{ head: string }> {
  await validateBranch(branch);
  if (await rebasingBranch(path, branch)) {
    await runGit(path, ["rebase", "--abort"], { allowFail: true });
  }
  await requireOnBranch(path, branch);
  const status = await runGit(path, ["status", "--porcelain"]);
  if (status.stdout.trim()) {
    throw new PiFiError("conflict", "Uncommitted changes are in the worktree: not put back");
  }
  if (!(await resolveCommit(path, to))) {
    throw new PiFiError("conflict", `Commit ${to.slice(0, 8)} is not in this repository`);
  }
  await runGit(path, ["reset", "--hard", to]);
  return { head: (await runGit(path, ["rev-parse", "HEAD"])).stdout.trim() };
}
