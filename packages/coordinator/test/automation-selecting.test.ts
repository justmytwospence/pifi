// @module-tag slow
import type { AutomationItem, HostCommand, OpenPullRequest, SyncedIssue } from "@pifi/protocol";
import { FakeRepositoryProvider, fixtureRepository } from "@pifi/test-fixtures";
import { afterEach, describe, expect, it } from "vitest";
import { baselineKey, ItemCore } from "../src/automations/work/core.js";
import { Selecting } from "../src/automations/work/selecting.js";
import { captureSelection, SelectionTrace } from "../src/automations/work/selection-trace.js";
import { requireService } from "../src/index.js";
import { putTaskState, saveRun } from "../src/tasks/common.js";
import { until } from "./helpers.js";
import { cleanupHarness, type Harness, setupHarness, untilRun } from "./task-helpers.js";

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

interface World {
  issues: SyncedIssue[];
  bodies: Record<number, string>;
  /** Remote branch tips. */
  heads: Record<string, string | null>;
  mine: OpenPullRequest[];
  prState: "OPEN" | "MERGED" | "CLOSED";
  checks: "pending" | "pass" | "fail";
  /** What the host answers `workspace.rebase` with. */
  rebase: Record<string, unknown>;
  conflicts: string[] | null;
  pushes: { branch: string; lease?: string | undefined }[];
  retargets: { number: number; base: string }[];
  head: string;
  /** While set, reading the issues waits for it. */
  gate: Promise<void> | null;
  /** While set, every page has another after it. */
  endless: boolean;
}

async function setup(opts: { checks?: string[] } = {}) {
  const world: World = {
    issues: [],
    bodies: {},
    heads: {},
    mine: [],
    prState: "OPEN",
    checks: "pending",
    rebase: {},
    conflicts: null,
    pushes: [],
    retargets: [],
    head: HEAD,
    gate: null,
    endless: false,
  };
  let prs = 40;
  const provider = new FakeRepositoryProvider(
    () => [fixtureRepository("me", "app")],
    "github.com",
    "pifi-fixture",
    {
      repoIssuesPage: () => {
        const page = () => ({ items: world.issues, nextCursor: world.endless ? "more" : null });
        return world.gate ? world.gate.then(page) : page();
      },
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
          snapshot: { branch: input.branch, pullRequest: { state: world.prState } },
        }) as never,
    },
  );
  h = await setupHarness({
    coordinator: { repositoryProvider: provider },
    checks: opts.checks ?? [],
    maxConcurrentRuns: 4,
  });
  await h.host.close();
  await h.host.open({
    features: [
      "agentRequests.v1",
      "policies.v1",
      "trackers.v1",
      "gitLog.v1",
      "gitGraph.v1",
      "gitConflicts.v1",
      "fileIndex.v1",
      "workspace.push.v1",
      "workspace.rebase.v1",
    ],
  });
  await h.t.admin("PATCH", `/api/projects/${h.project.id}`, {
    automationEnabled: true,
    delivery: { ceiling: "pr" },
  });
  h.override = (cmd: HostCommand) => {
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
        },
      };
    }
    if (cmd.type === "workspace.push") {
      world.pushes.push({ branch: cmd.branch, lease: cmd.lease });
      return { head: world.head, branch: cmd.branch };
    }
    if (cmd.type === "workspace.rebase") {
      const r = { before: world.head, head: world.head, files: [], landed: false, ...world.rebase };
      if (r.status === "rebased") world.head = r.head as string;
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

/** A tick later than every watch interval. */
async function later(h: Harness, ms = 6 * MIN) {
  h.t.clock.advance(ms);
  await engine(h).tick();
}

const numbers = (list: AutomationItem[]) =>
  list.map((i) => (i.subject.kind === "issue" ? i.subject.number : 0)).sort((x, y) => x - y);

describe("selecting: from now on", () => {
  it("holds a backlog larger than one poll reads, and still selects new issues", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = Array.from({ length: 25 }, (_, i) => issue(i + 1));
    const a = await automation(h, { sources: [{ kind: "issues", statuses: ["Todo"] }] });
    await engine(h).tick();
    expect(items(h, a.id)).toHaveLength(20);
    await later(h, 16 * MIN);
    expect(items(h, a.id)).toHaveLength(25);
    expect(items(h, a.id).every((i) => i.hold?.code === "backlog")).toBe(true);
    // Five leave: the rest of the backlog stays held.
    world.issues = world.issues.filter((i) => i.number > 5);
    await later(h, 16 * MIN);
    await later(h, 16 * MIN);
    expect(items(h, a.id).filter((i) => i.state !== "held")).toEqual([]);
    expect(numbers(items(h, a.id))).toEqual(Array.from({ length: 20 }, (_, i) => i + 6));
    // An issue opted in later is selected, though twenty held ones rank ahead of it.
    world.issues.push(issue(100));
    await later(h, 16 * MIN);
    expect(byNumber(h, a.id, 100)).toMatchObject({ state: "queued", hold: null });
  });

  it("counts an issue whose description failed at turn-on as already there", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [issue(1), issue(2)];
    const ok = world.bodies;
    world.bodies = new Proxy(ok, {
      get(t, p) {
        if (p === "2") throw new Error("GitHub 502");
        return Reflect.get(t, p);
      },
    });
    const a = await automation(h, { sources: [{ kind: "issues", statuses: ["Todo"] }] });
    await engine(h).tick();
    expect(byNumber(h, a.id, 1)?.hold?.code).toBe("backlog");
    expect(byNumber(h, a.id, 2)?.hold?.code).toBe("description_unavailable");
    world.bodies = ok;
    await later(h, 16 * MIN);
    expect(byNumber(h, a.id, 2)).toMatchObject({ state: "held", hold: { code: "backlog" } });
  });
});

