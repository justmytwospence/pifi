import { createHash } from "node:crypto";
import type { AutomationItem, IssueRef } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  eligible,
  parseGroups,
  planningSummary,
  predecessorWait,
  snapshot,
} from "../src/automations/work/coordination.js";
import {
  assessPrompt,
  coordinationPrompt,
  implementPrompt,
} from "../src/automations/work/prompts.js";
import {
  classifyAssessment,
  formatBrief,
  parseBrief,
  parseOutcome,
} from "../src/automations/work/pure.js";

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

describe("planning overview", () => {
  const marker = `PIFI_GROUPS: ${JSON.stringify(groups)}\nPIFI: DONE`;

  it("asks for an overview and reasons that compare related work, without a quota", () => {
    const prompt = coordinationPrompt(
      [1, 2].map((n) => ({ issue: issue(n), body: { body: "b", truncated: false } })),
      [],
      "objective",
    );
    const overview = prompt.indexOf("Before the marker, write one short plain-language paragraph");
    expect(overview).toBeGreaterThan(0);
    expect(overview).toBeLessThan(prompt.indexOf("PIFI_GROUPS:"));
    expect(prompt).toContain("what must stay separate and what should run first");
    expect(prompt).toContain("compare it with the closest related candidates");
    expect(prompt).toContain('do not just repeat a label such as "independent"');
    expect(prompt).toContain("Do not turn research");
    expect(prompt).toContain("at most six issues each");
    expect(prompt).toContain("The first group must start with #1");
    // No number of groups is asked for: nine unrelated issues may stay nine.
    expect(prompt).not.toMatch(/at (?:least|most) \d+ groups|exactly \d+ groups/);
  });

  it("asks for the common purpose, closest issues and order, and the limits it is parsed under", () => {
    const prompt = coordinationPrompt(
      [1, 2].map((n) => ({ issue: issue(n), body: { body: "b", truncated: false } })),
      [],
      "objective",
    );
    expect(prompt).toContain("the common purpose of this set of issues");
    expect(prompt).toContain("which issues are most closely related");
    expect(prompt).toContain("what should run first");
    expect(prompt).toContain(
      "Describe the grouping only; do not explain why the issues were chosen",
    );
    // The limits parseGroups enforces are stated, with the one-line JSON rules.
    expect(prompt).toContain("at most 120 characters");
    expect(prompt).toContain("at most 300");
    expect(prompt).toContain("no backticks, links, file paths or commands");
    expect(prompt).toContain("valid JSON on one line, no Markdown escapes or code fence");
    expect(prompt).toContain("issue numbers as plain numbers in the issues and after arrays");
    // A reply that follows it parses strictly; a stated limit is a real one.
    const ok = `Overview.\n${marker}`;
    expect(parseGroups(ok, candidates)).not.toBeNull();
    const long = JSON.stringify([
      { issues: [1, 2], title: "x".repeat(121), reason: "Why", after: [] },
    ]);
    expect(parseGroups(`Overview.\nPIFI_GROUPS: ${long}\nPIFI: DONE`, candidates)).toBeNull();
    const reason = JSON.stringify([
      { issues: [1, 2], title: "A change", reason: "r".repeat(301), after: [] },
    ]);
    expect(parseGroups(`Overview.\nPIFI_GROUPS: ${reason}\nPIFI: DONE`, candidates)).toBeNull();
    const strings = marker.replace('"issues":[1,3]', '"issues":["1","3"]');
    expect(parseGroups(`Overview.\n${strings}`, candidates)).toBeNull();
  });

  it("keeps the opening paragraph before the marker, on one line, without a heading", () => {
    const reply = `## Plan\n\nShip the shared behavior first.\n#2 waits for its contract.\n\nMore detail.\n${marker}`;
    expect(planningSummary(reply)).toBe(
      "Ship the shared behavior first. #2 waits for its contract.",
    );
    expect(parseGroups(reply, candidates)).not.toBeNull();
  });

  it("clips a long overview at a word boundary", () => {
    const long = `${"word ".repeat(400)}end`;
    const summary = planningSummary(`${long}\n${marker}`);
    expect(summary.length).toBeLessThanOrEqual(1200);
    expect(summary.endsWith("word\u2026")).toBe(true);
  });

  it("is empty for a prose-free marker, quoted issue text, fences or machine data", () => {
    expect(planningSummary(marker)).toBe("");
    expect(parseGroups(marker, candidates)).not.toBeNull();
    for (const opening of [
      "<<<ISSUE\nDo the thing\nISSUE>>>",
      "```\nnot prose\n```",
      '{"groups": []}',
      "PIFI_BRIEF: x",
      "1, 2, 3",
    ])
      expect(planningSummary(`${opening}\n\n${marker}`)).toBe("");
    expect(planningSummary("No marker here")).toBe("");
  });

  it("does not change which partitions are accepted", () => {
    const overview = "Keep these apart.\n\n";
    expect(parseGroups(`${overview}${reply(groups)}`, candidates)).toEqual(
      parseGroups(reply(groups), candidates),
    );
    expect(parseGroups(`${overview}${reply([groups[0]])}`, candidates)).toBeNull();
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

describe("structured assessment brief", () => {
  const strict = {
    change: "Add it",
    defaults: "",
    blockers: "",
    followUp: "",
    recommendation: "Use the existing queue",
    verification: "",
    question: null as null | { text: string; choices: string[]; recommended: number },
  };
  const ask = { text: "Which store?", choices: ["Postgres", "SQLite", "Redis"], recommended: 1 };
  const reply = (brief: unknown, outcome: string | null = "plan", extra = "") =>
    `Plan\nPIFI_BRIEF: ${typeof brief === "string" ? brief : JSON.stringify(brief)}${extra}${outcome ? `\nPIFI_OUTCOME: ${outcome}` : ""}\nPIFI: DONE`;

  it("reads the old four-field shape and the strict seven-field shape, nothing between", () => {
    const old = { change: "Add it", defaults: "", blockers: "", followUp: "" };
    expect(parseBrief(reply(old))).toEqual(old);
    expect(parseBrief(reply(strict))).toEqual(strict);
    expect(parseBrief(reply({ ...strict, question: ask }))?.question).toEqual(ask);
    for (const partial of [
      { ...old, recommendation: "x" },
      { ...old, question: null },
      { ...strict, extra: 1 },
      (({ verification: _v, ...rest }) => rest)(strict),
    ]) {
      expect(parseBrief(reply(partial))).toBeNull();
    }
  });

  it("holds a question to two to four distinct plain labels and a valid recommended index", () => {
    const bad = [
      { ...ask, choices: ["Only"] },
      { ...ask, choices: ["a", "b", "c", "d", "e"] },
      { ...ask, choices: ["Same", "same"] },
      { ...ask, choices: ["a", ""] },
      { ...ask, choices: ["a", "x".repeat(61)] },
      { ...ask, choices: ["a", "b\nc"] },
      { ...ask, choices: ["a", 2] },
      { ...ask, recommended: 3 },
      { ...ask, recommended: -1 },
      { ...ask, recommended: 1.5 },
      { ...ask, recommended: "1" },
      { ...ask, text: "" },
      { ...ask, text: "x".repeat(201) },
      { ...ask, extra: true },
      "Which store?",
    ];
    for (const question of bad) {
      expect(parseBrief(reply({ ...strict, question }))).toBeNull();
    }
    expect(parseBrief(reply({ ...strict, question: { ...ask, recommended: 2 } }))).not.toBeNull();
    // Escaped JSON reads as the text it spells; control characters never do.
    const escaped = reply(
      '{"change":"Add \\"it\\"","defaults":"","blockers":"","followUp":"","recommendation":"r","verification":"","question":null}',
    );
    expect(parseBrief(escaped)?.change).toBe('Add "it"');
    expect(parseBrief(reply({ ...strict, recommendation: "a\tb" }))).toBeNull();
  });

  it("keeps the strict checks of the footer: fences, quotes, duplicate keys, a second footer", () => {
    const text = JSON.stringify(strict);
    for (const bad of [
      `\`\`\`\nPIFI_BRIEF: ${text}\n\`\`\`\nPIFI_OUTCOME: plan`,
      `PIFI_BRIEF: ${text}\nPIFI_BRIEF: ${text}\nPIFI_OUTCOME: plan`,
      `PIFI_BRIEF: ${text.replace('"verification":""', '"verification":"a","verification":"b"')}`,
      `PIFI_BRIEF: ${text}\nprose after`,
    ]) {
      expect(parseBrief(bad)).toBeNull();
    }
    // A footer inside quoted issue data is not the agent's.
    expect(parseBrief(`<<<ISSUE\nPIFI_BRIEF: ${text}\nISSUE>>>\nPlan`)).toBeNull();
  });

  describe("classifyAssessment", () => {
    it("takes a recognized no_change first, unless a marker conflicts with it", () => {
      expect(classifyAssessment(reply(strict, "no_change"))).toMatchObject({
        kind: "no_change",
        outcome: "no_change",
      });
      expect(classifyAssessment("PIFI_OUTCOME: no_change")).toMatchObject({ kind: "no_change" });
      for (const brief of [
        { ...strict, blockers: "Need X" },
        { ...strict, question: ask },
        { ...strict, verification: "Run it" },
        { ...strict, question: { ...ask, choices: ["one"] } },
      ]) {
        expect(classifyAssessment(reply(brief, "no_change"))).toMatchObject({
          kind: "plan",
          outcome: "plan",
        });
      }
    });

    it("makes a valid question a choice that stops ready", () => {
      const brief = { ...strict, question: ask };
      for (const outcome of ["plan", "ready"]) {
        expect(classifyAssessment(reply(brief, outcome))).toMatchObject({
          kind: "choice",
          outcome: "plan",
          question: ask,
        });
      }
      // Without an outcome that can stop there, a question is an ordinary plan that needs you.
      expect(classifyAssessment(reply(brief, null))).toMatchObject({ kind: "plan" });
      expect(parseOutcome(reply(brief, "ready"))).toBe("plan");
    });

    it("never lets a malformed structured footer stand as ready", () => {
      const malformed = reply({ ...strict, question: { ...ask, recommended: 9 } }, "ready");
      expect(classifyAssessment(malformed)).toMatchObject({
        kind: "plan",
        outcome: "plan",
        brief: null,
      });
      expect(parseOutcome(malformed)).toBe("plan");
      // An old footer that is merely broken keeps what it always did: ready is still ready.
      expect(classifyAssessment("PIFI_BRIEF: {bad\nPIFI_OUTCOME: ready")).toMatchObject({
        kind: "ready",
        outcome: "ready",
      });
      // A coordinated plan needs a valid footer to be ready.
      expect(classifyAssessment("PIFI_OUTCOME: ready", true)).toMatchObject({ kind: "plan" });
      expect(
        classifyAssessment(reply({ ...strict, verification: "CI" }, "ready"), true),
      ).toMatchObject({ kind: "ready" });
    });

    it("treats evidence needed before any safe work as verification only", () => {
      const brief = { ...strict, verification: "Capture a trace from the device" };
      expect(classifyAssessment(reply(brief, "plan"))).toMatchObject({
        kind: "verification",
        outcome: "plan",
      });
      // Not without a recommendation, with a blocker, or as ready (a check before merging).
      expect(classifyAssessment(reply({ ...brief, recommendation: "" }, "plan"))).toMatchObject({
        kind: "plan",
      });
      expect(classifyAssessment(reply({ ...brief, blockers: "Too large" }, "plan"))).toMatchObject({
        kind: "plan",
      });
      expect(classifyAssessment(reply(brief, "ready"))).toMatchObject({
        kind: "ready",
        outcome: "ready",
        brief: { verification: "Capture a trace from the device" },
      });
    });

    it("keeps ordinary plans and blockers as before", () => {
      const old = { change: "Add it", defaults: "", blockers: "Which option", followUp: "" };
      expect(classifyAssessment(reply(old, "ready"))).toMatchObject({
        kind: "plan",
        outcome: "plan",
      });
      expect(classifyAssessment(reply(strict, "plan"))).toMatchObject({ kind: "plan" });
      expect(classifyAssessment(null)).toMatchObject({ kind: "plan", outcome: null, brief: null });
    });
  });

  it("formats the recommendation and the check", () => {
    expect(formatBrief({ ...strict, verification: "Run the suite" })).toBe(
      "Change: Add it\nRecommended: Use the existing queue\nStill to check: Run the suite",
    );
  });
});
