import type { Host, Project, Session } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  buildSessionList,
  type NavInput,
  type NavRow,
  nestStarted,
} from "../src/features/code/model";
import { waitingOf } from "../src/features/families/familyWaiting";
import { NO_FAMILIES, waitingCounts } from "../src/features/families/model";
import { session } from "./fixtures";

const startedBy = (sessionId: string) => ({ kind: "session" as const, sessionId });

function input(sessions: Session[]): NavInput {
  return {
    projects: {
      prj_1: { id: "prj_1", name: "One" } as Project,
      prj_2: { id: "prj_2", name: "Two" } as Project,
    },
    workspaces: {},
    sessions: Object.fromEntries(sessions.map((s) => [s.id, s])),
    hosts: { hst_1: { id: "hst_1", name: "Host", connectivity: "connected" } as Host },
    attention: {},
    interactions: {},
  };
}

const flat = (data: NavInput) =>
  buildSessionList(data, { filter: "current", query: "", groupBy: "none", sort: "created" });
const rows = (list: ReturnType<typeof buildSessionList>): NavRow[] => [
  ...list.rows,
  ...list.sections.flatMap((s) => s.rows),
];
const shape = (r: NavRow[]) => r.map((x) => `${"  ".repeat(x.startedDepth)}${x.session.id}`);

// Newest first under the "created" sort, so the starter and its children are far apart.
const T = (n: number) => `2026-11-01T10:0${n}:00.000Z`;

describe("session list: started sessions", () => {
  it("lists started sessions under their starter, oldest first, one level in", () => {
    const list = flat(
      input([
        session("c2", { startedBy: startedBy("a"), createdAt: T(5) }),
        session("other", { createdAt: T(4) }),
        session("c1", { startedBy: startedBy("a"), createdAt: T(3) }),
        session("a", { createdAt: T(1) }),
      ]),
    );
    expect(shape(rows(list))).toEqual(["other", "a", "  c1", "  c2"]);
    expect(rows(list).map((r) => r.startedBy)).toEqual([null, null, "a", "a"]);
  });

  it("keeps a started session whose starter is in another section where it was, not indented", () => {
    const data = input([
      session("a", { projectId: "prj_1", createdAt: T(1) }),
      session("c", { projectId: "prj_2", startedBy: startedBy("a"), createdAt: T(2) }),
      session("d", { projectId: "prj_2", createdAt: T(3) }),
    ]);
    const list = buildSessionList(data, {
      filter: "current",
      query: "",
      groupBy: "project",
      sort: "created",
    });
    expect(list.sections.map((s) => [s.label, shape(s.rows)])).toEqual([
      ["One", ["a"]],
      ["Two", ["d", "c"]],
    ]);
    // Not nested: the row keeps who started it, but the list draws no arrow (startedDepth 0).
    expect(list.sections[1]!.rows[1]).toMatchObject({ startedBy: "a", startedDepth: 0 });
  });

  it("nests within each section when starter and child share one", () => {
    const list = buildSessionList(
      input([
        session("c", { startedBy: startedBy("a"), createdAt: T(3) }),
        session("z", { createdAt: T(2) }),
        session("a", { createdAt: T(1) }),
      ]),
      { filter: "current", query: "", groupBy: "host", sort: "created" },
    );
    expect(shape(list.sections[0]!.rows)).toEqual(["z", "a", "  c"]);
  });

  it("keeps grandchildren one level in and survives a starting loop", () => {
    const chain = flat(
      input([
        session("g", { startedBy: startedBy("c"), createdAt: T(3) }),
        session("c", { startedBy: startedBy("a"), createdAt: T(2) }),
        session("a", { createdAt: T(1) }),
      ]),
    );
    expect(shape(rows(chain))).toEqual(["a", "  c", "  g"]);
    const loop = flat(
      input([
        session("x", { startedBy: startedBy("y"), createdAt: T(2) }),
        session("y", { startedBy: startedBy("x"), createdAt: T(1) }),
      ]),
    );
    expect(rows(loop)).toHaveLength(2);
  });

  it("leaves the queue's order alone but still marks started sessions", () => {
    const data = input([
      session("c", { startedBy: startedBy("a"), createdAt: T(3) }),
      session("z", { createdAt: T(2) }),
      session("a", { createdAt: T(1) }),
    ]);
    const queue = buildSessionList(data, { filter: "current", query: "", sort: "queue" });
    expect(queue.rows.every((r) => r.startedDepth === 0)).toBe(true);
    expect(queue.rows.find((r) => r.session.id === "c")?.startedBy).toBe("a");
  });

  it("returns the same rows when nothing was started", () => {
    const only = flat(
      input([session("a", { createdAt: T(1) }), session("b", { createdAt: T(2) })]),
    );
    const again = nestStarted(only.rows);
    expect(again).toBe(only.rows);
  });
});

describe("session list: waiting", () => {
  const wait = (id: string, sessionId: string, subscriberSessionId: string) => ({
    id,
    sessionId,
    subscriberSessionId,
    trigger: "launch" as const,
    messageId: null,
    gate: "none" as const,
    gateRounds: 0,
    createdAt: T(1),
  });

  it("counts the replies each session waits on", () => {
    const counts = waitingCounts({
      waits: [wait("w1", "c1", "a"), wait("w2", "c2", "a"), wait("w3", "c3", "b")],
      outcomes: [],
    });
    expect(counts.get("a")).toBe(2);
    expect(counts.get("b")).toBe(1);
    expect(counts.get("c1")).toBeUndefined();
    expect(waitingCounts(NO_FAMILIES).size).toBe(0);
  });

  it("counts and names the sessions that owe replies, once each", () => {
    const sessions = {
      c1: session("c1", { title: "Fix login" }),
      c2: session("c2", { title: "Docs" }),
    };
    const waiting = waitingOf(
      {
        waits: [
          wait("w1", "c1", "a"),
          wait("w2", "c1", "a"),
          wait("w3", "c2", "a"),
          wait("w4", "gone", "a"),
        ],
        outcomes: [],
      },
      sessions,
    );
    // Two replies owed by Fix login count once: a waits on three sessions.
    expect(waiting.get("a")).toEqual({ count: 3, on: "Fix login, Docs, another session" });
    expect(waitingOf(NO_FAMILIES, sessions).size).toBe(0);
  });
});