describe("selecting: coordinated pages", () => {
  it("discovers deferred queued issues and freshly validates only the offered page", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = Array.from({ length: 25 }, (_, i) => issue(i + 1));
    const a = await automation(h, { recipe: { kind: "staged", coordinate: true } });
    const saved = h.t.c.store.automations.require(a.id);
    h.t.c.store.automations.upsert({ ...saved, recipe: { kind: "staged", coordinate: true } });
    await engine(h).tick();
    expect(items(h, a.id)).toHaveLength(20);
    await later(h, 16 * MIN);
    expect(items(h, a.id)).toHaveLength(25);
    const selected = new Selecting(new ItemCore(h.t.c.ctx));
    const members = items(h, a.id)
      .filter((i) => i.subject.kind === "issue" && i.subject.number > 20)
      .map((i) => {
        if (i.subject.kind !== "issue") throw new Error("Expected issue");
        return i.subject;
      });
    world.issues[24] = issue(25, { branches: ["other-work"] });
    const fresh = await selected.freshCandidates(
      h.t.c.store.automations.require(a.id),
      h.t.c.store.projects.require(h.project.id),
      members,
    );
    expect(fresh.find((c) => c.key === "issue:I_21")).toMatchObject({ hold: null });
    expect(fresh.find((c) => c.key === "issue:I_25")).toMatchObject({ hold: { code: "exists" } });
    expect(fresh.find((c) => c.key === "issue:I_1")).toMatchObject({ deferred: true });
  });
});

