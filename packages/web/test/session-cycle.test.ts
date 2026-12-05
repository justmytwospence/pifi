import type { AttentionItem, Interaction, Session } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { queueOrder } from "../src/features/code/model";
import { attentionCycle, nextInList } from "../src/features/keymap/sessionOrder";

const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m)).toISOString();
const session = (id: string, over: Partial<Session> = {}) =>
  ({
    id,
    lastActivityAt: at(0),
    archivedAt: null,
    unreadSince: null,
    parentSessionId: null,
    ...over,
  }) as Session;
const input = (over: Partial<Parameters<typeof attentionCycle>[0]> = {}) => ({
  order: [] as string[],
  sessions: {} as Record<string, Session>,
  attention: {} as Record<string, AttentionItem>,
  interactions: {} as Record<string, Interaction>,
  visits: {} as Record<string, number>,
  current: null as string | null,
  ...over,
});
const question = (id: string, sessionId: string, createdAt: string) =>
  ({ id, sessionId, state: "pending", createdAt }) as Interaction;

describe("attentionCycle", () => {
  it("orders unseen needs-input, unread, seen needs-input, then least recently visited", () => {
    const sessions = Object.fromEntries(
      [
        session("idle-old"),
        session("idle-new"),
        session("unread", { unreadSince: at(5) }),
        session("asks"),
        session("asked-seen"),
      ].map((s) => [s.id, s]),
    );
    const out = attentionCycle(
      input({
        order: ["idle-new", "asks", "unread", "asked-seen", "idle-old"],
        sessions,
        interactions: {
          a: question("a", "asks", at(10)),
          b: question("b", "asked-seen", at(8)),
        },
        visits: {
          "asked-seen": Date.parse(at(9)),
          "idle-new": Date.parse(at(20)),
          "idle-old": Date.parse(at(1)),
        },
      }),
    );
    expect(out).toEqual(["asks", "unread", "asked-seen", "idle-old", "idle-new"]);
  });

  it("returns to needs-input once it asks again after a visit", () => {
    const out = attentionCycle(
      input({
        order: ["a"],
        sessions: { a: session("a") },
        interactions: { q: question("q", "a", at(30)) },
        visits: { a: Date.parse(at(20)) },
      }),
    );
    expect(out[0]).toBe("a");
    const seen = attentionCycle(
      input({
        order: ["a", "b"],
        sessions: { a: session("a"), b: session("b") },
        interactions: { q: question("q", "a", at(10)) },
        visits: { a: Date.parse(at(20)), b: Date.parse(at(1)) },
      }),
    );
    expect(seen).toEqual(["a", "b"]);
  });

  it("leaves out archived sessions, subagents and the current session", () => {
    const out = attentionCycle(
      input({
        order: ["a", "b", "c", "d"],
        sessions: {
          a: session("a"),
          b: session("b", { archivedAt: at(1) }),
          c: session("c", { parentSessionId: "a" }),
          d: session("d"),
        },
        current: "a",
      }),
    );
    expect(out).toEqual(["d"]);
  });

  it("falls back to sidebar order among sessions never visited", () => {
    const out = attentionCycle(
      input({
        order: ["x", "y", "z"],
        sessions: { x: session("x"), y: session("y"), z: session("z") },
      }),
    );
    expect(out).toEqual(["x", "y", "z"]);
  });
});

describe("only the shown sessions", () => {
  it("never cycles to a session the sidebar filters out, even one that needs input", () => {
    const out = attentionCycle(
      input({
        order: ["a", "b"],
        sessions: {
          a: session("a"),
          b: session("b"),
          hidden: session("hidden", { unreadSince: at(1) }),
        },
        interactions: { q: question("q", "hidden", at(2)) },
      }),
    );
    expect(out).toEqual(["a", "b"]);
  });
});

describe("queueOrder", () => {
  it("keeps the open session on top", () => {
    const sessions = { a: session("a"), b: session("b", { unreadSince: at(3) }), c: session("c") };
    expect(
      queueOrder(["a", "b", "c"], { sessions, attention: {}, interactions: {} }, {}, "c"),
    ).toEqual(["c", "b", "a"]);
  });
});

describe("nextInList", () => {
  it("wraps in both directions", () => {
    expect(nextInList(["a", "b", "c"], "c", 1)).toBe("a");
    expect(nextInList(["a", "b", "c"], "a", -1)).toBe("c");
    expect(nextInList(["a", "b", "c"], "a", 1)).toBe("b");
  });
  it("starts from an end when the current session is not listed", () => {
    expect(nextInList(["a", "b"], "zzz", 1)).toBe("a");
    expect(nextInList(["a", "b"], null, -1)).toBe("b");
  });
  it("has nowhere to go with nothing or only the current session", () => {
    expect(nextInList([], "a", 1)).toBeNull();
    expect(nextInList(["a"], "a", 1)).toBeNull();
  });
});
