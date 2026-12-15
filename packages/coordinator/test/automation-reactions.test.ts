// @module-tag slow
import type {
  AutomationItem,
  DecisionRequest,
  HostCommand,
  OpenPullRequest,
  SyncedIssue,
} from "@pifi/protocol";
import { FakeRepositoryProvider, fixtureRepository } from "@pifi/test-fixtures";
import { afterEach, describe, expect, it } from "vitest";
import { requireService } from "../src/index.js";
import { buildOverview, overviewSummary } from "../src/overseer/overview.js";
import { putTaskState, saveRun } from "../src/tasks/common.js";
import { until } from "./helpers.js";
import {
  cleanupHarness,
  commandsOf,
  type Harness,
  setupHarness,
  task,
  untilRun,
} from "./task-helpers.js";

let h: Harness | undefined;
afterEach(async () => {
  await cleanupHarness(h);
  h = undefined;
});

const sha = (c: string) => c.repeat(40);
const HEAD = sha("c");
const MIN = 60_000;

function issue(n: number, over: Partial<SyncedIssue> = {}): SyncedIssue {
  return {
    itemId: `I_${n}`,
    repository: "me/app",
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/me/app/issues/${n}`,
    assignees: [],
    branches: [],
    pullRequest: null,
    board: null,
    status: "Todo",
    labels: [],
    ...over,
  };
}

const FEATURES = [
  "agentRequests.v1",
  "policies.v1",
  "trackers.v1",
  "gitLog.v1",
  "gitGraph.v1",
  "gitConflicts.v1",
  "fileIndex.v1",
  "workspace.push.v1",
  "workspace.rebase.v1",
  "workspace.newBranch.v1",
];

interface World {
  issues: SyncedIssue[];
  bodies: Record<number, string>;
  /** Remote branch tips. */
  heads: Record<string, string | null>;
  /** Branches that exist in the host's checkout only (never pushed). */
  local: string[];
  mine: OpenPullRequest[];
  prState: "OPEN" | "MERGED" | "CLOSED";
  checks: "pending" | "pass" | "fail";
  /** What the host answers `workspace.rebase` with. */
  rebase: Record<string, unknown>;
  conflicts: string[] | null;
  pushes: { branch: string; lease?: string | undefined; absent?: boolean | undefined }[];
  retargets: { number: number; base: string }[];
  head: string;
  /** Holds the project's checks on the host until it resolves. */
  checksGate: Promise<void> | null;
  /** The pull request `prView` finds on a branch: its number (default: the item's own). */
  prNumber: number | null;
  prBase: string;
  /** Per branch, what `prView` answers instead of `prState` and `prBase`. */
  prFor: Record<string, { state?: "OPEN" | "MERGED" | "CLOSED"; base?: string }>;
  /** Runs when the host has rebased (something that happens during an update). */
  onRebase: (() => void) | null;
  /** The files `workspace.diff` reports, and the bases it was asked for. */
  diffFiles: string[];
  diffBases: (string | null)[];
  /** Per base asked, where the host says HEAD left it. */
  mergeBases: Record<string, string>;
}

async function setup(opts: { checks?: string[] } = {}) {
  const world: World = {
    issues: [],
    bodies: {},
    heads: {},
    local: [],
    mine: [],
    prState: "OPEN",
    checks: "pending",
    rebase: {},
    conflicts: null,
    pushes: [],
    retargets: [],
    head: HEAD,
    checksGate: null,
    prNumber: null,
    prBase: "main",
    prFor: {},
    onRebase: null,
    diffFiles: ["src/a.ts"],
    diffBases: [],
    mergeBases: {},
  };
  let prs = 40;
  const provider = new FakeRepositoryProvider(
    () => [fixtureRepository("me", "app")],
    "github.com",
    "pifi-fixture",
    {
      repoIssuesPage: () => ({ items: world.issues, nextCursor: null }),
      describeIssue: (_c, input) => ({
        body: world.bodies[input.number] ?? "Do the thing",
        truncated: false,
      }),
      createPullRequest: (_c, input) => {
        prs++;
        return {
          number: prs,
          url: `https://github.com/me/app/pull/${prs}`,
          draft: input.draft,
          existing: false,
        };
      },
      commitChecks: () => ({
        state: world.checks,
        total: 2,
        failing: world.checks === "fail" ? 1 : 0,
        url: "https://github.com/me/app/commit/x/checks",
      }),
      branchHeads: (_c, input) => ({
        heads: Object.fromEntries(input.branches.map((b) => [b, world.heads[b] ?? null])),
      }),
      myOpenPullRequests: () => ({ login: "me", items: world.mine }),
      retargetPullRequest: (_c, input) => {
        world.retargets.push({ number: input.number, base: input.base });
        return { base: input.base };
      },
      prView: (_c, input) =>
        ({
          github: { available: true, reason: null },
          snapshot: {
            branch: input.branch,
            pullRequest: {
              state: world.prFor[input.branch]?.state ?? world.prState,
              baseRefName: world.prFor[input.branch]?.base ?? world.prBase,
              ...(world.prNumber === null ? {} : { number: world.prNumber }),
            },
          },
        }) as never,
    },
  );
  h = await setupHarness({
    coordinator: { repositoryProvider: provider },
    checks: opts.checks ?? [],
    maxConcurrentRuns: 4,
  });
  await h.host.close();
  await h.host.open({ features: FEATURES });
  await h.t.admin("PATCH", `/api/projects/${h.project.id}`, {
    automationEnabled: true,
    delivery: { ceiling: "pr" },
  });
  h.override = async (cmd: HostCommand) => {
    if (cmd.type === "checks.run" && world.checksGate) {
      await world.checksGate;
      return undefined;
    }
    if (cmd.type === "dispatch.start" && "createFrom" in cmd.workspace) {
      // What a real host does: a branch that must be new is refused when it exists.
      const c = cmd.workspace.createFrom;
      if (c.requireNew && world.local.includes(c.branch)) {
        return {
          __error: {
            code: "branch_exists",
            message: `Branch ${c.branch} already exists in this checkout`,
          },
        };
      }
    }
    if (cmd.type === "workspace.status") {
      return {
        path: cmd.path,
        git: {
          dirty: false,
          unmerged: true,
          changedFiles: 1,
          ahead: 1,
          behind: 0,
          head: world.head,
          ...(cmd.base && world.mergeBases[cmd.base]
            ? { mergeBase: world.mergeBases[cmd.base] }
            : {}),
        },
      };
    }
    if (cmd.type === "workspace.diff") {
      world.diffBases.push(cmd.base);
      return {
        base: cmd.base ?? "main",
        files: world.diffFiles.map((p) => ({
          path: p,
          oldPath: null,
          added: 1,
          deleted: 0,
          status: "modified",
        })),
        patch: null,
      };
    }
    if (cmd.type === "workspace.push") {
      world.pushes.push({
        branch: cmd.branch,
        lease: cmd.lease,
        ...(cmd.absent ? { absent: true } : {}),
      });
      return { head: world.head, branch: cmd.branch };
    }
    if (cmd.type === "workspace.rebase") {
      const r = { before: world.head, head: world.head, files: [], landed: false, ...world.rebase };
      if (r.status === "rebased") world.head = r.head as string;
      world.onRebase?.();
      return r;
    }
    if (cmd.type === "workspace.restore") {
      world.head = cmd.to;
      return { head: cmd.to };
    }
    if (cmd.type === "workspace.conflicts") {
      return {
        results: cmd.pairs.map((p) => ({ ...p, conflicts: world.conflicts })),
      };
    }
    return undefined;
  };
  return { h, world };
}

const base = {
  name: "Issues",
  trigger: { kind: "manual" },
  template: { title: "{{item.title}}", objective: "", acceptanceCriteria: [], priority: 2 },
  sources: [{ kind: "issues", since: "all", statuses: ["Todo"] }],
  recipe: { kind: "staged" },
  deliver: "pr",
};

async function automation(h: Harness, body: Record<string, unknown> = {}) {
  const r = await h.t.admin("POST", "/api/automations", {
    projectId: h.project.id,
    ...base,
    ...body,
  });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body;
}

const engine = (h: Harness) => requireService(h.t.c.ctx, "automationEngine");
const items = (h: Harness, id: string) =>
  h.t.c.store.automationItems.list("automation_id = ?", [id], "created_at, rowid");
const itemOf = (h: Harness, id: string) => h.t.c.store.automationItems.require(id);
const byNumber = (h: Harness, id: string, n: number) =>
  items(h, id).find((i) => i.subject.kind === "issue" && i.subject.number === n);

async function untilItem(h: Harness, id: string, pred: (i: AutomationItem) => boolean) {
  try {
    await until(() => pred(itemOf(h, id)), 5000);
  } catch (err) {
    throw new Error(`${String(err)}: ${JSON.stringify(itemOf(h, id), null, 1)}`);
  }
  return itemOf(h, id);
}

/** Finish the task's current run under automation and put it in Review with a reply. */
function review(h: Harness, taskId: string, text: string) {
  const { store } = h.t.c;
  const ctx = h.t.c.ctx;
  store.tx(() => {
    const t = store.tasks.require(taskId);
    const session = store.sessions.require(t.sessionId!);
    store.putSession({ ...session, runtime: "idle", lastAssistantText: text });
    const run = store.runs.require(t.currentRunId!);
    saveRun(ctx, run, {
      state: "succeeded",
      controlMode: "automation",
      outcome: { kind: "review", summary: "Ready for review" },
    });
    putTaskState(ctx, store.tasks.require(taskId), "review", { blocked: null });
  });
}

