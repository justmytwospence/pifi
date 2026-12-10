import type { SessionFamilies, SessionOutcomeSnapshot } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  childrenByStarter,
  familyOf,
  NO_FAMILIES,
  returnedReplyId,
  starterOf,
  waitingCounts,
} from "../src/features/families/model";
import { session } from "./fixtures";

const startedBy = (sessionId: string) => ({ startedBy: { kind: "session" as const, sessionId } });

function snapshot(sessionId: string, lastReply: string): SessionOutcomeSnapshot {
  return {
    version: 1,
    outcomeId: `out_${sessionId}`,
    subscriptionId: `sub_${sessionId}`,
    sessionId,
    projectId: "prj_1",
    title: sessionId,
    trigger: "launch",
    messageId: null,
    outcome: "replied",
    detail: null,
    occurredAt: "2026-11-01T10:05:00.000Z",
    lastReply,
    lastReplyTruncated: false,
    evidence: {
      branch: "feat/x",
      dirty: false,
      changedFiles: 0,
      unmerged: true,
      ahead: 0,
      behind: 0,
      pullRequest: null,
      needsInput: false,
      openPermissionRequestIds: [],
      checks: null,
      gateRounds: 0,
    },
  };
}

describe("session families", () => {
  const sessions = {
    p: session("p"),
    a: session("a", { ...startedBy("p"), createdAt: "2026-11-01T10:02:00.000Z" }),
    b: session("b", { ...startedBy("p"), createdAt: "2026-11-01T10:01:00.000Z" }),
    gone: session("gone", { ...startedBy("p"), archivedAt: "2026-11-01T11:00:00.000Z" }),
    desk: session("desk", { startedBy: { kind: "overseer", sessionId: "o" } }),
  };
  const families: SessionFamilies = {
    waits: [
      {
        id: "sub_1",
        sessionId: "a",
        subscriberSessionId: "p",
        trigger: "message",
        messageId: "msg_1",
        gate: "none",
        gateRounds: 0,
        createdAt: "2026-11-01T10:03:00.000Z",
      },
    ],
    outcomes: [
      { subscriberSessionId: "p", snapshot: snapshot("b", "Newest from b") },
      { subscriberSessionId: "p", snapshot: snapshot("b", "Older from b") },
      { subscriberSessionId: "someone-else", snapshot: snapshot("a", "Not for p") },
    ],
  };

  it("finds who started a session, and only for sessions started by a session", () => {
    expect(starterOf(sessions.a)).toBe("p");
    expect(starterOf(sessions.desk)).toBeNull();
    expect(starterOf(sessions.p)).toBeNull();
  });

  it("lists a starter's live children oldest first", () => {
    expect(
      childrenByStarter(sessions)
        .get("p")!
        .map((s) => s.id),
    ).toEqual(["b", "a"]);
  });

  it("builds a family: the starter, each child's open wait and newest reply, and what it waits on", () => {
    const parent = familyOf(sessions.p, sessions, families);
    expect(parent.starter).toBeNull();
    expect(
      parent.children.map((c) => [c.session.id, c.awaited.length, c.lastReply?.lastReply]),
    ).toEqual([
      ["b", 0, "Newest from b"],
      ["a", 1, undefined],
    ]);
    expect(parent.waitingOn.map((w) => w.sessionId)).toEqual(["a"]);
    const child = familyOf(sessions.a, sessions, families);
    expect(child.starter?.id).toBe("p");
    expect(child.children).toEqual([]);
    expect(familyOf(sessions.a, sessions, NO_FAMILIES).waitingOn).toEqual([]);
  });

  it("counts open waits per waiting session", () => {
    expect([...waitingCounts(families)]).toEqual([["p", 1]]);
  });

  it("recognizes a returned-reply notice by its id", () => {
    expect(returnedReplyId("[PiFi session reply out_1a2b-3c]\nSession: x")).toBe("out_1a2b-3c");
    expect(returnedReplyId("[PiFi task completion completion_1]")).toBeNull();
    expect(returnedReplyId("some [PiFi session reply out_1] later")).toBeNull();
  });
});
