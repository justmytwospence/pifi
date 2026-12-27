// @module-tag slow
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ACTION_TAIL_BYTES,
  PiFiError,
  type WorkspaceActionRun,
  WorkspaceActionsResult,
  type WorkspaceActionTarget,
} from "@pifi/protocol";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OutputTail, QuickActions, type QuickActionsOptions } from "../src/quick-actions.js";

const MINUTE = 60_000;

let dir: string;
let state: string;
let repo: string;
let tree: string;
let target: WorkspaceActionTarget;
const open: QuickActions[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pifi-actions-")));
  state = join(dir, "state");
  repo = join(dir, "repo");
  tree = join(repo, ".worktrees", "topic");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  git(repo, "worktree", "add", "-q", "-b", "topic", tree);
  target = {
    path: tree,
    checkoutPath: repo,
    branch: "topic",
    projectId: "prj_1",
    workspaceId: "wsp_1",
  };
});
afterEach(async () => {
  await Promise.all(open.splice(0).map((qa) => qa.stop()));
  rmSync(dir, { recursive: true, force: true });
});

function make(opts: Partial<QuickActionsOptions> = {}): QuickActions {
  const qa = new QuickActions({ root: state, hostId: "hst_1", ...opts });
  open.push(qa);
  return qa;
}

type Action = { id: string; label?: string; command: string; timeoutSeconds?: number };
const configFile = () => join(state, "quick-actions.json");
const runsFile = () => join(state, "quick-action-runs.json");

function writeConfig(value: unknown): void {
  writeFileSync(configFile(), typeof value === "string" ? value : JSON.stringify(value), {
    mode: 0o600,
  });
}
function configure(...actions: Action[]): void {
  const full = actions.map((a) => ({ label: a.id, ...a }));
  writeConfig({
    version: 1,
    projects: [{ projectId: "prj_1", checkoutPath: repo, actions: full }],
  });
}

let requests = 0;
const nextRequest = () => `request-${++requests}`;

/** List, then confirm and start `id`. */
async function begin(qa: QuickActions, id: string, t = target): Promise<string> {
  const action = (await qa.list(t)).actions.find((a) => a.id === id)!;
  return (await qa.start(t, { id, digest: action.digest, requestId: nextRequest() })).runId;
}
async function ended(qa: QuickActions, runId: string): Promise<WorkspaceActionRun> {
  let run = await qa.status(target, runId);
  await until(async () => {
    run = await qa.status(target, runId);
    return run.state !== "running";
  });
  return run;
}
async function until(pred: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
const pidIn = (file: string) =>
  existsSync(join(tree, file)) ? Number(readFileSync(join(tree, file), "utf8")) : 0;
async function fails(p: Promise<unknown>, code: string, message?: RegExp): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(PiFiError);
  expect((err as PiFiError).code).toBe(code);
  if (message) expect((err as PiFiError).message).toMatch(message);
}

