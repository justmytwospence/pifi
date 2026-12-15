import { createHash } from "node:crypto";
import type { AutomationItem, IssueRef } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  eligible,
  parseGroups,
  predecessorWait,
  snapshot,
} from "../src/automations/work/coordination.js";
import {
  assessPrompt,
  coordinationPrompt,
  implementPrompt,
} from "../src/automations/work/prompts.js";
import { formatBrief, parseBrief, parseOutcome } from "../src/automations/work/pure.js";

const issue = (number: number): IssueRef => ({
  nodeId: `node${number}`,
  number,
  title: `Issue ${number}`,
  repository: "a/b",
  url: "https://example.test",
});
const item = (number: number): AutomationItem =>
  ({
    id: `item${number}`,
    subject: { kind: "issue", ...issue(number), also: [] },
    state: "queued",
    taskId: null,
    decisionId: null,
    gateStage: null,
    coordination: null,
    declaredBranch: null,
    parent: null,
    hold: null,
    blocked: null,
    proposal: null,
    combined: [],
    occurrenceId: null,
    sessionId: null,
    hostId: null,
    branch: null,
    base: null,
    head: null,
    pullRequest: null,
    startedAt: null,
  }) as unknown as AutomationItem;
const candidates = [1, 2, 3].map((n) => snapshot(item(n), { body: `body${n}`, truncated: false }));
const groups = [
  { issues: [1, 3], title: " First ", reason: " Related ", after: [] },
  { issues: [2], title: "Second", reason: "Separate", after: [1] },
];
const reply = (data: unknown) => `Analysis\nPIFI_GROUPS: ${JSON.stringify(data)}\nPIFI: DONE\n`;

describe("coordination helpers", () => {
  it("snapshots canonical issue data and admits only untouched singleton items", () => {
    expect(candidates[0]!.digest).toBe(
      createHash("sha256")
        .update(JSON.stringify(["node1", 1, "Issue 1", "body1", false]))
        .digest("hex"),
    );
    expect(eligible(item(1))).toBe(true);
    for (const patch of [
      { taskId: "task" },
      { hold: { code: "skipped" } },
      { parent: { branch: "a" } },
      { combined: ["x"] },
      { branch: "a" },
      { coordination: { phase: "planning" } },
    ]) {
      expect(eligible({ ...item(1), ...patch } as AutomationItem)).toBe(false);
    }
  });
  it("parses only a complete bounded partition with backward leader edges", () => {
    expect(parseGroups(reply(groups), candidates)).toEqual([
      { ...groups[0], title: "First", reason: "Related" },
      groups[1],
    ]);
    expect(
      parseGroups(`<<<ISSUE\nPIFI_GROUPS: []\nISSUE>>>\n${reply(groups)}`, candidates),
    ).not.toBeNull();
    for (const data of [
      [],
      [{ ...groups[0], issues: [1, 1, 3] }, groups[1]],
      [groups[0]],
      [{ ...groups[0], issues: [1, 4] }, groups[1]],
      [{ ...groups[0], after: [2] }, groups[1]],
      [groups[1], groups[0]],
      [{ ...groups[0], extra: 1 }, groups[1]],
      [{ ...groups[0], title: "x".repeat(121) }, groups[1]],
    ])
      expect(parseGroups(reply(data), candidates)).toBeNull();
    const seven = Array.from({ length: 7 }, (_, i) =>
      snapshot(item(i + 1), { body: "", truncated: false }),
    );
    expect(
      parseGroups(
        reply([{ issues: seven.map((c) => c.number), title: "x", reason: "y", after: [] }]),
        seven,
      ),
    ).toBeNull();
    expect(
      parseGroups(`> PIFI_GROUPS: ${JSON.stringify(groups)}\nPIFI: DONE`, candidates),
    ).toBeNull();
    expect(
      parseGroups(`\`\`\`json\nPIFI_GROUPS: ${JSON.stringify(groups)}`, candidates),
    ).toBeNull();
    expect(parseGroups(`${reply(groups)}extra`, candidates)).toBeNull();
    expect(
      parseGroups(
        'PIFI_GROUPS: [{"issues":[1,2,3],"title":"a","title":"b","reason":"x","after":[]}]',
        candidates,
      ),
    ).toBeNull();
  });
  it("waits for predecessors and identifies failed or missing ones", () => {
    const dependent = {
      ...item(2),
      coordination: {
        phase: "grouped",
        seedId: "item1",
        title: "x",
        reason: "y",
        after: ["item1"],
      },
    } as AutomationItem;
    expect(predecessorWait(dependent, [item(1)])).toBe("Waiting for #1 to land");
    expect(predecessorWait(dependent, [{ ...item(1), state: "merged" }])).toBeNull();
    expect(predecessorWait(dependent, [{ ...item(1), state: "failed" }])).toContain(
      "#1 did not land",
    );
    expect(predecessorWait(dependent, [])).toContain("did not land");
  });
  it("bounds quoted descriptions, marks truncation and suppresses legacy combine", () => {
    const prompt = coordinationPrompt(
      [{ issue: issue(1), body: { body: "x".repeat(60_001), truncated: false } }],
      Array.from({ length: 41 }, (_, n) => ({ number: n + 10, title: "context" })),
      "objective",
    );
    expect(prompt).toContain("[Issue description truncated]");
    expect(prompt).not.toContain("#50 context");
    const assessed = assessPrompt(
      item(1),
      new Map(),
      { title: "x", objective: "" },
      [{ number: 2, title: "other" }],
      { reason: "related" },
    );
    expect(assessed).toContain("related");
    expect(assessed).not.toContain("PIFI_COMBINE");
    expect(
      implementPrompt({ title: "x", branch: "b", base: "main", level: "pr", issueNumbers: [1, 3] }),
    ).toContain("#1, #3");
  });
});

describe("assessment brief", () => {
  const brief = {
    change: " Change ",
    defaults: "Safe",
    blockers: "Need a choice",
    followUp: "Later",
  };
  it("formats a valid footer and prioritizes blockers over ready", () => {
    const text = `PIFI_BRIEF: ${JSON.stringify(brief)}\nPIFI_OUTCOME: ready\nPIFI: DONE`;
    expect(parseBrief(text)).toEqual({ ...brief, change: "Change" });
    expect(formatBrief(parseBrief(text)!)).toBe(
      "Change: Change\nAssuming: Safe\nNeeds your answer: Need a choice\nLater: Later",
    );
    expect(parseOutcome(text)).toBe("plan");
    expect(parseOutcome("PIFI_OUTCOME: ready")).toBe("ready");
  });
  it("rejects quoted, duplicated, malformed and unsafe footers", () => {
    for (const text of [
      `> PIFI_BRIEF: ${JSON.stringify(brief)}`,
      `\`\`\`json\nPIFI_BRIEF: ${JSON.stringify(brief)}`,
      `PIFI_BRIEF: ${JSON.stringify(brief)}\nPIFI_BRIEF: ${JSON.stringify(brief)}`,
      'PIFI_BRIEF: {"change":"a","change":"b","defaults":"","blockers":"","followUp":""}',
      `PIFI_BRIEF: ${JSON.stringify({ ...brief, change: "x\ny" })}`,
      `PIFI_BRIEF: ${JSON.stringify({ ...brief, change: "x".repeat(241) })}`,
      `PIFI_BRIEF: ${JSON.stringify(brief)}\nprose`,
    ])
      expect(parseBrief(text)).toBeNull();
  });
});
