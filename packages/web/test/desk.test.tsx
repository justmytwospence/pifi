import type { Session, Task } from "@pifi/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncStore } from "../src/sync/store";
import { session, task } from "./fixtures";

const mock = vi.hoisted(() => ({ state: {} as SyncStore }));
vi.mock("../src/sync/store", async (importOriginal) => {
  const store = await importOriginal<typeof import("../src/sync/store")>();
  return {
    ...store,
    useSyncStore: Object.assign(
      (selector: (state: SyncStore) => unknown) => selector(mock.state),
      store.useSyncStore,
    ),
  };
});

const { EntityChip, entityOf } = await import("../src/features/desk/EntityChip");
const { inPlay } = await import("../src/features/desk");
const { createdByDesk, startedByDesk, startedBySession } = await import(
  "../src/features/desk/provenance"
);

beforeEach(() => {
  mock.state = {
    sessions: {
      s1: session("s1", { runtime: "failed" }),
      desk: session("desk", { role: "overseer" }),
    } as Record<string, Session>,
    tasks: { t1: task("t1", { state: "review" }) } as Record<string, Task>,
    attention: {},
    interactions: {},
  } as unknown as SyncStore;
});

const html = (node: React.ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

describe("live entity chips", () => {
  it("reads sessions and tasks from links", () => {
    expect(entityOf("/code/s1")).toEqual({ kind: "session", id: "s1" });
    expect(entityOf("/tasks/t1")).toEqual({ kind: "task", id: "t1" });
    expect(entityOf("/board")).toBeNull();
    expect(entityOf("/code/s1/extra")).toBeNull();
  });

  it("shows PiFi's state, not what the text says", () => {
    const chip = html(<EntityChip kind="session" id="s1" label="sync-retry (done!)" />);
    expect(chip).toContain("sync-retry (done!)");
    expect(chip).toContain("Failed");
    expect(html(<EntityChip kind="task" id="t1" label="Fix" />)).toContain("Review");
    expect(html(<EntityChip kind="session" id="gone" label="x" />)).toContain("not found");
  });

  it("collects what the Desk mentioned lately, newest first, once each", () => {
    const at = "2026-11-01T10:00:00.000Z";
    const items = [
      {
        id: "1",
        sessionId: "desk",
        order: 0,
        at,
        kind: "assistant",
        data: { text: "See [a](/code/s1)" },
      },
      {
        id: "2",
        sessionId: "desk",
        order: 1,
        at,
        kind: "assistant",
        data: { text: "[Fix](/tasks/t1) and [a again](/code/s1), not [board](/board)" },
      },
    ] as never;
    expect(inPlay(items)).toEqual([
      { kind: "task", id: "t1", label: "Fix" },
      { kind: "session", id: "s1", label: "a again" },
    ]);
  });
});

describe("provenance", () => {
  it("credits the Desk for what it started or created", () => {
    const sessions = mock.state.sessions;
    const t = task("t2", { agentOrigin: { sessionId: "desk", toolCallId: "c" } });
    expect(createdByDesk(t, sessions)).toBe("desk");
    expect(
      createdByDesk(task("t3", { agentOrigin: { sessionId: "s1", toolCallId: "c" } }), sessions),
    ).toBeNull();
    const started = session("s2", { startedBy: { kind: "overseer", sessionId: "desk" } });
    expect(startedByDesk(started, sessions, {})).toBe("desk");
    expect(startedByDesk(session("s3", { taskId: "t2" }), sessions, { t2: t })).toBe("desk");
  });

  it("names the session that started a session", () => {
    expect(
      startedBySession(session("s4", { startedBy: { kind: "session", sessionId: "s1" } })),
    ).toBe("s1");
    expect(
      startedBySession(session("s5", { startedBy: { kind: "overseer", sessionId: "desk" } })),
    ).toBeNull();
    expect(startedBySession(session("s6"))).toBeNull();
  });
});
