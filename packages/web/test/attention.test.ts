import type { AttentionItem } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  type AssessmentKind,
  assessmentKind,
  attentionMeta,
  batchOf,
  DISPLAY_GROUPS,
  displayAttention,
  groupAttention,
  normalizeShow,
  reviewTargetOf,
  visibleAttention,
} from "../src/features/attention/logic";
import { automationItem, task } from "./fixtures";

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
