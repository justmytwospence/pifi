import { describe, expect, it } from "vitest";
import {
  AnswerDecision,
  AUTOMATION_WORK_DEFAULTS,
  AutomationBatch,
  AutomationBatchSummary,
  AutomationCoordination,
  AutomationInput,
  AutomationItem,
  AutomationItemState,
  AutomationRecipe,
  automationWork,
  BatchPlan,
  BatchSelection,
  DELIVERY_CEILINGS,
  DecisionRequest,
  DiscardQueuedBatch,
  deliveryOf,
  effectiveLevel,
  ITEM_GROUP,
  ITEM_LABEL,
  itemGroup,
  ProjectDelivery,
  ProjectDeliveryPatch,
  renderPreviewUrl,
  renderWorkBranch,
  STANDARD_CHOICES,
  usesItems,
} from "../src/index.js";

describe("automation work parts", () => {
  it("fills defaults for stored automations", () => {
    expect(automationWork({})).toEqual(AUTOMATION_WORK_DEFAULTS);
    expect(usesItems({})).toBe(false);
  });

  it("uses items when any part differs from its default", () => {
    expect(usesItems({ target: { kind: "scope", scopeId: "scp_1" } })).toBe(true);
    expect(
      usesItems({
        sources: [
          {
            kind: "issues",
            statuses: ["Todo"],
            assigned: false,
            labels: [],
            skipLabels: [],
            pollMinutes: 15,
            since: "now",
          },
        ],
      }),
    ).toBe(true);
    expect(usesItems({ gates: { deliver: "ask" } })).toBe(true);
    // "Always" on its only gate writes "auto": it still works through items.
    expect(usesItems({ gates: { deliver: "auto" } })).toBe(true);
    expect(usesItems({ gates: {} })).toBe(false);
    expect(usesItems({ reactions: { baseMoved: "rebase" } })).toBe(true);
    expect(usesItems({ recipe: { kind: "staged" } })).toBe(true);
    expect(usesItems({ deliver: "push" })).toBe(true);
    expect(usesItems({ limits: { maxConcurrent: 2 } })).toBe(true);
    expect(usesItems({ limits: { maxConcurrent: null } })).toBe(false);
  });

  it("parses the minimal automation body with the work defaults", () => {
    const input = AutomationInput.parse({
      name: "a",
      projectId: "prj_1",
      trigger: { kind: "manual" },
      template: { title: "t", objective: "", acceptanceCriteria: [], priority: 2 },
    });
    expect(input.target).toEqual({ kind: "project" });
    expect(input.sources).toEqual([{ kind: "template" }]);
    expect(input.gates).toEqual({});
    expect(input.recipe).toEqual({ kind: "prompt" });
    expect(input.deliver).toBe("commit");
    expect(input.limits).toEqual({});
    expect(usesItems(input)).toBe(false);
  });

  it("preserves the optional staged coordination setting", () => {
    for (const recipe of [
      { kind: "staged" },
      { kind: "staged", coordinate: true },
      { kind: "staged", coordinate: false },
    ]) {
      expect(AutomationRecipe.parse(recipe)).toEqual(recipe);
    }
    expect(AutomationRecipe.safeParse({ kind: "staged", coordinate: "yes" }).success).toBe(false);
  });

  it("validates bounded coordination snapshots", () => {
    const candidate = { id: "item", nodeId: "node", number: 1, digest: "a".repeat(64) };
    const planning = { phase: "planning", refreshed: false, candidates: [candidate, candidate] };
    expect(AutomationCoordination.parse(planning)).toEqual(planning);
    expect(AutomationCoordination.safeParse({ ...planning, candidates: [candidate] }).success).toBe(
      false,
    );
    expect(
      AutomationCoordination.safeParse({ ...planning, candidates: Array(21).fill(candidate) })
        .success,
    ).toBe(false);
    expect(
      AutomationCoordination.safeParse({
        ...planning,
        candidates: [candidate, { ...candidate, digest: "bad" }],
      }).success,
    ).toBe(false);
    const grouped = {
      phase: "grouped",
      seedId: "seed",
      title: "Change",
      reason: "Related",
      after: ["first"],
    };
    expect(AutomationCoordination.parse(grouped)).toEqual(grouped);
    expect(AutomationCoordination.safeParse({ ...grouped, title: "x".repeat(121) }).success).toBe(
      false,
    );
    expect(AutomationCoordination.safeParse({ ...grouped, reason: "x".repeat(301) }).success).toBe(
      false,
    );
    expect(
      AutomationCoordination.safeParse({ ...grouped, after: Array(20).fill("id") }).success,
    ).toBe(false);
  });

  it("keeps what it published current, unless told otherwise", () => {
    expect(automationWork({ deliver: "pr" }).reactions).toEqual({
      baseMoved: "rebase",
      checksFailed: "fix",
    });
    expect(automationWork({ deliver: "pr", reactions: { baseMoved: "off" } }).reactions).toEqual({
      baseMoved: "off",
      checksFailed: "fix",
    });
    expect(automationWork({}).reactions).toEqual({ baseMoved: "off", checksFailed: "off" });
  });

  it("requires something that opts an issue in, and one source of each kind", () => {
    const base = {
      name: "a",
      projectId: "prj_1",
      trigger: { kind: "manual" },
      template: { title: "t", objective: "", acceptanceCriteria: [], priority: 2 },
    };
    const parse = (sources: unknown) => AutomationInput.safeParse({ ...base, sources });
    expect(parse([{ kind: "issues" }]).success).toBe(false);
    expect(parse([{ kind: "issues", labels: ["agent"] }]).success).toBe(true);
    expect(parse([{ kind: "issues", assigned: true }, { kind: "branches" }]).success).toBe(true);
    expect(parse([{ kind: "branches" }, { kind: "branches" }]).success).toBe(false);
    expect(parse([{ kind: "template" }, { kind: "branches" }]).success).toBe(false);
    const ok = AutomationInput.parse({
      ...base,
      sources: [{ kind: "issues", assigned: true }, { kind: "branches" }],
    });
    // Issues start from now on; pull requests you already opened are all taken over.
    expect(ok.sources).toMatchObject([
      { kind: "issues", statuses: [], pollMinutes: 15, since: "now" },
      { kind: "branches", since: "all" },
    ]);
  });
});