describe("configuration", () => {
  it("lists the actions of this project and checkout with a digest each", async () => {
    configure(
      { id: "test", label: "Test", command: "npm test", timeoutSeconds: 5 },
      {
        id: "build",
        command: "make",
      },
    );
    const result = await make().list(target);
    expect(WorkspaceActionsResult.parse(result)).toEqual(result);
    expect(result).toMatchObject({
      actions: [
        { id: "test", label: "Test", command: "npm test", timeoutSeconds: 5 },
        { id: "build", label: "build", command: "make", timeoutSeconds: 600 },
      ],
      latest: null,
      problem: null,
    });
    expect((await make().list({ ...target, projectId: "prj_2" })).actions).toEqual([]);
  });

  it("a missing file means no actions and no problem", async () => {
    expect(await make().list(target)).toEqual({ actions: [], latest: null, problem: null });
  });

  it("refuses a file that is a link, open to others, too large or not a file", async () => {
    const qa = make();
    const problem = async () => {
      const r = await qa.list(target);
      expect(r.actions).toEqual([]);
      return r.problem;
    };
    configure({ id: "a", command: "true" });
    chmodSync(configFile(), 0o640);
    expect(await problem()).toMatch(/chmod 600/);
    chmodSync(configFile(), 0o600);
    renameSync(configFile(), join(state, "elsewhere.json"));
    symlinkSync(join(state, "elsewhere.json"), configFile());
    expect(await problem()).toMatch(/not a link/);
    rmSync(configFile());
    mkdirSync(configFile());
    expect(await problem()).toMatch(/regular file/);
    rmSync(configFile(), { recursive: true });
    execFileSync("mkfifo", ["-m", "600", configFile()]);
    expect(await problem()).toMatch(/regular file/);
    rmSync(configFile());
    writeConfig(" ".repeat(128 * 1024 + 1));
    expect(await problem()).toMatch(/128 KiB/);
  });

  it("disables an invalid file without quoting it", async () => {
    const qa = make();
    const action = { id: "a", label: "A", command: "true" };
    const project = { projectId: "prj_1", checkoutPath: repo, actions: [action] };
    const withActions = (...actions: unknown[]) => ({
      version: 1,
      projects: [{ ...project, actions }],
    });
    const cases: [unknown, RegExp][] = [
      ['{"hunter2', /not valid JSON/],
      [{ version: 2, projects: [] }, /not valid at version/],
      [{ version: 1, projects: [], hunter2: 1 }, /unknown setting at the top level/],
      [withActions({ ...action, hunter2: 1 }), /unknown setting at projects\[0\]\.actions\[0\]/],
      [withActions({ ...action, id: "Hunter2 !" }), /actions\[0\]\.id/],
      [withActions({ ...action, label: "hunter2".repeat(12) }), /actions\[0\]\.label/],
      [withActions({ ...action, command: "é".repeat(2049) }), /actions\[0\]\.command/],
      [withActions({ ...action, timeoutSeconds: 1801 }), /timeoutSeconds/],
      [withActions(action, action), /same action id twice/],
      [
        withActions(...Array.from({ length: 33 }, (_, i) => ({ ...action, id: `a${i}` }))),
        /actions/,
      ],
      [{ version: 1, projects: [project, project] }, /twice/],
      [{ version: 1, projects: [{ ...project, checkoutPath: "repo" }] }, /checkoutPath/],
    ];
    for (const [value, message] of cases) {
      writeConfig(value);
      const r = await qa.list(target);
      expect(r.actions).toEqual([]);
      expect(r.problem).toMatch(message);
      expect(r.problem).not.toMatch(/hunter2/i);
      expect(r.problem!.length).toBeLessThanOrEqual(300);
    }
  });

  it("refuses another checkout, a link to it, and a worktree as the checkout", async () => {
    const qa = make();
    const at = (checkoutPath: string) =>
      writeConfig({
        version: 1,
        projects: [
          { projectId: "prj_1", checkoutPath, actions: [{ id: "a", label: "A", command: "true" }] },
        ],
      });
    at(join(dir, "other"));
    expect(await qa.list(target)).toMatchObject({
      actions: [],
      problem: expect.stringMatching(/real path/),
    });
    symlinkSync(repo, join(dir, "link"));
    at(join(dir, "link"));
    expect(await qa.list(target)).toMatchObject({
      actions: [],
      problem: expect.stringMatching(/real path/),
    });
    at(tree);
    expect(await qa.list({ ...target, checkoutPath: tree })).toMatchObject({
      actions: [],
      problem: expect.stringMatching(/main checkout/),
    });
    // The coordinator may know the checkout through a link; its real path is what counts.
    at(repo);
    const linked = await qa.list({ ...target, checkoutPath: join(dir, "link") });
    expect(linked.actions).toHaveLength(1);
  });

  it("refuses a file inside the checkout", async () => {
    state = join(repo, "state");
    mkdirSync(state);
    configure({ id: "a", command: "true" });
    expect(await make().list(target)).toMatchObject({
      actions: [],
      problem: expect.stringMatching(/outside/),
    });
  });

  it("checks the worktree and its branch", async () => {
    configure({ id: "a", command: "true" });
    const qa = make();
    await fails(qa.list({ ...target, branch: "main" }), "conflict");
    await fails(qa.list({ ...target, path: join(dir, "gone") }), "not_found");
    await fails(qa.list({ ...target, path: state }), "conflict");
  });
});

