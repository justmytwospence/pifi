// @vitest-environment happy-dom
import type { Session, TreeRow } from "@pifi/protocol";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const tree = vi.hoisted(() => vi.fn());
vi.mock("../src/features/code/api", () => ({ codeApi: { tree } }));

import { TreeDialog } from "../src/features/code/SessionCommandDialogs";
import { buildTreeGraph } from "../src/features/code/treeGraph";

afterEach(cleanup);

const row = (entryId: string, parentId: string | null, depth: number): TreeRow => ({
  entryId,
  parentId,
  depth,
  role: depth % 2 ? "assistant" : "user",
  text: entryId,
  activeBranch: true,
  leaf: false,
  label: null,
  at: null,
});

describe("buildTreeGraph", () => {
  it("keeps a linear conversation in one lane and folds tool steps", () => {
    const rows = [
      row("a", null, 0),
      { ...row("b1", "a", 1), text: "(tool calls)" },
      { ...row("b2", "b1", 1), text: "Done" },
      row("c", "b2", 2),
    ];
    const g = buildTreeGraph(rows);
    expect(g.map((n) => [n.id, n.lane, n.steps, n.text])).toEqual([
      ["a", 0, 1, "a"],
      ["b2", 0, 2, "Done"],
      ["c", 0, 1, "c"],
    ]);
    expect(g.map((n) => [n.up, n.down])).toEqual([
      [false, true],
      [true, true],
      [true, false],
    ]);
  });

  it("keeps the active branch straight and hangs the abandoned one beside it", () => {
    const rows = [
      row("a", null, 0),
      row("b", "a", 1),
      { ...row("c1", "b", 2), activeBranch: false },
      { ...row("d1", "c1", 3), activeBranch: false },
      row("c2", "b", 2),
      row("d2", "c2", 3),
    ];
    const g = buildTreeGraph(rows);
    expect(g.map((n) => [n.id, n.lane, n.forkStart])).toEqual([
      ["a", 0, false],
      ["b", 0, false],
      ["c1", 1, true],
      ["d1", 1, false],
      ["c2", 0, false],
      ["d2", 0, false],
    ]);
    // The main rail runs past the side branch, which ends where it stops.
    expect(g.find((n) => n.id === "b")).toMatchObject({ branches: 2, down: true });
    expect(g.find((n) => n.id === "c1")).toMatchObject({
      through: [{ lane: 0, active: true }],
      up: false,
      down: true,
    });
    expect(g.find((n) => n.id === "d1")).toMatchObject({
      through: [{ lane: 0, active: true }],
      down: false,
    });
    expect(g.find((n) => n.id === "c2")).toMatchObject({ up: true });
  });

  it("puts the active branch last even when Pi lists it first", () => {
    const rows = [
      row("a", null, 0),
      row("b2", "a", 1),
      { ...row("b1", "a", 1), activeBranch: false },
    ];
    expect(buildTreeGraph(rows).map((n) => n.id)).toEqual(["a", "b1", "b2"]);
  });
});

describe("TreeDialog", () => {
  it("does not refetch when the parent re-renders with a new onJump", async () => {
    tree.mockResolvedValue({ rows: [row("a", null, 0)] });
    const session = { id: "s1" } as Session;
    const props = { session, mode: "tree" as const, open: true, mobile: false, onClose: () => {} };
    const { rerender } = render(<TreeDialog {...props} onPick={() => {}} onJump={() => {}} />);
    await screen.findByText("a");
    rerender(<TreeDialog {...props} onPick={() => {}} onJump={() => {}} />);
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(tree).toHaveBeenCalledTimes(1);
  });

  it("shows the last loaded tree at once when reopened", async () => {
    tree.mockResolvedValue({ rows: [row("first", null, 0)] });
    const session = { id: "s-cache" } as Session;
    const props = { session, mode: "tree" as const, mobile: true, onClose: () => {} };
    const { rerender } = render(<TreeDialog {...props} open onPick={() => {}} />);
    await screen.findByText("first");
    rerender(<TreeDialog {...props} open={false} onPick={() => {}} />);
    tree.mockReturnValue(new Promise(() => {}));
    rerender(<TreeDialog {...props} open onPick={() => {}} />);
    expect(screen.getByText("first")).toBeTruthy();
    expect(screen.queryByText("Loading the conversation")).toBeNull();
  });
});
