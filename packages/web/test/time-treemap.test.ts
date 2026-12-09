import { describe, expect, it } from "vitest";
import {
  layoutTree,
  MIN_LEAF_AREA,
  shownTiles,
  squarify,
  type TreeGroup,
} from "../src/features/time/charts/squarify";

const area = (b: { w: number; h: number }) => b.w * b.h;

describe("squarify", () => {
  it("fills the box with areas proportional to the values", () => {
    const out = squarify(
      [6, 6, 4, 3, 2, 2, 1].map((value, i) => ({ key: String(i), value })),
      { x: 0, y: 0, w: 600, h: 400 },
    );
    expect(out).toHaveLength(7);
    const total = out.reduce((n, b) => n + area(b), 0);
    expect(total).toBeCloseTo(240_000, 3);
    for (const b of out) expect(area(b) / total).toBeCloseTo(b.value / 24, 5);
    for (const b of out) {
      expect(b.x).toBeGreaterThanOrEqual(-1e-9);
      expect(b.y).toBeGreaterThanOrEqual(-1e-9);
      expect(b.x + b.w).toBeLessThanOrEqual(600 + 1e-6);
      expect(b.y + b.h).toBeLessThanOrEqual(400 + 1e-6);
    }
  });

  it("keeps tiles close to square", () => {
    const out = squarify(
      Array.from({ length: 12 }, (_, i) => ({ value: 12 - i })),
      { x: 0, y: 0, w: 800, h: 500 },
    );
    const worst = Math.max(...out.map((b) => Math.max(b.w / b.h, b.h / b.w)));
    expect(worst).toBeLessThan(4);
  });

  it("leaves out empty items and draws nothing for nothing", () => {
    expect(squarify([{ value: 0 }, { value: -1 }], { x: 0, y: 0, w: 10, h: 10 })).toEqual([]);
    expect(squarify([{ value: 1 }, { value: 0 }], { x: 0, y: 0, w: 10, h: 10 })).toHaveLength(1);
  });
});

const group = (key: string, value: number, leaves: number[]): TreeGroup => ({
  key,
  label: key,
  color: "red",
  value,
  soft: 0,
  leaves: leaves.map((v, i) => ({ key: `${key}${i}`, label: `${key}${i}`, value: v, soft: 0 })),
});

describe("layoutTree", () => {
  it("draws a tile per project with its sessions inside", () => {
    const tiles = layoutTree([group("a", 10, [6, 4]), group("b", 5, [5])], 600, 400, null);
    const a = tiles.find((t) => t.id === "g:a")!;
    expect(a.head).toBeGreaterThan(0);
    const inA = tiles.filter((t) => t.group === "a" && t.kind === "leaf");
    expect(inA.map((t) => t.id)).toEqual(["s:a0", "s:a1"]);
    for (const t of inA) {
      expect(t.x).toBeGreaterThanOrEqual(a.x);
      expect(t.y).toBeGreaterThanOrEqual(a.y + a.head);
      expect(t.x + t.w).toBeLessThanOrEqual(a.x + a.w + 1e-6);
      expect(t.y + t.h).toBeLessThanOrEqual(a.y + a.h + 1e-6);
    }
  });

  it("folds sessions too small to draw, and time no session accounts for, into one tile", () => {
    const tiles = layoutTree([group("a", 1000, [900, 1, 1, 1])], 300, 200, null);
    const rest = tiles.find((t) => t.kind === "rest")!;
    expect(rest.count).toBe(3);
    expect(rest.value).toBeCloseTo(100);
    expect(tiles.filter((t) => t.kind === "leaf")).toHaveLength(1);
    const big = tiles.find((t) => t.kind === "leaf")!;
    expect(area(big)).toBeGreaterThan(MIN_LEAF_AREA);
  });

  it("fills the whole map with one project when zoomed, keeping the session tiles' ids", () => {
    const groups = [group("a", 10, [6, 4]), group("b", 5, [5])];
    const tiles = layoutTree(groups, 600, 400, "a");
    expect(tiles.map((t) => t.id).sort()).toEqual(["g:a", "s:a0", "s:a1"]);
    const g = tiles.find((t) => t.id === "g:a")!;
    expect([g.x, g.y, g.w, g.h]).toEqual([0, 0, 600, 400]);
    expect(tiles.filter((t) => t.kind === "leaf").reduce((n, t) => n + area(t), 0)).toBeCloseTo(
      240_000,
    );
  });

  it("carries a leaf color to its tile", () => {
    const g = group("a", 10, [6, 4]);
    g.leaves[0]!.color = "blue";
    const tiles = layoutTree([g], 600, 400, null);
    expect(tiles.find((t) => t.id === "s:a0")!.color).toBe("blue");
    expect(tiles.find((t) => t.id === "s:a1")!.color).toBeUndefined();
  });

  it("draws a project alone, with no rest tile, when its sessions are not known", () => {
    const tiles = layoutTree([group("a", 10, []), group("b", 5, [])], 600, 400, null);
    expect(tiles.map((t) => t.kind)).toEqual(["group", "group"]);
  });

  it("leaves out what no loaded session accounts for while sessions load", () => {
    // One session loaded of a project of 1000: the rest is only what has not arrived yet.
    const partial = layoutTree([group("a", 1000, [600])], 300, 200, null);
    expect(partial.some((t) => t.kind === "rest" && t.count === 0)).toBe(true);
    const shown = shownTiles(partial, true);
    expect(shown.map((t) => t.kind)).toEqual(["group", "leaf"]);
    expect(shownTiles(partial, false)).toBe(partial);
    // Sessions folded for size are real: they stay while loading.
    const folded = layoutTree([group("a", 1000, [900, 1, 1, 1])], 300, 200, null);
    expect(shownTiles(folded, true).some((t) => t.kind === "rest" && t.count === 3)).toBe(true);
  });
});
