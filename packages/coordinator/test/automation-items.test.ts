// @module-tag slow
import {
  type AssessmentReview,
  type AutomationItem,
  type HostCommand,
  newId,
  type SyncedIssue,
  type Task,
} from "@pifi/protocol";
import { FakeRepositoryProvider, fixtureRepository } from "@pifi/test-fixtures";
import { afterEach, describe, expect, it } from "vitest";
import { AutomationEngine } from "../src/automations/work/engine.js";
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

const HEAD = "c".repeat(40);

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

interface World {
  issues: SyncedIssue[];
  bodies: Record<number, string>;
  prs: { head: string; title: string; body: string; draft: boolean }[];
  prState: "OPEN" | "MERGED" | "CLOSED";
  git: { dirty: boolean; unmerged: boolean };
  pushes: number;
  pushFails: boolean;
  diffFiles: string[];
}

async function setup(opts: { push?: boolean } = {}) {
  const world: World = {
    issues: [],
    bodies: {},
    prs: [],
    prState: "OPEN",
    git: { dirty: false, unmerged: true },
    pushes: 0,
    pushFails: false,
    diffFiles: ["src/a.ts"],
  };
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
        world.prs.push(input);
        return {
          number: 42,
          url: "https://github.com/me/app/pull/42",
          draft: input.draft,
          existing: false,
        };
      },
      prView: (_c, input) => {
        const now = new Date().toISOString();
        return {
          github: { available: true, reason: null },
          snapshot: {
            repository: input.repository,
            headRepository: input.repository,
            branch: input.branch,
            fetchedAt: now,
            attemptedAt: now,
            status: "ready",
            reason: null,
            pullRequest: {
              number: 42,
              url: "https://github.com/me/app/pull/42",
              title: "t",
              state: world.prState,
              isDraft: true,
              headRefName: input.branch,
              headRefOid: HEAD,
              headRepository: input.repository,
              baseRefName: "main",
              mergeable: "MERGEABLE",
              mergeStateStatus: "CLEAN",
              reviewDecision: null,
              mergeQueueEnabled: false,
              inMergeQueue: false,
              autoMergeEnabled: false,
              squashMergeAllowed: true,
            },
            checks: [],
            checksComplete: true,
            threads: [],
            threadsComplete: true,
            truncated: false,
          },
        } as never;
      },
    },
  );
  h = await setupHarness({ coordinator: { repositoryProvider: provider } });
  if (opts.push) {
    await h.host.close();
    await h.host.open({
      features: [
        "agentRequests.v1",
        "policies.v1",
        "trackers.v1",
        "gitLog.v1",
        "gitGraph.v1",
        "fileIndex.v1",
        "workspace.push.v1",
      ],
    });
  }
  await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { automationEnabled: true });
  h.override = (cmd: HostCommand) => {
    if (cmd.type === "workspace.status") {
      return {
        path: cmd.path,
        git: { ...world.git, changedFiles: 1, ahead: 1, behind: 0, head: HEAD },
      };
    }
    if (cmd.type === "workspace.diff") {
      return {
        base: "main",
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
      world.pushes++;
      if (world.pushFails) return { __error: { code: "conflict", message: "rejected" } };
      return { head: HEAD, branch: cmd.branch };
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

async function untilItem(h: Harness, id: string, pred: (i: AutomationItem) => boolean) {
  await until(() => pred(itemOf(h, id)), 5000);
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

/** Poll, start, and wait for the item's task to launch. */
async function started(
  h: Harness,
  automationId: string,
): Promise<{ item: AutomationItem; t: Task }> {
  await engine(h).tick();
  const item = items(h, automationId).find((i) => i.state === "running");
  if (!item) throw new Error(JSON.stringify(items(h, automationId)));
  // The launch reached the host (the run is running), not just recorded.
  await untilRun(h, item.taskId!, "running");
  return { item: itemOf(h, item.id), t: task(h, item.taskId!) };
}

describe("coordinated issue lifecycle", () => {
  const groups =
    'PIFI_GROUPS: [{"issues":[1,2],"title":"Shared change","reason":"One behavior","after":[]},{"issues":[3],"title":"Dependent change","reason":"Needs the first","after":[1]},{"issues":[4,5],"title":"Independent change","reason":"Another behavior","after":[]}]\nPIFI: DONE';
  const brief =
    'PIFI_BRIEF: {"change":"Implement the change","defaults":"","blockers":"","followUp":""}\nPIFI_OUTCOME: ready';

  it("plans once, reuses the seed, and starts independent groups before dependents", async () => {
    const { h, world } = await setup({ push: true });
    world.issues = [1, 2, 3, 4, 5].map((n) => issue(n));
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, {
      maxConcurrentRuns: 4,
      delivery: { ceiling: "pr" },
    });
    const a = await automation(h, {
      recipe: { kind: "staged", coordinate: true },
      deliver: "pr",
      gates: { implement: "ask" },
      limits: { maxConcurrent: 2 },
    });
    const { item: seed, t } = await started(h, a.id);
    const originalRun = t.currentRunId;
    expect(seed.coordination).toMatchObject({ phase: "planning" });
    expect(items(h, a.id).filter((i) => i.taskId)).toHaveLength(1);
    expect(commandsOf(h.host, "dispatch.start")).toHaveLength(1);
    const original = {
      taskId: seed.taskId,
      sessionId: seed.sessionId,
      occurrenceId: seed.occurrenceId,
      branch: seed.branch,
    };
    // A real host reports its active policy bridge. The smart fake does not emit that
    // event, but reusing an idle session requires its trusted runtime boundary.
    const session = h.t.c.store.sessions.require(seed.sessionId!);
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
      {
        authenticatedHostId: session.hostId,
        sessionId: session.id,
        nativeSessionId,
        runtimeId: "runtime",
      },
      {
        cwd: session.cwd,
        cwdReal: session.cwd,
        workspaceRoot: session.cwd,
        workspaceRootReal: session.cwd,
      },
    );
    review(h, t.id, groups);
    try {
      await until(() => itemOf(h, seed.id).coordination?.phase === "grouped", 5000);
    } catch (err) {
      throw new Error(`${String(err)}: ${JSON.stringify(items(h, a.id))}`);
    }
    const grouped = itemOf(h, seed.id);
    expect(grouped).toMatchObject({
      ...original,
      coordination: { phase: "grouped", title: "Shared change", after: [] },
    });
    expect(grouped.subject).toMatchObject({ kind: "issue", number: 1, also: [{ number: 2 }] });
    expect(items(h, a.id)).toHaveLength(3);
    try {
      await until(() => task(h, t.id).currentRunId !== originalRun, 5000);
    } catch (err) {
      const current = task(h, t.id);
      throw new Error(
        `${String(err)}: ${JSON.stringify({ state: current.state, runId: current.currentRunId, originalRun, item: itemOf(h, seed.id).state, eligibility: requireService(h.t.c.ctx, "dispatcher").eligibility(current) })}`,
      );
    }
    await untilRun(h, t.id, "running");
    expect(task(h, t.id).objective).toContain("Do the thing");
    const independent = items(h, a.id).find(
      (i) => i.subject.kind === "issue" && i.subject.number === 4,
    )!;
    const dependent = items(h, a.id).find(
      (i) => i.subject.kind === "issue" && i.subject.number === 3,
    )!;
    await untilItem(h, independent.id, (i) => i.state === "running");
    expect(itemOf(h, dependent.id)).toMatchObject({
      taskId: null,
      waitReason: { code: "stacked" },
    });
    expect(
      commandsOf(h.host, "dispatch.start").filter((c) => "createFrom" in c.workspace),
    ).toHaveLength(2);

    review(h, t.id, brief);
    const gated = await untilItem(h, seed.id, (i) => i.state === "gated");
    const requests = (await h.t.admin("GET", "/api/decisions")).body.decisions;
    expect(
      requests.filter((d: { requester: { id: string } }) => d.requester.id === seed.id),
    ).toHaveLength(1);
    const assessmentRun = task(h, t.id).currentRunId;
    const approved = await h.t.admin("POST", `/api/decisions/${gated.decisionId}/answer`, {
      choice: "continue",
    });
    expect(approved.status).toBe(200);
    await untilItem(h, seed.id, (i) => i.stage === "implement" && i.state === "running");
    await until(() => task(h, t.id).currentRunId !== assessmentRun, 5000);
    await untilRun(h, t.id, "running");
    review(
      h,
      t.id,
      "Done\nPIFI_PR_TITLE: fix: shared\nPIFI_PR_BODY_BEGIN\nWhy\nPIFI_PR_BODY_END\nPIFI_OUTCOME: implemented\nPIFI: DONE",
    );
    await untilItem(h, seed.id, (i) => i.state === "pr_open");
    expect(world.prs).toHaveLength(1);
    expect(world.prs[0]).toMatchObject({ closes: [1, 2], draft: true });
    expect(itemOf(h, dependent.id).taskId).toBeNull();
    world.prState = "MERGED";
    await engine(h).tick();
    await untilItem(h, seed.id, (i) => i.state === "merged");
    await untilItem(h, dependent.id, (i) => i.state === "running");
    // The item runs once its task is dispatched; the start request reaches the host after.
    const startOf3 = () =>
      commandsOf(h.host, "dispatch.start").find(
        (c) => "createFrom" in c.workspace && c.workspace.createFrom.branch === "3-issue-3",
      );
    await until(() => startOf3() !== undefined, 5000);
    const start = startOf3()!;
    expect("createFrom" in start.workspace && start.workspace.createFrom.base).toBe("origin/main");
  });

  it("refreshes a stale partition on its seed and does not claim a departed issue", async () => {
    const { h, world } = await setup();
    world.issues = [1, 2, 3, 4, 5].map((n) => issue(n));
    const a = await automation(h, { recipe: { kind: "staged", coordinate: true } });
    const { item, t } = await started(h, a.id);
    world.issues = [1, 3, 4, 5].map((n) => issue(n));
    review(h, t.id, groups);
    await untilItem(
      h,
      item.id,
      (i) => i.coordination?.phase === "planning" && i.coordination.refreshed,
    );
    const refreshed = itemOf(h, item.id);
    expect(refreshed.taskId).toBe(t.id);
    expect(refreshed.coordination).toMatchObject({
      candidates: [1, 3, 4, 5].map((number) => expect.objectContaining({ number })),
    });
    expect(items(h, a.id).filter((i) => i.taskId)).toHaveLength(1);
    expect(h.t.c.store.getIssueWork(h.project.id, "I_2")).toBeUndefined();
  });

  it("keeps all followers unstarted when the planner reply is invalid", async () => {
    const { h, world } = await setup();
    world.issues = [1, 2, 3, 4].map((n) => issue(n));
    const a = await automation(h, {
      recipe: { kind: "staged", coordinate: true },
      limits: { maxConcurrent: 2 },
    });
    const { item, t } = await started(h, a.id);
    review(
      h,
      t.id,
      'PIFI_GROUPS: [{"issues":[1,2],"title":"Partial","reason":"Missing issues","after":[]}]\nPIFI: DONE',
    );
    const failed = await untilItem(h, item.id, (i) => i.state === "needs_you");
    expect(failed.note).toContain("Could not group these issues");
    expect(failed.coordination).toMatchObject({ phase: "planning", failedRunId: t.currentRunId });
    await engine(h).tick();
    await engine(h).tick();
    expect(items(h, a.id)).toHaveLength(4);
    expect(items(h, a.id).filter((i) => i.taskId)).toHaveLength(1);
    expect(commandsOf(h.host, "dispatch.start")).toHaveLength(1);
    expect(world.prs).toEqual([]);
  });
});

describe("automation items", () => {
  it("validates coordination and preserves it for legacy staged updates", async () => {
    const { h } = await setup();
    const bad = await h.t.admin("POST", "/api/automations", {
      projectId: h.project.id,
      ...base,
      sources: [{ kind: "branches" }],
      recipe: { kind: "staged", coordinate: true },
    });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain(
      "Coordinate issues requires a watched issues source",
    );
    const a = await automation(h, { recipe: { kind: "staged", coordinate: true } });
    const patch = (body: unknown) => h.t.admin("PATCH", `/api/automations/${a.id}`, body);
    expect((await patch({ recipe: { kind: "staged" } })).body.recipe).toEqual({
      kind: "staged",
      coordinate: true,
    });
    expect((await patch({ recipe: { kind: "staged", coordinate: false } })).body.recipe).toEqual({
      kind: "staged",
      coordinate: false,
    });
    expect(
      (await patch({ sources: [{ kind: "branches" }], recipe: { kind: "staged" } })).body.recipe,
    ).toEqual({ kind: "staged" });
  });
  it("validates automations that work through items", async () => {
    const { h } = await setup();
    const bad = async (body: Record<string, unknown>, message: RegExp) => {
      const r = await h.t.admin("POST", "/api/automations", {
        projectId: h.project.id,
        ...base,
        ...body,
      });
      expect(r.status).toBe(400);
      expect(r.body.error.message).toMatch(message);
    };
    await bad({ mode: "continue", groupingKey: "x" }, /always start fresh/);
    await bad({ completion: { checks: null, requireHumanReview: false } }, /stop for review/);
    await bad(
      { trigger: { kind: "cron", expr: "0 * * * *", timezone: "UTC" } },
      /trigger must be Manual/,
    );
    const scope = await h.t.admin("POST", "/api/scopes", {
      name: "work",
      mode: "all",
      projectIds: [h.project.id],
    });
    const a = await automation(h, {
      projectId: "anything",
      target: { kind: "scope", scopeId: scope.body.id },
    });
    expect(a.projectId).toBe(h.project.id);
    expect(a.summary).toBe("When an issue is opted in (checked every 15 min)");
    // An automation without the new parts still makes one task per occurrence.
    const plain = await h.t.admin("POST", "/api/automations", {
      name: "Plain",
      projectId: h.project.id,
      trigger: { kind: "manual" },
      template: { title: "T", objective: "", acceptanceCriteria: [], priority: 2 },
    });
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    const run = await h.t.admin("POST", `/api/automations/${plain.body.id}/run`, {});
    expect(run.body.task.title).toBe("T");
  });

  it("polls opted-in issues, holds some and drops those that leave", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [
      issue(1),
      issue(2, { labels: ["wontfix"] }),
      issue(3),
      issue(4, { status: "Backlog" }),
      issue(5, { branches: ["5-x"] }),
    ];
    world.bodies[3] = "Launch milestone. Not code, so no branch.";
    const a = await automation(h, {
      sources: [{ kind: "issues", since: "all", statuses: ["todo"], skipLabels: ["wontfix"] }],
    });
    await engine(h).tick();
    const byNumber = (n: number) =>
      items(h, a.id).find((i) => i.subject.kind === "issue" && i.subject.number === n);
    expect(byNumber(1)?.state).toBe("queued");
    expect(byNumber(1)?.waitReason?.code).toBe("dispatch_paused");
    expect(byNumber(2)).toMatchObject({ state: "held", hold: { code: "skip_label" } });
    expect(byNumber(3)).toMatchObject({ state: "held", hold: { code: "not_code" } });
    expect(byNumber(4)).toBeUndefined();
    expect(byNumber(5)).toBeUndefined();
    // Not due again yet.
    world.issues = [issue(2, { labels: ["wontfix"] }), issue(3)];
    await engine(h).tick();
    expect(byNumber(1)?.state).toBe("queued");
    // Running it checks at once: issue 1 left Todo.
    await h.t.admin("POST", `/api/automations/${a.id}/run`, {});
    await until(() => !byNumber(1), 5000);
    expect(task).toBeDefined();
    const activity = await h.t.admin("GET", "/api/automations/activity");
    expect(activity.body.items.some((i: AutomationItem) => i.state === "held")).toBe(true);
    // Held items stay listed however long they are held.
    h.t.clock.advance(3 * 24 * 3_600_000);
    const later = await h.t.admin("GET", "/api/automations/activity");
    expect(later.body.items.filter((i: AutomationItem) => i.state === "held")).toHaveLength(2);
    h.t.clock.advance(-3 * 24 * 3_600_000);
    // A project with Auto-start off is an error for the automation.
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { automationEnabled: false });
    await h.t.admin("POST", `/api/automations/${a.id}/run`, {});
    await until(
      () => engine(h).activity({ since: "1970-01-01T00:00:00Z" }).errors.length > 0,
      5000,
    );
    expect(engine(h).activity({ since: "1970-01-01T00:00:00Z" }).errors[0]!.message).toBe(
      "Auto-start is off for this project",
    );
  });

  it("previews without writing", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2, { labels: ["skip"] })];
    const a = await automation(h, {
      enabled: false,
      sources: [{ kind: "issues", since: "all", statuses: ["Todo"], skipLabels: ["skip"] }],
    });
    const p = await h.t.admin("GET", `/api/automations/${a.id}/preview`);
    expect(p.body.items.map((i: { state: string }) => i.state)).toEqual(["held", "would_start"]);
    expect(items(h, a.id)).toEqual([]);
  });

  it("assesses, then implements, then commits on the same task", async () => {
    const { h, world } = await setup();
    world.issues = [issue(7)];
    const a = await automation(h);
    const { item, t } = await started(h, a.id);
    expect(item).toMatchObject({
      stage: "assess",
      branch: "7-issue-7",
      base: "main",
      level: "commit",
    });
    expect(t.title).toBe("#7 Issue 7");
    expect(t.objective).toContain("<<<ISSUE\nDo the thing\nISSUE>>>");
    // The plan is about the change; publishing is PiFi's.
    expect(t.objective).toContain("Leave publishing out of the plan");
    expect(t.origin).toMatchObject({ kind: "automation", automationId: a.id, itemId: item.id });
    const occ = h.t.c.store.occurrences.require(item.occurrenceId!);
    expect(occ).toMatchObject({ key: `item:${item.id}:1`, taskId: t.id });
    const start = commandsOf(h.host, "dispatch.start")[0]!;
    // It starts from what the remote has: unpushed commits on the local base are not its own.
    expect("createFrom" in start.workspace && start.workspace.createFrom).toMatchObject({
      branch: "7-issue-7",
      base: "origin/main",
    });
    expect(h.t.c.store.getIssueWork(h.project.id, "I_7")).toMatchObject({
      branch: "7-issue-7",
      remote: false,
    });

    review(h, t.id, "Plan...\nPIFI_OUTCOME: ready");
    const implementing = itemOf(h, item.id);
    expect(implementing).toMatchObject({ state: "running", stage: "implement" });
    const again = task(h, t.id);
    expect(again.state === "ready" || again.state === "in_progress").toBe(true);
    expect(again.objective).toContain("implement on branch `7-issue-7`");
    expect(again.policy.continuation.enabled).toBe(true);

    review(h, t.id, "Done.\nPIFI_OUTCOME: implemented\nPIFI: DONE");
    const done = await untilItem(h, item.id, (i) => i.state === "committed");
    expect(done).toMatchObject({ reached: "commit", head: HEAD });
    expect(world.pushes).toBe(0);
  });

  it("stops at a plan when the project allows plans only, or the issue needs a decision", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1)];
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { delivery: { ceiling: "plan" } });
    const a = await automation(h, { deliver: "pr" });
    const { item, t } = await started(h, a.id);
    expect(item.level).toBe("plan");
    review(h, t.id, "PIFI_OUTCOME: ready");
    expect(itemOf(h, item.id)).toMatchObject({ state: "prepared", reached: "plan" });
    expect(task(h, t.id).state).toBe("review");
  });

  it("hides a task with nothing to change", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1)];
    const a = await automation(h);
    const { item, t } = await started(h, a.id);
    review(h, t.id, "Already done.\nPIFI_OUTCOME: no_change");
    expect(itemOf(h, item.id).state).toBe("no_change");
    expect(task(h, t.id)).toMatchObject({ state: "done", hiddenFromBoard: true });
    // The issue is free again: this attempt no longer counts as work started on it.
    expect(h.t.c.store.getIssueWork(h.project.id, "I_1")).toBeFalsy();
  });

  it("pushes and opens a draft pull request, then follows it", async () => {
    const { h, world } = await setup({ push: true });
    world.issues = [issue(9)];
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, {
      delivery: { ceiling: "pr", previewUrl: "https://{slug}.dev.example.com" },
    });
    const a = await automation(h, { deliver: "pr" });
    const { item, t } = await started(h, a.id);
    review(h, t.id, "PIFI_OUTCOME: ready");
    review(
      h,
      t.id,
      "Report\nPIFI_PR_TITLE: fix: nine\nPIFI_PR_BODY_BEGIN\nWhy\nPIFI_PR_BODY_END\nPIFI_OUTCOME: implemented\nPIFI: DONE",
    );
    const open = await untilItem(h, item.id, (i) => i.state === "pr_open");
    expect(open).toMatchObject({
      reached: "pr",
      previewUrl: "https://9-issue-9.dev.example.com",
      pullRequest: { number: 42, draft: true },
    });
    expect(world.pushes).toBe(1);
    expect(world.prs).toEqual([
      {
        repository: "me/app",
        head: "9-issue-9",
        base: "main",
        title: "fix: nine",
        body: "Why",
        // The provider writes the closing keywords.
        closes: [9],
        draft: true,
      },
    ]);
    world.prState = "MERGED";
    await engine(h).tick();
    expect(itemOf(h, item.id).state).toBe("merged");
    expect(task(h, t.id).state).toBe("done");
    // What was kept for the item while it was open, and for the automation, goes with them.
    const { store } = h.t.c;
    expect(store.getSetting(`automationChecked:pushedAt:${item.id}`, null)).toBeNull();
    expect(store.getSetting(`automationPoll:${a.id}`, null)).not.toBeNull();
    await h.t.admin("DELETE", `/api/automations/${a.id}`);
    expect(store.getSetting(`automationPoll:${a.id}`, null)).toBeNull();
    expect(store.getSetting(`automationBaseline:${a.id}:issues:${h.project.id}`, null)).toBeNull();
  });

  it("takes the lower level, and stops before publishing what it must not", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2)];
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, {
      delivery: { ceiling: "push", protectedPaths: [".github/"] },
      maxConcurrentRuns: 4,
    });
    const a = await automation(h, { deliver: "pr" });
    await engine(h).tick();
    const [one, two] = items(h, a.id);
    expect(one!.level).toBe("push");
    await untilRun(h, one!.taskId!, "running");
    await untilRun(h, two!.taskId!, "running");
    // This host cannot push.
    review(h, one!.taskId!, "PIFI_OUTCOME: ready");
    review(h, one!.taskId!, "PIFI_OUTCOME: implemented\nPIFI: DONE");
    const noPush = await untilItem(
      h,
      one!.id,
      (i) => i.state !== "delivering" && i.state !== "running",
    );
    expect(noPush).toMatchObject({
      state: "committed",
      note: "Host fake-host cannot push: update PiFi on it",
    });
    world.diffFiles = [".github/workflows/ci.yml"];
    review(h, two!.taskId!, "PIFI_OUTCOME: ready");
    review(h, two!.taskId!, "PIFI_OUTCOME: implemented\nPIFI: DONE");
    const guarded = await untilItem(h, two!.id, (i) => i.state === "committed");
    expect(guarded.note).toMatch(/Touches protected paths \(\.github\/workflows\/ci\.yml\)/);
  });

  it("does not publish work finished by hand, or a dirty tree", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1)];
    const a = await automation(h, { recipe: { kind: "prompt" } });
    const { item, t } = await started(h, a.id);
    expect(item.stage).toBe("prompt");
    world.git.dirty = true;
    review(h, t.id, "PIFI: DONE");
    expect((await untilItem(h, item.id, (i) => i.state === "needs_you")).note).toBe(
      "Uncommitted changes were left in the worktree",
    );
    const t2 = task(h, t.id);
    // A person sends it back to work and finishes it under their own control.
    putTaskState(h.t.c.ctx, t2, "in_progress", {});
    expect(itemOf(h, item.id).state).toBe("running");
    const { store } = h.t.c;
    store.tx(() => {
      const run = store.runs.require(task(h, t.id).currentRunId!);
      saveRun(h.t.c.ctx, run, { controlMode: "human", outcome: { kind: "review", summary: "x" } });
      putTaskState(h.t.c.ctx, task(h, t.id), "review", {});
    });
    expect(itemOf(h, item.id)).toMatchObject({
      state: "committed",
      note: "Finished by hand: publish it yourself",
    });
  });

  it("respects pace limits and allowed hours", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2), issue(3)];
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { maxConcurrentRuns: 4 });
    h.t.clock.now = Date.parse("2026-12-01T12:00:00Z");
    const a = await automation(h, {
      limits: {
        maxConcurrent: 1,
        activeHours: { start: "23:00", end: "06:00", timezone: "UTC" },
      },
    });
    await engine(h).tick();
    expect(items(h, a.id).every((i) => i.waitReason?.code === "outside_hours")).toBe(true);
    h.t.clock.now = Date.parse("2026-12-01T23:30:00Z");
    await engine(h).tick();
    const states = items(h, a.id).map((i) => i.state);
    expect(states.filter((s) => s === "running")).toHaveLength(1);
    const waiting = items(h, a.id).filter((i) => i.state === "queued");
    expect(waiting.every((i) => i.waitReason?.code === "concurrency")).toBe(true);
    const updated = await h.t.admin("PATCH", `/api/automations/${a.id}`, {
      limits: { maxConcurrent: 3, maxStartsPerDay: 1 },
    });
    expect(updated.status).toBe(200);
    await engine(h).tick();
    expect(items(h, a.id).filter((i) => i.state === "queued")[0]?.waitReason?.code).toBe(
      "daily_cap",
    );
  });

  it("stops starting at the server-wide, review backlog and cost limits", async () => {
    const { h, world } = await setup();
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { maxConcurrentRuns: 4 });
    await h.t.admin("PUT", "/api/settings/automations", { maxConcurrent: 1 });
    const labelled = (label: string) => [
      { kind: "issues", since: "all", statuses: ["Todo"], labels: [label] },
    ];
    world.issues = [issue(1, { labels: ["a"] }), issue(2, { labels: ["b"] })];
    const one = await automation(h, {
      sources: labelled("a"),
      limits: { maxAwaitingReview: 1 },
    });
    const two = await automation(h, {
      name: "Two",
      sources: labelled("b"),
      limits: { maxCostUsdPerDay: 1 },
    });
    // Across all automations one item runs at a time, whatever each automation allows.
    await engine(h).tick();
    const first = items(h, one.id)[0]!;
    expect(first.state).toBe("running");
    expect(items(h, two.id)[0]).toMatchObject({
      state: "queued",
      waitReason: { code: "concurrency", message: "Waiting for a free slot" },
    });
    // The first one is committed and awaits review: its slot is free for the other automation.
    await untilRun(h, first.taskId!, "running");
    review(h, first.taskId!, "PIFI_OUTCOME: ready");
    review(h, first.taskId!, "PIFI_OUTCOME: implemented\nPIFI: DONE");
    await untilItem(h, first.id, (i) => i.state === "committed");
    const second = await untilItem(h, items(h, two.id)[0]!.id, (i) => i.state === "running");
    await h.t.admin("PUT", "/api/settings/automations", { maxConcurrent: 3 });

    // One item already awaits review: this automation starts nothing more.
    world.issues.push(issue(3, { labels: ["a"] }));
    await h.t.admin("POST", `/api/automations/${one.id}/run`, {});
    await until(() => items(h, one.id).length === 2, 5000);
    await engine(h).tick();
    expect(items(h, one.id)[1]).toMatchObject({
      state: "queued",
      waitReason: { code: "review_backlog", message: "1 items already await your review" },
    });

    // What ran today already cost more than the day's limit.
    await untilRun(h, second.taskId!, "running");
    const { store } = h.t.c;
    const run = store.runs.require(task(h, second.taskId!).currentRunId!);
    saveRun(h.t.c.ctx, run, { usage: { ...run.usage, costUsd: 2 } });
    await engine(h).tick();
    expect(itemOf(h, second.id).costUsd).toBe(2);
    world.issues.push(issue(4, { labels: ["b"] }));
    await h.t.admin("POST", `/api/automations/${two.id}/run`, {});
    await until(() => items(h, two.id).length === 2, 5000);
    await engine(h).tick();
    expect(items(h, two.id)[1]).toMatchObject({
      state: "queued",
      waitReason: { code: "cost_cap", message: "Today's cost limit was reached" },
    });
    // Accepting the reviewed work makes room again.
    await h.t.admin("POST", `/api/tasks/${first.taskId}/move`, {
      to: "done",
      accepted: true,
      confirm: true,
    });
    await engine(h).tick();
    await untilItem(h, items(h, one.id)[1]!.id, (i) => i.state === "running");
  });

  it("frees the slot of an item whose task is shelved or deleted, and ends accepted work", async () => {
    const { h, world } = await setup();
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { maxConcurrentRuns: 4 });
    world.issues = [issue(1), issue(2), issue(3)];
    const a = await automation(h, { limits: { maxConcurrent: 1 } });
    await engine(h).tick();
    const [one, two, three] = items(h, a.id);
    expect(one!.state).toBe("running");
    // Its task goes to the Backlog: the item is held, and the next one gets the slot.
    await untilRun(h, one!.taskId!, "running");
    const moved = await h.t.admin("POST", `/api/tasks/${one!.taskId}/move`, {
      to: "backlog",
      onRunning: "stop",
    });
    expect(moved.body).toMatchObject({ state: "backlog" });
    expect(itemOf(h, one!.id)).toMatchObject({ state: "held", hold: { code: "skipped" } });
    await untilItem(h, two!.id, (i) => i.state === "running");
    // The task is deleted: the item ends instead of holding its branch forever.
    await h.t.admin("DELETE", `/api/tasks/${one!.taskId}`);
    expect(itemOf(h, one!.id)).toMatchObject({ state: "rejected", note: "Its task was deleted" });
    // Work committed locally ends when you accept its task: there is no pull request to follow.
    const twoTask = itemOf(h, two!.id).taskId!;
    await untilRun(h, twoTask, "running");
    review(h, twoTask, "PIFI_OUTCOME: ready");
    review(h, twoTask, "PIFI_OUTCOME: implemented\nPIFI: DONE");
    await untilItem(h, two!.id, (i) => i.state === "committed");
    await h.t.admin("POST", `/api/tasks/${twoTask}/move`, {
      to: "done",
      accepted: true,
      confirm: true,
    });
    expect(itemOf(h, two!.id)).toMatchObject({ state: "accepted" });
    expect(itemOf(h, two!.id).endedAt).toBeTruthy();
    await untilItem(h, three!.id, (i) => i.state === "running");
  });

  it("runs a chore across a scope's projects", async () => {
    const { h } = await setup();
    const scope = await h.t.admin("POST", "/api/scopes", {
      name: "all",
      mode: "all",
      projectIds: [h.project.id],
    });
    const a = await automation(h, {
      name: "Bump deps",
      sources: [{ kind: "template" }],
      recipe: { kind: "prompt" },
      target: { kind: "scope", scopeId: scope.body.id },
      template: {
        title: "Bump {{project.name}}",
        objective: "Bump deps in {{project.name}}",
        acceptanceCriteria: [],
        priority: 2,
      },
    });
    h.t.clock.now = Date.parse("2026-12-01T12:00:00Z");
    const run = await h.t.admin("POST", `/api/automations/${a.id}/run`, {});
    expect(run.status).toBe(201);
    expect(run.body.task).toBeNull();
    await until(() => items(h, a.id).some((i) => i.state === "running"), 5000);
    const [item] = items(h, a.id);
    expect(item).toMatchObject({
      title: "Bump App",
      branch: "bump-deps-1201",
      subject: { kind: "project" },
    });
    expect(task(h, item!.taskId!).objective).toBe("Bump deps in App");
    await until(
      () =>
        h.t.c.store.occurrences.require(run.body.occurrence.id).reason ===
        "Started work in 1 project",
      5000,
    );
    // A project that allows plans only holds a one-prompt item.
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { delivery: { ceiling: "plan" } });
    h.t.clock.now = Date.parse("2026-12-02T12:00:00Z");
    await h.t.admin("POST", `/api/automations/${a.id}/run`, {});
    await until(() => items(h, a.id).some((i) => i.hold?.code === "plan_only"), 5000);
    // What waits to start in a project taken out of the target is held, not started.
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { delivery: { ceiling: "commit" } });
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    h.t.clock.now = Date.parse("2026-12-03T12:00:00Z");
    await h.t.admin("POST", `/api/automations/${a.id}/run`, {});
    await until(() => items(h, a.id).some((i) => i.state === "queued"), 5000);
    const { store } = h.t.c;
    store.putAutomation({
      ...store.automations.require(a.id),
      target: { kind: "projects", projectIds: ["prj_gone"] },
    });
    await h.t.admin("POST", "/api/dispatch/pause", { paused: false });
    await engine(h).tick();
    expect(items(h, a.id).filter((i) => i.state === "queued")).toEqual([]);
    expect(items(h, a.id).some((i) => i.hold?.code === "out_of_target" && !i.taskId)).toBe(true);
  });

  it("holds keys whose attempts did not land, until allowed again", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [issue(1)];
    const a = await automation(h);
    const { store } = h.t.c;
    const now = new Date(h.t.clock.now).toISOString();
    for (const attempt of [1, 2]) {
      store.automationItems.upsert({
        ...(await (async () => {
          await engine(h).tick();
          return items(h, a.id).find((i) => i.state === "queued")!;
        })()),
        state: "rejected",
        attempt,
        endedAt: "2026-01-01T00:00:00Z",
        updatedAt: now,
      });
      store.setSetting(`automationPoll:${a.id}`, null);
    }
    await engine(h).tick();
    const held = items(h, a.id).find((i) => i.state === "held")!;
    expect(held.hold?.code).toBe("retry_blocked");
    expect((await h.t.admin("POST", `/api/automations/items/${held.id}/retry`)).status).toBe(200);
    await until(() => items(h, a.id).some((i) => i.state === "queued"), 5000);
  });

  it("frees the slot of a run that waits on input, and follows a closed pull request", async () => {
    const { h, world } = await setup({ push: true });
    world.issues = [issue(1)];
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { delivery: { ceiling: "pr" } });
    const a = await automation(h, { recipe: { kind: "prompt" }, deliver: "pr" });
    const { item, t } = await started(h, a.id);
    const { store } = h.t.c;
    saveRun(h.t.c.ctx, store.runs.require(task(h, t.id).currentRunId!), { state: "waiting_input" });
    h.t.clock.advance(11 * 60_000);
    await engine(h).tick();
    expect(itemOf(h, item.id).state).toBe("waiting");
    saveRun(h.t.c.ctx, store.runs.require(task(h, t.id).currentRunId!), { state: "running" });
    expect(itemOf(h, item.id).state).toBe("running");
    review(h, t.id, "PIFI: DONE");
    await untilItem(h, item.id, (i) => i.state === "pr_open");
    world.prState = "CLOSED";
    await engine(h).tick();
    expect(itemOf(h, item.id).state).toBe("rejected");
    expect(task(h, t.id).state).toBe("canceled");
  });

  it("sends a task that never launched back to the queue when allowed hours end", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2)];
    h.t.clock.now = Date.parse("2026-12-01T23:30:00Z");
    const a = await automation(h, {
      limits: { activeHours: { start: "23:00", end: "06:00", timezone: "UTC" } },
    });
    await engine(h).tick();
    // The project runs one at a time, so the second task stays Ready.
    const waitingTask = () =>
      items(h, a.id).find((i) => i.taskId && task(h, i.taskId).state === "ready");
    await until(() => items(h, a.id).filter((i) => i.state === "running").length === 2, 5000);
    await until(() => !!waitingTask(), 5000);
    const second = waitingTask()!;
    h.t.clock.now = Date.parse("2026-12-02T06:30:00Z");
    const dispatcher = requireService(h.t.c.ctx, "dispatcher");
    expect(dispatcher.eligibility(task(h, second.taskId!))).toMatchObject({
      eligible: false,
      wait: "scheduled_time",
      message: expect.stringContaining("Starts"),
    });
    await engine(h).tick();
    const back = await untilItem(h, second.id, (i) => i.state === "queued");
    expect(task(h, back.taskId!).state).toBe("backlog");
    await engine(h).tick();
    expect(itemOf(h, second.id).waitReason?.code).toBe("outside_hours");
  });

  it("a scheduled automation over several projects fires while its first project is delisted", async () => {
    const { h } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    const { store } = h.t.c;
    const app = store.projects.require(h.project.id);
    const zeta = store.putProject({
      ...app,
      id: "prj_zeta",
      name: "Zeta",
      repoIdentity: "https://github.com/me/zeta",
      catalog: { ...app.catalog!, externalId: "me/zeta", fullName: "me/zeta" },
    });
    h.t.clock.now = Date.parse("2026-05-01T00:00:00Z");
    const a = await automation(h, {
      sources: [{ kind: "template" }],
      recipe: { kind: "prompt" },
      trigger: { kind: "cron", expr: "0 * * * *", timezone: "UTC" },
      target: { kind: "projects", projectIds: [app.id, zeta.id] },
      template: { title: "Chore", objective: "Do it", acceptanceCriteria: [], priority: 2 },
    });
    expect(a.projectId).toBe(app.id);
    expect(a.summary).toBe("Every hour at minute 0 (UTC) in 2 projects");
    store.putProject({
      ...store.projects.require(app.id),
      catalog: { ...app.catalog!, state: "delisted" },
    });
    h.t.clock.now = Date.parse("2026-05-01T01:00:30Z");
    requireService(h.t.c.ctx, "scheduler").tick();
    const occ = store.occurrences.list("automation_id = ?", [a.id]);
    expect(occ).toHaveLength(1);
    expect(occ[0]!.state).toBe("fired");
    await until(() => items(h, a.id).length === 1, 5000);
    expect(items(h, a.id)[0]!.projectId).toBe(zeta.id);
  });

  it("project delivery settings merge and validate", async () => {
    const { h } = await setup();
    const path = `/api/projects/${h.project.id}`;
    const r = await h.t.admin("PATCH", path, { delivery: { ceiling: "pr" } });
    expect(r.body.delivery).toMatchObject({ ceiling: "pr", branchTemplate: "{number}-{slug}" });
    await h.t.admin("PATCH", path, { delivery: { draft: false } });
    expect(h.t.c.store.projects.require(h.project.id).delivery).toMatchObject({
      ceiling: "pr",
      draft: false,
    });
    expect(
      (await h.t.admin("PATCH", path, { delivery: { branchTemplate: "{slug}.." } })).status,
    ).toBe(400);
    // The profile survives other settings being saved, a rename and a catalog refresh.
    await h.t.admin("PATCH", path, {
      delivery: { base: "develop", branchTemplate: "feature/{number}-{slug}" },
    });
    await h.t.admin("PATCH", path, { maxConcurrentRuns: 3, name: "Renamed" });
    const catalog = requireService(h.t.c.ctx, "catalog");
    for (const c of catalog.status().connections) await catalog.refresh(c.id);
    expect(h.t.c.store.projects.require(h.project.id)).toMatchObject({
      name: "Renamed",
      maxConcurrentRuns: 3,
      delivery: {
        ceiling: "pr",
        draft: false,
        base: "develop",
        branchTemplate: "feature/{number}-{slug}",
        refreshEveryHours: 6,
      },
    });
    expect((await h.t.admin("GET", "/api/projects")).body[0].delivery.base).toBe("develop");
    // An ordinary automation in a plans-only project records nothing to run.
    await h.t.admin("PATCH", path, { delivery: { ceiling: "plan" } });
    const plain = await h.t.admin("POST", "/api/automations", {
      name: "Plain",
      projectId: h.project.id,
      trigger: { kind: "manual" },
      template: { title: "T", objective: "", acceptanceCriteria: [], priority: 2 },
    });
    const fired = await h.t.admin("POST", `/api/automations/${plain.body.id}/run`, {});
    expect(fired.body.occurrence).toMatchObject({
      state: "filtered",
      reason: "This project allows plans only",
    });
  });

  it("tells the Desk what automations did", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1)];
    const a = await automation(h);
    const { item, t } = await started(h, a.id);
    review(h, t.id, "PIFI_OUTCOME: plan");
    expect(itemOf(h, item.id).state).toBe("needs_you");
    const summary = overviewSummary(buildOverview(h.t.c.ctx, {}));
    expect(summary).toContain("Automations in the last day: 0 ready to review, 1 need Spencer");
    expect(summary).toContain("- Needs you: Issues, App, Issue 1");
  });
});