describe("selecting: what a planning pass records", () => {
  const ME = "pifi-fixture";
  const mine = (n: number, over: Partial<SyncedIssue> = {}) =>
    issue(n, { assignees: [ME], status: null, ...over });
  const assigned = { sources: [{ kind: "issues", since: "all", assigned: true }] };

  /** What the engine does around a fresh read of a page, up to the record itself. */
  async function record(
    h: Harness,
    automationId: string,
    page: number[],
    offered: number[],
    seedNumber = offered[0]!,
  ) {
    const { store } = h.t.c;
    const a = store.automations.require(automationId);
    const project = store.projects.require(h.project.id);
    const refs = (ns: number[]) =>
      ns.map((n) => {
        const i = byNumber(h, automationId, n);
        if (i?.subject.kind !== "issue") throw new Error(`No item for #${n}`);
        return i.subject;
      });
    const trace = new SelectionTrace();
    const selecting = new Selecting(new ItemCore(h.t.c.ctx));
    const seed = byNumber(h, automationId, seedNumber)!;
    await selecting.freshCandidates(a, project, refs(page), undefined, trace);
    const selection = captureSelection(
      h.t.c.ctx,
      a,
      project,
      seed,
      trace,
      refs(offered),
      store.now(),
    );
    return { selection, trace };
  }

  it("keeps 14 matched, 8 included and 6 cooling down, each once", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    // Fourteen are assigned; two others are not, and one of them is not even open to you.
    world.issues = [...Array.from({ length: 14 }, (_, i) => mine(i + 1)), issue(15), issue(16)];
    const a = await automation(h, {
      ...assigned,
      limits: { maxAwaitingReview: 6 },
      recipe: { kind: "staged", coordinate: true },
    });
    await engine(h).tick();
    const { store } = h.t.c;
    // Six tried an hour or two ago, and did not land.
    const endedAt = new Date(store.now().getTime() - 2 * 3_600_000).toISOString();
    for (const n of [1, 2, 3, 4, 5, 6]) {
      store.automationItems.upsert({ ...byNumber(h, a.id, n)!, state: "rejected", endedAt });
    }
    const { selection, trace } = await record(
      h,
      a.id,
      [7, 8, 9, 10, 11, 12, 13, 14],
      [7, 8, 9, 10, 11, 12, 13, 14],
    );
    expect(trace.complete).toBe(true);
    expect(selection).toMatchObject({
      trigger: "watch",
      automationName: "Issues",
      matchedCount: 14,
      excludedCount: 6,
      complete: true,
      maxAwaitingReview: 6,
      maxConcurrent: null,
      rules: { assigned: true, statuses: [], labels: [], skipLabels: [], since: "all" },
    });
    expect(selection.included.map((i) => i.number)).toEqual([7, 8, 9, 10, 11, 12, 13, 14]);
    expect(selection.included.every((i) => i.matchedBy.join() === "Assigned to you")).toBe(true);
    const until = new Date(Date.parse(endedAt) + 20 * 3_600_000).toISOString();
    expect(selection.excluded).toEqual(
      [1, 2, 3, 4, 5, 6].map((number) => ({
        number,
        reason: "Tried recently; the next attempt waits",
        until,
      })),
    );
    // Nothing of the issues themselves is kept.
    expect(JSON.stringify(selection)).not.toContain("Do the thing");
  });

  it("gives the first evidenced reason for each issue left out, and never for a queued member", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.bodies[3] = "**Branch:** `feature/x`\nBody";
    world.issues = [
      mine(1),
      mine(2, { branches: ["other-work"] }),
      mine(3),
      mine(4, { labels: ["wip"] }),
      mine(5),
      mine(6),
      mine(7),
      mine(8),
      mine(9, {
        pullRequest: {
          number: 90,
          url: "https://github.com/me/app/pull/90",
          state: "OPEN",
          headRefName: "pr-90",
        },
      }),
      issue(10),
      mine(11),
    ];
    world.mine = [
      {
        number: 200,
        url: "https://github.com/me/app/pull/200",
        title: "Unrelated",
        isDraft: false,
        headRefName: "unrelated",
        baseRefName: "main",
        headRefOid: sha("d"),
        closes: [],
      } as unknown as OpenPullRequest,
    ];
    const a = await automation(h, {
      sources: [
        { kind: "issues", since: "all", assigned: true, skipLabels: ["wip"] },
        { kind: "branches" },
      ],
      recipe: { kind: "staged", coordinate: true },
    });
    await engine(h).tick();
    const { store } = h.t.c;
    const at = (hours: number) => new Date(store.now().getTime() - hours * 3_600_000).toISOString();
    store.automationItems.upsert({
      ...byNumber(h, a.id, 5)!,
      state: "held",
      hold: { code: "skipped", message: "Skipped at its start" },
    });
    store.automationItems.upsert({ ...byNumber(h, a.id, 6)!, state: "rejected", endedAt: at(2) });
    store.automationItems.upsert({ ...byNumber(h, a.id, 8)!, state: "merged", endedAt: at(72) });
    const ok = world.bodies;
    world.bodies = new Proxy(ok, {
      get(t, p) {
        if (p === "7") throw new Error("GitHub 502");
        return Reflect.get(t, p);
      },
    });
    const { selection } = await record(h, a.id, [1, 3, 4, 5, 6, 7, 8, 11], [1, 11]);
    const reasons = Object.fromEntries(selection.excluded.map((e) => [e.number, e.reason]));
    // #2 and #9 are known only from their work, which was seen before any shortcut.
    expect(reasons).toEqual({
      2: "Work on it already exists elsewhere",
      3: "Declares its own branch or stack",
      4: "Has the label wip",
      5: "Skipped at its start",
      6: "Tried recently; the next attempt waits",
      7: "Its description could not be read",
      8: "Finished, or needed no change, before",
      9: "Work on it already exists elsewhere",
    });
    // #11 is queued without a session and is in the plan: not an exclusion. #10 never matched.
    expect(selection.included.map((i) => i.number)).toEqual([1, 11]);
    expect(selection.excluded.map((e) => e.number)).not.toContain(11);
    expect(selection.matchedCount).toBe(10);
    expect(selection.excludedCount).toBe(8);
    expect(selection.excluded.find((e) => e.number === 6)?.until).toBeTruthy();
  });

  it("explains matches by status and labels, and lists labels that narrowed it", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [
      issue(1, { labels: ["Analytics", "other"] }),
      issue(2, { labels: ["analytics"], assignees: [ME] }),
      issue(3, { labels: [] }),
    ];
    const a = await automation(h, {
      sources: [{ kind: "issues", since: "all", statuses: ["Todo"], labels: ["analytics"] }],
      recipe: { kind: "staged", coordinate: true },
    });
    await engine(h).tick();
    const { selection } = await record(h, a.id, [1, 2], [1, 2]);
    expect(selection.included).toEqual([
      expect.objectContaining({ number: 1, matchedBy: ["Status: Todo", "Label: analytics"] }),
      expect.objectContaining({ number: 2, matchedBy: ["Status: Todo", "Label: analytics"] }),
    ]);
    // #3 lacks the label: it never matched, so it is neither included nor excluded.
    expect(selection.matchedCount).toBe(2);
    expect(selection.excludedCount).toBe(0);
    expect(selection.rules).toMatchObject({ statuses: ["Todo"], labels: ["analytics"] });
  });

  it("bounds the excluded list but keeps the exact totals", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = Array.from({ length: 21 }, (_, i) => mine(i + 1));
    const a = await automation(h, { ...assigned, recipe: { kind: "staged", coordinate: true } });
    await engine(h).tick();
    const { store } = h.t.c;
    // Past one poll's 20 queued: pad the totals with matched issues that were never queued.
    const trace = new SelectionTrace();
    const seed = byNumber(h, a.id, 1)!;
    for (let n = 100; n < 175; n++)
      trace.match({ itemId: `I_${n}`, number: n }, ["Assigned to you"]);
    trace.match({ itemId: "I_1", number: 1 }, ["Assigned to you"]);
    const selection = captureSelection(
      h.t.c.ctx,
      store.automations.require(a.id),
      store.projects.require(h.project.id),
      seed,
      trace,
      [seed.subject as never],
      store.now(),
    );
    expect(selection.matchedCount).toBe(76);
    expect(selection.excludedCount).toBe(75);
    expect(selection.excluded).toHaveLength(50);
    expect(selection.excluded.map((e) => e.number)).toEqual(
      Array.from({ length: 50 }, (_, i) => 100 + i),
    );
    expect(selection.excluded[0]!.reason).toBe("Not included in this planning pass");
  });

  it("marks a scan that stopped early as partial, still counting each issue once", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [mine(1), mine(2)];
    const a = await automation(h, { ...assigned, recipe: { kind: "staged", coordinate: true } });
    await engine(h).tick();
    world.endless = true;
    const { store } = h.t.c;
    const selecting = new Selecting(new ItemCore(h.t.c.ctx));
    const auto = store.automations.require(a.id);
    const project = store.projects.require(h.project.id);
    // A poll goes on with what it has, and says so.
    const partial = new SelectionTrace();
    await (selecting as unknown as { gather: (...a: unknown[]) => Promise<unknown> }).gather(
      auto,
      project,
      true,
      undefined,
      partial,
    );
    expect(partial.complete).toBe(false);
    expect(partial.matched.size).toBe(2);
    // Validating a page refuses an incomplete scan, as it always did.
    const refused = new SelectionTrace();
    const members = [1, 2].map((n) => byNumber(h, a.id, n)!.subject as never);
    await expect(
      selecting.freshCandidates(auto, project, members, undefined, refused),
    ).rejects.toThrow("incomplete");
    expect(refused.complete).toBe(false);
    const selection = captureSelection(
      h.t.c.ctx,
      auto,
      project,
      byNumber(h, a.id, 1)!,
      partial,
      [members[0]],
      store.now(),
    );
    expect(selection).toMatchObject({ complete: false, matchedCount: 2, excludedCount: 1 });
  });
});

