import { describe, expect, it } from "vitest";
import type { AttentionItem, Project, Session } from "../src/index.js";
import {
  iconBadgeCount,
  noticeCounts,
  noticeSummary,
  plainLine,
  waitingNotices,
} from "../src/notifications.js";

const att = (over: Partial<AttentionItem> = {}): AttentionItem => ({
  id: "att_1",
  sessionId: "ses_1",
  taskId: null,
  projectId: "prj_1",
  reason: "needs_input",
  severity: "warning",
  summary: "Pick a database",
  interactionId: "int_1",
  deepLink: "/code/ses_1?interaction=int_1",
  acknowledgedAt: null,
  resolvedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});
const ses = (over: Record<string, unknown> = {}) =>
  ({
    id: "ses_1",
    title: "Refactor",
    projectId: "prj_1",
    taskId: null,
    runtime: "idle",
    runtimeDetail: null,
    lastAssistantText: null,
    unreadSince: null,
    archivedAt: null,
    ...over,
  }) as unknown as Session;
const proj = { id: "prj_1", name: "Shop" } as unknown as Project;

function run(attention: AttentionItem[], sessions: Session[]) {
  const by = new Map(sessions.map((s) => [s.id, s]));
  return waitingNotices({
    attention,
    sessions,
    session: (id) => by.get(id),
    task: () => undefined,
    project: (id) => (id === "prj_1" ? proj : undefined),
  });
}

describe("plainLine", () => {
  it("strips markers, skips rules and clips", () => {
    expect(plainLine("## **Done** `x`\nmore")).toBe("Done x");
    expect(plainLine("---\n- item")).toBe("item");
    expect(plainLine("")).toBeNull();
    expect(plainLine("abcdef", 4)).toBe("abc…");
  });
});

describe("waitingNotices", () => {
  it("keeps one notice per session, the most urgent", () => {
    const n = run(
      [
        att({ id: "a1", reason: "cache_expiring", summary: "Cache expires in 2 min" }),
        att({ id: "a2", reason: "failed", summary: "boom", createdAt: "2026-01-01T00:01:00.000Z" }),
        att({ id: "a3" }),
      ],
      [ses({ unreadSince: "2026-01-01T00:02:00.000Z", lastAssistantText: "hi" })],
    );
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({
      kind: "needs_input",
      id: "a3",
      tag: "session-ses_1",
      title: "Shop · Refactor",
      body: "Needs input: Pick a database",
      url: "/code/ses_1?interaction=int_1",
    });
  });

  it("names the starter in the body of a started session's notice, with the session's own tag", () => {
    const started = ses({ startedBy: { kind: "session", sessionId: "ses_0" } });
    const [n] = run([att()], [started, ses({ id: "ses_0", title: "Planner" })]);
    expect(n).toMatchObject({
      tag: "session-ses_1",
      body: "Needs input: Pick a database · Started by Planner",
    });
    // A starter that is not synced, a long title, and a session nobody started.
    expect(run([att()], [started])[0]!.body).toBe(
      "Needs input: Pick a database · Started by another session",
    );
    const long = "x".repeat(60);
    expect(run([att()], [started, ses({ id: "ses_0", title: long })])[0]!.body).toBe(
      `Needs input: Pick a database · Started by ${"x".repeat(39)}…`,
    );
    expect(run([att()], [ses()])[0]!.body).toBe("Needs input: Pick a database");
  });

  it("orders by rank and excludes resolved, acknowledged, archived and running", () => {
    const n = run(
      [
        att({ id: "r", resolvedAt: "x" }),
        att({ id: "k", sessionId: "ses_2", acknowledgedAt: "x" }),
        att({ id: "ar", sessionId: "ses_3" }),
        att({ id: "rv", sessionId: "ses_4", reason: "ready_for_review", summary: "Task" }),
      ],
      [
        ses({ id: "ses_3", archivedAt: "x" }),
        ses({ id: "ses_4", lastAssistantText: "# Looks good\nmore" }),
        ses({
          id: "ses_5",
          unreadSince: "2026-01-02T00:00:00.000Z",
          lastAssistantText: "All good",
        }),
        ses({ id: "ses_6", unreadSince: "2026-01-02T00:00:00.000Z", runtime: "running" }),
      ],
    );
    expect(n.map((x) => [x.kind, x.body])).toEqual([
      ["ready_for_review", "Ready for review: Looks good"],
      ["finished", "Finished: All good"],
    ]);
  });

  it("keeps Ask PiFi's finished replies out of notifications", () => {
    const unread = { unreadSince: "2026-01-02T00:00:00.000Z", lastAssistantText: "Done" };
    expect(run([], [ses({ id: "ask", role: "overseer", ...unread })])).toEqual([]);
    expect(run([], [ses({ id: "plain", ...unread })])).toHaveLength(1);
    // Its approvals are attention, and still notify.
    expect(
      run([att({ sessionId: "ask" })], [ses({ id: "ask", role: "overseer", ...unread })]),
    ).toHaveLength(1);
  });

  it("notifies finished only for sessions without a task, and failed unread by detail", () => {
    const n = run(
      [],
      [
        ses({ id: "t", taskId: "tsk_1", unreadSince: "2026-01-02T00:00:00.000Z" }),
        ses({
          id: "f",
          runtime: "failed",
          runtimeDetail: "Exit 1\nmore",
          unreadSince: "2026-01-02T00:00:00.000Z",
        }),
      ],
    );
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({
      kind: "failed",
      body: "Failed: Exit 1",
      id: "unread:f:2026-01-02T00:00:00.000Z",
    });
  });

  it("notifies a run that ended with an error as failed", () => {
    const n = run(
      [],
      [ses({ id: "e", runError: "boom", unreadSince: "2026-01-02T00:00:00.000Z" })],
    );
    expect(n[0]).toMatchObject({ kind: "failed", body: "Failed: boom" });
  });

  it("labels cache notices bare and falls back to the bare name without a project", () => {
    const n = waitingNotices({
      attention: [
        att({ reason: "cache_expiring", summary: "Cache expires in 2 min", projectId: null }),
      ],
      sessions: [],
      session: () => undefined,
      task: () => undefined,
      project: () => undefined,
    });
    expect(n[0]).toMatchObject({ body: "Cache expires in 2 min", title: "PiFi" });
  });
});