describe("assessment replies", () => {
  const blocked =
    'Plan\n\n## Question\nWhich option?\nPIFI_BRIEF: {"change":"Add it","defaults":"","blockers":"Which option","followUp":"Later"}\nPIFI_OUTCOME: plan\nPIFI: DONE';
  const ready =
    'Plan\nPIFI_BRIEF: {"change":"Add it","defaults":"","blockers":"","followUp":""}\nPIFI_OUTCOME: ready\nPIFI: DONE';

  /** A real host reports the policy bridge that reusing an idle session needs. */
  function bind(h: Harness, sessionId: string) {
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
      {
        authenticatedHostId: session.hostId,
        sessionId: session.id,
        nativeSessionId,
        runtimeId: "runtime",
      },
      {
        cwd: session.cwd,
        cwdReal: session.cwd,
        workspaceRoot: session.cwd,
        workspaceRootReal: session.cwd,
      },
    );
  }

  /** An item whose first assessment ended with `reply`. */
  async function assessed(reply: string, over: Record<string, unknown> = {}, ceiling?: "plan") {
    const { h, world } = await setup();
    world.issues = [issue(7)];
    if (ceiling) {
      await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { delivery: { ceiling } });
    }
    const a = await automation(h, over);
    const { item, t } = await started(h, a.id);
    bind(h, item.sessionId!);
    const firstRun = t.currentRunId!;
    review(h, t.id, reply);
    return { h, a, item, t, firstRun };
  }

  const get = async (h: Harness, id: string) =>
    (await h.t.admin("GET", `/api/automations/items/${id}/assessment`)).body
      .assessment as AssessmentReview | null;
  const revise = (h: Harness, id: string, body: Record<string, unknown>) =>
    h.t.admin("POST", `/api/automations/items/${id}/revise`, body);
  /** Nothing about the item, task or its feedback changed. */
  function unchanged(h: Harness, item: AutomationItem, t: Task, runId: string) {
    expect(itemOf(h, item.id)).toMatchObject({
      state: item.state === "gated" ? "gated" : "needs_you",
    });
    expect(task(h, t.id)).toMatchObject({ state: "review", currentRunId: runId });
    expect(task(h, t.id).review.feedback).toEqual([]);
  }

  it("shows a blocked assessment without its markers, then revises it on the same task and session", async () => {
    const { h, item, t, firstRun } = await assessed(blocked);
    const waiting = await untilItem(h, item.id, (i) => i.state === "needs_you");
    const a = await get(h, item.id);
    expect(a).toMatchObject({
      itemId: item.id,
      taskId: t.id,
      runId: firstRun,
      sessionId: item.sessionId,
      decisionId: null,
      status: "blocked",
      brief: { change: "Add it", blockers: "Which option", followUp: "Later" },
      replyUnavailable: null,
    });
    expect(a?.plan).toBe("Plan\n\n## Question\nWhich option?");
    const res = await revise(h, item.id, {
      runId: firstRun,
      decisionId: null,
      feedback: "  Use option A  ",
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: item.id,
      state: "running",
      stage: "assess",
      revisionRequested: true,
      taskId: t.id,
      sessionId: item.sessionId,
      branch: waiting.branch,
    });
    expect(task(h, t.id).review.feedback).toEqual(["Use option A"]);
    expect(task(h, t.id).sessionId).toBe(item.sessionId);
    await until(() => task(h, t.id).currentRunId !== firstRun, 5000);
    await untilRun(h, t.id, "running");
    expect(task(h, t.id).sessionId).toBe(item.sessionId);
    expect(h.host.commands.some((c) => JSON.stringify(c.command).includes("Use option A"))).toBe(
      true,
    );
    // The stale page cannot reply again, and nothing is offered while it works.
    expect(await get(h, item.id)).toBeNull();
    review(h, t.id, blocked);
    const settled = await untilItem(h, item.id, (i) => i.state === "needs_you");
    expect(settled.revisionRequested).toBeUndefined();
    expect(await get(h, item.id)).toMatchObject({ status: "blocked", replyUnavailable: null });
  });

  it("withdraws the approval a ready plan asked for, and asks again for the revised one", async () => {
    const { h, item, t, firstRun } = await assessed(ready, { gates: { implement: "ask" } });
    const gated = await untilItem(h, item.id, (i) => i.state === "gated");
    expect(await get(h, item.id)).toMatchObject({
      status: "approval",
      decisionId: gated.decisionId,
      runId: firstRun,
    });
    const res = await revise(h, item.id, {
      runId: firstRun,
      decisionId: gated.decisionId,
      feedback: "Cover the edge case too",
    });
    expect(res.status).toBe(200);
    expect(h.t.c.store.decisions.require(gated.decisionId!).state).toBe("withdrawn");
    expect(itemOf(h, item.id)).toMatchObject({
      state: "running",
      decisionId: null,
      gateStage: null,
    });
    // The old approval cannot advance the revised work.
    const late = await h.t.admin("POST", `/api/decisions/${gated.decisionId}/answer`, {
      choice: "continue",
    });
    expect(late.status).toBe(409);
    await until(() => task(h, t.id).currentRunId !== firstRun, 5000);
    await untilRun(h, t.id, "running");
    review(h, t.id, ready);
    const again = await untilItem(h, item.id, (i) => i.state === "gated");
    expect(again.decisionId).not.toBe(gated.decisionId);
    expect(again.revisionRequested).toBeUndefined();
    expect(itemOf(h, item.id).stage).toBe("assess");
  });

  it("always asks again for a revised ready plan, even when the implement gate is automatic", async () => {
    const { h, item, t, firstRun } = await assessed(blocked, { gates: { implement: "auto" } });
    await untilItem(h, item.id, (i) => i.state === "needs_you");
    expect(
      (await revise(h, item.id, { runId: firstRun, decisionId: null, feedback: "Go with A" }))
        .status,
    ).toBe(200);
    await until(() => task(h, t.id).currentRunId !== firstRun, 5000);
    await untilRun(h, t.id, "running");
    const starts = commandsOf(h.host, "dispatch.start").length;
    review(h, t.id, ready);
    const gated = await untilItem(h, item.id, (i) => i.state === "gated");
    expect(gated).toMatchObject({ stage: "assess", gateStage: "implement" });
    expect(h.t.c.store.decisions.require(gated.decisionId!).state).toBe("open");
    // Nothing implements or delivers on its own.
    await engine(h).tick();
    expect(itemOf(h, item.id)).toMatchObject({ state: "gated", stage: "assess" });
    expect(task(h, t.id).state).toBe("review");
    expect(commandsOf(h.host, "dispatch.start")).toHaveLength(starts);
    expect(await get(h, item.id)).toMatchObject({ status: "approval" });
  });

  it("rejects a stale run or approval without writing anything", async () => {
    const { h, item, t, firstRun } = await assessed(blocked);
    await untilItem(h, item.id, (i) => i.state === "needs_you");
    const old = await revise(h, item.id, {
      runId: newId("run"),
      decisionId: null,
      feedback: "x",
    });
    expect(old.status).toBe(409);
    expect(old.body.error.message).toContain("Refresh");
    const decision = await revise(h, item.id, {
      runId: firstRun,
      decisionId: newId("dec"),
      feedback: "x",
    });
    expect(decision.status).toBe(409);
    unchanged(h, item, t, firstRun);
    // Empty and oversized guidance never reach the engine.
    for (const feedback of ["   ", "x".repeat(4001)]) {
      const bad = await revise(h, item.id, { runId: firstRun, decisionId: null, feedback });
      expect(bad.status).toBe(400);
    }
    unchanged(h, item, t, firstRun);
  });

  it("refuses a double click: one revision, one new run", async () => {
    const { h, item, t, firstRun } = await assessed(blocked);
    await untilItem(h, item.id, (i) => i.state === "needs_you");
    const body = { runId: firstRun, decisionId: null, feedback: "Use A" };
    expect((await revise(h, item.id, body)).status).toBe(200);
    const again = await revise(h, item.id, body);
    expect(again.status).toBe(409);
    expect(again.body.error.message).toContain("already sent");
    expect(task(h, t.id).review.feedback).toEqual(["Use A"]);
    await until(() => task(h, t.id).currentRunId !== firstRun, 5000);
    await untilRun(h, t.id, "running");
    expect(h.t.c.store.runs.list("task_id = ?", [t.id])).toHaveLength(2);
  });

  describe("when every slot is taken", () => {
    const QUEUED = "Revision queued · waiting for a free slot";

    /** One slot: issue 7 is assessed with `reply`, then issue 8 takes the slot. */
    async function full(reply: string, over: Record<string, unknown> = {}) {
      const { h, world } = await setup();
      world.issues = [issue(7), issue(8)];
      await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { maxConcurrentRuns: 4 });
      const a = await automation(h, { limits: { maxConcurrent: 1 }, ...over });
      const { item, t } = await started(h, a.id);
      bind(h, item.sessionId!);
      const firstRun = t.currentRunId!;
      review(h, t.id, reply);
      const waiting = await untilItem(h, item.id, (i) =>
        reply === ready ? i.state === "gated" : i.state === "needs_you",
      );
      await until(
        () => items(h, a.id).some((i) => i.id !== item.id && i.state === "running" && i.taskId),
        5000,
      );
      const other = items(h, a.id).find((i) => i.id !== item.id)!;
      await untilRun(h, other.taskId!, "running");
      return { h, a, item: waiting, t, firstRun, other };
    }

    /** The other item's assessment ends, and its slot is free. */
    async function free(h: Harness, other: AutomationItem) {
      review(h, other.taskId!, blocked);
      await untilItem(h, other.id, (i) => i.state === "needs_you");
    }

    const runsOf = (h: Harness, t: Task) => h.t.c.store.runs.list("task_id = ?", [t.id]);
    const workspaces = (h: Harness) =>
      h.t.c.store.workspaces.list("project_id = ?", [h.project.id]).length;

    it("queues your guidance on the same task, and revises once when a slot is free", async () => {
      const { h, item, t, firstRun, other } = await full(ready, { gates: { implement: "ask" } });
      const ctx = h.t.c.ctx;
      ctx.attention.raise({
        reason: "ready_for_review",
        taskId: t.id,
        sessionId: t.sessionId,
        summary: "Plan ready",
      });
      // A full automation is no reason to refuse the reply.
      expect(await get(h, item.id)).toMatchObject({ status: "approval", replyUnavailable: null });
      const body = { runId: firstRun, decisionId: item.decisionId, feedback: " Use option A " };
      const [one, two] = await Promise.all([revise(h, item.id, body), revise(h, item.id, body)]);
      expect([one.status, two.status].sort()).toEqual([200, 409]);
      const ok = one.status === 200 ? one : two;
      expect(ok.body).toMatchObject({
        id: item.id,
        state: "queued",
        stage: "assess",
        revisionRequested: true,
        decisionId: null,
        gateStage: null,
        taskId: t.id,
        sessionId: item.sessionId,
        waitReason: { code: "concurrency", message: QUEUED },
      });
      // A replay cannot append again.
      const replay = await revise(h, item.id, body);
      expect(replay.status).toBe(409);
      expect(replay.body.error.message).toContain("already sent");
      expect(task(h, t.id)).toMatchObject({
        state: "ready",
        sessionId: item.sessionId,
        currentRunId: firstRun,
      });
      expect(task(h, t.id).review.feedback).toEqual(["Use option A"]);
      expect(h.t.c.store.decisions.require(item.decisionId!).state).toBe("withdrawn");
      expect(ctx.attention.open({ taskId: t.id, reason: "ready_for_review" })).toHaveLength(0);
      expect(await get(h, item.id)).toBeNull();
      // Neither the dispatcher nor Run now launches it before the engine admits it.
      const dispatcher = requireService(ctx, "dispatcher");
      expect(dispatcher.eligibility(task(h, t.id))).toEqual({
        eligible: false,
        wait: "scheduled_time",
        message: QUEUED,
      });
      const now = await h.t.admin("POST", `/api/tasks/${t.id}/run-now`);
      expect(now.status).toBe(409);
      expect(now.body.error).toMatchObject({
        message: QUEUED,
        details: { wait: "scheduled_time" },
      });
      await engine(h).tick();
      dispatcher.tick();
      expect(itemOf(h, item.id)).toMatchObject({
        state: "queued",
        waitReason: { code: "concurrency", message: QUEUED },
      });
      expect(runsOf(h, t)).toHaveLength(1);
      const spaces = workspaces(h);

      await free(h, other);
      await until(() => task(h, t.id).currentRunId !== firstRun, 5000);
      const run = await untilRun(h, t.id, "running");
      expect(run.sessionId).toBe(item.sessionId);
      expect(itemOf(h, item.id)).toMatchObject({
        state: "running",
        stage: "assess",
        revisionRequested: true,
        waitReason: null,
        taskId: t.id,
        sessionId: item.sessionId,
        branch: item.branch,
      });
      expect(h.host.commands.some((c) => JSON.stringify(c.command).includes("Use option A"))).toBe(
        true,
      );
      // Once, on its own session and worktree: nothing new is started for it.
      const starts = commandsOf(h.host, "dispatch.start").length;
      await engine(h).tick();
      dispatcher.tick();
      expect(runsOf(h, t)).toHaveLength(2);
      expect(workspaces(h)).toBe(spaces);
      expect(commandsOf(h.host, "dispatch.start")).toHaveLength(starts);
      expect(task(h, t.id).review.feedback).toEqual(["Use option A"]);
      // The revised plan asks again.
      review(h, t.id, ready);
      const again = await untilItem(h, item.id, (i) => i.state === "gated");
      expect(again.decisionId).not.toBe(item.decisionId);
      expect(again.revisionRequested).toBeUndefined();
      expect(h.t.c.store.decisions.require(again.decisionId!).state).toBe("open");
    });

    it("stays queued through a restart and outside the allowed hours", async () => {
      const { h, a, item, t, firstRun, other } = await full(blocked);
      const res = await revise(h, item.id, { runId: firstRun, decisionId: null, feedback: "A" });
      expect(res.body).toMatchObject({ state: "queued", waitReason: { message: QUEUED } });
      // Its hours close: a revision of work already started does not wait for them.
      const hour = new Date(h.t.clock.now).getUTCHours();
      const at = (n: number) => `${String((hour + n) % 24).padStart(2, "0")}:00`;
      const patched = await h.t.admin("PATCH", `/api/automations/${a.id}`, {
        limits: { maxConcurrent: 1, activeHours: { start: at(2), end: at(3), timezone: "UTC" } },
      });
      expect(patched.status).toBe(200);
      // As a restart leaves it: a new engine over what was saved.
      const ctx = h.t.c.ctx;
      engine(h).stop();
      const fresh = new AutomationEngine(ctx, { tickMs: 0 });
      ctx.services.set("automationEngine", fresh);
      fresh.start();
      try {
        await fresh.tick();
        requireService(ctx, "dispatcher").tick();
        expect(itemOf(h, item.id)).toMatchObject({
          state: "queued",
          revisionRequested: true,
          waitReason: { code: "concurrency", message: QUEUED },
        });
        expect(runsOf(h, t)).toHaveLength(1);
        await free(h, other);
        await fresh.tick();
        await until(() => task(h, t.id).currentRunId !== firstRun, 5000);
        await untilRun(h, t.id, "running");
        expect(runsOf(h, t)).toHaveLength(2);
        expect(task(h, t.id).review.feedback).toEqual(["A"]);
      } finally {
        fresh.stop();
      }
    });

    it("queues it while the project is at its limit, and the dispatcher keeps to the limit", async () => {
      const { h, a, item, t, firstRun, other } = await full(blocked);
      await h.t.admin("PATCH", `/api/automations/${a.id}`, { limits: { maxConcurrent: 2 } });
      await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { maxConcurrentRuns: 1 });
      expect(await get(h, item.id)).toMatchObject({ replyUnavailable: null });
      const res = await revise(h, item.id, { runId: firstRun, decisionId: null, feedback: "A" });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ state: "queued", waitReason: { message: QUEUED } });
      // The automation has a slot: it is admitted, and waits for the project.
      await untilItem(h, item.id, (i) => i.state === "running");
      requireService(h.t.c.ctx, "dispatcher").tick();
      expect(requireService(h.t.c.ctx, "dispatcher").eligibility(task(h, t.id))).toMatchObject({
        wait: "project_limit",
      });
      expect(runsOf(h, t)).toHaveLength(1);
      await free(h, other);
      await until(() => task(h, t.id).currentRunId !== firstRun, 5000);
      expect((await untilRun(h, t.id, "running")).sessionId).toBe(item.sessionId);
    });

    const refusals: [string, (h: Harness, a: { id: string }) => Promise<unknown>, RegExp][] = [
      [
        "a disabled automation",
        (h, a) => h.t.admin("PATCH", `/api/automations/${a.id}`, { enabled: false }),
        /automation is off/,
      ],
      ["paused dispatch", async (h) => h.t.c.store.setDispatchPaused(true), /Dispatch is paused/],
      ["an offline host", (h) => h.host.close(), /offline/],
    ];
    for (const [name, make, message] of refusals) {
      it(`still refuses ${name}`, async () => {
        const { h, a, item, t, firstRun } = await full(blocked);
        await make(h, a);
        expect((await get(h, item.id))?.replyUnavailable).toMatch(message);
        const res = await revise(h, item.id, { runId: firstRun, decisionId: null, feedback: "x" });
        expect(res.status).toBe(409);
        expect(res.body.error.message).toMatch(message);
        unchanged(h, item, t, firstRun);
      });
    }

    it("follows its task to Canceled or the Backlog while it waits", async () => {
      const { h, item, t, firstRun, other } = await full(blocked);
      await revise(h, item.id, { runId: firstRun, decisionId: null, feedback: "A" });
      putTaskState(h.t.c.ctx, task(h, t.id), "backlog");
      expect(itemOf(h, item.id)).toMatchObject({
        state: "held",
        hold: { code: "skipped" },
        waitReason: null,
      });
      const res = await h.t.admin("POST", `/api/tasks/${t.id}/cancel`, {});
      expect(res.status).toBe(200);
      await untilItem(h, item.id, (i) => i.state === "rejected");
      await free(h, other);
      await engine(h).tick();
      expect(itemOf(h, item.id).state).toBe("rejected");
      expect(runsOf(h, t)).toHaveLength(1);
    });

    it("gives the plan back, with your guidance kept, when its session cannot take it", async () => {
      const { h, item, t, firstRun, other } = await full(blocked);
      await revise(h, item.id, { runId: firstRun, decisionId: null, feedback: "A" });
      const spaces = workspaces(h);
      const session = h.t.c.store.sessions.require(item.sessionId!);
      h.t.c.store.putSession({ ...session, archivedAt: new Date(h.t.clock.now).toISOString() });
      await free(h, other);
      const back = await untilItem(h, item.id, (i) => i.state === "needs_you");
      expect(back.revisionRequested).toBeUndefined();
      expect(back).toMatchObject({
        waitReason: null,
        note: "Its session is archived. Your guidance is kept on its task.",
        sessionId: item.sessionId,
      });
      expect(task(h, t.id)).toMatchObject({
        state: "review",
        currentRunId: firstRun,
        sessionId: item.sessionId,
        blocked: { reason: "Its session is archived." },
      });
      expect(task(h, t.id).review.feedback).toEqual(["A"]);
      expect(
        h.t.c.ctx.attention.open({ taskId: t.id, reason: "ready_for_review" })[0]?.summary,
      ).toContain("Its session is archived");
      expect(await get(h, item.id)).toMatchObject({ replyUnavailable: "Its session is archived." });
      await engine(h).tick();
      expect(runsOf(h, t)).toHaveLength(1);
      expect(workspaces(h)).toBe(spaces);
    });

    it("does not follow its task to another session while it waits", async () => {
      const { h, item, t, firstRun, other } = await full(blocked);
      await revise(h, item.id, { runId: firstRun, decisionId: null, feedback: "A" });
      putTaskState(h.t.c.ctx, task(h, t.id), "ready", { sessionId: other.sessionId });
      expect(itemOf(h, item.id)).toMatchObject({ state: "queued", sessionId: item.sessionId });
      await free(h, other);
      const back = await untilItem(h, item.id, (i) => i.state === "needs_you");
      expect(back.note).toContain("Its task moved to another session.");
      expect(task(h, t.id)).toMatchObject({ state: "review", currentRunId: firstRun });
      expect(task(h, t.id).review.feedback).toEqual(["A"]);
      expect(runsOf(h, t)).toHaveLength(1);
    });
  });

  describe("when it cannot be answered", () => {
    async function refused(
      h: Harness,
      item: AutomationItem,
      t: Task,
      runId: string,
      message: RegExp,
    ) {
      const a = await get(h, item.id);
      expect(a?.replyUnavailable).toMatch(message);
      const res = await revise(h, item.id, { runId, decisionId: null, feedback: "x" });
      expect(res.status).toBe(409);
      expect(res.body.error.message).toMatch(message);
      unchanged(h, item, t, runId);
    }

    it("a plan only is read-only", async () => {
      const { h, item, t, firstRun } = await assessed(ready, {}, "plan");
      await untilItem(h, item.id, (i) => i.state === "prepared");
      const a = await get(h, item.id);
      expect(a).toMatchObject({ status: "prepared", decisionId: null });
      expect(a?.replyUnavailable).toMatch(/plan only/);
      const res = await revise(h, item.id, { runId: firstRun, decisionId: null, feedback: "x" });
      expect(res.status).toBe(409);
      expect(itemOf(h, item.id).state).toBe("prepared");
      expect(task(h, t.id).review.feedback).toEqual([]);
    });

    it("a disabled automation", async () => {
      const { h, a: auto, item, t, firstRun } = await assessed(blocked);
      await untilItem(h, item.id, (i) => i.state === "needs_you");
      await h.t.admin("PATCH", `/api/automations/${auto.id}`, { enabled: false });
      await refused(h, item, t, firstRun, /automation is off/);
    });

    it("a project with Auto-start off", async () => {
      const { h, item, t, firstRun } = await assessed(blocked);
      await untilItem(h, item.id, (i) => i.state === "needs_you");
      await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { automationEnabled: false });
      await refused(h, item, t, firstRun, /Auto-start is off/);
    });

    it("paused dispatch", async () => {
      const { h, item, t, firstRun } = await assessed(blocked);
      await untilItem(h, item.id, (i) => i.state === "needs_you");
      h.t.c.store.setDispatchPaused(true);
      await refused(h, item, t, firstRun, /Dispatch is paused/);
    });

    it("a session that is busy", async () => {
      const { h, item, t, firstRun } = await assessed(blocked);
      await untilItem(h, item.id, (i) => i.state === "needs_you");
      const session = h.t.c.store.sessions.require(item.sessionId!);
      h.t.c.store.putSession({ ...session, runtime: "running" });
      await refused(h, item, t, firstRun, /busy/);
    });

    it("an archived session", async () => {
      const { h, item, t, firstRun } = await assessed(blocked);
      await untilItem(h, item.id, (i) => i.state === "needs_you");
      const session = h.t.c.store.sessions.require(item.sessionId!);
      h.t.c.store.putSession({ ...session, archivedAt: new Date().toISOString() });
      await refused(h, item, t, firstRun, /archived/);
    });

    it("a host that is offline", async () => {
      const { h, item, t, firstRun } = await assessed(blocked);
      await untilItem(h, item.id, (i) => i.state === "needs_you");
      await h.host.close();
      await refused(h, item, t, firstRun, /offline/);
    });
  });

  it("is not an assessment while it works, or for a review a person took over", async () => {
    const { h, item, t } = await assessed(blocked);
    await untilItem(h, item.id, (i) => i.state === "needs_you");
    const run = h.t.c.store.runs.require(t.currentRunId!);
    h.t.c.store.putRun({ ...run, controlMode: "human" });
    expect(await get(h, item.id)).toBeNull();
    expect((await get(h, "aitm_missing")) ?? null).toBeNull();
  });
});