describe("delivery profile", () => {
  it("defaults", () => {
    expect(deliveryOf({})).toEqual({
      ceiling: "commit",
      base: null,
      branchTemplate: "{number}-{slug}",
      draft: true,
      previewUrl: null,
      protectedPaths: [],
      refreshEveryHours: 6,
      publishHours: null,
    });
  });

  it("a patch sets only what it names", () => {
    expect(ProjectDeliveryPatch.parse({ ceiling: "pr" })).toEqual({ ceiling: "pr" });
    expect(ProjectDeliveryPatch.safeParse({ nope: 1 }).success).toBe(false);
  });

  it("rejects a branch template without a token", () => {
    expect(ProjectDelivery.safeParse({ branchTemplate: "fixed" }).success).toBe(false);
    expect(ProjectDelivery.safeParse({ previewUrl: "ftp://x" }).success).toBe(false);
  });

  it("takes the lower level", () => {
    const want: Record<string, string> = {};
    for (const d of ["commit", "push", "pr"] as const)
      for (const c of DELIVERY_CEILINGS) want[`${d}/${c}`] = effectiveLevel(d, c);
    expect(want).toEqual({
      "commit/plan": "plan",
      "commit/commit": "commit",
      "commit/push": "commit",
      "commit/pr": "commit",
      "push/plan": "plan",
      "push/commit": "commit",
      "push/push": "push",
      "push/pr": "push",
      "pr/plan": "plan",
      "pr/commit": "commit",
      "pr/push": "push",
      "pr/pr": "pr",
    });
  });

  it("renders branches and preview URLs", () => {
    expect(renderWorkBranch("feature/{number}-{slug}", { number: 12, title: "Add  Foo!" })).toBe(
      "feature/12-add-foo",
    );
    expect(renderWorkBranch("{number}-{slug}", { number: 7, title: "!!!" })).toBe("7-7");
    expect(() => renderWorkBranch("a..{number}", { number: 1, title: "x" })).toThrow();
    expect(() => renderWorkBranch("-{number}", { number: 1, title: "x" })).toThrow();
    expect(renderPreviewUrl("https://{slug}.dev.x.com", "feature/12-a")).toBe(
      "https://feature-12-a.dev.x.com",
    );
    expect(renderPreviewUrl("https://x.com/{branch}", "a/b")).toBe("https://x.com/a/b");
  });
});

