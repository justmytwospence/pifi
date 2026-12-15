import { describe, expect, it } from "vitest";
import {
  AnswerDecision,
  AUTOMATION_WORK_DEFAULTS,
  AutomationCoordination,
  AutomationInput,
  AutomationItem,
  AutomationItemState,
  AutomationRecipe,
  automationWork,
  DELIVERY_CEILINGS,
  DecisionRequest,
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
