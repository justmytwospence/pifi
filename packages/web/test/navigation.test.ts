import { describe, expect, it } from "vitest";
import { fromEntries, moveEntry, toEntries } from "../src/app/NavigationEditor";
import {
  DEFAULT_NAV_ORDER,
  MAX_NAV_BAR,
  navLayout,
  normalizeNav,
  sessionsBadgeItems,
} from "../src/app/navigation";

describe("navigation layout", () => {
  it("makes a stored order whole", () => {
    expect(normalizeNav(undefined, undefined)).toEqual({ order: DEFAULT_NAV_ORDER, bar: 4 });
    // The Desk is in the phone's bar by default, and appended to an order stored before it.
    expect(DEFAULT_NAV_ORDER.slice(0, 4)).toEqual(["code", "board", "attention", "ask"]);
    const stored = normalizeNav(["code", "board", "attention"], 3);
    expect(stored.order.indexOf("ask")).toBeGreaterThanOrEqual(stored.bar);
    // The Desk's old id is dropped, and its new one appended.
    const renamed = normalizeNav(["code", "desk", "board"], 2);
    expect(renamed.order).not.toContain("desk");
    expect(renamed.order).toContain("ask");
    // Time is appended to an order stored before it existed, after what the owner already placed.
    const old = normalizeNav(
      ["code", "board", "attention", "ask", "tasks", "queue", "automations", "settings"],
      4,
    );
    expect(old.order.at(-1)).toBe("time");
    expect(DEFAULT_NAV_ORDER.indexOf("time")).toBeLessThan(DEFAULT_NAV_ORDER.indexOf("settings"));
    const n = normalizeNav(["queue", "nope", "queue", "code"], 9);
    expect(n.order.slice(0, 2)).toEqual(["queue", "code"]);
    expect(n.order).toHaveLength(DEFAULT_NAV_ORDER.length);
    expect(n.bar).toBe(MAX_NAV_BAR);
    expect(normalizeNav([], 0).bar).toBe(1);
  });

  it("splits the bar from More", () => {
    const l = navLayout(["tasks", "code"], 2);
    expect(l.bar.map((d) => d.id)).toEqual(["tasks", "code"]);
    expect(l.more.map((d) => d.id)).not.toContain("tasks");
    expect(l.all).toHaveLength(DEFAULT_NAV_ORDER.length);
  });

  it("moves a page into the bar and back", () => {
    const e = toEntries(DEFAULT_NAV_ORDER, 3);
    // Tasks (index 5, after the bar's end and the Desk) up into the bar, after Attention.
    const up = fromEntries(moveEntry(e, 5, 3));
    expect(up.bar).toBe(4);
    expect(up.order.slice(0, 4)).toEqual(["code", "board", "attention", "tasks"]);
    // Sessions down under More.
    const down = fromEntries(moveEntry(e, 0, 3));
    expect(down.bar).toBe(2);
    expect(down.order.indexOf("code")).toBe(2);
  });

  it("keeps the bar between one and the maximum", () => {
    const full = toEntries(DEFAULT_NAV_ORDER, MAX_NAV_BAR);
    // Into a full bar: the bar's last page goes under More.
    const pushed = fromEntries(moveEntry(full, 5, 0));
    expect(pushed.bar).toBe(MAX_NAV_BAR);
    expect(pushed.order[0]).toBe("tasks");
    // The only page in the bar cannot leave it empty.
    const one = toEntries(DEFAULT_NAV_ORDER, 1);
    expect(fromEntries(moveEntry(one, 0, 3)).bar).toBe(1);
  });
});

describe("sessionsBadgeItems", () => {
  it("shows waiting and finished, and only one when compact", () => {
    expect(sessionsBadgeItems({ waiting: 0, done: 0 }, false)).toEqual([]);
    expect(sessionsBadgeItems({ waiting: 2, done: 3 }, false).map((i) => i.count)).toEqual([2, 3]);
    expect(sessionsBadgeItems({ waiting: 2, done: 3 }, true)).toEqual([
      { count: 2, tone: "danger", label: "waiting on you" },
    ]);
    expect(sessionsBadgeItems({ waiting: 0, done: 3 }, true)).toEqual([
      { count: 3, tone: "info", label: "finished" },
    ]);
  });
});