describe("noticeCounts", () => {
  const unread = { unreadSince: "2026-01-02T00:00:00.000Z", lastAssistantText: "Done" };

  it("counts needs input and failed as waiting, review and finished as done", () => {
    const n = run(
      [
        att({ id: "a1", sessionId: "s1" }),
        att({ id: "a2", sessionId: "s2", reason: "failed" }),
        att({ id: "a3", sessionId: "s3", reason: "ready_for_review" }),
        att({ id: "a4", sessionId: "s4", reason: "cache_expiring" }),
      ],
      [
        ses({ id: "s1" }),
        ses({ id: "s2" }),
        ses({ id: "s3" }),
        ses({ id: "s4" }),
        ses({ id: "u", ...unread }),
      ],
    );
    expect(noticeCounts(n)).toEqual({ waiting: 2, done: 2 });
  });

  it("counts a session once, as waiting", () => {
    const n = run([att()], [ses({ ...unread })]);
    expect(noticeCounts(n)).toEqual({ waiting: 1, done: 0 });
  });

  it("puts every session that needs a look on the app icon: waiting and finished", () => {
    expect(iconBadgeCount({ waiting: 2, done: 3 })).toBe(5);
    expect(iconBadgeCount({ waiting: 0, done: 2 })).toBe(2);
    expect(iconBadgeCount({ waiting: 0, done: 0 })).toBe(0);
  });

  it("summarises", () => {
    expect(noticeSummary({ waiting: 2, done: 3 })).toBe("2 waiting on you · 3 finished");
    expect(noticeSummary({ waiting: 2, done: 0 })).toBe("2 waiting on you");
    expect(noticeSummary({ waiting: 0, done: 3 })).toBe("Nothing waiting on you · 3 finished");
    expect(noticeSummary({ waiting: 0, done: 0 })).toBe("Nothing waiting on you");
  });
});
