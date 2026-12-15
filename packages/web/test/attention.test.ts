import type { AttentionItem, DecisionRequest, Task } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { requestKeysFor } from "../src/features/attention/BatchAttention";
import {
  ASSESSMENT_LABEL,
  type AssessmentKind,
  assessmentKind,
  assessmentKindOf,
  attentionMeta,
  batchOf,
  DISPLAY_GROUPS,
  displayAttention,
  displayGroupOf,
  groupAttention,
  inboxRows,
  linkedToAutomation,
  normalizeShow,
  openAttentionCount,
  reviewTargetOf,
  visibleAttention,
} from "../src/features/attention/logic";
import { sectionOf } from "../src/features/automations/BatchOverview";
import { automationItem, batchGroup, batchSummary, task } from "./fixtures";

const item = (id: string, patch: Partial<AttentionItem> = {}): AttentionItem => ({
  id,
  sessionId: null,
  taskId: null,
  projectId: null,
  reason: "needs_input",
  severity: "info",
  summary: id,
  interactionId: null,
  deepLink: "/",
  acknowledgedAt: null,
  resolvedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...patch,
});

describe("attention logic", () => {
  it("normalizes stored show values", () => {
    expect(normalizeShow("all")).toBe("open");
    expect(normalizeShow(undefined)).toBe("open");
    expect(normalizeShow("history")).toBe("history");
    expect(normalizeShow("dismissed")).toBe("dismissed");
  });

  it("splits open and dismissed, and shows nothing for history", () => {
    const all = [item("a"), item("b", { acknowledgedAt: "2026-01-02T00:00:00.000Z" })];
    expect(visibleAttention(all, "open").map((a) => a.id)).toEqual(["a"]);
    expect(visibleAttention(all, "dismissed").map((a) => a.id)).toEqual(["b"]);
    expect(visibleAttention(all, "history")).toEqual([]);
  });

  it("builds the meta line", () => {
    expect(attentionMeta()).toBe("PiFi");
    const project = { name: "proj" } as never;
    const task = { title: "T" } as never;
    expect(attentionMeta(project, task, { title: "T" } as never)).toBe("proj · T");
    expect(attentionMeta(project, task, { title: "S" } as never)).toBe("proj · T · S");
  });

  it("groups by reason keeping input order", () => {
    const g = groupAttention([item("a"), item("b", { reason: "failed" }), item("c")]);
    expect(g.needs_input.map((a) => a.id)).toEqual(["a", "c"]);
    expect(g.failed.map((a) => a.id)).toEqual(["b"]);
  });
});

