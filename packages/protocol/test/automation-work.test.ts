import { describe, expect, it } from "vitest";
import {
  AUTOMATION_WORK_DEFAULTS,
  AutomationInput,
  AutomationItemState,
  automationWork,
  DELIVERY_CEILINGS,
  deliveryOf,
  effectiveLevel,
  ITEM_GROUP,
  ITEM_LABEL,
  ProjectDelivery,
  ProjectDeliveryPatch,
  renderPreviewUrl,
  renderWorkBranch,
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
        source: {
          kind: "issues",
          statuses: ["Todo"],
          assigned: false,
          labels: [],
          skipLabels: [],
          pollMinutes: 15,
        },
      }),
    ).toBe(true);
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
    expect(input.source).toEqual({ kind: "template" });
    expect(input.recipe).toEqual({ kind: "prompt" });
    expect(input.deliver).toBe("commit");
    expect(input.limits).toEqual({});
    expect(usesItems(input)).toBe(false);
  });

  it("requires a status or assignment for issues", () => {
    const base = {
      name: "a",
      projectId: "prj_1",
      trigger: { kind: "manual" },
      template: { title: "t", objective: "", acceptanceCriteria: [], priority: 2 },
    };
    expect(
      AutomationInput.safeParse({ ...base, source: { kind: "issues", statuses: [] } }).success,
    ).toBe(false);
    const ok = AutomationInput.parse({
      ...base,
      source: { kind: "issues", statuses: [], assigned: true },
    });
    expect(ok.source).toMatchObject({ kind: "issues", pollMinutes: 15 });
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
});
