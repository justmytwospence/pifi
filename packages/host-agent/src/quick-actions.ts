import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import {
  ACTION_TAIL_BYTES,
  PiFiError,
  type WorkspaceAction,
  WorkspaceActionId,
  WorkspaceActionRun,
  type WorkspaceActionStartBody,
  type WorkspaceActionStarted,
  type WorkspaceActionState,
  type WorkspaceActionsResult,
  type WorkspaceActionTarget,
} from "@pifi/protocol";
import { z } from "zod";
import { KILL_GRACE_MS, spawnShell, tailBytes } from "./checks.js";
import { verifyWorktree } from "./git.js";
import type { Logger } from "./logger.js";

/** The owner's own list of commands; only this file defines what can run. */
export const QUICK_ACTIONS_FILE = "quick-actions.json";
/** How the latest run in each worktree ended, without its output. */
export const QUICK_ACTION_RUNS_FILE = "quick-action-runs.json";

const CONFIG_MAX_BYTES = 128 * 1024;
const CONFIRM_MS = 5 * 60 * 1000;
const OUTPUT_KEEP_MS = 15 * 60 * 1000;
const MAX_ISSUED = 2048;
const MAX_WORKTREES = 200;
/** Finished runs whose output is still kept, over all worktrees. */
const MAX_KEPT_RUNS = 200;
/** All a command gets of the host's environment: no PiFi or provider credentials. */
const ENV_ALLOWED = ["HOME", "PATH", "USER", "LANG", "TMPDIR"] as const;

// biome-ignore lint/suspicious/noControlCharactersInRegex: finds the control characters to refuse
const LABEL_CONTROLS = /[\u0000-\u001f\u007f-\u009f]/;

const ActionConfig = z.strictObject({
  id: WorkspaceActionId,
  label: z
    .string()
    .min(1)
    .max(80)
    .refine((l) => l.trim() !== "" && !LABEL_CONTROLS.test(l)),
  command: z
    .string()
    .refine((c) => c.trim() !== "" && !c.includes("\0") && Buffer.byteLength(c) <= 4096),
  timeoutSeconds: z.number().int().min(1).max(1800).default(600),
});
type ActionConfig = z.infer<typeof ActionConfig>;

const Config = z.strictObject({
  version: z.literal(1),
  projects: z.array(
    z.strictObject({
      projectId: z.string().min(1).max(200),
      checkoutPath: z
        .string()
        .max(4096)
        .refine((p) => isAbsolute(p) && normalize(p) === p),
      actions: z.array(ActionConfig).max(32),
    }),
  ),
});
type Config = z.infer<typeof Config>;

const StoredRun = WorkspaceActionRun.omit({ tail: true }).extend({
  /** Real path of the worktree it ran in. */
  root: z.string().min(1),
  projectId: z.string().min(1),
  workspaceId: z.string().min(1),
});
type StoredRun = z.infer<typeof StoredRun>;
const StoredRuns = z.strictObject({ version: z.literal(1), runs: z.array(StoredRun) });

interface LiveRun {
  meta: StoredRun;
  output: OutputTail;
  abort: AbortController;
  /** Settles once the run ended and its result is recorded. */
  done: Promise<void>;
}

interface IssuedDigest {
  nonce: string;
  issuedAt: number;
}

interface StartRequest {
  runId: string;
  /** Not started yet: the worktree is still being checked. */
  pending: boolean;
  started: Promise<WorkspaceActionStarted>;
}

/** Why the config is not used, in words that never quote the file. */
class ConfigProblem extends Error {}