describe("selecting: combined by hand", () => {
  it("keeps two queued items combined by hand over the next polls", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [issue(1), issue(2)];
    const a = await automation(h);
    await engine(h).tick();
    const one = byNumber(h, a.id, 1)!;
    const two = byNumber(h, a.id, 2)!;
    const r = await h.t.admin("POST", `/api/automations/items/${one.id}/combine`, { from: two.id });
    expect(r.status).toBe(200);
    for (let i = 0; i < 2; i++) {
      await later(h, 16 * MIN);
      const after = items(h, a.id);
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({
        id: one.id,
        key: "issue:I_1",
        aliases: ["issue:I_2"],
        combined: ["issue:I_2"],
        state: "queued",
        subject: { number: 1, also: [{ number: 2 }] },
      });
    }
  });

  it("makes a new item when the first issue of a declared group leaves", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [issue(1), issue(2)];
    world.bodies[1] = "**Branch:** `shared`\nOne";
    world.bodies[2] = "**Branch:** `shared`\nTwo";
    const a = await automation(h);
    await engine(h).tick();
    const [g] = items(h, a.id);
    expect(g).toMatchObject({ key: "issue:I_1", aliases: ["issue:I_2"] });
    world.issues = [issue(2)];
    await later(h, 16 * MIN);
    const after = items(h, a.id);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      key: "issue:I_2",
      aliases: [],
      state: "queued",
      subject: { number: 2, also: [] },
    });
    expect(after[0]!.id).not.toBe(g!.id);
  });
});