describe("assessed plans", () => {
  const origin = (itemId: string) => ({
    kind: "automation" as const,
    automationId: "aut_1",
    occurrenceId: "occ_1",
    routine: false,
    itemId,
  });
  const review = (id: string, patch: Partial<AttentionItem> = {}) =>
    item(id, { reason: "ready_for_review", taskId: "tsk_1", sessionId: "ses_1", ...patch });
  const t = task("tsk_1", { origin: origin("wki_1"), sessionId: "ses_1" });
  const assessed = (patch: Parameters<typeof automationItem>[1] = {}) =>
    automationItem("wki_1", {
      state: "needs_you",
      stage: "assess",
      taskId: "tsk_1",
      sessionId: "ses_1",
      ...patch,
    });

  it("tells an assessed plan from finished work by its item and task, not its words", () => {
    expect(assessmentKind(review("a"), t, assessed())).toBe("blocked");
    expect(
      assessmentKind(review("a"), t, assessed({ state: "gated", gateStage: "implement" })),
    ).toBe("approval");
    expect(assessmentKind(review("a"), t, assessed({ state: "prepared" }))).toBe("prepared");
    // Finished work, another stage's gate, a planning turn, or a mismatch is not an assessment.
    expect(assessmentKind(review("a"), t, assessed({ stage: "implement" }))).toBeNull();
    expect(
      assessmentKind(review("a"), t, assessed({ state: "gated", gateStage: "deliver" })),
    ).toBeNull();
    expect(assessmentKind(review("a"), t, assessed({ state: "running" }))).toBeNull();
    expect(
      assessmentKind(
        review("a"),
        t,
        assessed({
          coordination: {
            phase: "planning",
            refreshed: false,
            candidates: [
              { id: "wki_1", number: 1, nodeId: "I_1", digest: "a".repeat(64) },
              { id: "wki_2", number: 2, nodeId: "I_2", digest: "b".repeat(64) },
            ],
          },
        }),
      ),
    ).toBeNull();
    expect(assessmentKind(review("a", { sessionId: "ses_2" }), t, assessed())).toBeNull();
    expect(assessmentKind(review("a", { reason: "failed" }), t, assessed())).toBeNull();
    expect(assessmentKind(review("a"), task("tsk_1"), assessed())).toBeNull();
    expect(assessmentKind(review("a"), t, assessed({ taskId: "tsk_2" }))).toBeNull();
    expect(assessmentKind(review("a"), t, undefined)).toBeNull();
  });

  it("tells a choice and a wait for evidence from an ordinary blocker or plan", () => {
    const choice = { assessmentDisposition: "choice" as const };
    expect(assessmentKind(review("a"), t, assessed(choice))).toBe("choice");
    // Gated before the assessment goes on, whichever stage the item still reads.
    expect(
      assessmentKind(review("a"), t, assessed({ ...choice, state: "gated", gateStage: "assess" })),
    ).toBe("choice");
    expect(
      assessmentKind(
        review("a"),
        t,
        assessed({ ...choice, state: "gated", stage: "prompt", gateStage: "assess" }),
      ),
    ).toBe("choice");
    // A gate before implementing is still an approval, whatever the item once held.
    expect(
      assessmentKind(
        review("a"),
        t,
        assessed({ ...choice, state: "gated", gateStage: "implement" }),
      ),
    ).toBe("approval");
    expect(
      assessmentKind(
        review("a"),
        t,
        assessed({ state: "prepared", assessmentDisposition: "verification" }),
      ),
    ).toBe("evidence");
    expect(assessmentKindOf("blocked", { assessmentDisposition: "choice" })).toBe("choice");
    expect(assessmentKindOf("blocked", {})).toBe("blocked");
    expect(assessmentKindOf("approval", { assessmentDisposition: "choice" })).toBe("approval");
    expect(assessmentKindOf("prepared", { assessmentDisposition: "verification" })).toBe(
      "evidence",
    );
    expect(ASSESSMENT_LABEL).toMatchObject({
      choice: "Choose an approach",
      blocked: "Review assessment",
      approval: "Approve plan",
      evidence: "Waiting for evidence",
    });
    // A choice needs an answer, evidence waits quietly with the plans.
    expect(displayGroupOf({ reason: "ready_for_review" }, "choice")).toBe("needs_input");
    expect(displayGroupOf({ reason: "ready_for_review" }, "evidence")).toBe("plans");
  });

  it("finds the automation item only for an automation's Ready for review task", () => {
    const tasks = { tsk_1: t, tsk_m: task("tsk_m") };
    expect(reviewTargetOf(review("a"), tasks)).toMatchObject({
      automationId: "aut_1",
      itemId: "wki_1",
    });
    expect(reviewTargetOf(review("a", { taskId: "tsk_m" }), tasks)).toBeNull();
    expect(reviewTargetOf(review("a", { reason: "needs_input" }), tasks)).toBeNull();
    expect(reviewTargetOf(review("a", { taskId: "tsk_gone" }), tasks)).toBeNull();
  });

  it("shows a blocked plan under Needs input and others under Plans to review, keeping reasons", () => {
    const items = [
      item("q"),
      review("blocked"),
      review("approval"),
      review("work"),
      item("f", { reason: "failed" }),
      review("plan", { decisions: [{}] } as never),
    ];
    const kinds: Record<string, AssessmentKind | null> = {
      blocked: "blocked",
      approval: "approval",
      plan: "prepared",
    };
    const { groups, ordered } = displayAttention(items, (a) => kinds[a.id] ?? null);
    expect(groups.needs_input.map((a) => a.id)).toEqual(["q", "blocked"]);
    expect(groups.failed.map((a) => a.id)).toEqual(["f"]);
    // What carries a decision comes first in its group.
    expect(groups.plans.map((a) => a.id)).toEqual(["plan", "approval"]);
    expect(groups.ready_for_review.map((a) => a.id)).toEqual(["work"]);
    expect(ordered.map((a) => a.id)).toEqual(["q", "blocked", "f", "plan", "approval", "work"]);
    expect(ordered).toHaveLength(items.length);
    // Only the display moves: the item is still Ready for review.
    expect(groups.needs_input[1]!.reason).toBe("ready_for_review");
    expect(DISPLAY_GROUPS.indexOf("plans")).toBeLessThan(
      DISPLAY_GROUPS.indexOf("ready_for_review"),
    );
  });

  it("summarizes a batch of nine singleton groups with one session and eight queued", () => {
    const grouped = (seed: string, n: number) => ({
      phase: "grouped" as const,
      seedId: seed,
      title: `Group ${n}`,
      reason: "Separate changes",
      after: [],
    });
    const seed = assessed({ id: "wki_1", attempt: 2, coordination: grouped("wki_1", 1) });
    const queued = Array.from({ length: 8 }, (_, i) =>
      automationItem(`wki_${i + 2}`, {
        coordination: grouped("wki_1", i + 2),
        waitReason: { code: "outside_hours", message: "Starts Wed 04:00" },
      }),
    );
    const noise = [
      // An older, rejected attempt of the seed's issue, in its own session.
      automationItem("wki_old", {
        key: seed.key,
        attempt: 1,
        state: "rejected",
        sessionId: "ses_old",
        coordination: grouped("wki_1", 1),
      }),
      // Another batch, another project, and a pull request taken over.
      automationItem("wki_20", { coordination: grouped("wki_x", 20), sessionId: "ses_x" }),
      automationItem("wki_21", { projectId: "prj_2", coordination: grouped("wki_1", 21) }),
      automationItem("wki_22", {
        subject: { kind: "branch", branch: "fix" },
        coordination: grouped("wki_1", 22),
        sessionId: "ses_pr",
        state: "pr_open",
      }),
    ];
    const batch = batchOf(seed, [...queued.reverse(), seed, ...noise])!;
    expect(batch.members.map((m) => m.id)).toEqual([
      "wki_1",
      ...Array.from({ length: 8 }, (_, i) => `wki_${i + 2}`),
    ]);
    expect(batch).toMatchObject({ issues: 9, changes: 9, sessions: 1, queued: 8 });
    expect(batchOf(assessed(), [seed])).toBeNull();
  });
});