/** A tick later than every watch interval. */
async function later(h: Harness, ms = 6 * MIN) {
  h.t.clock.advance(ms);
  await engine(h).tick();
}

/** An issue taken to an open pull request. */
async function opened(h: Harness, automationId: string, n: number) {
  await engine(h).tick();
  const item = byNumber(h, automationId, n)!;
  await untilRun(h, item.taskId!, "running");
  review(h, item.taskId!, "Plan\nPIFI_OUTCOME: ready");
  review(h, item.taskId!, "Done\nPIFI_OUTCOME: implemented\nPIFI: DONE");
  return untilItem(h, item.id, (i) => i.state === "pr_open");
}

const decisions = async (h: Harness): Promise<DecisionRequest[]> =>
  (await h.t.admin("GET", "/api/decisions")).body.decisions;
const answer = (h: Harness, id: string, body: Record<string, unknown>) =>
  h.t.admin("POST", `/api/decisions/${id}/answer`, body);

describe("automation items: cursor, gates and grouping", () => {
  it("holds what was already opted in, and starts what is opted in from now on", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [issue(1), issue(2)];
    const a = await automation(h, { sources: [{ kind: "issues", statuses: ["Todo"] }] });
    // Preview reads the same thing without starting the cursor.
    const p = await h.t.admin("GET", `/api/automations/${a.id}/preview`);
    expect(p.body.items.map((i: { state: string }) => i.state)).toEqual(["held", "held"]);
    await engine(h).tick();
    expect(byNumber(h, a.id, 1)).toMatchObject({ state: "held", hold: { code: "backlog" } });
    world.issues.push(issue(3));
    await later(h, 16 * MIN);
    expect(byNumber(h, a.id, 3)?.state).toBe("queued");
    expect(byNumber(h, a.id, 2)?.state).toBe("held");
    const one = byNumber(h, a.id, 1)!;
    const r = await h.t.admin("POST", `/api/automations/items/${one.id}/release`);
    expect(r.body.state).toBe("queued");
    await later(h, 16 * MIN);
    expect(byNumber(h, a.id, 1)?.state).toBe("queued");
    expect(byNumber(h, a.id, 2)?.state).toBe("held");
    // Turned off and on again, it starts from that moment.
    await h.t.admin("PATCH", `/api/automations/${a.id}`, { enabled: false });
    await h.t.admin("PATCH", `/api/automations/${a.id}`, { enabled: true });
    world.issues = [issue(2), issue(4)];
    await later(h, 16 * MIN);
    expect(byNumber(h, a.id, 4)).toMatchObject({ state: "held", hold: { code: "backlog" } });
  });

  it("labels or assignment alone opt an issue in", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [
      issue(1, { status: null, assignees: ["pifi-fixture"] }),
      issue(2, { status: null, labels: ["agent"] }),
      issue(3, { status: null }),
    ];
    const none = await h.t.admin("POST", "/api/automations", {
      projectId: h.project.id,
      ...base,
      sources: [{ kind: "issues" }],
    });
    expect(none.status).toBe(400);
    const mine = await automation(h, {
      sources: [{ kind: "issues", since: "all", assigned: true }],
    });
    const labelled = await automation(h, {
      name: "Labelled",
      sources: [{ kind: "issues", since: "all", labels: ["agent"] }],
    });
    await engine(h).tick();
    expect(items(h, mine.id).map((i) => i.title)).toEqual(["Issue 1"]);
    expect(items(h, labelled.id).map((i) => i.title)).toEqual(["Issue 2"]);
  });

  it("asks before a stage through a decision request, and reacts to the answer", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2), issue(3), issue(4)];
    const a = await automation(h, { gates: { implement: "ask" }, deliver: "commit" });
    await h.t.admin("PUT", "/api/settings/automations", { maxConcurrent: 8 });
    await engine(h).tick();
    for (const n of [1, 2, 3, 4]) {
      const item = byNumber(h, a.id, n)!;
      await untilRun(h, item.taskId!, "running");
      review(h, item.taskId!, "Plan\nPIFI_OUTCOME: ready");
      expect(itemOf(h, item.id)).toMatchObject({ state: "gated", gateStage: "implement" });
    }
    const open = await decisions(h);
    expect(open).toHaveLength(4);
    const of = (n: number) => open.find((d) => d.requester.id === byNumber(h, a.id, n)!.id)!;
    expect(of(1)).toMatchObject({
      requester: { kind: "automation_item" },
      title: "Implement it: Issue 1",
      state: "open",
      delivery: { kind: "internal" },
    });
    expect(of(1).choices.map((c) => c.kind)).toEqual(["continue", "snooze", "always", "skip"]);
    // It names the session it concerns, so it is shown with that session, not on its own.
    expect(of(1).sessionId).toBe(itemOf(h, byNumber(h, a.id, 1)!.id).sessionId);
    expect(of(1).evidence.map((e) => e.label)).toEqual([
      "Automation",
      "Project",
      "Branch",
      "Session",
    ]);
    // The Desk hears of them without knowing who asked.
    const overview = buildOverview(h.t.c.ctx, {});
    expect(overview.decisions).toHaveLength(4);
    expect(overviewSummary(overview)).toContain("Waiting for Spencer's decision:");

    // Continue: the same task goes on to implement.
    const one = byNumber(h, a.id, 1)!;
    expect((await answer(h, of(1).id, { choice: "continue" })).body.state).toBe("answered");
    await untilItem(h, one.id, (i) => i.state === "running" && i.stage === "implement");
    expect(itemOf(h, one.id).decisionId).toBeNull();
    expect((await answer(h, of(1).id, { choice: "continue" })).status).toBe(409);

    // Skip: it stays a plan.
    await answer(h, of(2).id, { choice: "skip" });
    await untilItem(h, byNumber(h, a.id, 2)!.id, (i) => i.state === "prepared");

    // Snooze: still waiting, hidden until then.
    const snoozed = await answer(h, of(3).id, { choice: "snooze", hours: 2 });
    expect(snoozed.body).toMatchObject({ state: "open" });
    expect(snoozed.body.snoozedUntil).toBeTruthy();
    expect(itemOf(h, byNumber(h, a.id, 3)!.id).state).toBe("gated");
    expect(buildOverview(h.t.c.ctx, {}).decisions).toHaveLength(1);
    h.t.clock.advance(3 * 60 * MIN);
    expect(buildOverview(h.t.c.ctx, {}).decisions).toHaveLength(2);

    // Always: a standing rule on the automation, and this one goes on.
    await answer(h, of(4).id, { choice: "always" });
    await untilItem(h, byNumber(h, a.id, 4)!.id, (i) => i.stage === "implement");
    expect(h.t.c.store.automations.require(a.id).gates).toEqual({ implement: "auto" });

    // An item that ends withdraws its request.
    const three = byNumber(h, a.id, 3)!;
    await h.t.admin("POST", `/api/tasks/${three.taskId}/move`, { to: "canceled", confirm: true });
    await untilItem(h, three.id, (i) => i.state === "rejected");
    expect(h.t.c.store.decisions.require(of(3).id).state).toBe("withdrawn");
  });

  it("asks before starting, and before publishing", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1)];
    const a = await automation(h, {
      recipe: { kind: "prompt" },
      gates: { prompt: "ask", deliver: "ask" },
    });
    await engine(h).tick();
    const item = byNumber(h, a.id, 1)!;
    expect(item).toMatchObject({ state: "gated", gateStage: "prompt", taskId: null });
    const [first] = await decisions(h);
    expect(first!.title).toBe("Start it: Issue 1");
    expect(first!.sessionId).toBeNull();
    await answer(h, first!.id, { choice: "continue" });
    const running = await untilItem(h, item.id, (i) => i.state === "running");
    await untilRun(h, running.taskId!, "running");
    review(h, running.taskId!, "Done\nPIFI: DONE");
    expect(itemOf(h, item.id)).toMatchObject({ state: "gated", gateStage: "deliver" });
    expect(world.pushes).toEqual([]);
    const [second] = await decisions(h);
    expect(second!.title).toBe("Publish it: Issue 1");
    // While dispatch is paused nothing is published: the answer is kept until it resumes.
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    await answer(h, second!.id, { choice: "continue" });
    await engine(h).tick();
    expect(itemOf(h, item.id)).toMatchObject({
      state: "gated",
      waitReason: { code: "dispatch_paused" },
    });
    expect(world.pushes).toEqual([]);
    await h.t.admin("POST", "/api/dispatch/pause", { paused: false });
    await engine(h).tick();
    await untilItem(h, item.id, (i) => i.state === "pr_open");
    expect(world.pushes).toHaveLength(1);
  });

  it("starts what you let start within the pace, the hours and only while it is on", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2), issue(3)];
    h.t.clock.now = Date.parse("2026-12-01T23:30:00Z");
    const a = await automation(h, {
      gates: { assess: "ask" },
      limits: {
        maxConcurrent: 1,
        activeHours: { start: "23:00", end: "06:00", timezone: "UTC" },
      },
    });
    // It asks about as many as it could start, not about the whole queue.
    await engine(h).tick();
    expect(items(h, a.id).map((i) => i.state)).toEqual(["gated", "queued", "queued"]);
    const one = byNumber(h, a.id, 1)!;
    const [d] = await decisions(h);
    // Answered at noon: it waits for the allowed hours like anything else it starts.
    h.t.clock.now = Date.parse("2026-12-02T12:00:00Z");
    await answer(h, d!.id, { choice: "continue" });
    await engine(h).tick();
    expect(itemOf(h, one.id)).toMatchObject({
      state: "queued",
      gateStage: "assess",
      taskId: null,
      waitReason: { code: "outside_hours" },
    });
    expect(await decisions(h)).toEqual([]);
    // In the hours it starts, without asking again; the next one is asked only when a slot frees.
    h.t.clock.now = Date.parse("2026-12-02T23:30:00Z");
    await engine(h).tick();
    const running = await untilItem(h, one.id, (i) => i.state === "running");
    expect(running.gateStage).toBeNull();
    expect(items(h, a.id).map((i) => i.state)).toEqual(["running", "queued", "queued"]);
    expect(await decisions(h)).toEqual([]);
  });

  it("keeps your go-ahead while the host is away, and withdraws questions when turned off", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2)];
    const a = await automation(h, { gates: { assess: "ask" }, limits: { maxConcurrent: 2 } });
    await engine(h).tick();
    const [first, second] = await decisions(h);
    expect(second).toBeTruthy();
    const one = items(h, a.id).find((i) => i.id === first!.requester.id)!;
    const two = items(h, a.id).find((i) => i.id === second!.requester.id)!;
    await h.host.close();
    await answer(h, first!.id, { choice: "continue" });
    await engine(h).tick();
    expect(itemOf(h, one.id)).toMatchObject({
      state: "queued",
      gateStage: "assess",
      waitReason: { code: "host_offline" },
    });
    await h.host.open({ features: FEATURES });
    await engine(h).tick();
    await untilItem(h, one.id, (i) => i.state === "running");
    expect((await decisions(h)).map((x) => x.id)).toEqual([second!.id]);
    // Turned off: the open question goes away, and an answer no longer starts anything.
    await h.t.admin("PATCH", `/api/automations/${a.id}`, { enabled: false });
    expect(await decisions(h)).toEqual([]);
    expect((await answer(h, second!.id, { choice: "continue" })).status).toBe(409);
    await engine(h).tick();
    expect(itemOf(h, two.id)).toMatchObject({ state: "queued", taskId: null, decisionId: null });
  });

  it("holds what you skip at its start until you start it, without asking again", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1)];
    const a = await automation(h, { gates: { assess: "ask" } });
    await engine(h).tick();
    const item = byNumber(h, a.id, 1)!;
    const [d] = await decisions(h);
    await answer(h, d!.id, { choice: "skip" });
    await untilItem(h, item.id, (i) => i.state === "held");
    expect(itemOf(h, item.id)).toMatchObject({ hold: { code: "skipped" }, endedAt: null });
    await later(h, 16 * MIN);
    expect(itemOf(h, item.id).state).toBe("held");
    expect(await decisions(h)).toEqual([]);
    const r = await h.t.admin("POST", `/api/automations/items/${item.id}/release`);
    expect(r.body).toMatchObject({ state: "queued", gateStage: "assess" });
    await untilItem(h, item.id, (i) => i.state === "running");
    expect(await decisions(h)).toEqual([]);
  });

  it("combines issues the plan proposes, or that you choose", async () => {
    const { h, world } = await setup();
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { maxConcurrentRuns: 1 });
    world.issues = [issue(1), issue(2), issue(3), issue(4), issue(5)];
    const a = await automation(h, { limits: { maxConcurrent: 1 }, deliver: "commit" });
    await engine(h).tick();
    const one = byNumber(h, a.id, 1)!;
    await untilRun(h, one.taskId!, "running");
    expect(task(h, one.taskId!).objective).toContain("- #2 Issue 2");
    const combine = (from: string) =>
      h.t.admin("POST", `/api/automations/items/${one.id}/combine`, { from });
    // Not by hand while its plan is being written: that plan would not cover the new issue.
    const live = await combine(byNumber(h, a.id, 4)!.id);
    expect(live.status).toBe(400);
    expect(live.body.error.message).toMatch(/being written/);
    expect(byNumber(h, a.id, 4)).toBeTruthy();
    review(h, one.taskId!, "Plan\nPIFI_COMBINE: #2 #3 #9 same module\nPIFI_OUTCOME: ready");
    const gated = itemOf(h, one.id);
    expect(gated).toMatchObject({
      state: "gated",
      gateStage: "implement",
      proposal: { combine: [{ number: 2 }, { number: 3 }], reason: "same module" },
    });
    const [d] = await decisions(h);
    expect(d!.choices[0]).toMatchObject({ id: "combine", kind: "custom" });
    await answer(h, d!.id, { choice: "combine" });
    const again = await untilItem(h, one.id, (i) => i.state === "running");
    expect(again).toMatchObject({ stage: "assess", proposal: null });
    // Both issues are taken in first, and the plan is written once for all of them.
    expect(again.subject).toMatchObject({ number: 1, also: [{ number: 2 }, { number: 3 }] });
    expect(byNumber(h, a.id, 2)).toBeUndefined();
    await until(() => task(h, one.taskId!).objective.includes("Also issue me/app#3"), 5000);
    expect(task(h, one.taskId!).objective).toContain("Also issue me/app#2");
    expect(task(h, one.taskId!).objective).toContain("Also issue me/app#3");
    // The issues it took in are not selected again.
    await later(h, 16 * MIN);
    expect(byNumber(h, a.id, 2)).toBeUndefined();
    expect(byNumber(h, a.id, 3)).toBeUndefined();
    // Issue 4 took the slot while the first one waited for your answer; issue 5 still waits.
    const five = byNumber(h, a.id, 5)!;
    expect(five.state).toBe("queued");
    // Once the plan is there, it is taken in and the plan is written again.
    review(h, one.taskId!, "Plan\nPIFI_OUTCOME: plan");
    expect(itemOf(h, one.id).state).toBe("needs_you");
    const r = await combine(five.id);
    expect(r.body.subject.also.map((x: { number: number }) => x.number)).toEqual([2, 3, 5]);
    await untilItem(h, one.id, (i) => i.state === "running" && i.stage === "assess");
    const bad = await h.t.admin("POST", `/api/automations/items/${one.id}/combine`, {
      from: one.id,
    });
    expect(bad.status).toBe(400);
  });
});