describe("batch start (Run now)", () => {
  const night = { start: "23:00", end: "06:00", timezone: "UTC" };
  const NOON = Date.parse("2026-12-01T12:00:00Z");
  const singles = (ns: number[]) =>
    `PIFI_GROUPS: ${JSON.stringify(ns.map((n) => ({ issues: [n], title: `Change ${n}`, reason: "A separate change", after: [] })))}\nPIFI: DONE`;

  /** A coordinated automation outside its allowed hours, with its issues queued. */
  async function queuedAtNoon(limits: Record<string, unknown>, n = 3) {
    const { h, world } = await setup();
    world.issues = Array.from({ length: n }, (_, i) => issue(i + 1));
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { maxConcurrentRuns: 4 });
    h.t.clock.now = NOON;
    const a = await automation(h, {
      recipe: { kind: "staged", coordinate: true },
      limits: { activeHours: night, ...limits },
    });
    await engine(h).tick();
    expect(items(h, a.id)).toHaveLength(n);
    expect(items(h, a.id).every((i) => i.waitReason?.code === "outside_hours")).toBe(true);
    return { h, world, a };
  }

  async function runNow(h: Harness, automationId: string) {
    const r = await h.t.admin("POST", `/api/automations/${automationId}/run`, {});
    expect(r.status).toBe(201);
    expect(r.body.occurrence).toMatchObject({ reason: "Batch start requested", outcome: null });
    const id: string = r.body.occurrence.id;
    await until(() => !!h.t.c.store.occurrences.require(id).outcome, 5000);
    return h.t.c.store.occurrences.require(id);
  }

  /** A start counted in the last day, as an earlier discarded attempt is. */
  function startedBefore(h: Harness, automationId: string) {
    const first = items(h, automationId)[0]!;
    const now = h.t.c.store.nowIso();
    h.t.c.store.automationItems.upsert({
      ...first,
      id: newId("wki"),
      key: "issue:I_99",
      aliases: [],
      state: "rejected",
      taskId: newId("tsk"),
      startedAt: now,
      endedAt: now,
    });
  }

  it("starts the seed outside the hours, then waits for a slot, not the hours", async () => {
    const { h, a } = await queuedAtNoon({ maxConcurrent: 2 });
    const occ = await runNow(h, a.id);
    const until4h = new Date(Date.parse(occ.createdAt) + 4 * 3_600_000).toISOString();
    const seed = items(h, a.id).find((i) => i.state === "running")!;
    expect(seed.coordination).toMatchObject({ phase: "planning" });
    expect(occ.outcome).toBe("3 queued issues: 1 starting, 2 waiting (Reviewing issues together)");
    await untilRun(h, seed.taskId!, "running");
    // Its first launch used the batch start: it is spent.
    expect(itemOf(h, seed.id).manualStart ?? null).toBeNull();
    const followers = items(h, a.id).filter((i) => i.id !== seed.id);
    for (const f of followers) {
      expect(f).toMatchObject({
        state: "queued",
        taskId: null,
        manualStart: { occurrenceId: occ.id, until: until4h },
      });
    }

    review(h, seed.taskId!, singles([1, 2, 3]));
    await until(() => itemOf(h, seed.id).coordination?.phase === "grouped", 5000);
    // Two slots: the seed and one more. The third waits for a slot, not for the hours.
    await until(() => items(h, a.id).filter((i) => i.state === "running").length === 2, 5000);
    const third = items(h, a.id).find((i) => i.state === "queued")!;
    await untilItem(h, third.id, (i) => i.waitReason?.code === "concurrency");
    expect(itemOf(h, third.id)).toMatchObject({
      taskId: null,
      waitReason: { message: "Waiting for a free slot" },
      manualStart: { occurrenceId: occ.id },
    });
    expect(items(h, a.id).filter((i) => i.taskId)).toHaveLength(2);
  });

  it("does not let what arrives later in, and a second click starts nothing twice", async () => {
    const { h, world, a } = await queuedAtNoon({ maxConcurrent: 1 }, 2);
    const occ = await runNow(h, a.id);
    const seed = items(h, a.id).find((i) => i.state === "running")!;
    await untilRun(h, seed.taskId!, "running");
    world.issues.push(issue(3));
    h.t.clock.advance(16 * 60_000);
    await engine(h).tick();
    const late = items(h, a.id).find((i) => i.subject.kind === "issue" && i.subject.number === 3)!;
    expect(late).toMatchObject({ state: "queued", taskId: null });
    expect(late.manualStart ?? null).toBeNull();
    expect(itemOf(h, items(h, a.id)[1]!.id).manualStart?.occurrenceId).toBe(occ.id);

    const again = await runNow(h, a.id);
    expect(again.id).not.toBe(occ.id);
    expect(items(h, a.id).filter((i) => i.taskId)).toHaveLength(1);
    expect(h.t.c.store.tasks.list("automation_id = ?", [a.id])).toHaveLength(1);
    expect(commandsOf(h.host, "dispatch.start")).toHaveLength(1);
  });

  it("plans a stale batch again from what it offered, not from what arrived later", async () => {
    const { h, world, a } = await queuedAtNoon({ maxConcurrent: 1 }, 2);
    await runNow(h, a.id);
    const seed = items(h, a.id).find((i) => i.state === "running")!;
    await untilRun(h, seed.taskId!, "running");
    // Its grant is used up at launch; issue 3 arrives while it plans.
    expect(itemOf(h, seed.id).manualStart ?? null).toBeNull();
    world.issues.push(issue(3));
    h.t.clock.advance(16 * 60_000);
    await engine(h).tick();
    const late = items(h, a.id).find((i) => i.subject.kind === "issue" && i.subject.number === 3)!;
    expect(late).toMatchObject({ state: "queued", taskId: null });
    // Issue 2 changed while it was planned: the partition is stale.
    world.bodies[2] = "Changed while planning";
    review(h, seed.taskId!, singles([1, 2]));
    const refreshed = await untilItem(
      h,
      seed.id,
      (i) => i.coordination?.phase === "planning" && i.coordination.refreshed,
    );
    expect(
      refreshed.coordination?.phase === "planning" &&
        refreshed.coordination.candidates.map((c) => c.number),
    ).toEqual([1, 2]);
    expect(task(h, seed.taskId!).title).toBe("Plan 2 issues for App");
    expect(itemOf(h, late.id)).toMatchObject({ state: "queued", taskId: null });
    expect(itemOf(h, late.id).coordination ?? null).toBeNull();
  });

  it("keeps the daily start limit and ends after four hours", async () => {
    const { h, a } = await queuedAtNoon({ maxStartsPerDay: 1 }, 2);
    startedBefore(h, a.id);
    const occ = await runNow(h, a.id);
    expect(occ.outcome).toBe(
      "2 queued issues: none started yet, 2 waiting (Today's limit of 1 starts was reached)",
    );
    const queued = items(h, a.id).filter((i) => i.state === "queued");
    expect(queued).toHaveLength(2);
    for (const i of queued) {
      expect(i).toMatchObject({
        taskId: null,
        waitReason: { code: "daily_cap" },
        manualStart: { occurrenceId: occ.id },
      });
    }
    h.t.clock.advance(4 * 3_600_000 + 60_000);
    await engine(h).tick();
    for (const i of items(h, a.id).filter((x) => x.state === "queued")) {
      expect(i.manualStart ?? null).toBeNull();
      expect(i).toMatchObject({ taskId: null, waitReason: { code: "outside_hours" } });
    }
  });

  it("is withdrawn when the automation is turned off", async () => {
    const { h, a } = await queuedAtNoon({ maxStartsPerDay: 1 }, 2);
    startedBefore(h, a.id);
    const occ = await runNow(h, a.id);
    expect(items(h, a.id).filter((i) => i.manualStart?.occurrenceId === occ.id).length).toBe(2);
    const off = await h.t.admin("PATCH", `/api/automations/${a.id}`, { enabled: false });
    expect(off.status).toBe(200);
    expect(items(h, a.id).filter((i) => i.manualStart)).toEqual([]);
    // Turned off, Run now is only a check: nothing is marked.
    const r = await h.t.admin("POST", `/api/automations/${a.id}/run`, {});
    expect(r.body.occurrence.reason).not.toBe("Batch start requested");
  });
});