export interface QuickActionsOptions {
  /** The host's state directory. */
  root: string;
  hostId: string;
  log?: Logger;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

/**
 * Named commands the owner of this machine wrote in `quick-actions.json`, run in a worktree after
 * someone confirmed exactly that command there. The web app only ever names an action: `list`
 * hands out a digest for each, good for one start within 5 minutes, and `start` recomputes it from
 * the file and the worktree as they are then. It pins the command and the commit, not uncommitted
 * code. Nothing is resumed or repeated after a restart.
 */
export class QuickActions {
  private readonly root: string;
  private readonly hostId: string;
  private readonly log: Logger | undefined;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private stopping = false;
  /** Confirmations handed out and not used yet, oldest first. In memory: a restart voids them. */
  private readonly issued = new Map<string, IssuedDigest>();
  private readonly requests = new Map<string, StartRequest>();
  /** Real worktree path to its run, from before the worktree is checked until all of it ended. */
  private readonly active = new Map<string, string>();
  /** Worktrees being removed, with how many removals hold each. */
  private readonly removing = new Map<string, number>();
  /** Runs whose output is still in memory. */
  private readonly runs = new Map<string, LiveRun>();
  /** The latest run in each worktree, oldest first; what `quick-action-runs.json` holds. */
  private readonly latest = new Map<string, StoredRun>();
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(opts: QuickActionsOptions) {
    this.root = opts.root;
    this.hostId = opts.hostId;
    this.log = opts.log;
    this.now = opts.now ?? Date.now;
    const env = opts.env ?? process.env;
    this.env = Object.fromEntries(
      ENV_ALLOWED.flatMap((k) => (env[k] === undefined ? [] : [[k, env[k]]])),
    );
    this.load();
  }

  /** The actions configured for this worktree's checkout, each with a fresh confirmation digest. */
  async list(target: WorkspaceActionTarget): Promise<WorkspaceActionsResult> {
    const tree = await verifyWorktree(target);
    this.sweep();
    let configured: ActionConfig[] = [];
    let problem: string | null = null;
    try {
      configured = this.configured(target, tree);
    } catch (err) {
      if (!(err instanceof ConfigProblem)) throw err;
      problem = err.message;
    }
    const actions = configured.map((action): WorkspaceAction => {
      const nonce = randomBytes(32).toString("hex");
      const digest = this.digest(nonce, target, tree, action);
      this.issued.set(digest, { nonce, issuedAt: this.now() });
      return { ...action, digest };
    });
    for (const old of this.issued.keys()) {
      if (this.issued.size <= MAX_ISSUED) break;
      this.issued.delete(old);
    }
    const last = this.latest.get(tree.root);
    return { actions, latest: last && owns(target, last) ? this.view(last) : null, problem };
  }

  /**
   * Start a confirmed action and return at once. The same `requestId` in the same workspace
   * returns the run it started, so a retry after a lost answer never runs the command again.
   */
  async start(
    target: WorkspaceActionTarget,
    input: WorkspaceActionStartBody,
  ): Promise<WorkspaceActionStarted> {
    // No await before the worktree is reserved: a second start must not pass the checks too.
    this.sweep();
    const key = JSON.stringify([target.projectId, target.workspaceId, input.requestId]);
    const repeat = this.requests.get(key);
    if (repeat) return repeat.started;
    if (this.stopping) throw new PiFiError("conflict", "The host agent is stopping");
    const root = realOrNull(target.path);
    if (root === null)
      throw new PiFiError("not_found", "This worktree no longer exists on the host");
    if (this.removing.has(root))
      throw new PiFiError("conflict", "This worktree is being removed, so nothing can start in it");
    if (this.active.has(root))
      throw new PiFiError("conflict", "An action is already running in this worktree");
    const issued = this.issued.get(input.digest);
    if (!issued) throw confirmAgain();
    this.issued.delete(input.digest);

    const runId = randomUUID();
    this.active.set(root, runId);
    const request: StartRequest = {
      runId,
      pending: true,
      started: this.launch(target, input, issued.nonce, root, runId),
    };
    this.requests.set(key, request);
    try {
      return await request.started;
    } catch (err) {
      this.requests.delete(key);
      throw err;
    } finally {
      request.pending = false;
    }
  }

  /** A run of this workspace. Works without its worktree, which the action may have changed. */
  async status(target: WorkspaceActionTarget, runId: string): Promise<WorkspaceActionRun> {
    return this.view(this.find(target, runId));
  }

