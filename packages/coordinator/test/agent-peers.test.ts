import type { Session } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { peersFor } from "../src/agents/peers.js";
import { migrate, openDb } from "../src/db/index.js";
import { EventHub } from "../src/event-hub.js";
import { Store } from "../src/store.js";

const NOW = Date.parse("2026-01-10T00:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const DAY = 86_400_000;

function setup() {
  const db = openDb(":memory:");
  migrate(db);
  const store = new Store(db, new EventHub(), () => new Date(NOW));
  const session = (id: string, over: Partial<Session> = {}): Session => {
    const s = {
      id,
      title: id,
      subtitle: null,
      hostId: "host",
      workspaceId: null,
      projectId: "project",
      cwd: "/repo",
      nativeHandle: null,
      profileSnapshot: {
        id: "p",
        name: "Default",
        provider: null,
        model: null,
        thinking: null,
        projectTrust: "ask",
        extraArgs: [],
      },
      runtime: "idle",
      runtimeDetail: null,
      connectivity: "connected",
      runId: null,
      taskId: null,
      provenance: "created",
      readOnly: false,
      lastActivityAt: ago(60_000),
      archivedAt: null,
      queue: { steering: [], followUp: [] },
      stats: null,
      lastAssistantText: null,
      createdAt: ago(DAY * 30),
      ...over,
    } as Session;
    store.putSession(s);
    return s;
  };
  return { store, session, caller: session("caller") };
}

describe("peersFor", () => {
  it("hides old sessions and counts them, unless asked for all", () => {
    const h = setup();
    h.session("old", { runtime: "stopped", lastActivityAt: ago(2 * DAY) });
    h.session("recent", { runtime: "stopped", lastActivityAt: ago(DAY / 2) });
    h.session("working", { runtime: "running", lastActivityAt: ago(5 * DAY) });
    const some = peersFor(h.store, h.caller);
    expect(some.peers.map((p) => p.sessionId).sort()).toEqual(["recent", "working"]);
    expect(some.hidden).toBe(1);
    const all = peersFor(h.store, h.caller, { all: true });
    expect(all.peers).toHaveLength(3);
    expect(all.hidden).toBe(0);
  });

  it("keeps the session it started, however old", () => {
    const h = setup();
    h.session("child", {
      runtime: "stopped",
      lastActivityAt: ago(9 * DAY),
      startedBy: { kind: "session", sessionId: "caller" },
    });
    const { peers } = peersFor(h.store, h.caller);
    expect(peers).toMatchObject([{ sessionId: "child", relation: "child" }]);
  });

  it("shows at most 20 and counts the rest", () => {
    const h = setup();
    for (let i = 0; i < 25; i++) h.session(`s${i}`, { lastActivityAt: ago(i * 1000) });
    const { peers, hidden } = peersFor(h.store, h.caller);
    expect(peers).toHaveLength(20);
    expect(hidden).toBe(5);
    expect(peers[0]?.sessionId).toBe("s0");
  });

  it("always lists its starter and the sessions it started, even past the cap", () => {
    const h = setup();
    for (let i = 0; i < 25; i++) h.session(`s${i}`, { lastActivityAt: ago(i * 1000) });
    h.session("kid", {
      lastActivityAt: ago(DAY / 2),
      startedBy: { kind: "session", sessionId: "caller" },
    });
    const { peers, hidden } = peersFor(h.store, h.caller);
    expect(peers).toHaveLength(20);
    expect(peers.map((p) => p.sessionId)).toContain("kid");
    expect(hidden).toBe(6);
  });
});