describe("selecting: work started elsewhere", () => {
  it("takes over your pull request for a queued issue instead of starting it", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [issue(1)];
    const a = await automation(h, {
      sources: [{ kind: "issues", since: "all", statuses: ["Todo"] }, { kind: "branches" }],
    });
    await engine(h).tick();
    const one = byNumber(h, a.id, 1)!;
    expect(one.state).toBe("queued");
    const pr: OpenPullRequest = {
      number: 7,
      title: "fix: one",
      url: "https://github.com/me/app/pull/7",
      headRefName: "my-fix",
      headRefOid: sha("7"),
      baseRefName: "main",
      isDraft: false,
      closes: [{ nodeId: "I_1", number: 1, title: "Issue 1", url: "https://x/1" }],
    };
    world.mine = [pr];
    world.issues = [issue(1, { branches: ["my-fix"] })];
    await later(h, 16 * MIN);
    expect(items(h, a.id)).toHaveLength(1);
    expect(itemOf(h, one.id)).toMatchObject({
      state: "pr_open",
      reached: "pr",
      hold: null,
      branch: "my-fix",
      head: sha("7"),
      pullRequest: { number: 7 },
    });
    expect(itemOf(h, one.id).startedAt).not.toBeNull();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: false });
    await engine(h).tick();
    expect(itemOf(h, one.id)).toMatchObject({ state: "pr_open", taskId: null });
  });

  it("holds a queued issue that got a branch elsewhere", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [issue(1)];
    const a = await automation(h);
    await engine(h).tick();
    const one = byNumber(h, a.id, 1)!;
    expect(one.state).toBe("queued");
    world.issues = [issue(1, { branches: ["someone-else"] })];
    await later(h, 16 * MIN);
    expect(itemOf(h, one.id)).toMatchObject({ state: "held", hold: { code: "exists" } });
    await h.t.admin("POST", "/api/dispatch/pause", { paused: false });
    await engine(h).tick();
    expect(itemOf(h, one.id)).toMatchObject({ state: "held", taskId: null });
  });
});

describe("selecting: turning it on", () => {
  it("starts from now on when it is turned on, not at a Run now while it was off", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [issue(1)];
    const a = await automation(h, {
      enabled: false,
      sources: [{ kind: "issues", statuses: ["Todo"] }],
    });
    await h.t.admin("POST", `/api/automations/${a.id}/run`, {});
    await until(() => items(h, a.id).length === 1, 5000);
    expect(byNumber(h, a.id, 1)?.hold?.code).toBe("backlog");
    // A week later, issue 2 has been in Todo for days when the automation is turned on.
    world.issues.push(issue(2));
    h.t.clock.advance(7 * 24 * 60 * MIN);
    await h.t.admin("PATCH", `/api/automations/${a.id}`, { enabled: true });
    await later(h, 16 * MIN);
    expect(byNumber(h, a.id, 1)).toMatchObject({ state: "held", hold: { code: "backlog" } });
    expect(byNumber(h, a.id, 2)).toMatchObject({ state: "held", hold: { code: "backlog" } });
    world.issues.push(issue(3));
    await later(h, 16 * MIN);
    expect(byNumber(h, a.id, 3)).toMatchObject({ state: "queued" });
  });
});