describe("run selection", () => {
  const night = { start: "23:00", end: "06:00", timezone: "UTC" };
  const NOON = Date.parse("2026-12-01T12:00:00Z");
  const singles = (ns: number[]) =>
    `PIFI_GROUPS: ${JSON.stringify(ns.map((n) => ({ issues: [n], title: `Change ${n}`, reason: `Separate behavior ${n}`, after: [] })))}\nPIFI: DONE`;
  const get = (h: Harness, path: string) => h.t.admin("GET", path);
  const ref = (n: number) => ({
    nodeId: `I_${n}`,
    repository: "me/app",
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/me/app/issues/${n}`,
  });
  const numbersOf = (list: { number: number }[]) => list.map((i) => i.number);

  /** A stored item of the automation for one issue (what an earlier run left). */
  const put = (h: Harness, automationId: string, n: number, over: Partial<AutomationItem> = {}) =>
    h.t.c.store.automationItems.upsert({
      id: newId("wki"),
      automationId,
      key: `issue:I_${n}`,
      attempt: 1,
      projectId: h.project.id,
      title: `Issue ${n}`,
      subject: { kind: "issue", ...ref(n), also: [] },
      coordination: null,
      state: "queued",
      stage: null,
      level: "pr",
      reached: "none",
      declaredBranch: null,
      aliases: [],
      combined: [],
      parent: null,
      baseHead: null,
      decisionId: null,
      gateStage: null,
      pending: [],
      blocked: null,
      resumeState: null,
      restoreHead: null,
      refreshedAt: null,
      fixes: 0,
      proposal: null,
      hold: null,
      waitReason: null,
      note: null,
      occurrenceId: null,
      taskId: null,
      sessionId: null,
      hostId: null,
      branch: null,
      base: null,
      head: null,
      pullRequest: null,
      previewUrl: null,
      checks: null,
      costUsd: null,
      startedAt: null,
      endedAt: null,
      createdAt: h.t.c.store.nowIso(),
      updatedAt: h.t.c.store.nowIso(),
      ...over,
    });

  /** A coordinated automation outside its allowed hours, with its issues queued. */
  async function queuedAtNoon(n = 3) {
    const { h, world } = await setup();
    world.issues = Array.from({ length: n }, (_, i) => issue(i + 1));
    await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { maxConcurrentRuns: 4 });
    h.t.clock.now = NOON;
    const a = await automation(h, {
      recipe: { kind: "staged", coordinate: true },
      limits: { activeHours: night, maxConcurrent: 2 },
    });
    await engine(h).tick();
    expect(items(h, a.id)).toHaveLength(n);
    return { h, world, a };
  }

  async function runNow(h: Harness, automationId: string) {
    const r = await h.t.admin("POST", `/api/automations/${automationId}/run`, {});
    expect(r.status).toBe(201);
    const id: string = r.body.occurrence.id;
    await until(() => !!h.t.c.store.occurrences.require(id).outcome, 5000);
    return h.t.c.store.occurrences.require(id);
  }

  it("records why these issues were taken when the seed's task is created", async () => {
    const { h, world } = await setup();
    world.issues = [1, 2, 3, 4, 5, 6].map((n) => issue(n, { labels: ["analytics"] }));
    const a = await automation(h, {
      recipe: { kind: "staged", coordinate: true },
      sources: [{ kind: "issues", since: "all", statuses: ["Todo"], skipLabels: ["wip"] }],
      limits: { maxConcurrent: 2, maxAwaitingReview: 3 },
    });
    // Issue 6 was tried two hours ago and did not land: it is skipped before it gets a new row.
    const endedAt = new Date(h.t.c.store.now().getTime() - 2 * 3_600_000).toISOString();
    put(h, a.id, 6, { state: "rejected", endedAt, startedAt: endedAt });
    const { item: seed, t } = await started(h, a.id);
    const selection = seed.selection!;
    expect(selection).toMatchObject({
      trigger: "watch",
      automationName: "Issues",
      projectName: "App",
      matchedCount: 6,
      excludedCount: 1,
      complete: true,
      maxAwaitingReview: 3,
      maxConcurrent: 2,
      rules: { assigned: false, statuses: ["Todo"], labels: [], skipLabels: ["wip"], since: "all" },
    });
    expect(selection.occurrenceId).toBeUndefined();
    expect(numbersOf(selection.included)).toEqual([1, 2, 3, 4, 5]);
    expect(selection.included.every((i) => i.matchedBy.join() === "Status: Todo")).toBe(true);
    expect(selection.excluded).toEqual([
      {
        number: 6,
        reason: "Tried recently; the next attempt waits",
        until: new Date(Date.parse(endedAt) + 20 * 3_600_000).toISOString(),
      },
    ]);
    // The detail carries it; the list says only what started the run.
    const detail = (await get(h, `/api/automations/batches/${seed.id}`)).body.batch;
    expect(detail).toMatchObject({ startKind: "watch", selection });
    const list = (await get(h, "/api/automations/batches")).body.batches;
    expect(list[0]).toMatchObject({ id: seed.id, startKind: "watch" });
    expect(list[0]).not.toHaveProperty("selection");
    expect(list[0]).not.toHaveProperty("priorCooldowns");
    // Any member resolves to it by exact membership, a follower too; unknown ids to none.
    const follower = items(h, a.id).find((i) => i.id !== seed.id && i.state === "queued")!;
    expect((await get(h, `/api/automations/items/${seed.id}/batch`)).body).toEqual({
      batch: list[0],
    });
    expect((await get(h, `/api/automations/items/${follower.id}/batch`)).body).toEqual({
      batch: list[0],
    });
    expect((await get(h, "/api/automations/items/wki_unknown/batch")).body).toEqual({
      batch: null,
    });

    // It survives grouping, and a later change of the automation does not rewrite it.
    review(h, t.id, singles([1, 2, 3, 4, 5]));
    await until(() => itemOf(h, seed.id).coordination?.phase === "grouped", 5000);
    expect(itemOf(h, seed.id).selection).toEqual(selection);
    const saved = h.t.c.store.automations.require(a.id);
    h.t.c.store.automations.upsert({
      ...saved,
      name: "Renamed",
      sources: [{ kind: "issues", since: "now", statuses: ["Done"], skipLabels: [], labels: [] }],
    } as never);
    const after = (await get(h, `/api/automations/batches/${seed.id}`)).body.batch;
    expect(after.automationName).toBe("Renamed");
    expect(after.selection).toEqual(selection);
    expect(after.selection.automationName).toBe("Issues");
    expect(after.selection.rules.statuses).toEqual(["Todo"]);
  });

  it("records a lone eligible issue the same way, and not for work that is not coordinated", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1)];
    const a = await automation(h, { recipe: { kind: "staged", coordinate: true } });
    const { item } = await started(h, a.id);
    expect(item.coordination ?? null).toBeNull();
    expect(item.selection).toMatchObject({ trigger: "watch", matchedCount: 1, excludedCount: 0 });
    expect(numbersOf(item.selection!.included)).toEqual([1]);
    const batch = (await get(h, `/api/automations/items/${item.id}/batch`)).body.batch;
    expect(batch).toMatchObject({ id: item.id, issueCount: 1, startKind: "watch" });
    expect(batch).not.toHaveProperty("selection");
  });

  it("does not record a selection for work that is not coordinated", async () => {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2)];
    const a = await automation(h);
    const { item } = await started(h, a.id);
    expect(item.selection).toBeUndefined();
  });

  it("keeps a manual start's occurrence after its grant is cleared, and a later click cannot change it", async () => {
    const { h, a } = await queuedAtNoon();
    const occ = await runNow(h, a.id);
    const seed = items(h, a.id).find((i) => i.state === "running")!;
    await untilRun(h, seed.taskId!, "running");
    // The grant was used at launch and removed from the seed; the record stays.
    expect(itemOf(h, seed.id).manualStart ?? null).toBeNull();
    const selection = itemOf(h, seed.id).selection!;
    expect(selection).toMatchObject({
      trigger: "manual",
      occurrenceId: occ.id,
      requestedAt: occ.createdAt,
      matchedCount: 3,
      excludedCount: 0,
    });
    expect(numbersOf(selection.included)).toEqual([1, 2, 3]);
    // Only the seed carries it: the followers it marked have none.
    for (const f of items(h, a.id).filter((i) => i.id !== seed.id)) {
      expect(f.selection).toBeUndefined();
    }
    h.t.clock.advance(60_000);
    const again = await runNow(h, a.id);
    expect(again.id).not.toBe(occ.id);
    expect(itemOf(h, seed.id).selection).toEqual(selection);
    review(h, seed.taskId!, singles([1, 2, 3]));
    await until(() => itemOf(h, seed.id).coordination?.phase === "grouped", 5000);
    expect(itemOf(h, seed.id).selection).toEqual(selection);
    const follower = items(h, a.id).find((i) => i.id !== seed.id)!;
    const batch = (await get(h, `/api/automations/items/${follower.id}/batch`)).body.batch;
    expect(batch).toMatchObject({ id: seed.id, startKind: "manual" });
  });

  it("records an ordinary poll as the automatic issue watch, with no request time", async () => {
    const { h, world } = await setup();
    world.issues = [1, 2].map((n) => issue(n));
    const a = await automation(h, { recipe: { kind: "staged", coordinate: true } });
    const { item } = await started(h, a.id);
    expect(item.manualStart ?? null).toBeNull();
    expect(item.selection?.trigger).toBe("watch");
    expect(item.selection?.requestedAt).toBeUndefined();
  });

  it("carries the trigger through a stale refresh and updates only the final pool", async () => {
    const { h, world, a } = await queuedAtNoon();
    const occ = await runNow(h, a.id);
    const seed = items(h, a.id).find((i) => i.state === "running")!;
    await untilRun(h, seed.taskId!, "running");
    const first = itemOf(h, seed.id).selection!;
    // Issue 2 leaves while it plans; its grant is gone from the seed by now.
    world.issues = world.issues.filter((i) => i.number !== 2);
    review(h, seed.taskId!, singles([1, 2, 3]));
    await untilItem(
      h,
      seed.id,
      (i) => i.coordination?.phase === "planning" && i.coordination.refreshed,
    );
    const refreshed = itemOf(h, seed.id).selection!;
    expect(refreshed).toMatchObject({
      trigger: "manual",
      occurrenceId: occ.id,
      requestedAt: occ.createdAt,
      at: first.at,
      matchedCount: 2,
      excludedCount: 0,
    });
    expect(numbersOf(refreshed.included)).toEqual([1, 3]);
  });

  it("keeps a run without a record as it was: a refresh does not invent its trigger", async () => {
    const { h, world } = await setup();
    world.issues = [1, 2, 3].map((n) => issue(n));
    const a = await automation(h, { recipe: { kind: "staged", coordinate: true } });
    const { item, t } = await started(h, a.id);
    // An older run: it has no record.
    const { selection: _gone, ...older } = itemOf(h, item.id);
    h.t.c.store.automationItems.upsert(older as AutomationItem);
    world.issues = world.issues.filter((i) => i.number !== 2);
    review(h, t.id, singles([1, 2, 3]));
    await untilItem(
      h,
      item.id,
      (i) => i.coordination?.phase === "planning" && i.coordination.refreshed,
    );
    expect(itemOf(h, item.id).selection).toBeUndefined();
  });

  it("lists, for a run without a record, earlier failed attempts still in their gap", async () => {
    const { h, world } = await setup();
    world.issues = [1, 2, 3].map((n) => issue(n));
    const a = await automation(h, { recipe: { kind: "staged", coordinate: true } });
    const { item, t } = await started(h, a.id);
    const { selection: _gone, ...older } = itemOf(h, item.id);
    h.t.c.store.automationItems.upsert(older as AutomationItem);
    review(h, t.id, singles([1, 2, 3]));
    await until(() => itemOf(h, item.id).coordination?.phase === "grouped", 5000);
    const start = Date.parse(itemOf(h, item.id).startedAt ?? itemOf(h, item.id).createdAt);
    const before = (hours: number) => new Date(start - hours * 3_600_000).toISOString();
    const attempt = (n: number, state: AutomationItem["state"], hours: number) =>
      put(h, a.id, n, { state, endedAt: before(hours), startedAt: before(hours + 1) });
    attempt(50, "rejected", 2);
    attempt(51, "failed", 19);
    attempt(52, "rejected", 20); // exactly the gap: no longer cooling down
    attempt(53, "rejected", 30);
    attempt(54, "merged", 2); // finished, not a failed attempt
    put(h, a.id, 2, { state: "rejected", endedAt: before(3), attempt: 2 }); // in this plan
    put(h, a.id, 55, { state: "failed", endedAt: before(-1) }); // ended after this started
    // The same issue twice: the latest end counts.
    attempt(56, "rejected", 10);
    put(h, a.id, 56, { state: "failed", endedAt: before(4), attempt: 2 });
    const batch = (await get(h, `/api/automations/batches/${item.id}`)).body.batch;
    expect(batch.selection).toBeUndefined();
    expect(batch.startKind).toBeUndefined();
    expect(batch.priorCooldowns).toEqual([
      { number: 50, until: new Date(Date.parse(before(2)) + 20 * 3_600_000).toISOString() },
      { number: 51, until: new Date(Date.parse(before(19)) + 20 * 3_600_000).toISOString() },
      { number: 56, until: new Date(Date.parse(before(4)) + 20 * 3_600_000).toISOString() },
    ]);
    // A summary never carries it.
    const list = (await get(h, "/api/automations/batches")).body.batches;
    expect(list[0]).not.toHaveProperty("priorCooldowns");
  });

  it("finds an old finished run's batch from any member, past the list's history cap", async () => {
    const unavailable = () => {
      throw new Error("Repository provider is unavailable");
    };
    h = await setupHarness({
      coordinator: {
        repositoryProvider: new FakeRepositoryProvider(
          () => [fixtureRepository("me", "app")],
          "github.com",
          "pifi-fixture",
          { repoIssuesPage: unavailable, describeIssue: unavailable, repoIssue: unavailable },
        ),
      },
    });
    engine(h).stop();
    const a = await automation(h, {
      enabled: false,
      recipe: { kind: "staged", coordinate: true },
    });
    const base = Date.parse("2026-12-01T00:00:00Z");
    const at = (n: number) => new Date(base + n * 60_000).toISOString();
    const done = (n: number, seedId: string, title: string, over: Partial<AutomationItem> = {}) =>
      put(h!, a.id, n, {
        state: "merged",
        startedAt: at(n),
        endedAt: at(n + 1),
        createdAt: at(n),
        updatedAt: at(n + 1),
        coordination: { phase: "grouped", seedId, title, reason: "Why", after: [] },
        ...over,
      });
    // 55 finished plans, a pair each: the list shows the latest 50 only.
    const seeds: { seed: AutomationItem; follower: AutomationItem; n: number }[] = [];
    for (let k = 0; k < 55; k++) {
      const id = newId("wki");
      const n = k * 2 + 1;
      const seed = done(n, id, `Change ${n}`, {
        id,
        selection: {
          at: at(n),
          trigger: "watch",
          automationName: "Issues",
          projectName: "App",
          rules: { assigned: false, statuses: ["Todo"], labels: [], skipLabels: [], since: "all" },
          matchedCount: 2,
          included: [{ nodeId: `I_${n}`, number: n, matchedBy: ["Status: Todo"] }],
          excluded: [],
          excludedCount: 0,
          complete: true,
          maxAwaitingReview: null,
          maxConcurrent: null,
        },
      });
      const follower = done(n + 1, id, `Change ${n + 1}`);
      seeds.push({ seed, follower, n });
    }
    const listed = (await get(h, "/api/automations/batches")).body.batches;
    expect(listed).toHaveLength(50);
    const oldest = seeds[0]!;
    expect(listed.map((b: { id: string }) => b.id)).not.toContain(oldest.seed.id);
    for (const member of [oldest.seed, oldest.follower]) {
      const found = (await get(h, `/api/automations/items/${member.id}/batch`)).body.batch;
      expect(found).toMatchObject({
        id: oldest.seed.id,
        phase: "finished",
        startKind: "watch",
        issueCount: 2,
      });
      expect(found).not.toHaveProperty("selection");
    }
    // An item that is in no batch, or only some other plan's, is not guessed at.
    const stray = put(h, a.id, 500, { state: "rejected", endedAt: at(10) });
    expect((await get(h, `/api/automations/items/${stray.id}/batch`)).body).toEqual({
      batch: null,
    });
    const sameIssue = put(h, a.id, oldest.n, { state: "queued", attempt: 2 });
    expect((await get(h, `/api/automations/items/${sameIssue.id}/batch`)).body).toEqual({
      batch: null,
    });
  });
});

describe("batches", () => {
  const ref = (n: number) => ({
    nodeId: `I_${n}`,
    repository: "me/app",
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/me/app/issues/${n}`,
  });
  const overview =
    "Issues 1 and 2 share one behavior and go together. Issue 3 relies on that contract, so it runs after them.";
  const planned = `## Approach\n\n${overview}\n\nPIFI_GROUPS: [{"issues":[1,2],"title":"Shared change","reason":"One behavior","after":[]},{"issues":[3],"title":"Dependent change","reason":"Needs the shared contract","after":[1]}]\nPIFI: DONE`;
  const blocked =
    'PIFI_BRIEF: {"change":"Implement it","defaults":"","blockers":"Which unit should it use?","followUp":""}\nPIFI_OUTCOME: ready';
  const singles = (ns: number[]) =>
    `PIFI_GROUPS: ${JSON.stringify(ns.map((n) => ({ issues: [n], title: `Change ${n}`, reason: `Separate behavior ${n}`, after: [] })))}\nPIFI: DONE`;
  const get = async (h: Harness, path: string) => {
    const r = await h.t.admin("GET", path);
    return r;
  };
  const byNumber = (h: Harness, id: string, n: number) =>
    items(h, id).find((i) => i.subject.kind === "issue" && i.subject.number === n)!;

  /** A real host reports its active policy bridge; reusing an idle session requires it. */
  function trusted(h: Harness, sessionId: string) {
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
      {
        authenticatedHostId: session.hostId,
        sessionId: session.id,
        nativeSessionId,
        runtimeId: "runtime",
      },
      {
        cwd: session.cwd,
        cwdReal: session.cwd,
        workspaceRoot: session.cwd,
        workspaceRootReal: session.cwd,
      },
    );
  }

  /** The second turn of the seed's task (its grouped assessment) is running. */
  async function assessing(h: Harness, taskId: string, before: string | null) {
    await until(() => task(h, taskId).currentRunId !== before, 5000);
    await untilRun(h, taskId, "running");
  }

  it("plans, stores the plan as applied, and keeps it when the reply changes", async () => {
    const { h, world } = await setup();
    world.issues = [1, 2, 3].map((n) => issue(n));
    const a = await automation(h, {
      recipe: { kind: "staged", coordinate: true },
      limits: { maxConcurrent: 1 },
    });
    const { item: seed, t } = await started(h, a.id);
    expect(t.title).toBe("Plan 3 issues for App");
    const planning = (await get(h, "/api/automations/batches")).body.batches;
    expect(planning).toEqual([
      expect.objectContaining({
        id: seed.id,
        automationId: a.id,
        automationName: "Issues",
        projectName: "App",
        phase: "planning",
        issueCount: 3,
        changeCount: 0,
        assessedCount: 0,
        queuedCount: 0,
        runningCount: 1,
        sessionCount: 1,
        taskIds: [t.id],
        sessionIds: [seed.sessionId],
        memberIds: [seed.id, byNumber(h, a.id, 2).id, byNumber(h, a.id, 3).id],
      }),
    ]);
    expect(planning[0]).not.toHaveProperty("groups");
    const during = (await get(h, `/api/automations/batches/${seed.id}`)).body.batch;
    expect(during).toMatchObject({ phase: "planning", groups: [], summary: "" });

    const firstRun = t.currentRunId;
    trusted(h, seed.sessionId!);
    review(h, t.id, planned);
    await until(() => itemOf(h, seed.id).coordination?.phase === "grouped", 5000);
    const third = byNumber(h, a.id, 3);
    const stored = itemOf(h, seed.id).batchPlan;
    expect(stored).toEqual({
      plannedAt: expect.any(String),
      summary: overview,
      groups: [
        {
          id: seed.id,
          issues: [ref(1), ref(2)],
          title: "Shared change",
          reason: "One behavior",
          after: [],
        },
        {
          id: third.id,
          issues: [ref(3)],
          title: "Dependent change",
          reason: "Needs the shared contract",
          after: [seed.id],
        },
      ],
    });
    await assessing(h, t.id, firstRun);
    expect(task(h, t.id).title).toBe("#1 + #2: Shared change");

    // The assessment's reply replaces the planner's: the stored plan does not change.
    review(h, t.id, blocked);
    await untilItem(h, seed.id, (i) => i.state === "needs_you");
    expect(itemOf(h, seed.id).batchPlan).toEqual(stored);
    const r = await get(h, `/api/automations/batches/${seed.id}`);
    expect(r.status).toBe(200);
    expect(r.body.batch).toMatchObject({
      id: seed.id,
      phase: "active",
      summary: overview,
      issueCount: 3,
      changeCount: 2,
      assessedCount: 1,
      queuedCount: 1,
      runningCount: 0,
      sessionCount: 1,
      memberIds: [seed.id, third.id],
      taskIds: [t.id],
      groups: [
        {
          id: seed.id,
          after: [],
          assessed: true,
          item: { id: seed.id, state: "needs_you" },
        },
        {
          id: third.id,
          after: [seed.id],
          assessed: false,
          workspaceId: null,
          item: { id: third.id, state: "queued", taskId: null },
        },
      ],
    });
  });

  it("reads an older plan from its items: nine changes, one assessed, eight waiting", async () => {
    const { h, world } = await setup();
    const ns = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    world.issues = ns.map((n) => issue(n));
    const a = await automation(h, {
      recipe: { kind: "staged", coordinate: true },
      limits: { maxConcurrent: 1, maxAwaitingReview: 1 },
    });
    const { item: seed, t } = await started(h, a.id);
    const firstRun = t.currentRunId;
    trusted(h, seed.sessionId!);
    review(h, t.id, singles(ns));
    await until(() => itemOf(h, seed.id).coordination?.phase === "grouped", 5000);
    await assessing(h, t.id, firstRun);
    review(h, t.id, blocked);
    await untilItem(h, seed.id, (i) => i.state === "needs_you");
    const { store } = h.t.c;
    // Stored before plans were kept: the batch is read from its members.
    const { batchPlan: _plan, ...legacy } = itemOf(h, seed.id);
    store.automationItems.upsert(legacy);
    // Many newer, unrelated rows do not push the batch out of view.
    const now = store.nowIso();
    for (let n = 100; n < 700; n++) {
      store.automationItems.upsert({
        ...legacy,
        id: newId("wki"),
        key: `issue:I_${n}`,
        subject: { kind: "issue", ...ref(n), also: [] },
        coordination: null,
        state: "no_change",
        reached: "none",
        taskId: null,
        sessionId: null,
        occurrenceId: null,
        startedAt: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    const followers = ns.slice(1).map((n) => byNumber(h, a.id, n));
    for (const f of followers) expect(f).toMatchObject({ state: "queued", taskId: null });
    const expected = {
      id: seed.id,
      phase: "active",
      issueCount: 9,
      changeCount: 9,
      assessedCount: 1,
      queuedCount: 8,
      runningCount: 0,
      sessionCount: 1,
      workspaceCount: 1,
      memberIds: [seed.id, ...followers.map((f) => f.id)],
      taskIds: [t.id],
      sessionIds: [seed.sessionId],
      decisionIds: [],
    };
    const list = (await get(h, `/api/automations/batches?automationId=${a.id}&activeOnly=true`))
      .body.batches;
    expect(list).toEqual([expect.objectContaining(expected)]);
    const batch = (await get(h, `/api/automations/batches/${seed.id}`)).body.batch;
    expect(batch).toMatchObject({ ...expected, summary: "" });
    expect(batch.groups.map((g: { issues: { number: number }[] }) => g.issues[0]!.number)).toEqual(
      ns,
    );
    expect(batch.groups[4]).toMatchObject({
      title: "Change 5",
      reason: "Separate behavior 5",
      after: [],
      assessed: false,
      workspaceId: null,
    });
    expect(batch.groups[0].workspaceId).toEqual(expect.any(String));
    // Only the batch: none of the unrelated rows is one.
    expect((await get(h, "/api/automations/batches")).body.batches).toHaveLength(1);
  });

  it("reads batches from stored items alone, without a provider or a running engine", async () => {
    // Nothing is read from the repository provider: every issue read fails.
    const unavailable = () => {
      throw new Error("Repository provider is unavailable");
    };
    h = await setupHarness({
      coordinator: {
        repositoryProvider: new FakeRepositoryProvider(
          () => [fixtureRepository("me", "app")],
          "github.com",
          "pifi-fixture",
          { repoIssuesPage: unavailable, describeIssue: unavailable, repoIssue: unavailable },
        ),
      },
    });
    engine(h).stop();
    const { store } = h.t.c;
    const project = h.project.id;
    const now = Date.parse("2026-12-15T09:34:00Z");
    const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
    const a = await automation(h, {
      name: "uplft workdays",
      enabled: false,
      recipe: { kind: "staged", coordinate: true },
    });
    const ids = Object.fromEntries(
      ["s1", "f3", "s2", "c11", "s3", "f21", "s4", "s5"].map((k) => [k, newId("wki")]),
    );
    const put = (n: number, over: Partial<AutomationItem> = {}) =>
      store.automationItems.upsert({
        id: newId("wki"),
        automationId: a.id,
        key: `issue:I_${n}`,
        attempt: 1,
        projectId: project,
        title: `Issue ${n}`,
        subject: { kind: "issue", ...ref(n), also: [] },
        coordination: null,
        state: "queued",
        stage: null,
        level: "pr",
        reached: "none",
        declaredBranch: null,
        aliases: [],
        combined: [],
        parent: null,
        baseHead: null,
        decisionId: null,
        gateStage: null,
        pending: [],
        blocked: null,
        resumeState: null,
        restoreHead: null,
        refreshedAt: null,
        fixes: 0,
        proposal: null,
        hold: null,
        waitReason: null,
        note: null,
        occurrenceId: null,
        taskId: null,
        sessionId: null,
        hostId: null,
        branch: null,
        base: null,
        head: null,
        pullRequest: null,
        previewUrl: null,
        checks: null,
        costUsd: null,
        startedAt: null,
        endedAt: null,
        createdAt: at(0),
        updatedAt: at(0),
        ...over,
      });
    const grouped = (seedId: string, after: string[] = [], title = "Change") => ({
      coordination: { phase: "grouped" as const, seedId, title, reason: "Why", after },
    });
    // A plan with a pair, a dependent change and a change no longer in it.
    put(1, {
      id: ids.s1,
      subject: { kind: "issue", ...ref(1), also: [ref(2)] },
      ...grouped(ids.s1!, [], "Pair"),
      state: "committed",
      stage: "implement",
      reached: "commit",
      startedAt: at(1),
      batchPlan: {
        plannedAt: at(2),
        summary: "Do the pair first.",
        groups: [
          { id: ids.s1!, issues: [ref(1), ref(2)], title: "Pair", reason: "Same", after: [] },
          { id: ids.f3!, issues: [ref(3)], title: "Next", reason: "Needs it", after: [ids.s1!] },
          { id: "wki_gone", issues: [ref(4)], title: "Gone", reason: "Left", after: [] },
        ],
      },
    });
    put(3, { id: ids.f3, ...grouped(ids.s1!, [ids.s1!], "Next") });
    // Not members: a new attempt at issue 4, work in another project, a takeover, an
    // ungrouped attempt that ended, and items of a seed that is gone.
    put(4, { attempt: 2 });
    put(5, { projectId: "prj_other", ...grouped(ids.s1!) });
    put(6, {
      state: "pr_open",
      reached: "pr",
      branch: "my-fix",
      startedAt: at(1),
      pullRequest: { number: 7, url: "https://github.com/me/app/pull/7", draft: false },
    });
    put(7, { state: "rejected", taskId: newId("tsk"), startedAt: at(0), endedAt: at(0) });
    put(8, { ...grouped("wki_missing"), state: "running", startedAt: at(0) });
    // A second pass of the same project, still planning.
    put(10, {
      id: ids.s2,
      state: "running",
      stage: "assess",
      startedAt: at(5),
      coordination: {
        phase: "planning",
        refreshed: false,
        candidates: [10, 11].map((n) => ({
          id: n === 10 ? ids.s2! : ids.c11!,
          number: n,
          nodeId: `I_${n}`,
          digest: "a".repeat(64),
        })),
      },
    });
    put(11, { id: ids.c11 });
    // Its seed ended, but a change of it still works.
    put(20, { id: ids.s3, ...grouped(ids.s3!), state: "rejected", startedAt: at(3) });
    put(21, {
      id: ids.f21,
      ...grouped(ids.s3!),
      state: "running",
      stage: "assess",
      startedAt: at(4),
    });
    // Finished, and discarded.
    put(30, { id: ids.s4, ...grouped(ids.s4!), state: "merged", reached: "pr", startedAt: at(-2) });
    put(40, {
      id: ids.s5,
      ...grouped(ids.s5!),
      state: "rejected",
      startedAt: at(-1),
      batchDiscardedAt: at(6),
    });

    const list = (await get(h, "/api/automations/batches")).body.batches;
    expect(list.map((b: { id: string; phase: string }) => [b.id, b.phase])).toEqual([
      [ids.s2, "planning"],
      [ids.s3, "active"],
      [ids.s1, "active"],
      [ids.s5, "discarded"],
      [ids.s4, "finished"],
    ]);
    const active = (await get(h, "/api/automations/batches?activeOnly=true")).body.batches;
    expect(active.map((b: { id: string }) => b.id)).toEqual([ids.s2, ids.s3, ids.s1]);
    expect(active[1]).toMatchObject({ runningCount: 1, assessedCount: 0, changeCount: 2 });
    expect(active[0]).toMatchObject({
      issueCount: 2,
      changeCount: 0,
      memberIds: [ids.s2, ids.c11],
    });

    const one = (await get(h, `/api/automations/batches/${ids.s1}`)).body.batch;
    expect(one).toMatchObject({
      automationName: "uplft workdays",
      startedAt: at(1),
      summary: "Do the pair first.",
      issueCount: 4,
      changeCount: 3,
      assessedCount: 1,
      queuedCount: 1,
      runningCount: 0,
      sessionCount: 0,
      workspaceCount: 0,
      memberIds: [ids.s1, ids.f3],
      taskIds: [],
    });
    expect(
      one.groups.map((g: { id: string; item: AutomationItem | null }) => [
        g.id,
        g.item?.id ?? null,
      ]),
    ).toEqual([
      [ids.s1, ids.s1],
      [ids.f3, ids.f3],
      ["wki_gone", null],
    ]);
    expect(one.groups[1].after).toEqual([ids.s1]);

    for (const missing of ["wki_missing", "wki_nothing"]) {
      expect((await get(h, `/api/automations/batches/${missing}`)).status).toBe(404);
    }
    const takeover = items(h, a.id).find((i) => i.state === "pr_open")!;
    expect((await get(h, `/api/automations/batches/${takeover.id}`)).status).toBe(404);
    expect((await get(h, "/api/automations/batches?automationId=aut_other")).body.batches).toEqual(
      [],
    );
    expect((await get(h, "/api/automations/batches?activeOnly=yes")).status).toBe(400);
  });
});

describe("assessment choices", () => {
  const brief = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      change: "Add it",
      defaults: "",
      blockers: "",
      followUp: "",
      recommendation: "Keep it in SQLite",
      verification: "",
      question: null,
      ...over,
    });
  const question = {
    text: "Which store should hold it?",
    choices: ["Postgres", "SQLite", "Redis"],
    recommended: 1,
  };
  const reply = (over: Record<string, unknown>, outcome = "plan") =>
    `Plan\n\nlong evidence\nPIFI_BRIEF: ${brief(over)}\nPIFI_OUTCOME: ${outcome}\nPIFI: DONE`;
  const choice = reply({ question });
  const ready = reply({}, "ready");

  function bind(h: Harness, sessionId: string) {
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
      {
        authenticatedHostId: session.hostId,
        sessionId: session.id,
        nativeSessionId,
        runtimeId: "runtime",
      },
      {
        cwd: session.cwd,
        cwdReal: session.cwd,
        workspaceRoot: session.cwd,
        workspaceRootReal: session.cwd,
      },
    );
  }

  async function assessed(text: string, over: Record<string, unknown> = {}, ceiling?: "plan") {
    const { h, world } = await setup();
    world.issues = [issue(7)];
    if (ceiling) {
      await h.t.admin("PATCH", `/api/projects/${h.project.id}`, { delivery: { ceiling } });
    }
    const a = await automation(h, over);
    const { item, t } = await started(h, a.id);
    bind(h, item.sessionId!);
    const firstRun = t.currentRunId!;
    review(h, t.id, text);
    return { h, a, item, t, firstRun };
  }

  const answer = (h: Harness, id: string, choice: string) =>
    h.t.admin("POST", `/api/decisions/${id}/answer`, { choice });
  const get = async (h: Harness, id: string) =>
    (await h.t.admin("GET", `/api/automations/items/${id}/assessment`)).body
      .assessment as AssessmentReview | null;
  const revise = (h: Harness, id: string, body: Record<string, unknown>) =>
    h.t.admin("POST", `/api/automations/items/${id}/revise`, body);
  const starts = (h: Harness) => commandsOf(h.host, "dispatch.start").length;

  it("asks a real question with the recommended answer first, and never offers to implement", async () => {
    const { h, item, t, firstRun } = await assessed(choice);
    const gated = await untilItem(h, item.id, (i) => i.state === "gated");
    expect(gated).toMatchObject({
      stage: "assess",
      gateStage: "assess",
      reached: "plan",
      assessmentDisposition: "choice",
      taskId: t.id,
    });
    const d = h.t.c.store.decisions.require(gated.decisionId!);
    expect(d).toMatchObject({
      state: "open",
      requester: { kind: "automation_item", id: item.id },
      sessionId: item.sessionId,
      projectId: h.project.id,
      title: "Which store should hold it?",
      data: { purpose: "assessment_guidance", runId: firstRun },
    });
    expect(d.choices.map((c) => [c.id, c.kind, c.label])).toEqual([
      ["option_0", "custom", "SQLite"],
      ["option_1", "custom", "Postgres"],
      ["option_2", "custom", "Redis"],
    ]);
    expect(d.body).toContain("Recommended: SQLite");
    expect(d.body).toContain("Keep it in SQLite");
    expect(d.body).toContain("does not approve coding");
    expect(await get(h, item.id)).toMatchObject({
      status: "blocked",
      decisionId: d.id,
      runId: firstRun,
      brief: { recommendation: "Keep it in SQLite", question },
    });
    // The choice is a question for you: its task stays in Review with its summary.
    expect(task(h, t.id).state).toBe("review");
    expect(engine(h).reviewPresentation(task(h, t.id))?.summary).toContain("Recommended: Keep");
    // Nothing starts it, and a poll leaves it be.
    await engine(h).tick();
    expect(itemOf(h, item.id)).toMatchObject({ state: "gated", decisionId: d.id });
  });

  it("sends only the chosen label as guidance, revises once, and asks for approval after", async () => {
    const { h, item, t, firstRun } = await assessed(choice, { gates: { implement: "auto" } });
    const gated = await untilItem(h, item.id, (i) => i.state === "gated");
    const before = starts(h);
    const res = await answer(h, gated.decisionId!, "option_1");
    expect(res.status).toBe(200);
    expect(itemOf(h, item.id)).toMatchObject({
      state: "running",
      stage: "assess",
      revisionRequested: true,
      decisionId: null,
      gateStage: null,
      taskId: t.id,
      sessionId: item.sessionId,
    });
    expect(itemOf(h, item.id).assessmentDisposition).toBeUndefined();
    expect(task(h, t.id).review.feedback).toEqual(["Postgres"]);
    await until(() => task(h, t.id).currentRunId !== firstRun, 5000);
    await untilRun(h, t.id, "running");
    expect(h.t.c.store.runs.list("task_id = ?", [t.id])).toHaveLength(2);
    // One answer, one revision: a replay does nothing.
    await engine(h).tick();
    expect(h.t.c.store.runs.list("task_id = ?", [t.id])).toHaveLength(2);
    review(h, t.id, ready);
    const again = await untilItem(h, item.id, (i) => i.state === "gated");
    // Even with an automatic implement gate, a revised plan asks, and nothing implements.
    expect(again).toMatchObject({ stage: "assess", gateStage: "implement" });
    expect(again.revisionRequested).toBeUndefined();
    expect(starts(h)).toBe(before);
    expect(task(h, t.id).state).toBe("review");
  });

  it("lets typed guidance withdraw the question, and the late answer lose", async () => {
    const { h, item, t, firstRun } = await assessed(choice);
    const gated = await untilItem(h, item.id, (i) => i.state === "gated");
    const res = await revise(h, item.id, {
      runId: firstRun,
      decisionId: gated.decisionId,
      feedback: "Use something else",
    });
    expect(res.status).toBe(200);
    expect(h.t.c.store.decisions.require(gated.decisionId!).state).toBe("withdrawn");
    expect((await answer(h, gated.decisionId!, "option_0")).status).toBe(409);
    expect(task(h, t.id).review.feedback).toEqual(["Use something else"]);
    expect(itemOf(h, item.id).assessmentDisposition).toBeUndefined();
  });

  it("does not let guidance chase a question that was already answered", async () => {
    const { h, item, firstRun } = await assessed(choice);
    const gated = await untilItem(h, item.id, (i) => i.state === "gated");
    expect((await answer(h, gated.decisionId!, "option_2")).status).toBe(200);
    const late = await revise(h, item.id, {
      runId: firstRun,
      decisionId: gated.decisionId,
      feedback: "Actually no",
    });
    expect(late.status).toBe(409);
  });

  describe("an answer that cannot be sent", () => {
    async function kept(
      h: Harness,
      item: AutomationItem,
      t: Task,
      id: string,
      label: string,
      why: RegExp,
    ) {
      const res = await answer(h, id, "option_0");
      expect(res.status).toBe(200);
      const cur = itemOf(h, item.id);
      expect(cur).toMatchObject({ state: "needs_you", decisionId: null, gateStage: null });
      expect(cur.revisionRequested).toBeUndefined();
      expect(cur.assessmentDisposition).toBeUndefined();
      expect(cur.note).toMatch(why);
      expect(cur.note).toContain(`"${label}" is kept`);
      // The answer is saved, nothing was sent, and nothing implements.
      expect(h.t.c.store.decisions.require(id).answer?.choice).toBe("option_0");
      expect(task(h, t.id)).toMatchObject({ state: "review" });
      expect(task(h, t.id).review.feedback).toEqual([]);
      expect(h.t.c.store.runs.list("task_id = ?", [t.id])).toHaveLength(1);
      expect(await get(h, item.id)).toMatchObject({ status: "blocked", decisionId: null });
    }

    it("while dispatch is paused", async () => {
      const { h, item, t } = await assessed(choice);
      const gated = await untilItem(h, item.id, (i) => i.state === "gated");
      h.t.c.store.setDispatchPaused(true);
      await kept(h, item, t, gated.decisionId!, "SQLite", /Dispatch is paused/);
    });

    it("while its host is offline", async () => {
      const { h, item, t } = await assessed(choice);
      const gated = await untilItem(h, item.id, (i) => i.state === "gated");
      await h.host.close();
      await kept(h, item, t, gated.decisionId!, "SQLite", /offline/);
    });

    it("when the plan changed after it was asked", async () => {
      const { h, item, t } = await assessed(choice);
      const gated = await untilItem(h, item.id, (i) => i.state === "gated");
      const d = h.t.c.store.decisions.require(gated.decisionId!);
      h.t.c.store.decisions.upsert({ ...d, data: { ...(d.data as object), runId: newId("run") } });
      await kept(h, item, t, gated.decisionId!, "SQLite", /plan changed/);
    });
  });

  it("replays an answer given while it was not listening exactly once", async () => {
    const { h, item, t, firstRun } = await assessed(choice);
    const gated = await untilItem(h, item.id, (i) => i.state === "gated");
    const d = h.t.c.store.decisions.require(gated.decisionId!);
    // Answered in the store, without the announcement the engine listens to.
    h.t.c.store.decisions.upsert({
      ...d,
      state: "answered",
      answer: { choice: "option_2", kind: "custom", deviceId: null, at: new Date().toISOString() },
    });
    expect(itemOf(h, item.id).state).toBe("gated");
    await engine(h).tick();
    await engine(h).tick();
    expect(itemOf(h, item.id)).toMatchObject({ revisionRequested: true, decisionId: null });
    expect(task(h, t.id).review.feedback).toEqual(["Redis"]);
    await until(() => task(h, t.id).currentRunId !== firstRun, 5000);
    expect(h.t.c.store.runs.list("task_id = ?", [t.id])).toHaveLength(2);
  });

  it("refuses an answer that is not one of the choices of the question", async () => {
    const { h, item, t } = await assessed(choice);
    const gated = await untilItem(h, item.id, (i) => i.state === "gated");
    for (const bad of ["continue", "skip", "option_3", "combine"]) {
      expect((await answer(h, gated.decisionId!, bad)).status).toBe(400);
    }
    expect(itemOf(h, item.id).state).toBe("gated");
    expect(task(h, t.id).review.feedback).toEqual([]);
  });

  it("makes no request for a project that only plans, nor for a malformed or ready question", async () => {
    const plan = await assessed(choice, {}, "plan");
    const prepared = await untilItem(plan.h, plan.item.id, (i) => i.state === "prepared");
    expect(prepared.decisionId ?? null).toBeNull();
    expect(prepared.assessmentDisposition).toBeUndefined();
    expect(plan.h.t.c.store.decisions.list()).toHaveLength(0);
    await cleanupHarness(plan.h);
    h = undefined;
    // A question with an invalid recommended index stops at a blocked review, not at ready.
    const bad = await assessed(reply({ question: { ...question, recommended: 5 } }, "ready"));
    const blocked = await untilItem(bad.h, bad.item.id, (i) => i.state === "needs_you");
    expect(blocked.decisionId ?? null).toBeNull();
    expect(bad.h.t.c.store.decisions.list()).toHaveLength(0);
    expect(starts(bad.h)).toBe(1);
    expect(task(bad.h, bad.t.id).state).toBe("review");
  });

  it("counts a question in the review backlog, not as a start still to come", async () => {
    const { h, world } = await setup();
    world.issues = [issue(7), issue(8)];
    const a = await automation(h, { limits: { maxConcurrent: 1, maxAwaitingReview: 1 } });
    const { item: first } = await started(h, a.id);
    bind(h, first.sessionId!);
    review(h, first.taskId!, choice);
    await untilItem(h, first.id, (i) => i.state === "gated");
    await engine(h).tick();
    const waiting = items(h, a.id).find((i) => i.id !== first.id)!;
    expect(waiting).toMatchObject({ state: "queued", waitReason: { code: "review_backlog" } });
  });

  describe("evidence only", () => {
    const evidence = reply({ verification: "Capture a trace from the device" });

    it("holds the plan prepared, raises nothing and fills no review slot", async () => {
      const { h, world } = await setup();
      world.issues = [issue(7), issue(8)];
      const a = await automation(h, { limits: { maxConcurrent: 1, maxAwaitingReview: 1 } });
      const { item: first } = await started(h, a.id);
      bind(h, first.sessionId!);
      review(h, first.taskId!, evidence);
      const held = await untilItem(h, first.id, (i) => i.state === "prepared");
      expect(held).toMatchObject({
        reached: "plan",
        assessmentDisposition: "verification",
        verification: "Capture a trace from the device",
      });
      expect(held.note).toContain("Waiting for evidence");
      expect(held.decisionId ?? null).toBeNull();
      expect(h.t.c.store.decisions.list()).toHaveLength(0);
      expect(engine(h).reviewPresentation(task(h, first.taskId!))).toBeNull();
      expect(
        h.t.c.ctx.attention.open({ taskId: first.taskId!, reason: "ready_for_review" }),
      ).toHaveLength(0);
      expect(task(h, first.taskId!).state).toBe("review");
      // It does not hold back the next issue.
      await engine(h).tick();
      const next = items(h, a.id).find((i) => i.id !== first.id)!;
      await untilItem(h, next.id, (i) => ["running", "waiting"].includes(i.state));
    });

    it("is reassessed with evidence through the same revision path, once", async () => {
      const { h, item, t, firstRun } = await assessed(evidence);
      await untilItem(h, item.id, (i) => i.state === "prepared");
      expect(await get(h, item.id)).toMatchObject({
        status: "prepared",
        replyUnavailable: null,
        brief: { verification: "Capture a trace from the device" },
      });
      const body = { runId: firstRun, decisionId: null, feedback: "Trace attached: 12 ms" };
      const res = await revise(h, item.id, body);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        state: "running",
        stage: "assess",
        revisionRequested: true,
      });
      expect(res.body.assessmentDisposition).toBeUndefined();
      expect(res.body.verification).toBeUndefined();
      expect((await revise(h, item.id, body)).status).toBe(409);
      expect(task(h, t.id).review.feedback).toEqual(["Trace attached: 12 ms"]);
      await until(() => task(h, t.id).currentRunId !== firstRun, 5000);
      await untilRun(h, t.id, "running");
      expect(h.t.c.store.runs.list("task_id = ?", [t.id])).toHaveLength(2);
    });

    it("stays read-only where the project only plans", async () => {
      const { h, item, firstRun } = await assessed(evidence, {}, "plan");
      const held = await untilItem(h, item.id, (i) => i.state === "prepared");
      expect(held.assessmentDisposition).toBe("verification");
      const a = await get(h, item.id);
      expect(a?.replyUnavailable).toMatch(/plan only/);
      expect(
        (await revise(h, item.id, { runId: firstRun, decisionId: null, feedback: "x" })).status,
      ).toBe(409);
    });

    it("is only a check when the plan is ready: it still asks, and the check goes to the handoff", async () => {
      const { h, item } = await assessed(
        reply({ verification: "Run the e2e suite on CI" }, "ready"),
        { gates: { implement: "auto" } },
      );
      const cur = await untilItem(
        h,
        item.id,
        (i) => i.state === "running" && i.stage === "implement",
      );
      expect(cur.assessmentDisposition).toBeUndefined();
      expect(cur.verification).toBe("Run the e2e suite on CI");
      expect(h.t.c.store.decisions.list()).toHaveLength(0);
      await until(
        () => JSON.stringify(h.host.commands).includes("Do not treat it as passed"),
        5000,
      );
      expect(JSON.stringify(h.host.commands)).toContain("Run the e2e suite on CI");
    });
  });
});
