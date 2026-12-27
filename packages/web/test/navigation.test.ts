import { describe, expect, it } from "vitest";
import {
  DEFAULT_NAV_ORDER,
  DESTINATIONS,
  MAX_NAV_BAR,
  navLayout,
  normalizeNav,
  sessionsBadgeItems,
} from "../src/app/navigation";

describe("navigation layout", () => {
  it("makes a stored order whole", () => {
    expect(normalizeNav(undefined, undefined)).toEqual({ order: DEFAULT_NAV_ORDER, bar: 4 });
    // The Desk's old id is dropped, and its new one appended.
    const renamed = normalizeNav(["code", "desk", "board"], 2);
    expect(renamed.order).not.toContain("desk");
    expect(renamed.order).toContain("ask");
    const n = normalizeNav(["queue", "nope", "queue", "code"], 9);
    expect(n.order.slice(0, 2)).toEqual(["queue", "code"]);
    expect(n.order).toHaveLength(DEFAULT_NAV_ORDER.length);
    expect(n.bar).toBe(MAX_NAV_BAR);
    expect(normalizeNav([], 0).bar).toBe(1);
  });
});

describe("navigation", () => {
  it("is fixed: Sessions and Projects in the bar, the rest under More", () => {
    const l = navLayout();
    expect(l.bar.map((d) => d.id)).toEqual(["code", "projects"]);
    expect(l.more.map((d) => d.id)).toEqual([
      "attention",
      "board",
      "automations",
      "tasks",
      "queue",
      "time",
      "settings",
    ]);
    expect(DESTINATIONS.attention.label).toBe("Activity");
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