describe("automation items: where work may be done", () => {
  it("never works on a base branch or an existing remote branch an issue names", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2), issue(3), issue(4)];
    // The project's base is not checked out anywhere, so only the rule itself can refuse it.
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { delivery: { base: "develop" } });
    world.bodies[1] = "**Branch:** `develop`\n\nPlease.";
    world.bodies[2] = "**Branch:** `release`\n\nPlease.";
    world.bodies[3] = "**Branch:** `fresh-work`\n\nPlease.";
    world.heads = { release: sha("9") };
    const a = await automation(h, { recipe: { kind: "prompt" } });
    await h.t.admin("PUT", "/api/settings/automations", { maxConcurrent: 8 });
    // Preview already says so for a branch that is a base or checked out.
    const preview = await h.t.admin("GET", `/api/automations/${a.id}/preview`);
    expect(preview.body.items[0]).toMatchObject({
      state: "held",
      message: "Branch develop is a base branch or belongs to other work",
    });
    expect(preview.body.items[2]).toMatchObject({ state: "would_start" });
    await engine(h).tick();
    expect(byNumber(h, a.id, 1)).toMatchObject({
      state: "held",
      taskId: null,
      hold: {
        code: "branch_conflict",
        message: "Branch develop is a base branch: nothing is done on it",
      },
    });
    expect(byNumber(h, a.id, 2)).toMatchObject({
      state: "held",
      taskId: null,
      hold: { code: "branch_conflict", message: "Branch release already exists on the remote" },
    });
    // A new name is fine, and its first push refuses to extend a branch that appeared meanwhile.
    const three = byNumber(h, a.id, 3)!;
    expect(three).toMatchObject({ state: "running", branch: "fresh-work" });
    await untilRun(h, three.taskId!, "running");
    review(h, three.taskId!, "Done\nPIFI: DONE");
    await untilItem(h, three.id, (i) => i.state === "pr_open");
    expect(world.pushes).toEqual([{ branch: "fresh-work", lease: undefined, absent: true }]);
    // A branch PiFi names itself is checked the same way.
    world.heads["4-issue-4"] = sha("8");
    expect(byNumber(h, a.id, 4)!.branch).toBe("4-issue-4");
  });
});

