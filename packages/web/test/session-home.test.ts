import type { Session } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { activityCount } from "../src/features/attention/logic";
import { type NavInput, navOrderIds } from "../src/features/code/model";
import { buildHome, type HomeRow, homeHref } from "../src/features/code/sessionHome";
import { attention, interaction, session } from "./fixtures";

const at = (minute: number) => `2026-11-02T10:${String(minute).padStart(2, "0")}:00.000Z`;

function input(sessions: Session[], patch: Partial<NavInput> = {}): NavInput {
  return {
    projects: {},
    workspaces: {},
    hosts: {},
    attention: {},
    interactions: {},
    sessions: Object.fromEntries(sessions.map((s) => [s.id, s])),
    ...patch,
  };
}

const byId = <T extends { id: string }>(items: T[]) =>
  Object.fromEntries(items.map((i) => [i.id, i]));

const home = (
  i: NavInput,
  opts: Parameters<typeof buildHome>[1] = { filter: "active", query: "" },
) => buildHome(i, opts).sections.map((s) => [s.label, s.rows.map((r) => r.session.id)]);

const rowsOf = (i: NavInput) =>
  buildHome(i, { filter: "active", query: "" }).sections.flatMap((s) => s.rows) as HomeRow[];

describe("buildHome", () => {
  it("lists Needs you, Working and Recent, unread first, without empty sections", () => {
    const sessions = [
      session("old", { runtime: "stopped", lastActivityAt: at(1) }),
      session("unread", { runtime: "stopped", unreadSince: at(2), lastActivityAt: at(2) }),
      session("idle", { lastActivityAt: at(9) }),
      session("busy", { runtime: "running", lastActivityAt: at(3) }),
      session("gone", { archivedAt: at(1) }),
      session("desk", { role: "overseer" }),
    ];
    expect(home(input(sessions))).toEqual([
      ["Working", ["busy"]],
      ["Recent", ["unread", "idle", "old"]],
    ]);
    expect(home(input(sessions), { filter: "attention", query: "" })).toEqual([]);
    expect(
      buildHome(input(sessions), { filter: "archived", query: "" }).rows.map((r) => r.session.id),
    ).toEqual(["gone"]);
  });

  it("orders questions, then failures, then reviews: awaited first, then oldest", () => {
    const sessions = ["late", "early", "awaited", "failed", "review"].map((id) =>
      session(id, { runtime: "running" }),
    );
    const i = input(sessions, {
      interactions: byId([
        interaction("i1", { sessionId: "late", createdAt: at(5), title: "Late?" }),
        interaction("i2", { sessionId: "early", createdAt: at(1) }),
        interaction("i3", { sessionId: "awaited", createdAt: at(9) }),
      ]),
      attention: byId([
        attention("a1", { sessionId: "failed", reason: "failed" }),
        attention("a2", { sessionId: "review", reason: "ready_for_review" }),
      ]),
    });
    const list = buildHome(i, { filter: "active", query: "", awaited: new Set(["awaited"]) });
    expect(navOrderIds(list)).toEqual(["awaited", "early", "late", "failed", "review"]);
    const late = list.sections[0]!.rows[2] as HomeRow;
    expect(late.wait?.question).toBe("Late?");
    expect(homeHref(late)).toBe("/code/late?interaction=i1");
  });

  it("forgets dismissed failures but keeps a dismissed question", () => {
    const i = input([session("a"), session("b")], {
      attention: byId([
        attention("1", { sessionId: "a", reason: "failed", acknowledgedAt: at(1) }),
        attention("2", { sessionId: "b", reason: "needs_input", acknowledgedAt: at(1) }),
      ]),
    });
    expect(home(i)).toEqual([
      ["Needs you", ["b"]],
      ["Recent", ["a"]],
    ]);
  });

  it("promotes a writable child and gives a read-only subagent's wait to its owner", () => {
    const sessions = [
      session("parent", { runtime: "running" }),
      session("child", { startedBy: { kind: "session", sessionId: "parent" } }),
      session("owner"),
      session("sub", { provenance: "subagent", parentSessionId: "owner", readOnly: true }),
    ];
    const i = input(sessions, {
      interactions: byId([
        interaction("c", { sessionId: "child", createdAt: at(1) }),
        interaction("s", { sessionId: "sub", createdAt: at(2), title: "Sub asks" }),
      ]),
    });
    expect(home(i)).toEqual([
      ["Needs you", ["child", "owner"]],
      ["Working", ["parent"]],
    ]);
    const owner = rowsOf(i).find((r) => r.session.id === "owner")!;
    expect(owner.wait?.question).toBe("Sub asks");
    // The child's request is not the owner's: no link to a request the owner does not have.
    expect(homeHref(owner)).toBe("/code/owner");
  });

  it("nests quiet children under their owner, one row each", () => {
    const i = input([
      session("parent", { runtime: "running" }),
      session("child", { startedBy: { kind: "session", sessionId: "parent" } }),
    ]);
    expect(home(i)).toEqual([["Working", ["parent", "child"]]]);
    expect(rowsOf(i)[1]!.startedDepth).toBe(1);
  });

  it("says why only the local Pi can answer", () => {
    const i = input([
      session("a", {
        terminalWait: { kind: "permission" as never, message: "Trust this folder?" },
      }),
    ]);
    const [row] = rowsOf(i);
    expect(row!.wait).toMatchObject({ kind: "input", local: "Trust this folder?" });
  });
});

describe("activityCount", () => {
  it("counts only what no listed session stands for", () => {
    const sessions = byId([session("a"), session("old", { archivedAt: at(1) })]);
    const items = [
      attention("1", { sessionId: "a" }),
      attention("2", { sessionId: "old" }),
      attention("3", { sessionId: null }),
    ];
    expect(activityCount(items, [], sessions)).toBe(2);
  });
});
