// @vitest-environment happy-dom
import type { Session, TreeRow } from "@pifi/protocol";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const tree = vi.hoisted(() => vi.fn());
vi.mock("../src/features/code/api", () => ({ codeApi: { tree } }));

import { branchIndents, TreeDialog } from "../src/features/code/SessionCommandDialogs";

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

describe("branchIndents", () => {
  it("keeps a linear conversation flat", () => {
    const rows = [row("a", null, 0), row("b", "a", 1), row("c", "b", 2), row("d", "c", 3)];
    expect([...branchIndents(rows).values()]).toEqual([0, 0, 0, 0]);
  });

  it("indents only below a fork", () => {
    const rows = [
      row("a", null, 0),
      row("b", "a", 1),
      row("c1", "b", 2),
      row("d1", "c1", 3),
      row("c2", "b", 2),
      row("d2", "c2", 3),
    ];
    const i = branchIndents(rows);
    expect([i.get("a"), i.get("b"), i.get("c1"), i.get("d1"), i.get("c2"), i.get("d2")]).toEqual([
      0, 0, 1, 1, 1, 1,
    ]);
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
});