describe("running", () => {
  it("runs in the worktree with only the allowed environment and no stdin", async () => {
    configure({ id: "a", command: "pwd; env; cat; echo err >&2; exit 3" });
    const env = { PATH: process.env.PATH, HOME: dir, LANG: "C", PIFI_TOKEN: "x", AWS_KEY: "y" };
    const qa = make({ env });
    const runId = await begin(qa, "a");
    const run = await ended(qa, runId);
    expect(run).toMatchObject({ runId, id: "a", state: "failed", exitCode: 3 });
    expect(run.endedAt).toBeGreaterThanOrEqual(run.startedAt);
    const lines = run.tail.trim().split("\n");
    expect(lines[0]).toBe(tree);
    expect(lines.at(-1)).toBe("err");
    expect(lines).toEqual(expect.arrayContaining([`HOME=${dir}`, "LANG=C"]));
    expect(run.tail).not.toMatch(/PIFI_TOKEN|AWS_KEY/);
    expect((await qa.list(target)).latest).toEqual(run);
  });

  it("a confirmation is good for one start", async () => {
    configure({ id: "a", command: "echo x >> count" });
    const qa = make();
    const { digest } = (await qa.list(target)).actions[0]!;
    const requestId = nextRequest();
    const { runId } = await qa.start(target, { id: "a", digest, requestId });
    await ended(qa, runId);
    await fails(qa.start(target, { id: "a", digest, requestId: nextRequest() }), "conflict");
    // The same request again is the same run, also now that its digest is used.
    expect(await qa.start(target, { id: "a", digest, requestId })).toEqual({ runId });
    expect(readFileSync(join(tree, "count"), "utf8")).toBe("x\n");
  });

  it("the same request while the first is starting is the same run", async () => {
    configure({ id: "a", command: "echo x >> count" });
    const qa = make();
    const { digest } = (await qa.list(target)).actions[0]!;
    const input = { id: "a", digest, requestId: nextRequest() };
    const [one, two] = await Promise.all([qa.start(target, input), qa.start(target, input)]);
    expect(two).toEqual(one);
    await ended(qa, one.runId);
    expect(readFileSync(join(tree, "count"), "utf8")).toBe("x\n");
  });

  it("refuses an expired, foreign or made-up confirmation", async () => {
    configure({ id: "a", command: "touch ran" }, { id: "b", command: "touch ran" });
    let now = Date.now();
    const qa = make({ now: () => now });
    const digest = async (id = "a") =>
      (await qa.list(target)).actions.find((a) => a.id === id)!.digest;
    const start = (t: WorkspaceActionTarget, d: string) =>
      qa.start(t, { id: "a", digest: d, requestId: nextRequest() });
    const old = await digest();
    now += 5 * MINUTE;
    await fails(start(target, old), "conflict", /confirm it again/);
    await fails(start(target, await digest("b")), "conflict", /confirm it again/);
    await fails(start({ ...target, workspaceId: "wsp_2" }, await digest()), "conflict");
    await fails(start({ ...target, projectId: "prj_2" }, await digest()), "conflict");
    await fails(start({ ...target, path: repo, branch: "main" }, await digest()), "conflict");
    await fails(start(target, "0".repeat(64)), "conflict", /confirm it again/);
    expect(existsSync(join(tree, "ran"))).toBe(false);
    expect(qa.isRunning(tree)).toBe(false);
  });

  it("refuses when the definition, commit, branch or file changed since the review", async () => {
    const qa = make();
    const reviewed = async () => {
      configure({ id: "a", command: "touch ran" });
      const { digest } = (await qa.list(target)).actions[0]!;
      return { id: "a", digest, requestId: nextRequest() };
    };
    for (const changed of [
      { id: "a", command: "touch ran ran2" },
      { id: "a", command: "touch ran", label: "Other" },
      { id: "a", command: "touch ran", timeoutSeconds: 7 },
      { id: "b", command: "touch ran" },
    ]) {
      const input = await reviewed();
      configure(changed);
      await fails(qa.start(target, input), "conflict", /confirm it again/);
    }
    let input = await reviewed();
    chmodSync(configFile(), 0o644);
    await fails(qa.start(target, input), "conflict", /confirm it again/);
    chmodSync(configFile(), 0o600);
    input = await reviewed();
    git(tree, "commit", "-q", "--allow-empty", "-m", "second");
    await fails(qa.start(target, input), "conflict", /confirm it again/);
    input = await reviewed();
    git(tree, "checkout", "-q", "-b", "elsewhere");
    await fails(qa.start(target, input), "conflict", /confirm it again/);
    expect(existsSync(join(tree, "ran"))).toBe(false);
    expect(qa.isRunning(tree)).toBe(false);
  });

  it("runs one action at a time in a worktree, from the moment a start is asked", async () => {
    configure({ id: "a", command: "sleep 30" }, { id: "b", command: "true" });
    const qa = make();
    const [a, b] = (await qa.list(target)).actions;
    const first = qa.start(target, { id: "a", digest: a!.digest, requestId: nextRequest() });
    const second = { id: "b", digest: b!.digest, requestId: nextRequest() };
    expect(qa.isRunning(tree)).toBe(true);
    await fails(qa.start(target, second), "conflict", /already running/);
    // Another worktree of the same project is free.
    const main = { ...target, path: repo, branch: "main", workspaceId: "wsp_main" };
    await begin(qa, "b", main);
    const { runId } = await first;
    await qa.cancel(target, runId);
    await ended(qa, runId);
    // Being turned away did not use up the confirmation.
    expect((await ended(qa, (await qa.start(target, second)).runId)).state).toBe("succeeded");
  });

  it("a removal and an action keep each other out", async () => {
    configure({ id: "a", command: "sleep 30" });
    const qa = make();
    symlinkSync(tree, join(dir, "tree-link"));
    const release = qa.reserveRemoval(join(dir, "tree-link"));
    const releaseSecond = qa.reserveRemoval(tree);
    release();
    release();
    await fails(begin(qa, "a"), "conflict", /being removed/);
    releaseSecond();
    const { digest } = (await qa.list(target)).actions[0]!;
    const starting = qa.start(target, { id: "a", digest, requestId: nextRequest() });
    // Before the start is even checked, the worktree is taken.
    expect(() => qa.reserveRemoval(tree)).toThrow(PiFiError);
    const { runId } = await starting;
    expect(() => qa.reserveRemoval(tree)).toThrow(/running in this worktree/);
    await qa.cancel(target, runId);
    await ended(qa, runId);
    qa.reserveRemoval(tree)();
  });

  it("cancel ends the whole process group and leaves a finished run alone", async () => {
    // The PID is the cancellation barrier. Publish it only after the asserted output was written.
    configure({ id: "a", command: "sleep 30 & echo started; echo $! > bg.pid; wait" });
    const qa = make();
    const runId = await begin(qa, "a");
    await until(() => pidIn("bg.pid") > 0);
    expect((await qa.cancel(target, runId)).runId).toBe(runId);
    const run = await ended(qa, runId);
    expect(run).toMatchObject({ state: "canceled", exitCode: null, tail: "started\n" });
    expect(alive(pidIn("bg.pid"))).toBe(false);
    expect(qa.isRunning(tree)).toBe(false);
    expect(await qa.cancel(target, runId)).toEqual(run);
  });

  it("times out, and ends what a finished command left running", async () => {
    configure(
      { id: "slow", command: "sleep 30", timeoutSeconds: 1 },
      { id: "daemon", command: "sleep 30 & echo $! > bg.pid" },
    );
    const qa = make();
    expect(await ended(qa, await begin(qa, "slow"))).toMatchObject({
      state: "timed_out",
      exitCode: null,
    });
    expect((await ended(qa, await begin(qa, "daemon"))).state).toBe("succeeded");
    expect(alive(pidIn("bg.pid"))).toBe(false);
  });

  it("knows a run only in its own workspace, whatever branch the action left", async () => {
    configure({ id: "a", command: "git checkout -q -b moved" });
    const qa = make();
    const runId = await begin(qa, "a");
    expect((await ended(qa, runId)).state).toBe("succeeded");
    await fails(qa.status({ ...target, workspaceId: "wsp_2" }, runId), "not_found");
    await fails(qa.cancel({ ...target, projectId: "prj_2" }, runId), "not_found");
    await fails(qa.status(target, "nope"), "not_found");
  });
});