describe("inbox rows: one row per actionable batch", () => {
  const NOW = Date.parse("2026-12-15T12:00:00.000Z");
  const inTask = (id: string, itemId: string, patch: Partial<Task> = {}) =>
    task(id, {
      origin: {
        kind: "automation",
        automationId: "aut_1",
        occurrenceId: "occ_1",
        routine: false,
        itemId,
      },
      ...patch,
    });
  const decision = (id: string, patch: Partial<DecisionRequest> = {}): DecisionRequest =>
    ({
      id,
      sessionId: null,
      requester: { kind: "some_tool", id },
      title: id,
      state: "open",
      snoozedUntil: null,
      createdAt: "2026-12-15T10:00:00.000Z",
      ...patch,
    }) as unknown as DecisionRequest;

  // Two batches of one project and automation: b1 holds wki_1 and wki_2, b2 holds wki_5.
  const tasks = {
    tsk_1: inTask("tsk_1", "wki_1"),
    tsk_2: inTask("tsk_2", "wki_2"),
    tsk_5: inTask("tsk_5", "wki_5"),
    tsk_free: task("tsk_free"),
  };
  const b1 = batchSummary("wki_1", {
    memberIds: ["wki_1", "wki_2", "wki_3"],
    taskIds: ["tsk_1", "tsk_2"],
    sessionIds: ["ses_1"],
    decisionIds: ["dcn_1"],
  });
  const b2 = batchSummary("wki_5", {
    memberIds: ["wki_5"],
    taskIds: ["tsk_5"],
    sessionIds: ["ses_5"],
  });

  it("folds a batch's task-backed requests, session notices and decisions into one row", () => {
    const attention = [
      item("q", { reason: "needs_input", sessionId: "ses_other" }),
      item("a1", { taskId: "tsk_1", reason: "ready_for_review", sessionId: "ses_1" }),
      item("a2", { taskId: "tsk_2", reason: "failed" }),
      item("note", { sessionId: "ses_1", reason: "cache_expiring" }),
      item("a5", { taskId: "tsk_5", reason: "ready_for_review" }),
    ];
    const inbox = inboxRows(
      attention,
      [decision("dcn_1"), decision("dcn_free")],
      tasks,
      [b1, b2],
      "open",
      NOW,
    );
    // One row each for the loose question, both batches and the free decision.
    expect(inbox.count).toBe(4);
    expect(inbox.ordered.map((r) => (r.kind === "batch" ? r.seedId : r.item.id))).toEqual([
      "q",
      "wki_1",
      "wki_5",
    ]);
    const first = inbox.ordered[1]!;
    if (first.kind !== "batch") throw new Error("expected a batch row");
    // Its most urgent request leads: the decision waits on you, then failure, review, notice.
    expect(first.children.map((c) => c.key)).toEqual(["dcn_1", "a2", "a1", "note"]);
    expect(inbox.loose.map((d) => d.id)).toEqual(["dcn_free"]);
    // Its decision waits on your answer, so it sits after the questions of the first group.
    expect(inbox.groups.needs_input.map((r) => r.key)).toEqual(["q", "batch:wki_1"]);
    expect(inbox.groups.ready_for_review.map((r) => r.key)).toEqual(["batch:wki_5"]);
    // Every item stays addressable for the page's plan lookups.
    expect(inbox.items.map((a) => a.id).sort()).toEqual(["a1", "a2", "a5", "note", "q"]);
  });

  it("puts the batch row where its most urgent request is", () => {
    const attention = [
      item("first", { taskId: "tsk_free", reason: "failed" }),
      item("a1", { taskId: "tsk_1", reason: "ready_for_review" }),
      item("a5", { taskId: "tsk_5", reason: "failed" }),
      item("a2", { taskId: "tsk_2", reason: "failed" }),
    ];
    const inbox = inboxRows(attention, [], tasks, [b1, b2], "open", NOW);
    expect(inbox.groups.failed.map((r) => r.key)).toEqual(["first", "batch:wki_5", "batch:wki_1"]);
    expect(inbox.groups.ready_for_review).toEqual([]);
    expect(inbox.count).toBe(3);
  });

  it("counts an attached approval with its review once and every batch decision with its row", () => {
    const attention = [
      item("a1", { taskId: "tsk_1", sessionId: "ses_1", reason: "ready_for_review" }),
    ];
    const withApproval = decision("dcn_approve", { sessionId: "ses_1" });
    expect(openAttentionCount(attention, [withApproval], NOW, tasks, [b1])).toBe(1);
    // A batch with only a decision still appears, once.
    expect(openAttentionCount([], [decision("dcn_1")], NOW, tasks, [b1])).toBe(1);
    const inbox = inboxRows([], [decision("dcn_1"), decision("dcn_2")], tasks, [b1], "open", NOW);
    expect(inbox.ordered.map((r) => r.key)).toEqual(["batch:wki_1"]);
    expect(inbox.groups.needs_input).toHaveLength(1);
    // The other decision is no member of the batch: it stays loose and counts by itself.
    expect(inbox.loose.map((d) => d.id)).toEqual(["dcn_2"]);
    expect(inbox.count).toBe(2);
  });

  it("never groups by anything but exact IDs: ambiguous and foreign matches stay separate", () => {
    const shared = batchSummary("wki_9", { sessionIds: ["ses_1"], memberIds: ["wki_9"] });
    const attention = [
      // The session is listed by two batches, so a session-only notice is ambiguous.
      item("amb", { sessionId: "ses_1" }),
      // Same project, same title and day, but no shared task, session or member.
      item("twin", { taskId: "tsk_free", sessionId: "ses_twin", summary: "Issue 1" }),
      // A task of the same automation whose item is not a member of any batch.
      item("stray", { taskId: "tsk_stray" }),
    ];
    const t = { ...tasks, tsk_stray: inTask("tsk_stray", "wki_77") };
    const inbox = inboxRows(attention, [], t, [b1, shared], "open", NOW);
    expect(inbox.ordered.every((r) => r.kind === "item")).toBe(true);
    expect(inbox.count).toBe(3);
    // Matching by member needs the task's own automation to be the batch's automation.
    const foreign = {
      ...tasks,
      tsk_1: { ...tasks.tsk_1, origin: { ...tasks.tsk_1.origin, automationId: "aut_x" } },
    } as typeof tasks;
    const lone = inboxRows(
      [item("x", { taskId: "tsk_1" })],
      [],
      foreign,
      [{ ...b1, taskIds: [] }],
      "open",
      NOW,
    );
    expect(lone.ordered[0]!.kind).toBe("item");
  });

  it("keeps discarded plans and unlisted batches out, and never adds a row without a request", () => {
    const discarded = { ...b1, phase: "discarded" as const };
    const attention = [item("a1", { taskId: "tsk_1" })];
    expect(inboxRows(attention, [], tasks, [discarded], "open", NOW).ordered[0]!.kind).toBe("item");
    // Queued work with nothing waiting on you is not an inbox row.
    expect(inboxRows([], [], tasks, [b1, b2], "open", NOW)).toMatchObject({
      count: 0,
      ordered: [],
    });
    expect(inboxRows(attention, [], tasks, [], "open", NOW).ordered[0]!.kind).toBe("item");
  });

  it("groups only within the tab and leaves snoozed decisions loose", () => {
    const seen = "2026-12-15T09:00:00.000Z";
    const attention = [
      item("a1", { taskId: "tsk_1" }),
      item("a2", { taskId: "tsk_2", acknowledgedAt: seen }),
    ];
    const asleep = decision("dcn_1", { snoozedUntil: "2026-12-16T00:00:00.000Z" });
    const open = inboxRows(attention, [asleep], tasks, [b1], "open", NOW);
    expect(open.ordered.map((r) => r.key)).toEqual(["batch:wki_1"]);
    expect(open.ordered[0]).toMatchObject({ children: [{ key: "a1" }] });
    expect(open.loose.map((d) => d.id)).toEqual(["dcn_1"]);
    expect(open.count).toBe(1);
    const dismissed = inboxRows(attention, [asleep], tasks, [b1], "dismissed", NOW);
    expect(dismissed.ordered[0]).toMatchObject({ key: "batch:wki_1", children: [{ key: "a2" }] });
    expect(dismissed.loose).toEqual([]);
    expect(inboxRows(attention, [], tasks, [b1], "history", NOW).count).toBe(0);
  });

  it("only looks for batches when an open item belongs to an automation's task", () => {
    expect(linkedToAutomation([item("a", { taskId: "tsk_1" })], tasks)).toBe(true);
    expect(linkedToAutomation([item("a", { taskId: "tsk_free" }), item("b")], tasks)).toBe(false);
    expect(linkedToAutomation([], tasks)).toBe(false);
    // A decision an automation item asked for is enough; another requester's is not.
    const asked = [{ requester: { kind: "automation_item", id: "wki_1" } }] as never;
    expect(linkedToAutomation([], tasks, asked)).toBe(true);
    expect(linkedToAutomation([], tasks, [decision("d")])).toBe(false);
  });
});