describe("selecting: target projects", () => {
  it("removes what waits to start in a project taken out of the target", async () => {
    const { h, world } = await setup();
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
    world.issues = [issue(1)];
    const a = await automation(h, { target: { kind: "projects", projectIds: [app.id, zeta.id] } });
    await engine(h).tick();
    const one = items(h, a.id).find((i) => i.projectId === app.id)!;
    expect(one.state).toBe("queued");
    const r = await h.t.admin("PATCH", `/api/automations/${a.id}`, {
      target: { kind: "projects", projectIds: [zeta.id] },
    });
    expect(r.status).toBe(200);
    await later(h, 16 * MIN);
    expect(store.automationItems.get(one.id)).toBeUndefined();
    expect(items(h, a.id).filter((i) => i.projectId === app.id)).toEqual([]);
  });
});

describe("selecting: earlier attempts", () => {
  it("shows an issue that needed no change before as held, and allows another attempt", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [issue(1)];
    const a = await automation(h, { deliver: "commit" });
    await engine(h).tick();
    // Its first attempt ended with nothing to change (skipped, or found done).
    const first = byNumber(h, a.id, 1)!;
    const { store } = h.t.c;
    store.automationItems.upsert({ ...first, state: "no_change", endedAt: store.nowIso() });
    await later(h, 3 * 24 * 60 * MIN);
    const held = items(h, a.id).find((i) => i.id !== first.id)!;
    expect(held).toMatchObject({
      key: "issue:I_1",
      attempt: 2,
      state: "held",
      hold: { code: "retry_blocked", message: "Was finished, or needed no change, before" },
    });
    // It stays one held item over later polls.
    await later(h, 16 * MIN);
    expect(items(h, a.id)).toHaveLength(2);
    const r = await h.t.admin("POST", `/api/automations/items/${held.id}/retry`, {});
    expect(r.status).toBe(200);
    await until(() => items(h, a.id).some((i) => i.state === "queued"), 5000);
    expect(items(h, a.id).find((i) => i.state === "queued")).toMatchObject({
      key: "issue:I_1",
      hold: null,
    });
  });

  it("keeps an item skipped at its start held until you release it", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [issue(1)];
    const a = await automation(h);
    await engine(h).tick();
    const one = byNumber(h, a.id, 1)!;
    const { store } = h.t.c;
    store.automationItems.upsert({
      ...one,
      state: "held",
      hold: { code: "skipped", message: "Skipped at its start" },
    });
    await later(h, 16 * MIN);
    expect(itemOf(h, one.id)).toMatchObject({ state: "held", hold: { code: "skipped" } });
    const r = await h.t.admin("POST", `/api/automations/items/${one.id}/release`, {});
    expect(r.status).toBe(200);
    await later(h, 16 * MIN);
    expect(itemOf(h, one.id)).toMatchObject({ state: "queued", hold: null });
  });
});