  /** Ask a run to end; it is `canceled` once its processes are gone. A finished run stays as it is. */
  async cancel(target: WorkspaceActionTarget, runId: string): Promise<WorkspaceActionRun> {
    const meta = this.find(target, runId);
    if (meta.state === "running") this.runs.get(runId)?.abort.abort();
    return this.view(meta);
  }

  /** Whether an action runs, or is about to, in the worktree at `path`. */
  isRunning(path: string): boolean {
    return this.active.has(realOrNull(path) ?? resolve(path));
  }

  /**
   * Keep actions out of a worktree while it is removed. Throws `conflict` while one runs there;
   * otherwise nothing starts in it until the returned release is called.
   */
  reserveRemoval(path: string): () => void {
    const root = realOrNull(path) ?? resolve(path);
    if (this.active.has(root))
      throw new PiFiError(
        "conflict",
        "An action is running in this worktree. Wait for it or cancel it before removing the worktree",
      );
    this.removing.set(root, (this.removing.get(root) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const left = (this.removing.get(root) ?? 1) - 1;
      if (left > 0) this.removing.set(root, left);
      else this.removing.delete(root);
    };
  }

  /**
   * End every run, for the host agent's shutdown, and refuse new ones. A run that outlasts the
   * kill grace stays `running` on disk, which the next start reads as `interrupted`.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    this.issued.clear();
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    const live = [...this.runs.values()].filter((r) => r.meta.state === "running");
    if (live.length === 0) return;
    for (const run of live) run.abort.abort("stopping");
    let grace: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(live.map((r) => r.done)),
      new Promise<void>((r) => {
        grace = setTimeout(r, KILL_GRACE_MS);
      }),
    ]);
    clearTimeout(grace);
  }

  /** Check the worktree and the confirmation as they are now, record the run, then spawn it. */
  private async launch(
    target: WorkspaceActionTarget,
    input: WorkspaceActionStartBody,
    nonce: string,
    root: string,
    runId: string,
  ): Promise<WorkspaceActionStarted> {
    try {
      const tree = await verifyWorktree(target).catch((err: unknown) => {
        throw err instanceof PiFiError && err.code === "conflict" ? confirmAgain(err.message) : err;
      });
      // No await from here to the spawn: what was checked is what runs.
      if (this.stopping) throw new PiFiError("conflict", "The host agent is stopping");
      const action = this.confirmed(target, tree, input, nonce);
      if (!action || tree.root !== root) throw confirmAgain();
      this.run(action, {
        root,
        projectId: target.projectId,
        workspaceId: target.workspaceId,
        runId,
        id: action.id,
        state: "running",
        startedAt: this.now(),
        endedAt: null,
        exitCode: null,
      });
      return { runId };
    } catch (err) {
      this.active.delete(root);
      throw err;
    }
  }

  /** The action `input` confirmed, or null when anything the digest covers is different now. */
  private confirmed(
    target: WorkspaceActionTarget,
    tree: { root: string; commonDir: string; head: string | null },
    input: WorkspaceActionStartBody,
    nonce: string,
  ): ActionConfig | null {
    try {
      const action = this.configured(target, tree).find((a) => a.id === input.id);
      return action && this.digest(nonce, target, tree, action) === input.digest ? action : null;
    } catch (err) {
      if (err instanceof ConfigProblem) return null;
      throw err;
    }
  }

  private run(action: ActionConfig, meta: StoredRun): void {
    const { root, runId } = meta;
    const before = this.latest.get(root);
    this.latest.delete(root);
    this.latest.set(root, meta);
    try {
      // Before the spawn, so a crash at any point leaves a run that is known to have started.
      this.save();
    } catch (err) {
      this.latest.delete(root);
      if (before) this.latest.set(root, before);
      this.log?.error({ err, runId }, "could not record a quick action");
      throw new PiFiError("internal", "The host could not record this run, so it was not started");
    }
    const abort = new AbortController();
    const output = new OutputTail();
    this.log?.info({ runId, action: action.id }, "quick action started");
    const ended = spawnShell(root, action.command, {
      timeoutMs: action.timeoutSeconds * 1000,
      env: this.env,
      replaceEnv: true,
      cleanupGroup: true,
      signal: abort.signal,
      onChunk: (chunk) => output.push(chunk),
    }).then(
      (o): [WorkspaceActionState, number | null] => {
        if (o.aborted)
          return [abort.signal.reason === "stopping" ? "interrupted" : "canceled", null];
        if (o.timedOut) return ["timed_out", null];
        return [o.code === 0 ? "succeeded" : "failed", o.code];
      },
      // The command could not be spawned at all.
      (): [WorkspaceActionState, number | null] => ["failed", null],
    );
    const done = ended.then(([state, exitCode]) => this.finish(meta, state, exitCode));
    this.runs.set(runId, { meta, output, abort, done });
  }

  private finish(meta: StoredRun, state: WorkspaceActionState, exitCode: number | null): void {
    meta.state = state;
    meta.exitCode = exitCode;
    meta.endedAt = this.now();
    this.active.delete(meta.root);
    const { runId } = meta;
    this.log?.info(
      { runId, action: meta.id, state, exitCode, ms: meta.endedAt - meta.startedAt },
      "quick action ended",
    );
    try {
      this.save();
    } catch (err) {
      this.log?.warn({ err, runId }, "could not record how a quick action ended");
    }
    if (this.stopping) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.sweep();
    }, OUTPUT_KEEP_MS);
    timer.unref();
    this.timers.add(timer);
  }