describe("output", () => {
  it("keeps the last 16 KiB and forgets it after 15 minutes", async () => {
    configure({
      id: "a",
      command: "i=0; while [ $i -lt 9000 ]; do printf 'é€'; i=$((i+1)); done; echo end",
    });
    let now = Date.now();
    const qa = make({ now: () => now });
    const runId = await begin(qa, "a");
    const run = await ended(qa, runId);
    const size = Buffer.byteLength(run.tail);
    expect(size).toBeLessThanOrEqual(ACTION_TAIL_BYTES);
    expect(size).toBeGreaterThan(ACTION_TAIL_BYTES - 4);
    expect(run.tail).not.toContain("\uFFFD");
    expect(run.tail.endsWith("end\n")).toBe(true);
    now += 15 * MINUTE;
    expect(await qa.status(target, runId)).toEqual({ ...run, tail: "" });
  });

  it("drops control sequences, also when a chunk splits them", () => {
    const raw =
      "\u001b[1;31mred\u001b[0m\ta\r\nb\u0007\u0000\u007f " +
      "\u001b]0;title\u0007c\u001b]8;;http://x\u001b\\d\u001b(Be\u009b2Kf\u001b]open\ng é";
    const plain = "red\ta\nb cdef\ng é";
    const whole = new OutputTail();
    whole.push(raw);
    expect(whole.text()).toBe(plain);
    const split = new OutputTail();
    for (const c of raw) split.push(c);
    expect(split.text()).toBe(plain);
  });
});