describe("selecting: batch start (Run now)", () => {
  const night = { start: "23:00", end: "06:00", timezone: "UTC" };

  async function outsideHours(recipe: Record<string, unknown>) {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2)];
    h.t.clock.now = Date.parse("2026-12-01T12:00:00Z");
    const a = await automation(h, { recipe, limits: { activeHours: night } });
    await engine(h).tick();
    expect(items(h, a.id).every((i) => i.waitReason?.code === "outside_hours")).toBe(true);
    return { h, world, a };
  }

  it("waits for a check already under way instead of dropping a batch start", async () => {
    const { h, a } = await outsideHours({ kind: "staged", coordinate: true });
    const selecting = new Selecting(new ItemCore(h.t.c.ctx));
    const until = new Date(h.t.clock.now + 4 * 60 * MIN).toISOString();
    const first = selecting.poll(a.id);
    const dropped = selecting.poll(a.id);
    const batch = selecting.poll(a.id, { occurrenceId: "occ_batch", until });
    expect(await dropped).toBeNull();
    expect(await first).toMatchObject({ marked: [] });
    const result = await batch;
    expect(result?.marked.sort()).toEqual(
      items(h, a.id)
        .map((i) => i.id)
        .sort(),
    );
    expect(items(h, a.id).every((i) => i.manualStart?.occurrenceId === "occ_batch")).toBe(true);
  });

  it("a scheduled check outside the allowed hours still waits for them", async () => {
    const { h, a } = await outsideHours({ kind: "staged", coordinate: true });
    const fired = requireService(h.t.c.ctx, "automations").fire(a.id, {
      key: "cron:2026-12-01T12:00:00Z",
      scheduledFor: "2026-12-01T12:00:00.000Z",
    });
    expect(fired.occurrence.reason).toBe("Checked for work");
    await engine(h).tick();
    for (const i of items(h, a.id)) {
      expect(i.manualStart ?? null).toBeNull();
      expect(i).toMatchObject({
        state: "queued",
        taskId: null,
        waitReason: { code: "outside_hours" },
      });
    }
  });

  it("Run now on an automation that does not coordinate only checks for work", async () => {
    const { h, a } = await outsideHours({ kind: "staged" });
    const r = await h.t.admin("POST", `/api/automations/${a.id}/run`, {
      manualBatch: true,
    });
    expect(r.status).toBe(201);
    expect(r.body.occurrence.reason).toBe("Checked for work");
    await engine(h).tick();
    for (const i of items(h, a.id)) {
      expect(i.manualStart ?? null).toBeNull();
      expect(i).toMatchObject({
        state: "queued",
        taskId: null,
        waitReason: { code: "outside_hours" },
      });
    }
  });
});

describe("selecting: turned off during a check", () => {
  it("applies nothing a check under way read once the automation is off", async () => {
    const { h, world } = await setup();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    world.issues = [issue(1)];
    const a = await automation(h, { sources: [{ kind: "issues", statuses: ["Todo"] }] });
    let release!: () => void;
    world.gate = new Promise((r) => {
      release = r;
    });
    const poll = engine(h).poll(a.id);
    expect(engine(h).isPolling(a.id)).toBe(true);
    const off = await h.t.admin("PATCH", `/api/automations/${a.id}`, { enabled: false });
    expect(off.status).toBe(200);
    world.gate = null;
    release();
    await poll;
    expect(engine(h).isPolling(a.id)).toBe(false);
    expect(items(h, a.id)).toEqual([]);
    // Nothing of where it started is remembered: turned on, it starts from then.
    const { store } = h.t.c;
    expect(store.getSetting(baselineKey(a.id, "issues", h.project.id), null)).toBeNull();
    await h.t.admin("PATCH", `/api/automations/${a.id}`, { enabled: true });
    await later(h, 16 * MIN);
    expect(byNumber(h, a.id, 1)).toMatchObject({ state: "held", hold: { code: "backlog" } });
    world.issues.push(issue(2));
    await later(h, 16 * MIN);
    expect(byNumber(h, a.id, 2)).toMatchObject({ state: "queued", hold: null });
  });
});