describe("automation items: a branch an issue names must be new", () => {
  const launches = (h: Harness) => commandsOf(h.host, "dispatch.start");

  it("refuses a declared branch that exists only in the checkout, and does not retry", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2)];
    world.bodies[1] = "**Branch:** `local-only`\n\nPlease.";
    world.local = ["local-only", "2-issue-2"];
    const a = await automation(h, { recipe: { kind: "prompt" } });
    await h.t.admin("PUT", "/api/settings/automations", { maxConcurrent: 8 });
    await engine(h).tick();
    const one = byNumber(h, a.id, 1)!;
    const blocked = await untilItem(h, one.id, (i) => i.state === "needs_you");
    expect(blocked.note).toContain("Branch local-only already exists in this checkout");
    expect(h.t.c.store.tasks.require(one.taskId!).blocked?.reason).toContain("local-only");
    // Refused once, not retried as an infrastructure failure, and nothing was created.
    await new Promise((r) => setTimeout(r, 50));
    const sent = launches(h).filter(
      (c) => "createFrom" in c.workspace && c.workspace.createFrom.branch === "local-only",
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]!.workspace).toMatchObject({ createFrom: { requireNew: true } });
    // A name PiFi made up keeps the default: no option is sent, and an existing branch is reused.
    const two = byNumber(h, a.id, 2)!;
    await untilRun(h, two.taskId!, "running");
    const other = launches(h).find(
      (c) => "createFrom" in c.workspace && c.workspace.createFrom.branch === "2-issue-2",
    )!;
    expect(other.workspace).not.toHaveProperty("createFrom.requireNew");
  });

  it("is not sent to a host that cannot enforce it", async () => {
    const { h, world } = await setup();
    await h.host.close();
    await h.host.open({ features: FEATURES.filter((f) => f !== "workspace.newBranch.v1") });
    world.issues = [issue(1)];
    world.bodies[1] = "**Branch:** `declared`\n\nPlease.";
    const a = await automation(h, { recipe: { kind: "prompt" } });
    await engine(h).tick();
    const one = byNumber(h, a.id, 1)!;
    const blocked = await untilItem(h, one.id, (i) => i.state === "needs_you");
    expect(blocked.note).toContain("cannot check that the branch is new");
    expect(launches(h)).toHaveLength(0);
  });
});

describe("automation items: the project's limit is read when it matters", () => {
  const limit = (h: Harness, body: Record<string, unknown>) =>
    h.t.admin("PATCH", `/api/projects/${h.project.id}`, body);

  it("stops at a plan, or at local commits, when the project is lowered meanwhile", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2)];
    const a = await automation(h);
    await engine(h).tick();
    const one = byNumber(h, a.id, 1)!;
    const two = byNumber(h, a.id, 2)!;
    await untilRun(h, one.taskId!, "running");
    await untilRun(h, two.taskId!, "running");
    // Lowered to plans only while it assesses: the plan is where it stops.
    review(h, two.taskId!, "Plan\nPIFI_OUTCOME: ready");
    expect(itemOf(h, two.id).stage).toBe("implement");
    await limit(h, { delivery: { ceiling: "plan" } });
    review(h, one.taskId!, "Plan\nPIFI_OUTCOME: ready");
    expect(itemOf(h, one.id)).toMatchObject({ state: "prepared", reached: "plan" });
    // Lowered while it implements: the commits stay local, and it says why.
    await limit(h, { delivery: { ceiling: "commit" } });
    review(h, two.taskId!, "Done\nPIFI_OUTCOME: implemented\nPIFI: DONE");
    const kept = await untilItem(h, two.id, (i) => i.state === "committed");
    expect(kept.note).toBe("Not published: this project does not let unattended work publish now");
    expect(world.pushes).toEqual([]);
  });

  it("does not update or fix published work while the project forbids publishing", async () => {
    const { h, world } = await setup();
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    await limit(h, { delivery: { ceiling: "commit" } });
    world.heads = { main: sha("1"), "9-issue-9": HEAD };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    await later(h);
    await later(h);
    expect(commandsOf(h.host, "workspace.rebase")).toEqual([]);
    expect(itemOf(h, item.id)).toMatchObject({
      state: "pr_open",
      head: HEAD,
      pending: [
        { event: "base_moved", message: "This project does not let unattended work publish now" },
      ],
    });
    // Auto-start off for the project holds it back the same way.
    await limit(h, { delivery: { ceiling: "pr" }, automationEnabled: false });
    await later(h);
    expect(commandsOf(h.host, "workspace.rebase")).toEqual([]);
    expect(world.pushes).toHaveLength(1);
    // Allowed again: the waiting update runs.
    await limit(h, { automationEnabled: true });
    await later(h);
    await untilItem(h, item.id, (i) => i.head === sha("d"));
  });

  it("applies the project's limit to pull requests it took over", async () => {
    const { h, world } = await setup();
    await limit(h, { delivery: { ceiling: "commit" } });
    world.mine = [
      {
        number: 7,
        title: "feat: seven",
        url: "https://github.com/me/app/pull/7",
        headRefName: "seven",
        headRefOid: sha("7"),
        baseRefName: "main",
        isDraft: false,
        closes: [],
      },
    ];
    world.head = sha("7");
    const a = await automation(h, { sources: [{ kind: "branches" }] });
    await engine(h).tick();
    const [item] = items(h, a.id);
    expect(item).toMatchObject({ state: "pr_open", branch: "seven" });
    world.heads = { main: sha("1"), seven: sha("7") };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    await later(h);
    await later(h);
    expect(commandsOf(h.host, "workspace.rebase")).toEqual([]);
    expect(world.pushes).toEqual([]);
  });
});

// The smart fake does not report an active policy bridge; a real host does so before
// a session can receive another automation prompt.
function protectSession(h: Harness, sessionId: string) {
  const session = h.t.c.store.sessions.require(sessionId);
  const nativeSessionId = session.nativeHandle!.sessionId;
  h.t.c.store.putSession({
    ...session,
    connectivity: "connected",
    bridge: {
      version: 1,
      runtimeId: "runtime",
      controllerEpoch: "controller-epoch",
      nativeSessionId,
      agentTools: true,
      messageDelivery: true,
      policyState: "active",
      policyPhases: ["tool_call", "request"],
    },
  });
  requireService(h.t.c.ctx, "policies").bindBoundary(
    { authenticatedHostId: session.hostId, sessionId, nativeSessionId, runtimeId: "runtime" },
    {
      cwd: session.cwd,
      cwdReal: session.cwd,
      workspaceRoot: session.cwd,
      workspaceRootReal: session.cwd,
    },
  );
}

// A short window containing the harness clock, including when it straddles midnight.
function currentStartWindow(now: number) {
  const minute = Math.floor(now / MIN);
  const hhmm = (n: number) => {
    const m = ((n % 1440) + 1440) % 1440;
    return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  };
  return { start: hhmm(minute - 1), end: hhmm(minute + 1), timezone: "UTC" };
}

describe("automation items: later stages keep to the limits", () => {
  it("continues an approved plan after start hours while new work waits", async () => {
    const { h, world } = await setup();
    const activeHours = currentStartWindow(h.t.clock.now);
    world.issues = [issue(1)];
    const a = await automation(h, {
      gates: { implement: "ask" },
      limits: {
        maxConcurrent: 1,
        activeHours,
      },
    });
    await engine(h).tick();
    const one = byNumber(h, a.id, 1)!;
    const assessment = await untilRun(h, one.taskId!, "running");
    protectSession(h, itemOf(h, one.id).sessionId!);
    review(h, one.taskId!, "Plan\nPIFI_OUTCOME: ready");
    const gated = await untilItem(h, one.id, (i) => i.state === "gated");
    // Outside the window, approval continues the existing task, not a new start.
    h.t.clock.advance(16 * MIN);
    await h.host.close();
    await h.host.open({ features: FEATURES });
    world.issues.push(issue(2));
    await engine(h).tick();
    const two = byNumber(h, a.id, 2)!;
    const response = await answer(h, gated.decisionId!, { choice: "continue" });
    expect(response.status).toBe(200);
    const implementing = await untilItem(
      h,
      one.id,
      (i) => i.state === "running" && i.stage === "implement",
    );
    expect(implementing.taskId).toBe(one.taskId);
    await until(() => task(h, one.taskId!).currentRunId !== assessment.id, 5000);
    await untilRun(h, one.taskId!, "running");
    await engine(h).tick();
    expect(itemOf(h, two.id)).toMatchObject({
      state: "queued",
      taskId: null,
      waitReason: { code: "outside_hours" },
    });
  });

  it("keeps an after-hours approval queued until a busy slot frees", async () => {
    const { h, world } = await setup();
    const activeHours = currentStartWindow(h.t.clock.now);
    world.issues = [issue(1), issue(2), issue(3)];
    const a = await automation(h, {
      gates: { implement: "ask" },
      limits: { maxConcurrent: 1, activeHours },
    });
    await engine(h).tick();
    const one = byNumber(h, a.id, 1)!;
    const two = byNumber(h, a.id, 2)!;
    const three = byNumber(h, a.id, 3)!;
    const assessment = await untilRun(h, one.taskId!, "running");
    protectSession(h, itemOf(h, one.id).sessionId!);
    review(h, one.taskId!, "Plan\nPIFI_OUTCOME: ready");
    const gated = await untilItem(h, one.id, (i) => i.state === "gated");
    await untilItem(h, two.id, (i) => i.state === "running");
    await untilRun(h, itemOf(h, two.id).taskId!, "running");
    h.t.clock.advance(16 * MIN);
    await h.host.close();
    await h.host.open({ features: FEATURES });
    expect((await answer(h, gated.decisionId!, { choice: "continue" })).status).toBe(200);
    await untilItem(h, one.id, (i) => i.state === "queued");
    await engine(h).tick();
    expect(itemOf(h, one.id)).toMatchObject({
      gateStage: "implement",
      waitReason: { code: "concurrency" },
    });
    review(h, itemOf(h, two.id).taskId!, "Nothing\nPIFI_OUTCOME: no_change");
    const continued = await untilItem(
      h,
      one.id,
      (i) => i.state === "running" && i.stage === "implement",
    );
    expect(continued).toMatchObject({ taskId: one.taskId, gateStage: null });
    await until(() => task(h, one.taskId!).currentRunId !== assessment.id, 5000);
    await untilRun(h, one.taskId!, "running");
    expect(itemOf(h, three.id)).toMatchObject({ state: "queued", taskId: null });
    expect((await decisions(h)).filter((d) => d.requester.id === one.id)).toEqual([]);
  });
  it("has a fix and a confirmed plan wait for a free slot", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1)];
    const a = await automation(h, { gates: { implement: "ask" }, limits: { maxConcurrent: 1 } });
    // One published item, then a second that keeps the only slot busy.
    await engine(h).tick();
    const one = byNumber(h, a.id, 1)!;
    await untilRun(h, one.taskId!, "running");
    review(h, one.taskId!, "Plan\nPIFI_OUTCOME: ready");
    const [d1] = await decisions(h);
    await answer(h, d1!.id, { choice: "continue" });
    await untilItem(h, one.id, (i) => i.stage === "implement" && i.state === "running");
    review(h, one.taskId!, "Done\nPIFI_OUTCOME: implemented\nPIFI: DONE");
    await untilItem(h, one.id, (i) => i.state === "pr_open");
    world.issues.push(issue(2), issue(3));
    await later(h, 16 * MIN);
    const two = byNumber(h, a.id, 2)!;
    const three = byNumber(h, a.id, 3)!;
    await untilRun(h, two.taskId!, "running");
    // Its plan is ready and waits for you: the slot goes to the next item.
    review(h, two.taskId!, "Plan\nPIFI_OUTCOME: ready");
    await untilItem(h, three.id, (i) => i.state === "running");
    // You let the plan go ahead while the slot is taken: it waits, with your go-ahead kept.
    const d2 = (await decisions(h)).find((d) => d.requester.id === two.id)!;
    await answer(h, d2.id, { choice: "continue" });
    await untilItem(h, two.id, (i) => i.state === "queued");
    expect(itemOf(h, two.id)).toMatchObject({
      gateStage: "implement",
      waitReason: { code: "concurrency" },
    });
    // The published item's checks fail: the fix waits for a slot too.
    world.checks = "fail";
    await later(h);
    expect(itemOf(h, one.id)).toMatchObject({
      state: "pr_open",
      pending: [{ event: "checks_failed", message: "Waiting for a free slot" }],
    });
    // The slot frees: the confirmed plan is implemented on its own task, not asked again.
    await untilRun(h, itemOf(h, three.id).taskId!, "running");
    review(h, itemOf(h, three.id).taskId!, "Nothing\nPIFI_OUTCOME: no_change");
    const implementing = await untilItem(h, two.id, (i) => i.state === "running");
    expect(implementing).toMatchObject({ stage: "implement", gateStage: null, taskId: two.taskId });
  });
});