  private find(target: WorkspaceActionTarget, runId: string): StoredRun {
    this.sweep();
    const meta =
      this.runs.get(runId)?.meta ?? [...this.latest.values()].find((r) => r.runId === runId);
    if (!meta || !owns(target, meta))
      throw new PiFiError("not_found", "The host does not know this run");
    return meta;
  }

  private view(meta: StoredRun): WorkspaceActionRun {
    const { runId, id, state, startedAt, endedAt, exitCode } = meta;
    const tail = this.runs.get(runId)?.output.text() ?? "";
    return { runId, id, state, startedAt, endedAt, exitCode, tail };
  }

  /** Forget expired confirmations, old output, and requests whose run is forgotten. */
  private sweep(): void {
    const now = this.now();
    for (const [digest, { issuedAt }] of this.issued) {
      // A clock set back must not make a confirmation last longer.
      if (now < issuedAt || now - issuedAt >= CONFIRM_MS) this.issued.delete(digest);
    }
    for (const [runId, { meta }] of this.runs) {
      if (meta.endedAt === null) continue;
      if (now - meta.endedAt >= OUTPUT_KEEP_MS || this.runs.size > MAX_KEPT_RUNS)
        this.runs.delete(runId);
    }
    const known = new Set(this.runs.keys());
    for (const run of this.latest.values()) known.add(run.runId);
    for (const [key, r] of this.requests) {
      if (!r.pending && !known.has(r.runId)) this.requests.delete(key);
    }
  }

  private digest(
    nonce: string,
    target: WorkspaceActionTarget,
    tree: { root: string; head: string | null },
    action: ActionConfig,
  ): string {
    // An array has one order, so equal parts always give the same JSON.
    const parts = [
      nonce,
      this.hostId,
      target.projectId,
      target.workspaceId,
      tree.root,
      target.branch,
      tree.head,
      [action.id, action.label, action.command, action.timeoutSeconds],
    ];
    return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  }