describe("batches: discarding what never started", () => {
  const singles = (ns: number[]) =>
    `PIFI_GROUPS: ${JSON.stringify(ns.map((n) => ({ issues: [n], title: `Change ${n}`, reason: `Separate behavior ${n}`, after: [] })))}\nPIFI: DONE`;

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

  /** A coordinated plan of three single changes: the seed started, two followers queued. */
  async function planned() {
    const { h, world } = await setup();
    world.issues = [issue(1), issue(2), issue(3)];
    const a = await automation(h, {
      recipe: { kind: "staged", coordinate: true },
      limits: { maxConcurrent: 1 },
    });
    await engine(h).tick();
    const seed = items(h, a.id).find((i) => i.state === "running")!;
    await untilRun(h, seed.taskId!, "running");
    review(h, seed.taskId!, singles([1, 2, 3]));
    await until(() => itemOf(h, seed.id).coordination?.phase === "grouped", 5000);
    const followers = [byNumber(h, a.id, 2)!, byNumber(h, a.id, 3)!];
    for (const f of followers) expect(f).toMatchObject({ state: "queued", taskId: null });
    return { h, world, a, seed: itemOf(h, seed.id), followers };
  }

  const discard = (h: Harness, seedId: string, memberIds: string[]) =>
    h.t.admin("POST", `/api/automations/batches/${seedId}/discard-queued`, { memberIds });

  it("refuses live, mismatched, published, claimed and polled plans without writing", async () => {
    const { h, world, a, seed, followers } = await planned();
    const { store } = h.t.c;
    const ids = followers.map((f) => f.id);
    const before = () => JSON.stringify(items(h, a.id));
    let snapshot = before();
    const refused = async (memberIds: string[], status = 409) => {
      const r = await discard(h, seed.id, memberIds);
      expect(r.status).toBe(status);
      expect(before()).toBe(snapshot);
    };
    // On, and its seed still at work.
    await refused(ids);
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    await h.t.admin("PATCH", `/api/automations/${a.id}`, { enabled: false });
    snapshot = before();
    await refused(ids);
    const moved = await h.t.admin("POST", `/api/tasks/${seed.taskId}/move`, {
      to: "canceled",
      confirm: true,
    });
    expect(moved.status).toBe(200);
    await until(() => itemOf(h, seed.id).state === "rejected", 5000);
    snapshot = before();
    // A stale or wrong list.
    await refused([ids[0]!]);
    await refused([...ids, seed.id]);
    await refused([ids[0]!, ids[0]!], 400);
    await refused([], 400);
    expect((await discard(h, "wki_nothing", ids)).status).toBe(404);
    // A follower with a grant to start, or claimed by other work.
    const first = itemOf(h, ids[0]!);
    store.automationItems.upsert({
      ...first,
      manualStart: { occurrenceId: "occ_x", until: store.nowIso() },
    });
    snapshot = before();
    await refused(ids);
    store.automationItems.upsert(first);
    store.putIssueWork({
      projectId: h.project.id,
      nodeId: "I_3",
      number: 3,
      url: "https://github.com/me/app/issues/3",
      title: "Issue 3",
      branch: "elsewhere",
      remote: false,
      workspaceId: null,
      pendingSessionId: null,
    });
    snapshot = before();
    await refused(ids);
    store.deleteIssueWork(h.project.id, "I_3");
    // A published seed.
    const ended = itemOf(h, seed.id);
    store.automationItems.upsert({ ...ended, reached: "push" });
    snapshot = before();
    await refused(ids);
    store.automationItems.upsert(ended);
    // A check under way.
    let release!: () => void;
    world.gate = new Promise((r) => {
      release = r;
    });
    const poll = engine(h).poll(a.id);
    snapshot = before();
    await refused(ids);
    world.gate = null;
    release();
    await poll;
    expect(itemOf(h, seed.id).batchDiscardedAt).toBeUndefined();
  });

  it("removes exactly the unstarted changes, keeps history, and selects afresh when on", async () => {
    const { h, a, seed, followers } = await planned();
    await h.t.admin("POST", "/api/dispatch/pause", { paused: true });
    await h.t.admin("PATCH", `/api/automations/${a.id}`, { enabled: false });
    await h.t.admin("POST", `/api/tasks/${seed.taskId}/move`, { to: "canceled", confirm: true });
    await until(() => itemOf(h, seed.id).state === "rejected", 5000);
    const r = await discard(
      h,
      seed.id,
      followers.map((f) => f.id),
    );
    expect(r.status).toBe(200);
    expect(r.body.batch).toMatchObject({
      id: seed.id,
      phase: "discarded",
      issueCount: 3,
      changeCount: 3,
      queuedCount: 0,
      memberIds: [seed.id],
    });
    expect(r.body.batch.groups.map((g: { item: unknown }) => g.item === null)).toEqual([
      false,
      true,
      true,
    ]);
    for (const f of followers) expect(h.t.c.store.automationItems.get(f.id)).toBeUndefined();
    expect(itemOf(h, seed.id)).toMatchObject({ state: "rejected", taskId: seed.taskId });
    expect(itemOf(h, seed.id).batchDiscardedAt).toEqual(expect.any(String));
    expect(
      (
        await discard(
          h,
          seed.id,
          followers.map((f) => f.id),
        )
      ).status,
    ).toBe(409);
    const active = await h.t.admin("GET", "/api/automations/batches?activeOnly=true");
    expect(active.body.batches).toEqual([]);
    // Turned on again, its sources pick the issues up as new work, not as the old plan.
    await h.t.admin("PATCH", `/api/automations/${a.id}`, { enabled: true });
    await later(h, 16 * MIN);
    for (const n of [2, 3]) {
      const fresh = byNumber(h, a.id, n)!;
      expect(followers.map((f) => f.id)).not.toContain(fresh.id);
      expect(fresh).toMatchObject({ state: "queued", taskId: null, attempt: 1 });
      expect(fresh.coordination ?? null).toBeNull();
    }
  });
});