describe("automation items: protected paths", () => {
  it("checks what a fix adds before pushing it, and puts the branch back", async () => {
    const { h, world } = await setup();
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, {
      delivery: { protectedPaths: [".github/"] },
    });
    world.issues = [issue(1)];
    const a = await automation(h);
    const item = await opened(h, a.id, 1);
    expect(world.diffBases).toEqual(["main"]);
    world.checks = "fail";
    await later(h);
    await untilItem(h, item.id, (i) => i.stage === "fix");
    // The fix "makes the checks pass" by editing the workflow.
    world.diffFiles = [".github/workflows/ci.yml"];
    world.head = sha("f");
    review(h, item.taskId!, "Fixed\nPIFI_OUTCOME: implemented\nPIFI: DONE");
    const left = await untilItem(h, item.id, (i) => i.blocked !== null);
    // Only the commits added since what was published are looked at.
    expect(world.diffBases.at(-1)).toBe(HEAD);
    expect(left).toMatchObject({ state: "pr_open", head: HEAD, blocked: { code: "fix_failed" } });
    expect(left.blocked!.message).toContain("Touches protected paths (.github/workflows/ci.yml)");
    expect(world.pushes).toHaveLength(1);
    expect(commandsOf(h.host, "workspace.restore").at(-1)).toMatchObject({ to: HEAD });
  });

  it("does not publish an update of work that touches them", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1)];
    const a = await automation(h);
    const item = await opened(h, a.id, 1);
    // Protected after it was published (or work that was taken over and never checked).
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, {
      delivery: { protectedPaths: ["src/"] },
    });
    world.heads = { main: sha("1"), "1-issue-1": HEAD };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    await later(h);
    const blocked = await untilItem(h, item.id, (i) => i.blocked !== null);
    expect(blocked).toMatchObject({
      state: "pr_open",
      head: HEAD,
      blocked: { code: "protected", message: "Touches protected paths (src/a.ts)" },
    });
    expect(world.pushes).toHaveLength(1);
    expect(world.head).toBe(HEAD);
  });
});