describe("restart and shutdown", () => {
  it("records runs without command or output, readable only by the host's user", async () => {
    configure({ id: "a", command: "echo hunter2" });
    const lines: string[] = [];
    const log = pino({ level: "trace" }, { write: (l: string) => void lines.push(l) });
    const qa = make({ log });
    const run = await ended(qa, await begin(qa, "a"));
    expect(run.tail).toBe("hunter2\n");
    const text = readFileSync(runsFile(), "utf8");
    expect(JSON.parse(text).runs).toHaveLength(1);
    expect(text).not.toContain("hunter2");
    expect(statSync(runsFile()).mode & 0o777).toBe(0o600);
    expect(readdirSync(state).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("")).not.toContain("hunter2");
    // A second run in the same worktree replaces it.
    const second = await ended(qa, await begin(qa, "a"));
    expect((await make().list(target)).latest).toEqual({ ...second, tail: "" });
    expect(JSON.parse(readFileSync(runsFile(), "utf8")).runs).toHaveLength(1);
  });

  it("a run that was going is interrupted after a restart and cannot be replayed", async () => {
    configure({ id: "a", command: "echo x >> count; sleep 30" });
    const qa = make();
    const { digest } = (await qa.list(target)).actions[0]!;
    const input = { id: "a", digest, requestId: nextRequest() };
    const { runId } = await qa.start(target, input);
    await until(() => existsSync(join(tree, "count")));
    // As after a crash: the file still says it runs.
    const next = make();
    expect(await next.status(target, runId)).toMatchObject({
      state: "interrupted",
      endedAt: null,
      tail: "",
    });
    expect(JSON.parse(readFileSync(runsFile(), "utf8")).runs[0].state).toBe("interrupted");
    expect(next.isRunning(tree)).toBe(false);
    await fails(next.start(target, input), "conflict", /confirm it again/);
    const unused = (await next.list(target)).actions[0]!.digest;
    await fails(
      make().start(target, { id: "a", digest: unused, requestId: nextRequest() }),
      "conflict",
    );
    expect(readFileSync(join(tree, "count"), "utf8")).toBe("x\n");
  });

  it("starts without past runs when their file is damaged, and caps how many it keeps", async () => {
    writeFileSync(runsFile(), "{");
    configure({ id: "a", command: "true" });
    expect((await make().list(target)).latest).toBeNull();
    const runs = Array.from({ length: 200 }, (_, i) => ({
      root: `/gone/${i}`,
      projectId: "prj_1",
      workspaceId: `wsp_${i}`,
      runId: `run-${i}`,
      id: "a",
      state: "succeeded",
      startedAt: i,
      endedAt: i,
      exitCode: 0,
    }));
    writeFileSync(runsFile(), JSON.stringify({ version: 1, runs }));
    const qa = make();
    const runId = await begin(qa, "a");
    await ended(qa, runId);
    const kept = JSON.parse(readFileSync(runsFile(), "utf8")).runs;
    expect(kept).toHaveLength(200);
    expect(kept[0].runId).toBe("run-1");
    expect(kept.at(-1).runId).toBe(runId);
  });

  it("does not start a run it cannot record", async () => {
    configure({ id: "a", command: "touch ran" });
    const qa = make();
    mkdirSync(runsFile());
    await fails(begin(qa, "a"), "internal", /not started/);
    expect(existsSync(join(tree, "ran"))).toBe(false);
    expect(qa.isRunning(tree)).toBe(false);
  });

  it("stop ends every run, also one that ignores SIGTERM, and refuses new ones", async () => {
    configure({
      id: "a",
      command: "trap '' TERM; echo $$ > sh.pid; while :; do sleep 0.1; done",
    });
    const qa = make();
    const runId = await begin(qa, "a");
    await until(() => pidIn("sh.pid") > 0);
    const { digest } = (await qa.list(target)).actions[0]!;
    const before = Date.now();
    await qa.stop();
    expect(Date.now() - before).toBeLessThan(5000);
    await until(() => !alive(pidIn("sh.pid")), 2000);
    expect((await ended(qa, runId)).state).toBe("interrupted");
    await fails(qa.start(target, { id: "a", digest, requestId: nextRequest() }), "conflict");
  });
});