describe("items", () => {
  it("every state has a group and a label", () => {
    for (const s of AutomationItemState.options) {
      expect(ITEM_GROUP[s]).toBeTruthy();
      expect(ITEM_LABEL[s]).toBeTruthy();
    }
  });

  it("standing work that is blocked needs you, whatever its state", () => {
    expect(itemGroup({ state: "pr_open" })).toBe("ready");
    expect(itemGroup({ state: "pr_open", blocked: { code: "conflict" } })).toBe("needs_you");
  });

  it("reads items stored before they had the newer fields", () => {
    const stored = {
      id: "wki_1",
      automationId: "aut_1",
      key: "issue:I_1",
      attempt: 1,
      projectId: "prj_1",
      title: "t",
      subject: { kind: "project" },
      state: "committed",
      stage: null,
      level: "commit",
      reached: "commit",
      declaredBranch: null,
      hold: null,
      waitReason: null,
      note: null,
      occurrenceId: null,
      taskId: null,
      sessionId: null,
      hostId: null,
      branch: "b",
      base: "main",
      head: null,
      pullRequest: null,
      previewUrl: null,
      checks: null,
      costUsd: null,
      startedAt: null,
      endedAt: null,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    expect(AutomationItem.parse(stored)).toMatchObject({
      aliases: [],
      parent: null,
      decisionId: null,
      pending: [],
      blocked: null,
      fixes: 0,
    });
    const parsed = AutomationItem.parse(stored);
    expect(parsed.batchPlan).toBeUndefined();
    expect(parsed.batchDiscardedAt).toBeUndefined();
  });
});

describe("batches", () => {
  const ref = (number: number) => ({
    nodeId: `I_${number}`,
    repository: "me/app",
    number,
    title: `Issue ${number}`,
    url: `https://github.com/me/app/issues/${number}`,
  });
  const plan = {
    plannedAt: "2026-12-15T09:34:00.000Z",
    summary: "Ship the shared change first; the rest stay separate.",
    groups: [
      { id: "wki_1", issues: [ref(1), ref(2)], title: "Shared", reason: "One behavior", after: [] },
      { id: "wki_3", issues: [ref(3)], title: "Later", reason: "Needs it", after: ["wki_1"] },
    ],
  };
  const item = {
    id: "wki_1",
    automationId: "aut_1",
    key: "issue:I_1",
    attempt: 1,
    projectId: "prj_1",
    title: "t",
    subject: { kind: "issue", ...ref(1), also: [ref(2)] },
    coordination: { phase: "grouped", seedId: "wki_1", title: "Shared", reason: "x", after: [] },
    state: "rejected",
    stage: "assess",
    level: "pr",
    reached: "plan",
    declaredBranch: null,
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
    createdAt: "2026-12-15T09:34:00.000Z",
    updatedAt: "2026-12-15T09:34:00.000Z",
  };

  it("keeps a seed's plan and discard time through a round trip", () => {
    const stored = { ...item, batchPlan: plan, batchDiscardedAt: "2026-12-16T00:00:00.000Z" };
    const parsed = AutomationItem.parse(JSON.parse(JSON.stringify(stored)));
    expect(parsed.batchPlan).toEqual(plan);
    expect(parsed.batchDiscardedAt).toBe("2026-12-16T00:00:00.000Z");
  });

  it("bounds a plan: its overview, its groups and their issues", () => {
    expect(BatchPlan.parse(plan)).toEqual(plan);
    expect(BatchPlan.safeParse({ ...plan, summary: "x".repeat(1200) }).success).toBe(true);
    expect(BatchPlan.safeParse({ ...plan, summary: "x".repeat(1201) }).success).toBe(false);
    expect(BatchPlan.safeParse({ ...plan, groups: [] }).success).toBe(false);
    expect(BatchPlan.safeParse({ ...plan, groups: Array(21).fill(plan.groups[1]) }).success).toBe(
      false,
    );
    const group = plan.groups[0]!;
    for (const bad of [
      { ...group, issues: [] },
      { ...group, issues: Array(7).fill(ref(1)) },
      { ...group, title: "x".repeat(121) },
      { ...group, reason: "x".repeat(301) },
      { ...group, after: Array(20).fill("wki_1") },
    ]) {
      expect(BatchPlan.safeParse({ ...plan, groups: [bad] }).success).toBe(false);
    }
  });

  it("describes a batch and its changes", () => {
    const summary = {
      id: "wki_1",
      automationId: "aut_1",
      projectId: "prj_1",
      automationName: "Issues",
      projectName: "app",
      startedAt: "2026-12-15T09:34:00.000Z",
      updatedAt: "2026-12-15T10:00:00.000Z",
      phase: "active",
      issueCount: 3,
      changeCount: 2,
      assessedCount: 1,
      queuedCount: 1,
      runningCount: 0,
      sessionCount: 1,
      workspaceCount: 1,
      memberIds: ["wki_1", "wki_3"],
      taskIds: ["tsk_1"],
      sessionIds: ["ses_1"],
      decisionIds: [],
    };
    expect(AutomationBatchSummary.parse(summary)).toEqual(summary);
    expect(AutomationBatchSummary.safeParse({ ...summary, phase: "paused" }).success).toBe(false);
    const batch = {
      ...summary,
      summary: plan.summary,
      groups: [
        { ...plan.groups[0]!, item, workspaceId: "wsp_1", assessed: true },
        { ...plan.groups[1]!, item: null, workspaceId: null, assessed: false },
      ],
    };
    const parsed = AutomationBatch.parse(batch);
    expect(parsed.groups[1]!.item).toBeNull();
    expect(parsed.groups[0]!.item).toMatchObject({ id: "wki_1", aliases: [] });
    // A summary carries no plan or live items.
    expect(AutomationBatchSummary.parse(batch)).toEqual(summary);
  });

  describe("selection", () => {
    const selection = {
      at: "2026-12-15T09:34:00.000Z",
      trigger: "manual" as const,
      occurrenceId: "occ_1",
      requestedAt: "2026-12-15T09:33:58.000Z",
      automationName: "Issues",
      projectName: "app",
      rules: {
        assigned: true,
        statuses: ["Todo"],
        labels: ["analytics"],
        skipLabels: ["wip"],
        since: "all" as const,
      },
      matchedCount: 14,
      included: [{ nodeId: "I_1", number: 1, matchedBy: ["Assigned to you", "Status: Todo"] }],
      excluded: [
        {
          number: 2,
          reason: "Tried recently; the next attempt waits",
          until: "2026-12-16T00:00:00.000Z",
        },
        { number: 3, reason: "Not included in this planning pass" },
      ],
      excludedCount: 13,
      complete: true,
      maxAwaitingReview: 6,
      maxConcurrent: null,
    };
    const summary = {
      id: "wki_1",
      automationId: "aut_1",
      projectId: "prj_1",
      automationName: "Issues",
      projectName: "app",
      startedAt: "2026-12-15T09:34:00.000Z",
      updatedAt: "2026-12-15T10:00:00.000Z",
      phase: "active",
      issueCount: 1,
      changeCount: 1,
      assessedCount: 0,
      queuedCount: 0,
      runningCount: 1,
      sessionCount: 1,
      workspaceCount: 1,
      memberIds: ["wki_1"],
      taskIds: [],
      sessionIds: [],
      decisionIds: [],
    };

    it("round trips with its exact totals, and a watch trigger needs no occurrence", () => {
      expect(BatchSelection.parse(selection)).toEqual(selection);
      const { occurrenceId: _o, requestedAt: _r, ...watched } = selection;
      expect(BatchSelection.parse({ ...watched, trigger: "watch" })).toEqual({
        ...watched,
        trigger: "watch",
      });
      // 14 matched in all, only 50 exclusions listed: the totals stay exact.
      expect(
        BatchSelection.parse({ ...selection, matchedCount: 400, excludedCount: 399 }),
      ).toMatchObject({
        excludedCount: 399,
      });
    });

    it("bounds what it lists and refuses unknown triggers", () => {
      const entry = (n: number) => ({ number: n, reason: "r" });
      const inc = (n: number) => ({ nodeId: `I_${n}`, number: n, matchedBy: [] });
      expect(
        BatchSelection.safeParse({
          ...selection,
          excluded: Array.from({ length: 50 }, (_, n) => entry(n + 1)),
        }).success,
      ).toBe(true);
      expect(
        BatchSelection.safeParse({
          ...selection,
          excluded: Array.from({ length: 51 }, (_, n) => entry(n + 1)),
        }).success,
      ).toBe(false);
      expect(
        BatchSelection.safeParse({
          ...selection,
          included: Array.from({ length: 21 }, (_, n) => inc(n + 1)),
        }).success,
      ).toBe(false);
      expect(BatchSelection.safeParse({ ...selection, trigger: "cron" }).success).toBe(false);
      expect(
        BatchSelection.safeParse({
          ...selection,
          excluded: [{ number: 2, reason: "x".repeat(201) }],
        }).success,
      ).toBe(false);
      expect(BatchSelection.safeParse({ ...selection, matchedCount: -1 }).success).toBe(false);
    });

    it("is optional on a seed item and on batch detail, and old data still parses", () => {
      const stored = AutomationItem.parse({ ...item, selection });
      expect(stored.selection).toEqual(selection);
      expect(AutomationItem.parse(item).selection).toBeUndefined();
      const batch = {
        ...summary,
        summary: "",
        groups: [{ ...plan.groups[0]!, item: null, workspaceId: null, assessed: false }],
      };
      // Legacy detail: no selection, only the history of earlier attempts.
      const legacy = AutomationBatch.parse({
        ...batch,
        priorCooldowns: [{ number: 7, until: "2026-12-16T00:00:00.000Z" }],
      });
      expect(legacy.selection).toBeUndefined();
      expect(legacy.priorCooldowns).toEqual([{ number: 7, until: "2026-12-16T00:00:00.000Z" }]);
      expect(AutomationBatch.parse(batch).priorCooldowns).toBeUndefined();
      expect(
        AutomationBatch.safeParse({
          ...batch,
          priorCooldowns: [{ number: 0, until: "2026-12-16T00:00:00.000Z" }],
        }).success,
      ).toBe(false);
      expect(AutomationBatch.parse({ ...batch, selection }).selection).toEqual(selection);
    });

    it("a summary says only what started it, never the selection", () => {
      expect(AutomationBatchSummary.parse({ ...summary, startKind: "watch" }).startKind).toBe(
        "watch",
      );
      expect(AutomationBatchSummary.parse(summary).startKind).toBeUndefined();
      expect(AutomationBatchSummary.safeParse({ ...summary, startKind: "cron" }).success).toBe(
        false,
      );
      const parsed = AutomationBatchSummary.parse({ ...summary, selection, startKind: "manual" });
      expect(parsed).not.toHaveProperty("selection");
    });
  });

  it("discards only a short list of named changes", () => {
    expect(DiscardQueuedBatch.parse({ memberIds: ["wki_2"] })).toEqual({ memberIds: ["wki_2"] });
    expect(DiscardQueuedBatch.safeParse({ memberIds: [] }).success).toBe(false);
    expect(DiscardQueuedBatch.safeParse({ memberIds: Array(21).fill("x") }).success).toBe(false);
    expect(DiscardQueuedBatch.safeParse({ memberIds: ["x"], all: true }).success).toBe(false);
  });
});

describe("decision requests", () => {
  const request = {
    id: "dcn_1",
    requester: { kind: "some_tool", id: "release-42" },
    projectId: null,
    title: "Ship v2?",
    body: "",
    evidence: [{ label: "Notes", value: "v2", url: "https://example.com/v2" }],
    choices: [{ ...STANDARD_CHOICES.continue, label: "Ship" }, STANDARD_CHOICES.snooze],
    state: "open",
    snoozedUntil: null,
    answer: null,
    delivery: { kind: "internal" },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };

  it("holds any requester, and its own choices", () => {
    const d = DecisionRequest.parse({
      ...request,
      choices: [...request.choices, { id: "rollback", kind: "custom", label: "Roll back" }],
    });
    expect(d.requester.kind).toBe("some_tool");
    expect(d.choices.map((c) => c.description)).toEqual([null, null, null]);
    expect(DecisionRequest.safeParse({ ...request, choices: [] }).success).toBe(false);
    expect(
      DecisionRequest.safeParse({ ...request, requester: { kind: "Bad Kind", id: "x" } }).success,
    ).toBe(false);
  });

  it("an answer names a choice, with hours for a snooze", () => {
    expect(AnswerDecision.parse({ choice: "snooze", hours: 4 })).toEqual({
      choice: "snooze",
      hours: 4,
    });
    expect(AnswerDecision.safeParse({ choice: "x", hours: 0 }).success).toBe(false);
    expect(AnswerDecision.safeParse({ choice: "x", extra: 1 }).success).toBe(false);
  });
});