  /** The actions for `target`'s checkout, read from disk now. Throws `ConfigProblem`. */
  private configured(
    target: WorkspaceActionTarget,
    tree: { root: string; commonDir: string },
  ): ActionConfig[] {
    const config = readConfig(join(this.root, QUICK_ACTIONS_FILE));
    if (!config) return [];
    const checkout = realOrNull(target.checkoutPath);
    if (checkout === null) throw new ConfigProblem("The project's checkout cannot be read");
    // A file inside the repository could be changed by the code it is meant to be separate from.
    const state = realOrNull(this.root);
    if (state === null || [checkout, tree.root, tree.commonDir].some((dir) => within(dir, state)))
      throw new ConfigProblem(`${QUICK_ACTIONS_FILE} must be outside the project's checkout`);
    const projects = config.projects.filter((p) => p.projectId === target.projectId);
    if (projects.length === 0) return [];
    const project = projects.find((p) => p.checkoutPath === checkout);
    if (!project)
      throw new ConfigProblem(
        `${QUICK_ACTIONS_FILE} has this project, but not with the real path of this checkout`,
      );
    if (!isMainCheckout(checkout, tree.commonDir))
      throw new ConfigProblem(
        `The checkoutPath in ${QUICK_ACTIONS_FILE} must be the main checkout, not a worktree`,
      );
    return project.actions;
  }

  /** Read the last runs; one that was running when the host agent stopped is `interrupted`. */
  private load(): void {
    let text: string;
    try {
      text = readFileSync(join(this.root, QUICK_ACTION_RUNS_FILE), "utf8");
    } catch {
      return;
    }
    let runs: StoredRun[];
    try {
      runs = StoredRuns.parse(JSON.parse(text)).runs;
    } catch {
      this.log?.warn(`${QUICK_ACTION_RUNS_FILE} is not readable; starting without past runs`);
      return;
    }
    let changed = false;
    for (const run of runs) {
      if (run.state === "running") {
        // When it ended is as unknown as what it did.
        run.state = "interrupted";
        changed = true;
      }
      this.latest.set(run.root, run);
    }
    if (!changed) return;
    try {
      this.save();
    } catch (err) {
      this.log?.warn({ err }, "could not record interrupted quick actions");
    }
  }

  private save(): void {
    for (const root of this.latest.keys()) {
      if (this.latest.size <= MAX_WORKTREES) break;
      if (!this.active.has(root)) this.latest.delete(root);
    }
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const file = join(this.root, QUICK_ACTION_RUNS_FILE);
    const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      const body = JSON.stringify({ version: 1, runs: [...this.latest.values()] });
      writeFileSync(tmp, `${body}\n`, { mode: 0o600, flag: "wx" });
      renameSync(tmp, file);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }
}

/**
 * The end of a command's output as plain text. Escape sequences may be split between chunks, so
 * the state carries over from one to the next.
 */
export class OutputTail {
  private kept = "";
  private state: "text" | "escape" | "csi" | "string" = "text";

  push(chunk: string): void {
    let from = 0;
    let out = "";
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk.charCodeAt(i);
      if (this.state === "text") {
        const control = (c < 0x20 && c !== 0x0a && c !== 0x09) || (c >= 0x7f && c < 0xa0);
        if (!control) continue;
        out += chunk.slice(from, i);
      }
      this.state = this.next(c);
      // A line break ends an unfinished sequence, so a stray escape cannot swallow the rest.
      from = c === 0x0a ? i : i + 1;
    }
    if (this.state === "text") out += chunk.slice(from);
    this.kept += out;
    if (this.kept.length > 4 * ACTION_TAIL_BYTES) this.kept = this.text();
  }

  text(): string {
    return tailBytes(this.kept, ACTION_TAIL_BYTES);
  }

  /** The state after control or sequence character `c`, which is never output itself. */
  private next(c: number): OutputTail["state"] {
    // Line feed, CAN and SUB end any sequence. ESC starts a new one: ST, which ends a string, too.
    if (c === 0x0a || c === 0x18 || c === 0x1a) return "text";
    if (c === 0x1b) return "escape";
    switch (this.state) {
      case "escape":
        if (c === 0x5b) return "csi";
        // OSC, DCS, SOS, PM and APC carry a string up to BEL or ST.
        if (c === 0x5d || c === 0x50 || c === 0x58 || c === 0x5e || c === 0x5f) return "string";
        // Intermediate bytes, as in the charset selection ESC ( B.
        return c >= 0x20 && c < 0x30 ? "escape" : "text";
      case "csi":
        return c >= 0x40 && c < 0x7f ? "text" : "csi";
      case "string":
        return c === 0x07 || c === 0x9c ? "text" : "string";
      default:
        // The same sequences as single C1 characters.
        if (c === 0x9b) return "csi";
        return c === 0x90 || c === 0x98 || (c >= 0x9d && c <= 0x9f) ? "string" : "text";
    }
  }
}