describe("a batch workspace's selection", () => {
  const request = (key: string, taskId: string | null, sessionId: string | null) => ({
    kind: "item" as const,
    key,
    item: { taskId, sessionId } as never,
  });

  it("maps a request to its change by exact task, session or decision, and every one that shares it", () => {
    const group = batchGroup("wki_1", 101, {
      item: automationItem("wki_1", { taskId: "tsk_1", sessionId: "ses_1", decisionId: "dcn_1" }),
    });
    const decision = {
      kind: "decision" as const,
      key: "dcn_1",
      decision: { id: "dcn_1" } as never,
    };
    const requests = [
      request("a", "tsk_1", "ses_1"),
      request("b", null, "ses_1"),
      request("c", "tsk_2", "ses_1"),
      decision,
    ];
    // The task's, the session-only notice's and the decision: a task elsewhere is not its.
    expect(requestKeysFor(group, requests)).toEqual(["a", "b", "dcn_1"]);
    expect(requestKeysFor(batchGroup("wki_9", 9, { item: null }), requests)).toEqual([]);
  });

  it("files a queued revision under Waiting, and other queued work by whether it has a task", () => {
    const queued = automationItem("wki_1", { state: "queued" });
    expect(sectionOf(queued, false)).toBe("waiting");
    expect(
      sectionOf({ ...queued, taskId: "tsk_1", sessionId: "ses_1", revisionRequested: true }, false),
    ).toBe("waiting");
    expect(sectionOf({ ...queued, taskId: "tsk_1", sessionId: "ses_1" }, false)).toBe("working");
    // A plan that waits for evidence asks nothing of you.
    const evidence = automationItem("wki_2", {
      state: "prepared",
      assessmentDisposition: "verification",
      verification: "Run the migration on staging.",
    });
    expect(sectionOf(evidence, false)).toBe("waiting");
    expect(sectionOf(evidence, true)).toBe("needs");
    expect(sectionOf({ ...evidence, assessmentDisposition: undefined }, false)).toBe("needs");
    // A request of yours always means it needs you.
    expect(sectionOf({ ...queued, taskId: "tsk_1", revisionRequested: true }, true)).toBe("needs");
  });
});
