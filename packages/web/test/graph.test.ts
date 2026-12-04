import { describe, expect, it } from "vitest";
import { layoutGraph, reachableFrom, uncommittedRow } from "../src/features/code/graph";

const n = (sha: string, ...parents: string[]) => ({ sha, parents });

describe("layoutGraph", () => {
  it("keeps a linear history in one column", () => {
    const rows = layoutGraph([n("c", "b"), n("b", "a"), n("a")]);
    expect(rows.map((r) => r.col)).toEqual([0, 0, 0]);
    expect(rows.map((r) => r.width)).toEqual([1, 1, 1]);
    expect(new Set(rows.map((r) => r.color)).size).toBe(1);
  });

  it("puts a merged branch in a second column that converges at the fork point", () => {
    const rows = layoutGraph([n("m", "a", "b"), n("b", "a"), n("a")]);
    expect(rows[0]!.merge).toBe(true);
    expect(rows[1]!.col).toBe(1);
    expect(rows[1]!.edges).toContainEqual(
      expect.objectContaining({ half: "bottom", from: 1, to: 0 }),
    );
    expect(rows[2]!.edges.filter((e) => e.half === "top")).toHaveLength(1);
  });

  it("draws two tips over one parent as two columns joined at it", () => {
    const rows = layoutGraph([n("t", "a"), n("h", "a"), n("a")]);
    expect(rows[0]!.col).toBe(0);
    expect(rows[1]!.col).toBe(1);
    expect(rows[1]!.edges).toContainEqual(
      expect.objectContaining({ half: "bottom", from: 1, to: 0 }),
    );
    expect(rows[2]!.edges.filter((e) => e.half === "top")).toHaveLength(1);
  });

  it("gives an octopus merge a lane per extra parent", () => {
    const rows = layoutGraph([n("m", "a", "b", "c"), n("c"), n("b"), n("a")]);
    const bottoms = rows[0]!.edges.filter((e) => e.half === "bottom").map((e) => e.to);
    expect(bottoms.sort()).toEqual([0, 1, 2]);
    expect(rows[0]!.width).toBe(3);
    expect(rows[1]!.width).toBe(3);
  });

  it("frees a lane at a root commit", () => {
    const rows = layoutGraph([n("m", "a", "b"), n("b"), n("a")]);
    expect(rows[1]!.col).toBe(1);
    expect(rows[2]!.width).toBe(1);
    expect(rows[2]!.edges.filter((e) => e.half === "bottom")).toHaveLength(0);
  });

  it("keeps a lane for a parent outside the list", () => {
    const rows = layoutGraph([n("b", "missing")]);
    expect(rows[0]!.edges).toContainEqual(
      expect.objectContaining({ half: "bottom", from: 0, to: 0 }),
    );
  });

  it("keeps a lane's color down its length and gives a new lane a new one", () => {
    const rows = layoutGraph([n("m", "a", "b"), n("b", "a"), n("x", "a"), n("a")]);
    const lane1 = rows[0]!.edges.find((e) => e.half === "bottom" && e.to === 1)!.color;
    expect(rows[1]!.color).toBe(lane1);
    expect(lane1).not.toBe(rows[0]!.color);
  });
});

describe("reachableFrom", () => {
  const commits = [n("c", "b"), n("b", "a", "outside"), n("a"), n("side", "a")];
  it("follows parents inside the list only", () => {
    expect([...reachableFrom(["c"], commits)].sort()).toEqual(["a", "b", "c"]);
  });
  it("ignores unknown and empty tips", () => {
    expect(reachableFrom(["nope", null, undefined], commits).size).toBe(0);
  });
});

describe("uncommittedRow", () => {
  it("carries every lane entering HEAD's row and sits in HEAD's column", () => {
    const rows = layoutGraph([n("t", "h"), n("x", "a"), n("h", "a"), n("a")]);
    const head = rows[2]!;
    const u = uncommittedRow(head);
    expect(u.col).toBe(head.col);
    expect(u.width).toBe(head.width);
    const tops = head.edges.filter((e) => e.half === "top").map((e) => e.from);
    expect(u.edges.filter((e) => e.half === "top").map((e) => e.from)).toEqual(tops);
    expect(u.edges.filter((e) => e.half === "bottom").map((e) => e.from)).toEqual(tops);
    expect(u.edges.every((e) => e.from === e.to)).toBe(true);
  });
});