describe("automation items: events and reactions", () => {
  it("updates a pull request when its base moves, at the project's pace", async () => {
    const { h, world } = await setup({ checks: ["pnpm test"] });
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    expect(item.branch).toBe("9-issue-9");
    world.heads = { main: sha("1"), "9-issue-9": HEAD };
    world.rebase = { status: "current", base: sha("1") };
    await later(h);
    await untilItem(h, item.id, (i) => i.baseHead === sha("1"));
    expect(world.pushes).toHaveLength(1);

    // The base moves: inside the project's interval it waits, unless a conflict is predicted.
    world.heads.main = sha("2");
    world.rebase = { status: "rebased", head: sha("d"), base: sha("2") };
    world.conflicts = [];
    await later(h);
    expect(itemOf(h, item.id).pending).toMatchObject([
      {
        event: "base_moved",
        message: expect.stringMatching(/^Next update after \d\d:\d\d UTC$/),
        until: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      },
    ]);
    await later(h, 6 * 60 * MIN);
    const updated = await untilItem(h, item.id, (i) => i.head === sha("d"));
    expect(updated).toMatchObject({
      state: "pr_open",
      baseHead: sha("2"),
      pending: [],
      blocked: null,
      checks: { state: "pending" },
    });
    const rebase = commandsOf(h.host, "workspace.rebase").at(-1)!;
    expect(rebase).toMatchObject({ branch: "9-issue-9", onto: "main", upstream: sha("1") });
    expect(commandsOf(h.host, "checks.run").at(-1)!.commands).toEqual(["pnpm test"]);
    // It replaces exactly the head that was on the remote.
    expect(world.pushes.at(-1)).toEqual({ branch: "9-issue-9", lease: HEAD });

    world.heads = { main: sha("3"), "9-issue-9": sha("d") };
    world.rebase = { status: "rebased", head: sha("e"), base: sha("3") };
    world.conflicts = ["src/a.ts"];
    await later(h);
    await untilItem(h, item.id, (i) => i.head === sha("e"));
  });

  it("leaves a branch as it was when the update conflicts, and tries a new base", async () => {
    const { h, world } = await setup();
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    world.heads = { main: sha("1"), "9-issue-9": HEAD };
    world.rebase = { status: "conflict", base: sha("1"), files: ["src/a.ts"] };
    await later(h);
    const blocked = await untilItem(h, item.id, (i) => i.blocked !== null);
    expect(blocked).toMatchObject({
      state: "pr_open",
      head: HEAD,
      baseHead: null,
      pending: [],
      blocked: { code: "conflict", message: "Conflicts with main", files: ["src/a.ts"] },
    });
    expect(world.pushes).toHaveLength(1);
    const activity = engine(h).activity({ since: new Date(h.t.clock.now).toISOString() });
    expect(activity.items.map((i) => i.id)).toContain(item.id);
    const before = commandsOf(h.host, "workspace.rebase").length;
    await later(h);
    await later(h);
    expect(commandsOf(h.host, "workspace.rebase")).toHaveLength(before);
    // The base moved on: it is tried again.
    world.heads.main = sha("2");
    world.rebase = { status: "rebased", head: sha("d"), base: sha("2") };
    await later(h);
    await untilItem(h, item.id, (i) => i.head === sha("d") && i.blocked === null);
    // The host follows the local base when the work was built on it: the remote tip that moved is
    // dealt with, is not raised again, and the item says which base it follows.
    world.heads = { main: sha("3"), "9-issue-9": sha("d") };
    world.rebase = { status: "current", base: sha("9"), remote: sha("3") };
    await later(h, 7 * 60 * MIN);
    const local = await untilItem(h, item.id, (i) => i.baseHead === sha("9"));
    expect(local).toMatchObject({
      pending: [],
      blocked: null,
      note: "Follows the local main, which differs from the remote",
    });
    const calls = commandsOf(h.host, "workspace.rebase").length;
    await later(h);
    await later(h);
    expect(commandsOf(h.host, "workspace.rebase")).toHaveLength(calls);
    expect(itemOf(h, item.id).pending).toEqual([]);
  });

  it("does not push or come back when its pull request ends during an update", async () => {
    const { h, world } = await setup({ checks: ["pnpm test"] });
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    world.heads = { main: sha("1"), "9-issue-9": HEAD };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    let release = () => {};
    world.checksGate = new Promise((r) => {
      release = r;
    });
    await later(h);
    await untilItem(h, item.id, (i) => i.state === "refreshing");
    await until(() => commandsOf(h.host, "checks.run").length > 0, 5000);
    // You close the pull request while the project's checks still run.
    world.prState = "CLOSED";
    await later(h, 16 * MIN);
    expect(itemOf(h, item.id).state).toBe("rejected");
    release();
    await until(() => commandsOf(h.host, "workspace.restore").length > 0, 5000);
    expect(commandsOf(h.host, "workspace.restore").at(-1)).toMatchObject({ to: HEAD });
    await later(h);
    expect(world.pushes).toHaveLength(1);
    expect(itemOf(h, item.id)).toMatchObject({
      state: "rejected",
      head: HEAD,
      restoreHead: null,
      pending: [],
    });
    expect(task(h, item.taskId!).state).toBe("canceled");
  });

  it("does not push from under a session that started during the update's checks", async () => {
    const { h, world } = await setup({ checks: ["pnpm test"] });
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    world.heads = { main: sha("1"), "9-issue-9": HEAD };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    let release = () => {};
    world.checksGate = new Promise((r) => {
      release = r;
    });
    await later(h);
    await until(() => commandsOf(h.host, "checks.run").length > 0, 5000);
    const { store } = h.t.c;
    store.putSession({ ...store.sessions.require(item.sessionId!), runtime: "running" });
    release();
    const back = await untilItem(h, item.id, (i) => i.state === "pr_open");
    expect(back).toMatchObject({
      head: HEAD,
      pending: [{ event: "base_moved", message: "A session is working in its worktree" }],
    });
    expect(world.pushes).toHaveLength(1);
    expect(world.head).toBe(HEAD);
  });

  it("picks up publishing and updates a restart interrupted once the host is back", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2)];
    const a = await automation(h, { recipe: { kind: "prompt" } });
    const one = await (async () => {
      await engine(h).tick();
      const i = byNumber(h, a.id, 1)!;
      await untilRun(h, i.taskId!, "running");
      await untilRun(h, byNumber(h, a.id, 2)!.taskId!, "running");
      review(h, i.taskId!, "Done\nPIFI: DONE");
      return untilItem(h, i.id, (x) => x.state === "pr_open");
    })();
    const two = byNumber(h, a.id, 2)!;
    const { store } = h.t.c;
    // As a restart leaves them: one mid-publish, one mid-update, and the host not connected yet.
    await h.host.close();
    review(h, two.taskId!, "Done\nPIFI: DONE");
    expect(itemOf(h, two.id).state).toBe("delivering");
    store.automationItems.upsert({
      ...itemOf(h, one.id),
      state: "refreshing",
      resumeState: "pr_open",
      restoreHead: sha("a"),
      pending: [{ event: "base_moved", since: store.nowIso(), message: null, until: null }],
    });
    await engine(h).tick();
    await engine(h).tick();
    expect(itemOf(h, two.id)).toMatchObject({ state: "delivering", note: null });
    expect(itemOf(h, one.id)).toMatchObject({ state: "refreshing", restoreHead: sha("a") });
    // The host is back: the update is put back from its restore point, publishing goes on.
    await h.host.open({ features: FEATURES });
    await engine(h).tick();
    await untilItem(h, two.id, (i) => i.state === "pr_open");
    const back = await untilItem(h, one.id, (i) => i.state === "pr_open");
    expect(commandsOf(h.host, "workspace.restore")).toMatchObject([{ to: sha("a") }]);
    expect(back).toMatchObject({ restoreHead: null, blocked: null });
    // The update is tried again at the project's pace.
    expect(back.pending[0]).toMatchObject({ event: "base_moved" });
    expect(back.refreshedAt).toBeTruthy();
  });

  it("checks the pull request itself right before it publishes an update", async () => {
    const { h, world } = await setup();
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    // Merged a moment ago: the 15-minute poll has not seen it, the update would push over it.
    world.heads = { main: sha("1"), "9-issue-9": HEAD };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    world.onRebase = () => {
      world.prState = "MERGED";
    };
    await later(h);
    await untilItem(h, item.id, (i) => i.state === "merged");
    expect(world.pushes).toHaveLength(1);
    expect(commandsOf(h.host, "workspace.restore")).toHaveLength(1);
  });

  it("ends nothing and moves no task while dispatch is paused", async () => {
    const { h, world } = await setup();
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.prState = "MERGED";
    await later(h, 16 * MIN);
    expect(itemOf(h, item.id).state).toBe("pr_open");
    expect(task(h, item.taskId!).state).toBe("review");
    await h.t.admin("POST", "/api/dispatch/pause", { paused: false });
    await later(h, 16 * MIN);
    expect(itemOf(h, item.id).state).toBe("merged");
  });

  it("ignores another pull request on a branch of the same name", async () => {
    const { h, world } = await setup();
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    world.prNumber = 7;
    world.prState = "CLOSED";
    await later(h, 16 * MIN);
    expect(itemOf(h, item.id).state).toBe("pr_open");
    world.prNumber = item.pullRequest!.number;
    await later(h, 16 * MIN);
    expect(itemOf(h, item.id).state).toBe("rejected");
  });

  it("waits while someone is in the worktree, and asks first when told to", async () => {
    const { h, world } = await setup();
    world.issues = [issue(9)];
    const a = await automation(h, { gates: { refresh: "ask" } });
    const item = await opened(h, a.id, 9);
    const { store } = h.t.c;
    const session = store.sessions.require(item.sessionId!);
    store.putSession({ ...session, runtime: "running" });
    world.heads = { main: sha("1"), "9-issue-9": HEAD };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    await later(h);
    expect(itemOf(h, item.id).pending[0]).toMatchObject({
      event: "base_moved",
      message: "A session is working in its worktree",
    });
    store.putSession({ ...store.sessions.require(session.id), runtime: "idle" });
    await later(h);
    expect(itemOf(h, item.id)).toMatchObject({
      state: "gated",
      gateStage: "refresh",
      resumeState: "pr_open",
    });
    const [d] = await decisions(h);
    expect(d!.title).toBe("Update it from its base: Issue 9");
    // Skip: not for this base; asked again when it moves on.
    await answer(h, d!.id, { choice: "skip" });
    await untilItem(h, item.id, (i) => i.state === "pr_open");
    await later(h);
    expect(itemOf(h, item.id)).toMatchObject({ state: "pr_open", pending: [] });
    world.heads.main = sha("2");
    await later(h);
    const [next] = await decisions(h);
    // You answer hours later, with its session at work again: the go-ahead is kept, and the
    // update still waits for the worktree instead of rebasing under the session.
    store.putSession({ ...store.sessions.require(session.id), runtime: "running" });
    const rebases = commandsOf(h.host, "workspace.rebase").length;
    await answer(h, next!.id, { choice: "continue" });
    await untilItem(h, item.id, (i) => i.state === "pr_open");
    await later(h);
    expect(commandsOf(h.host, "workspace.rebase")).toHaveLength(rebases);
    expect(itemOf(h, item.id)).toMatchObject({
      state: "pr_open",
      head: HEAD,
      gateStage: "refresh",
      pending: [{ event: "base_moved", message: "A session is working in its worktree" }],
    });
    expect(await decisions(h)).toEqual([]);
    store.putSession({ ...store.sessions.require(session.id), runtime: "idle" });
    await later(h);
    const done = await untilItem(h, item.id, (i) => i.head === sha("d") && i.state === "pr_open");
    expect(done.gateStage).toBeNull();
    expect(await decisions(h)).toEqual([]);
  });

  it("has the agent fix checks that fail after an update", async () => {
    const { h, world } = await setup({ checks: ["pnpm test"] });
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    world.heads = { main: sha("1"), "9-issue-9": HEAD };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    h.state.checkExit["pnpm test"] = 1;
    await later(h);
    const fixing = await untilItem(h, item.id, (i) => i.stage === "fix");
    expect(fixing).toMatchObject({
      state: "running",
      resumeState: "pr_open",
      restoreHead: HEAD,
      fixes: 1,
      head: HEAD,
    });
    expect(world.pushes).toHaveLength(1);
    const t = task(h, item.taskId!);
    expect(t.objective).toContain("it was rebased onto the new `main`");
    expect(t.objective).toContain("pnpm test failed");
    world.head = sha("f");
    review(h, t.id, "Fixed\nPIFI_OUTCOME: implemented\nPIFI: DONE");
    const fixed = await untilItem(h, item.id, (i) => i.state === "pr_open");
    expect(fixed).toMatchObject({
      head: sha("f"),
      baseHead: sha("1"),
      restoreHead: null,
      blocked: null,
    });
    expect(world.pushes.at(-1)).toEqual({ branch: "9-issue-9", lease: HEAD });
  });

  it("puts the branch back when the fix does not make it", async () => {
    const { h, world } = await setup({ checks: ["pnpm test"] });
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    world.heads = { main: sha("1"), "9-issue-9": HEAD };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    h.state.checkExit["pnpm test"] = 1;
    await later(h);
    await untilItem(h, item.id, (i) => i.stage === "fix");
    const { store } = h.t.c;
    store.tx(() => {
      const t = store.tasks.require(item.taskId!);
      saveRun(h.t.c.ctx, store.runs.require(t.currentRunId!), { state: "failed" });
      putTaskState(h.t.c.ctx, t, "in_progress", { blocked: { reason: "Checks still fail" } });
    });
    const left = await untilItem(h, item.id, (i) => i.blocked !== null);
    expect(left).toMatchObject({
      state: "pr_open",
      head: HEAD,
      baseHead: null,
      restoreHead: null,
      blocked: { code: "fix_failed" },
    });
    expect(left.blocked!.message).toContain("Not updated from its base");
    expect(commandsOf(h.host, "workspace.restore").at(-1)).toMatchObject({ to: HEAD });
    expect(world.head).toBe(HEAD);
    expect(world.pushes).toHaveLength(1);
    // The same base is not tried again.
    const before = commandsOf(h.host, "workspace.rebase").length;
    await later(h);
    expect(commandsOf(h.host, "workspace.rebase")).toHaveLength(before);
  });

  it("puts back a fix on the pushed commit that is canceled, so no update publishes it", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1)];
    const a = await automation(h);
    const item = await opened(h, a.id, 1);
    world.checks = "fail";
    await later(h);
    const fixing = await untilItem(h, item.id, (i) => i.stage === "fix");
    expect(fixing.restoreHead).toBe(HEAD);
    // The agent committed something, then you cancel the fix.
    world.head = sha("f");
    await h.t.admin("POST", `/api/tasks/${item.taskId}/move`, { to: "canceled", confirm: true });
    const left = await untilItem(h, item.id, (i) => i.blocked !== null);
    expect(left).toMatchObject({
      state: "pr_open",
      head: HEAD,
      restoreHead: null,
      blocked: { code: "fix_failed" },
    });
    expect(commandsOf(h.host, "workspace.restore").at(-1)).toMatchObject({ to: HEAD });
    expect(world.head).toBe(HEAD);
    expect(world.pushes).toHaveLength(1);
  });

  it("fixes failing checks while an update waits for the project's interval", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1)];
    const a = await automation(h);
    const item = await opened(h, a.id, 1);
    world.heads = { main: sha("1"), "1-issue-1": HEAD };
    world.rebase = { status: "current", base: sha("1") };
    await later(h);
    await untilItem(h, item.id, (i) => i.baseHead === sha("1"));
    // The base moves again inside the interval (the update waits), then the checks fail.
    world.heads.main = sha("2");
    world.conflicts = [];
    await later(h);
    expect(itemOf(h, item.id).pending).toMatchObject([{ event: "base_moved" }]);
    world.checks = "fail";
    h.t.c.store.setSetting(`automationChecked:checks:${item.id}`, null);
    await later(h);
    const fixing = await untilItem(h, item.id, (i) => i.stage === "fix" && i.state === "running");
    expect(fixing.pending).toMatchObject([{ event: "base_moved" }]);
  });

  it("fixes red checks on the pushed commit, or flags them when told not to", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2)];
    const fix = await automation(h, {
      sources: [{ kind: "issues", since: "all", statuses: ["Todo"], labels: ["a"] }],
    });
    const flag = await automation(h, {
      name: "Flag",
      sources: [{ kind: "issues", since: "all", statuses: ["Todo"], labels: ["b"] }],
      reactions: { checksFailed: "off", baseMoved: "off" },
    });
    world.issues = [issue(1, { labels: ["a"] }), issue(2, { labels: ["b"] })];
    const one = await opened(h, fix.id, 1);
    const two = await opened(h, flag.id, 2);
    world.checks = "fail";
    await later(h);
    const fixing = await untilItem(h, one.id, (i) => i.stage === "fix");
    expect(fixing).toMatchObject({ state: "running", fixes: 1, restoreHead: HEAD });
    expect(task(h, one.taskId!).objective).toContain("1 of 2 checks fail on commit");
    // A flaky failure is run again, and is not called passing before it has passed.
    expect(task(h, one.taskId!).objective).toContain("run the failed job again");
    expect(task(h, one.taskId!).objective).toContain("`PIFI_OUTCOME: plan` when they still fail");
    expect(itemOf(h, two.id)).toMatchObject({
      state: "pr_open",
      blocked: { code: "checks_failed", message: "Its checks fail" },
    });
    // The fix is pushed as new commits, and the checks are read again.
    world.head = sha("f");
    world.checks = "pass";
    review(h, one.taskId!, "Fixed\nPIFI_OUTCOME: implemented\nPIFI: DONE");
    const fixed = await untilItem(h, one.id, (i) => i.state === "pr_open");
    expect(fixed).toMatchObject({ head: sha("f"), checks: { state: "pending" } });
    expect(world.pushes.at(-1)).toEqual({ branch: "1-issue-1", lease: undefined });
    await later(h);
    expect(itemOf(h, one.id)).toMatchObject({ checks: { state: "pass" }, fixes: 0 });
  });

  it("takes over your open pull requests and keeps them current", async () => {
    const { h, world } = await setup();
    world.mine = [
      {
        number: 7,
        title: "feat: seven",
        url: "https://github.com/me/app/pull/7",
        headRefName: "seven",
        headRefOid: sha("7"),
        baseRefName: "main",
        isDraft: false,
        closes: [{ nodeId: "I_70", number: 70, title: "Seventy", url: "https://x/70" }],
      },
    ];
    world.head = sha("7");
    world.issues = [issue(70, { branches: ["seven"] })];
    const a = await automation(h, {
      sources: [{ kind: "issues", since: "all", statuses: ["Todo"] }, { kind: "branches" }],
    });
    expect(a.summary).toBe(
      "When an issue is opted in or you have a pull request open (checked every 15 min)",
    );
    await engine(h).tick();
    expect(engine(h).activity({ since: "1970-01-01T00:00:00Z" }).errors).toEqual([]);
    const [item, ...rest] = items(h, a.id);
    expect(rest).toEqual([]);
    expect(item).toMatchObject({
      key: "branch:seven",
      aliases: ["issue:I_70"],
      state: "pr_open",
      level: "pr",
      reached: "pr",
      branch: "seven",
      base: "main",
      head: sha("7"),
      taskId: null,
      pullRequest: { number: 7, draft: false },
      subject: { kind: "issue", number: 70 },
    });
    // The same pull request again is the same item.
    await later(h, 16 * MIN);
    expect(items(h, a.id)).toHaveLength(1);
    world.heads = { main: sha("1"), seven: sha("7") };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    await later(h);
    const updated = await untilItem(h, item!.id, (i) => i.head === sha("d"));
    expect(updated).toMatchObject({ state: "pr_open", baseHead: sha("1") });
    expect(commandsOf(h.host, "workspace.create").at(-1)).toMatchObject({ branch: "seven" });
    expect(world.pushes).toEqual([{ branch: "seven", lease: sha("7") }]);
    world.prState = "MERGED";
    await later(h, 16 * MIN);
    expect(itemOf(h, item!.id).state).toBe("merged");
  });

  it("watches every branch of a project, however many there are", async () => {
    const { h, world } = await setup();
    world.mine = Array.from({ length: 55 }, (_, n) => ({
      number: 100 + n,
      title: `pr ${n}`,
      url: `https://github.com/me/app/pull/${100 + n}`,
      headRefName: `b-${n}`,
      headRefOid: sha("7"),
      baseRefName: "main",
      isDraft: false,
      closes: [],
    }));
    const asked: string[][] = [];
    const provider = requireService(h.t.c.ctx, "catalog").provider!;
    const real = provider.branchHeads!.bind(provider);
    provider.branchHeads = async (c, input) => {
      asked.push(input.branches);
      return real(c, input);
    };
    const a = await automation(h, { sources: [{ kind: "branches" }] });
    await engine(h).tick();
    expect(items(h, a.id)).toHaveLength(55);
    await later(h);
    expect(asked.every((b) => b.length <= 50)).toBe(true);
    expect(new Set(asked.flat()).size).toBe(56);
  });

  /** Issue 2 stacked on issue 1, both with an open pull request. */
  async function stack() {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2)];
    world.bodies[2] = "**Base:** `1-issue-1`\n\nBuilds on the first.";
    const a = await automation(h);
    await engine(h).tick();
    const two = byNumber(h, a.id, 2)!;
    expect(itemOf(h, two.id)).toMatchObject({
      state: "queued",
      parent: { branch: "1-issue-1" },
      waitReason: { code: "stacked" },
    });
    const one = await opened(h, a.id, 1);
    world.mergeBases = { "1-issue-1": sha("b") };
    await later(h, MIN);
    const child = await untilItem(h, two.id, (i) => i.state === "running");
    expect(child).toMatchObject({ base: "main", parent: { itemId: one.id, branch: "1-issue-1" } });
    // (Found by its branch: the parent's own later runs also dispatch. The item is running
    // once its task is dispatched; the start reaches the host a moment later.)
    const starts = () =>
      commandsOf(h.host, "dispatch.start").flatMap((c) =>
        "createFrom" in c.workspace ? [c.workspace.createFrom] : [],
      );
    await until(() => starts().some((c) => c.branch === "2-issue-2"), 5000);
    expect(starts().find((c) => c.branch === "2-issue-2")).toMatchObject({ base: "1-issue-1" });
    await untilRun(h, child.taskId!, "running");
    review(h, child.taskId!, "Plan\nPIFI_OUTCOME: ready");
    review(h, child.taskId!, "Done\nPIFI_OUTCOME: implemented\nPIFI: DONE");
    const stacked = await untilItem(h, two.id, (i) => i.state === "pr_open");
    return { h, world, one, stacked };
  }

  it("stacks work on other work, and moves it down when that lands", async () => {
    const { h, world, one, stacked } = await stack();
    // Where it left its parent was remembered when it was published.
    expect(stacked.baseHead).toBe(sha("b"));
    // The parent lands: the child points at the base and is rebuilt on it.
    world.prFor = { "1-issue-1": { state: "MERGED" }, "2-issue-2": { base: "1-issue-1" } };
    world.heads = { main: sha("1"), "2-issue-2": HEAD };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    await later(h, 16 * MIN);
    expect(itemOf(h, one.id).state).toBe("merged");
    expect(world.retargets).toEqual([{ number: stacked.pullRequest!.number, base: "main" }]);
    world.prFor["2-issue-2"] = { base: "main" };
    const moved = await untilItem(h, stacked.id, (i) => i.head === sha("d"));
    expect(moved).toMatchObject({ parent: null, state: "pr_open", baseHead: sha("1") });
    // Only its own commits are replayed onto the base: not the parent's, which landed squashed.
    expect(commandsOf(h.host, "workspace.rebase").at(-1)).toMatchObject({
      onto: "main",
      upstream: sha("b"),
    });
  });

  it("leaves a pull request you pointed elsewhere yourself where it points", async () => {
    const { h, world, one, stacked } = await stack();
    world.prFor = { "1-issue-1": { state: "MERGED" }, "2-issue-2": { base: "release" } };
    await later(h, 16 * MIN);
    await untilItem(h, one.id, (i) => i.state === "merged");
    await untilItem(h, stacked.id, (i) => i.parent === null);
    expect(world.retargets).toEqual([]);
  });

  it("moves a stacked pull request down only when the publish hours are open", async () => {
    const { h, world, one, stacked } = await stack();
    const { hours, opens } = tomorrowOnly(h);
    await setPublishHours(h, hours);
    // The parent lands while the hours are closed: nothing is retargeted and nothing moves.
    world.prFor = { "1-issue-1": { state: "MERGED" }, "2-issue-2": { base: "1-issue-1" } };
    world.heads = { main: sha("1"), "2-issue-2": HEAD };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    await later(h, 16 * MIN);
    await untilItem(h, one.id, (i) => i.state === "merged");
    await later(h, 16 * MIN);
    expect(world.retargets).toEqual([]);
    expect(itemOf(h, stacked.id).parent).toMatchObject({ branch: "1-issue-1" });
    expect(commandsOf(h.host, "workspace.rebase")).toEqual([]);
    // They open: it is moved down, and then rebuilt on the base.
    h.t.clock.now = opens + 60 * MIN;
    world.prFor["2-issue-2"] = { base: "1-issue-1" };
    await engine(h).tick();
    await untilItem(h, stacked.id, (i) => i.parent === null);
    expect(world.retargets).toEqual([{ number: stacked.pullRequest!.number, base: "main" }]);
    world.prFor["2-issue-2"] = { base: "main" };
    await later(h, 16 * MIN);
    await untilItem(h, stacked.id, (i) => i.head === sha("d"));
  });
});

