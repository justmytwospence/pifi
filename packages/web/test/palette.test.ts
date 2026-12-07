import { describe, expect, it } from "vitest";
import {
  emptyQueryItems,
  groupResults,
  matchRanges,
  rankItems,
  scoreMatch,
} from "../src/features/palette/match";
import type { PaletteItem } from "../src/features/palette/registry";
import {
  horizontalNavigationDelta,
  paletteNavigationDelta,
  verticalNavigationDelta,
} from "../src/features/palette/shortcuts";

const item = (id: string, title: string, over: Partial<PaletteItem> = {}): PaletteItem => ({
  id,
  title,
  group: "Sessions",
  run: () => {},
  ...over,
});

describe("scoreMatch", () => {
  it("tiers", () => {
    expect(scoreMatch("fix", "Fix")).toBe(100);
    expect(scoreMatch("fix", "Fix login")).toBe(80);
    expect(scoreMatch("log fix", "Fix login")).toBe(60);
    expect(scoreMatch("ogi", "Fix login")).toBe(40);
    expect(scoreMatch("flg", "Fix login")).toBe(20);
    expect(scoreMatch("zzz", "Fix login")).toBe(0);
  });
});

describe("matchRanges", () => {
  it("marks what each tier matched", () => {
    expect(matchRanges("fix", "Fix login")).toEqual([[0, 3]]);
    expect(matchRanges("log fix", "Fix login")).toEqual([
      [0, 3],
      [4, 7],
    ]);
    expect(matchRanges("ogi", "Fix login")).toEqual([[5, 8]]);
    expect(matchRanges("flg", "Fix login")).toEqual([
      [0, 1],
      [4, 5],
      [6, 7],
    ]);
    expect(matchRanges("zzz", "Fix login")).toEqual([]);
    expect(matchRanges("  ", "x")).toEqual([]);
  });

  it("agrees with scoreMatch about whether anything matched", () => {
    for (const q of ["fix", "log fix", "ogi", "flg", "zzz"])
      expect(matchRanges(q, "Fix login").length > 0).toBe(scoreMatch(q, "Fix login") > 0);
  });
});

describe("groupResults", () => {
  it("sections by group in order of first appearance", () => {
    const s1 = item("s1", "a");
    const a1 = item("a1", "b", { group: "Actions" });
    const s2 = item("s2", "c");
    expect(groupResults([s1, a1, s2])).toEqual([
      { label: "Sessions", items: [s1, s2] },
      { label: "Actions", items: [a1] },
    ]);
    expect(groupResults([])).toEqual([]);
  });
});

describe("rankItems", () => {
  it("breaks ties by activity, then recency", () => {
    const a = item("a", "Fix a", { activityAt: "2026-01-01" });
    const b = item("b", "Fix b", { activityAt: "2026-01-02" });
    expect(rankItems([a, b], "fix", []).map((i) => i.id)).toEqual(["b", "a"]);
    const c = item("c", "Fix c");
    const d = item("d", "Fix d");
    expect(rankItems([c, d], "fix", ["d", "c"]).map((i) => i.id)).toEqual(["d", "c"]);
    expect(rankItems([item("x", "nope")], "fix", [])).toEqual([]);
  });
});

describe("emptyQueryItems", () => {
  it("keeps issues searchable without adding them to empty-query suggestions", () => {
    const issue = item("issue:one", "#12 Fix login", { group: "Issues", keywords: ["acme/repo"] });
    const action = item("action", "New session", { group: "Actions" });
    expect(rankItems([issue, action], "acme/repo", []).map((i) => i.id)).toEqual(["issue:one"]);
    expect(
      emptyQueryItems([issue, action], { needsYou: new Set(), review: new Set() }).flatMap((s) =>
        s.items.map((i) => i.id),
      ),
    ).toEqual(["action"]);
  });

  it("keeps adapter entries in their own section without altering built-in actions", () => {
    const out = emptyQueryItems(
      [
        item("action", "New session", { group: "Actions" }),
        item('["ses","adapter","slot"]', "Slot action", { group: "Extensions" }),
      ],
      { needsYou: new Set(), review: new Set() },
    );
    expect(out.map((section) => section.label)).toEqual(["Actions", "Extensions"]);
    expect(out[1]?.items[0]?.id).toContain("adapter");
  });

  it("orders sections and omits empty ones", () => {
    const items = [
      item("s1", "One"),
      item("s2", "Two"),
      item("s3", "Three"),
      item("act", "New session", { group: "Actions" }),
    ];
    const out = emptyQueryItems(items, { needsYou: new Set(["s1"]), review: new Set(["s2"]) });
    expect(out.map((s) => s.label)).toEqual(["Needs you", "Ready to review", "Recent", "Actions"]);
    const none = emptyQueryItems([item("act", "x", { group: "Actions" })], {
      needsYou: new Set(),
      review: new Set(),
    });
    expect(none.map((s) => s.label)).toEqual(["Actions"]);
  });
});

describe("list navigation keys", () => {
  const key = (k: string, options: Record<string, unknown> = {}) => ({
    key: k,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...options,
  });
  it("moves with arrows, and with j and k only when vim aliases are on", () => {
    expect(verticalNavigationDelta("j", false)).toBe(0);
    expect(horizontalNavigationDelta("h", false)).toBe(0);
    expect(verticalNavigationDelta("ArrowDown", false)).toBe(1);
    expect(horizontalNavigationDelta("ArrowLeft", false)).toBe(-1);
    expect(verticalNavigationDelta("j", true)).toBe(1);
    expect(paletteNavigationDelta(key("k", { ctrlKey: true }))).toBe(-1);
    expect(paletteNavigationDelta(key("n", { ctrlKey: true }))).toBe(1);
  });
});