function confirmAgain(why = "The action, its worktree or the confirmation changed"): PiFiError {
  return new PiFiError("conflict", `${why}. Review the action and confirm it again`);
}

function owns(target: WorkspaceActionTarget, run: StoredRun): boolean {
  return run.projectId === target.projectId && run.workspaceId === target.workspaceId;
}

function realOrNull(path: string): string | null {
  try {
    // The native one, as `verifyWorktree` uses: only it settles letter case on macOS.
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

function within(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

/** Whether `checkout` holds the repository itself: a linked worktree's `.git` names another folder. */
function isMainCheckout(checkout: string, commonDir: string): boolean {
  const dotGit = join(checkout, ".git");
  try {
    if (statSync(dotGit).isDirectory()) return realOrNull(dotGit) === commonDir;
    const gitDir = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1];
    return gitDir !== undefined && realOrNull(resolve(checkout, gitDir)) === commonDir;
  } catch {
    return false;
  }
}

/** Read and check `quick-actions.json`; null when there is none. Throws `ConfigProblem`. */
function readConfig(file: string): Config | null {
  let fd: number;
  try {
    // Non-blocking, so a pipe in its place cannot hang the host.
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw new ConfigProblem(
      code === "ELOOP"
        ? `${QUICK_ACTIONS_FILE} must be a regular file, not a link`
        : `${QUICK_ACTIONS_FILE} cannot be read`,
    );
  }
  let text: string;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new ConfigProblem(`${QUICK_ACTIONS_FILE} must be a regular file`);
    if (st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0)
      throw new ConfigProblem(
        `${QUICK_ACTIONS_FILE} must belong to the host's user and be closed to others (chmod 600)`,
      );
    const buf = Buffer.alloc(CONFIG_MAX_BYTES + 1);
    let size = 0;
    for (let n = -1; n !== 0 && size < buf.length; size += n)
      n = readSync(fd, buf, size, buf.length - size, null);
    if (size > CONFIG_MAX_BYTES)
      throw new ConfigProblem(`${QUICK_ACTIONS_FILE} is larger than 128 KiB`);
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, size));
  } catch (err) {
    if (err instanceof ConfigProblem) throw err;
    throw new ConfigProblem(`${QUICK_ACTIONS_FILE} cannot be read as UTF-8 text`);
  } finally {
    closeSync(fd);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // The parser's own message quotes the file.
    throw new ConfigProblem(`${QUICK_ACTIONS_FILE} is not valid JSON`);
  }
  const parsed = Config.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Only the place: a message could quote an unknown key.
    const at = (issue?.path ?? []).map((p) => (typeof p === "number" ? `[${p}]` : `.${String(p)}`));
    const place = at.join("").replace(/^\./, "") || "the top level";
    throw new ConfigProblem(
      issue?.code === "unrecognized_keys"
        ? `${QUICK_ACTIONS_FILE} has an unknown setting at ${place}`
        : `${QUICK_ACTIONS_FILE} is not valid at ${place}`,
    );
  }
  const pairs = parsed.data.projects.map((p) => JSON.stringify([p.projectId, p.checkoutPath]));
  if (new Set(pairs).size !== pairs.length)
    throw new ConfigProblem(`${QUICK_ACTIONS_FILE} has the same project and checkout twice`);
  for (const [i, { actions }] of parsed.data.projects.entries()) {
    if (new Set(actions.map((a) => a.id)).size !== actions.length)
      throw new ConfigProblem(
        `${QUICK_ACTIONS_FILE} has the same action id twice in projects[${i}]`,
      );
  }
  return parsed.data;
}