/** Publish hours that are closed today and open all day tomorrow (UTC), and when they open. */
function tomorrowOnly(h: Harness) {
  const t = new Date(h.t.clock.now);
  // Leave the tests' deliberate advances on the closed day even near UTC midnight.
  t.setUTCHours(12, 0, 0, 0);
  if (t.getTime() < h.t.clock.now) t.setUTCDate(t.getUTCDate() + 1);
  h.t.clock.now = t.getTime();
  return {
    hours: {
      timezone: "UTC",
      spans: [{ days: [(t.getUTCDay() + 1) % 7], start: "00:00", end: "24:00" }],
    },
    opens: Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 1),
  };
}

const setPublishHours = (h: Harness, publishHours: unknown) =>
  h.t.admin("PATCH", `/api/projects/${h.project.id}`, { delivery: { publishHours } });

describe("automation items: publish hours", () => {
  it("holds publishing until the project's publish hours open", async () => {
    const { h, world } = await setup();
    const { hours, opens } = tomorrowOnly(h);
    expect((await setPublishHours(h, hours)).status).toBe(200);
    world.issues = [issue(9)];
    const a = await automation(h);
    await engine(h).tick();
    const item = byNumber(h, a.id, 9)!;
    await untilRun(h, item.taskId!, "running");
    review(h, item.taskId!, "Plan\nPIFI_OUTCOME: ready");
    review(h, item.taskId!, "Done\nPIFI_OUTCOME: implemented\nPIFI: DONE");
    // The work is done and committed; nothing is visible on the provider yet.
    const waiting = await untilItem(
      h,
      item.id,
      (i) => i.waitReason?.code === "outside_publish_hours",
    );
    expect(waiting.state).toBe("delivering");
    expect(waiting.waitReason?.message).toMatch(
      /^Publishes \w{3} 00:00 \(00:00-24:00|^Publishes \w{3} 00:00 \(/,
    );
    await later(h, MIN);
    await later(h, MIN);
    expect(world.pushes).toEqual([]);
    expect(itemOf(h, item.id).state).toBe("delivering");
    // The hours open: it is published, and the reason goes.
    h.t.clock.now = opens + 60 * MIN;
    await engine(h).tick();
    const open = await untilItem(h, item.id, (i) => i.state === "pr_open");
    expect(open.waitReason).toBeNull();
    expect(world.pushes).toHaveLength(1);
  });

  it("frees the slot of work that waits for publish hours, so local work goes on", async () => {
    const { h, world } = await setup();
    const { hours } = tomorrowOnly(h);
    await setPublishHours(h, hours);
    world.issues = [issue(9), issue(10)];
    const a = await automation(h, { limits: { maxConcurrent: 1 } });
    await engine(h).tick();
    const first = [byNumber(h, a.id, 9)!, byNumber(h, a.id, 10)!].find((i) => i.taskId)!;
    await untilRun(h, first.taskId!, "running");
    review(h, first.taskId!, "Plan\nPIFI_OUTCOME: ready");
    review(h, first.taskId!, "Done\nPIFI_OUTCOME: implemented\nPIFI: DONE");
    await untilItem(h, first.id, (i) => i.waitReason?.code === "outside_publish_hours");
    await engine(h).tick();
    const other = [byNumber(h, a.id, 9)!, byNumber(h, a.id, 10)!].find((i) => i.id !== first.id)!;
    await untilItem(h, other.id, (i) => !!i.taskId);
  });

  it("keeps publishing as before when the project sets no hours, or they are open", async () => {
    const { h, world } = await setup();
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    expect(item.waitReason).toBeNull();
    expect(world.pushes).toHaveLength(1);
    // Hours that cover now change nothing.
    const t = new Date(h.t.clock.now);
    await setPublishHours(h, {
      timezone: "UTC",
      spans: [{ days: [t.getUTCDay()], start: "00:00", end: "24:00" }],
    });
    expect(itemOf(h, item.id).state).toBe("pr_open");
  });

  it("does not update published work while the hours are closed, and does when they open", async () => {
    const { h, world } = await setup();
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    const { hours, opens } = tomorrowOnly(h);
    await setPublishHours(h, hours);
    world.heads = { main: sha("1"), "9-issue-9": HEAD };
    world.rebase = { status: "rebased", head: sha("d"), base: sha("1") };
    await later(h);
    await later(h);
    // No rebase, no checks, no push, and the event says when it can go on.
    expect(commandsOf(h.host, "workspace.rebase")).toEqual([]);
    expect(world.pushes).toHaveLength(1);
    expect(itemOf(h, item.id)).toMatchObject({
      state: "pr_open",
      head: HEAD,
      pending: [
        { event: "base_moved", message: expect.stringMatching(/^Publishes \w{3} 00:00 \(/) },
      ],
    });
    h.t.clock.now = opens + 60 * MIN;
    await later(h);
    await untilItem(h, item.id, (i) => i.head === sha("d"));
    expect(world.pushes.at(-1)).toEqual({ branch: "9-issue-9", lease: HEAD });
  });

  it("restores the branch and waits when the hours close while an update's checks run", async () => {
    const { h, world } = await setup({ checks: ["pnpm test"] });
    world.issues = [issue(9)];
    const a = await automation(h);
    const item = await opened(h, a.id, 9);
    world.heads = { main: sha("1"), "9-issue-9": HEAD };
    world.rebase = { status: "current", base: sha("1") };
    await later(h);
    await untilItem(h, item.id, (i) => i.baseHead === sha("1"));
    // The base moves; the update starts (hours are open), and its checks are held.
    let release!: () => void;
    world.checksGate = new Promise<void>((r) => {
      release = r;
    });
    world.heads.main = sha("2");
    world.rebase = { status: "rebased", head: sha("d"), base: sha("2") };
    world.conflicts = [];
    await later(h, 6 * 60 * MIN);
    await untilItem(h, item.id, (i) => i.state === "refreshing");
    // Meanwhile the project closes its publish hours.
    const { hours } = tomorrowOnly(h);
    await setPublishHours(h, hours);
    const pushesBefore = world.pushes.length;
    release();
    await untilItem(h, item.id, (i) => i.state === "pr_open");
    expect(world.pushes).toHaveLength(pushesBefore);
    expect(world.head).toBe(HEAD);
    expect(itemOf(h, item.id).pending).toMatchObject([
      { event: "base_moved", message: expect.stringMatching(/^Publishes /) },
    ]);
  });
});
