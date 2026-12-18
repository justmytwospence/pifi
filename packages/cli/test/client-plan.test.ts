import type { Session } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { type PlanInput, planViews, readDismissal, viewTitle } from "../src/clients/plan.js";
import type { View } from "../src/clients/views.js";
import { session } from "./herdr-fixtures.js";

const NOW = Date.parse("2026-11-03T00:00:00Z");

function view(pid: number, sessionId: string, over: Partial<View> = {}): View {
  return {
    pid,
    sessionId,
    clientId: "herdr:default@mac",
    paneId: `p${pid}`,
    auto: true,
    startedAt: Date.parse("2026-11-02T00:00:00Z"),
    args: null,
    ...over,
  };
}

function input(sessions: Session[], over: Partial<PlanInput> = {}): PlanInput {
  return {
    now: NOW,
    wanted: sessions,
    sessions: new Map(sessions.map((s) => [s.id, s])),
    here: [],
    focusedPaneIds: [],
    dismissed: new Map(),
    pending: new Map(),
    closing: new Set(),
    lastSeen: new Map(),
    reachable: true,
    ...over,
  };
}

describe("planViews", () => {
  it("opens a wanted session with no view", () => {
    const a = session("ses_1");
    const b = session("ses_2");
    const plan = planViews(input([a, b], { here: [view(10, "ses_1")] }));
    expect(plan.open.map((s) => s.id)).toEqual(["ses_2"]);
    expect(plan.shows).toEqual(["ses_1"]);
    expect(plan.rename).toEqual([{ paneId: "p10", title: "Title ses_1" }]);
  });

  it("a dismissed running session stays closed until it is unread", () => {
    const s = session("ses_1", { runtime: "running" });
    const closed = planViews(input([s], { lastSeen: new Map([[10, "ses_1"]]) }));
    expect(closed.dismiss).toEqual(["ses_1"]);
    expect(closed.open).toEqual([]);

    const dismissed = new Map([["ses_1", { at: s.lastActivityAt }]]);
    const later = planViews(input([s], { dismissed }));
    expect(later.open).toEqual([]);
    expect(later.undismiss).toEqual([]);

    // It keeps working: activity alone does not bring it back.
    const working = { ...s, lastActivityAt: "2026-11-02T00:05:00Z" };
    expect(planViews(input([working], { dismissed })).open).toEqual([]);
    // Unread from before you closed it: still closed.
    const unreadBefore = { ...working, unreadSince: "2026-11-01T23:00:00Z" };
    expect(planViews(input([unreadBefore], { dismissed })).undismiss).toEqual([]);

    // It finished and is unread: back.
    const finished = {
      ...s,
      runtime: "idle" as const,
      lastActivityAt: "2026-11-02T00:10:00Z",
      unreadSince: "2026-11-02T00:10:00Z",
    };
    const again = planViews(input([finished], { dismissed }));
    expect(again.undismiss).toEqual(["ses_1"]);
    expect(again.open.map((x) => x.id)).toEqual(["ses_1"]);

    // An archived session is forgotten.
    const gone = planViews(input([], { sessions: new Map(), dismissed }));
    expect(gone.undismiss).toEqual(["ses_1"]);
  });

  it("reads dismissals older daemons saved as a timestamp", () => {
    expect(readDismissal("2026-11-02T00:00:00Z")).toEqual({ at: "2026-11-02T00:00:00Z" });
    expect(readDismissal({ at: "2026-11-02T00:00:00Z" })).toEqual({ at: "2026-11-02T00:00:00Z" });
    expect(readDismissal(3)).toBeNull();
  });

  it("views gone while unreachable dismiss nothing", () => {
    const s = session("ses_1");
    const plan = planViews(input([s], { lastSeen: new Map([[10, "ses_1"]]), reachable: false }));
    expect(plan.dismiss).toEqual([]);
    expect(plan.open.map((x) => x.id)).toEqual(["ses_1"]);
  });

  it("all views closed by the user are dismissed", () => {
    const a = session("ses_1");
    const b = session("ses_2");
    const lastSeen = new Map([
      [10, "ses_1"],
      [11, "ses_2"],
    ]);
    // The multiplexer answers: you closed both.
    const closed = planViews(input([a, b], { lastSeen }));
    expect(closed.dismiss).toEqual(["ses_1", "ses_2"]);
    expect(closed.open).toEqual([]);
    // One of two closed is yours too.
    const one = planViews(input([a, b], { lastSeen, here: [view(11, "ses_2")] }));
    expect(one.dismiss).toEqual(["ses_1"]);
  });

  it("never closes an automatic view of an active session another session started", () => {
    const kid = session("ses_2", {
      runtime: "stopped",
      lastActivityAt: new Date(NOW - 60_000).toISOString(),
      startedBy: { kind: "session", sessionId: "ses_1" },
    });
    const here = [view(10, "ses_2")];
    const plan = planViews(input([], { sessions: new Map([[kid.id, kid]]), here }));
    expect(plan.close).toEqual([]);
    // Once it is no longer active, it goes.
    const old = { ...kid, lastActivityAt: "2026-10-01T00:00:00Z" };
    const later = planViews(input([], { sessions: new Map([[old.id, old]]), here }));
    expect(later.close.map((v) => v.pid)).toEqual([10]);
  });

  it("a view the daemon closed does not", () => {
    const s = session("ses_1");
    const plan = planViews(
      input([s], { lastSeen: new Map([[10, "ses_1"]]), closing: new Set([10]) }),
    );
    expect(plan.dismiss).toEqual([]);
    expect(plan.open.map((x) => x.id)).toEqual(["ses_1"]);
  });

  it("closes an automatic view whose branch went inactive, unless focused", () => {
    const s = session("ses_1");
    const here = [view(10, "ses_1"), view(11, "ses_1", { paneId: "p11" })];
    const plan = planViews(
      input([], { sessions: new Map([[s.id, s]]), here, focusedPaneIds: ["p11"] }),
    );
    expect(plan.close.map((v) => v.pid)).toEqual([10]);
    // Every attached client's focused pane is kept.
    const both = planViews(
      input([], { sessions: new Map([[s.id, s]]), here, focusedPaneIds: ["p10", "p11"] }),
    );
    expect(both.close).toEqual([]);
    // One the daemon is already closing is not closed twice.
    const again = planViews(
      input([], { sessions: new Map([[s.id, s]]), here, closing: new Set([10, 11]) }),
    );
    expect(again.close).toEqual([]);
  });

  it("never closes a view the user opened", () => {
    const s = session("ses_1");
    const plan = planViews(
      input([], { sessions: new Map([[s.id, s]]), here: [view(10, "ses_1", { auto: false })] }),
    );
    expect(plan.close).toEqual([]);
    expect(plan.shows).toEqual(["ses_1"]);
  });

  it("does not reopen while pending", () => {
    const s = session("ses_1");
    expect(planViews(input([s], { pending: new Map([["ses_1", NOW - 1000]]) })).open).toEqual([]);
    expect(
      planViews(input([s], { pending: new Map([["ses_1", NOW - 60_000]]) })).open.map((x) => x.id),
    ).toEqual(["ses_1"]);
    // Nor a session started a moment ago: the picker that started it is about to show it.
    const fresh = session("ses_2", { createdAt: new Date(NOW - 1000).toISOString() });
    expect(planViews(input([fresh])).open).toEqual([]);
  });

  it("only automatic views are renamed", () => {
    const a = session("ses_1");
    const b = session("ses_2");
    const plan = planViews(
      input([a, b], { here: [view(10, "ses_1"), view(11, "ses_2", { auto: false })] }),
    );
    expect(plan.rename).toEqual([{ paneId: "p10", title: "Title ses_1" }]);
    expect(plan.shows).toEqual(["ses_1", "ses_2"]);
  });

  it("a restored but held view counts as present", () => {
    const s = session("ses_1");
    const plan = planViews(input([s], { held: new Set(["ses_1"]) }));
    expect(plan.open).toEqual([]);
    expect(plan.shows).toEqual([]);
  });

  it("a stopped session's view counts as present", () => {
    const s = session("ses_1", { runtime: "stopped" });
    const plan = planViews(input([s], { here: [view(10, "ses_1")] }));
    expect(plan.open).toEqual([]);
    expect(plan.close).toEqual([]);
    expect(plan.shows).toEqual(["ses_1"]);
  });

  it("marks a session another session started, and opening it again undismisses it", () => {
    const s = session("ses_1", {
      title: "A very long session title that goes on and on",
      startedBy: { kind: "session", sessionId: "ses_0" },
    });
    const plan = planViews(
      input([s], {
        here: [view(10, "ses_1")],
        dismissed: new Map([["ses_1", { at: s.lastActivityAt }]]),
      }),
    );
    expect(plan.rename[0]!.title).toBe("↳ A very long session title that goes o…");
    expect(plan.undismiss).toEqual(["ses_1"]);
  });

  it("titles lose control characters and leading dashes", () => {
    const t = (title: string, over: Partial<Session> = {}) =>
      viewTitle(session("ses_1", { title, ...over }));
    expect(t("-n danger")).toBe("n danger");
    expect(t(" -- -x")).toBe("x");
    expect(t("\x1b]0;pwned\x07ok\x1b[2J")).toBe("]0;pwnedok[2J");
    expect(t("a\n\tb\r\nc  d")).toBe("a b c d");
    expect(t("\x9b31mred")).toBe("31mred");
    expect(t("--\x00\x7f")).toBe("session");
    expect(t("")).toBe("session");
    expect(t("x".repeat(100))).toHaveLength(40);
    // The mark of a started session stays in front.
    expect(t("-n x", { startedBy: { kind: "session", sessionId: "ses_0" } })).toBe("↳ n x");
  });
});
