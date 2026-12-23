// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ file: vi.fn(), diff: vi.fn() }));
vi.mock("../src/features/code/api", () => ({ codeApi: api }));

import { parseUnifiedDiff } from "../src/components/intent/diff";
import { loadReviewComments, type ReviewComment, useReviewComments } from "../src/drafts";
import { FileDiffView, type WorkspaceDiff } from "../src/features/code/Changes";
import type { SessionContext } from "../src/features/code/hooks";

const comment = (text: string) => ({ file: "a.ts", line: 1, excerpt: "x", text });

describe("useReviewComments", () => {
  beforeEach(() => localStorage.clear());

  it("shares changes between instances of one session", () => {
    const a = renderHook(() => useReviewComments("s1"));
    const b = renderHook(() => useReviewComments("s1"));
    act(() => a.result.current.add(comment("first")));
    expect(a.result.current.comments.map((c) => c.text)).toEqual(["first"]);
    expect(b.result.current.comments.map((c) => c.text)).toEqual(["first"]);
    act(() => b.result.current.add(comment("second")));
    expect(a.result.current.comments.map((c) => c.text)).toEqual(["first", "second"]);
    expect(loadReviewComments("s1")).toHaveLength(2);
  });

  it("propagates remove and clear", () => {
    const a = renderHook(() => useReviewComments("s1"));
    const b = renderHook(() => useReviewComments("s1"));
    act(() => a.result.current.add(comment("first")));
    act(() => a.result.current.add(comment("second")));
    const id = b.result.current.comments[0]!.id;
    act(() => b.result.current.remove(id));
    expect(a.result.current.comments.map((c) => c.text)).toEqual(["second"]);
    act(() => b.result.current.clear());
    expect(a.result.current.comments).toEqual([]);
    expect(b.result.current.comments).toEqual([]);
  });

  it("leaves other sessions alone", () => {
    const a = renderHook(() => useReviewComments("s1"));
    const other = renderHook(() => useReviewComments("s2"));
    act(() => a.result.current.add(comment("mine")));
    expect(other.result.current.comments).toEqual([]);
  });
});

/** The phone's diff: the same rows, gaps and comments as the wide viewer's. */
describe("FileDiffView", () => {
  const PATCH = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -4,3 +4,3 @@ function a() {
 keep
-const retry = 1
+const retry = 2
 end
`;
  const FILE = ["l1", "l2", "l3", "keep", "const retry = 2", "end", "l7"].join("\n");
  const ctx = {
    session: { id: "s1" },
    link: "connected",
    workspace: { id: "wsp_1" },
  } as unknown as SessionContext;
  const diff = (over: Partial<WorkspaceDiff> = {}, status = "modified") =>
    ({
      result: { base: "main", patch: PATCH, files: [{ path: "a.ts", status }] },
      parsed: new Map(parseUnifiedDiff(PATCH).map((f) => [f.path, f])),
      scope: "all",
      fetchedAt: "1",
      ...over,
    }) as unknown as WorkspaceDiff;
  const on = (over: Partial<ReviewComment>): ReviewComment =>
    ({ id: "c", file: "a.ts", line: 5, side: "new", excerpt: "const retry = 2", ...over }) as never;
  const comment = vi.fn();
  const remove = vi.fn();
  const view = (d: WorkspaceDiff, comments: ReviewComment[] = []) => (
    <FileDiffView
      ctx={ctx}
      diff={d}
      path="a.ts"
      comments={comments}
      onComment={comment}
      onRemoveComment={remove}
    />
  );
  let width = 390;

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    width = 390;
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => width,
    });
    api.file.mockResolvedValue({ text: FILE, binary: false, truncated: false });
  });
  afterEach(cleanup);

  it("opens the unchanged lines around a change", async () => {
    render(view(diff()));
    expect(screen.queryByText("l1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 3 unchanged lines" }));
    await screen.findByText("l1");
    expect(api.file).toHaveBeenCalledTimes(1);
  });

  it("drops lines that were read for an earlier version", async () => {
    let answer!: (v: unknown) => void;
    api.file.mockImplementation(() => new Promise((r) => (answer = r)));
    const { rerender } = render(view(diff()));
    fireEvent.click(screen.getByRole("button", { name: "Show 3 unchanged lines" }));
    rerender(view(diff({ fetchedAt: "2" })));
    await act(async () => answer({ text: FILE, binary: false, truncated: false }));
    expect(screen.queryByText("l1")).toBeNull();
    expect(screen.getByRole("button", { name: "Show 3 unchanged lines" })).toBeTruthy();
  });

  it("does not fill a commit's gaps with today's file, or take comments on it", () => {
    render(view(diff({ scope: "a".repeat(40) })));
    expect(screen.queryByRole("button", { name: /unchanged lines/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Comment on/ })).toBeNull();
    expect(screen.getByText("A commit is read-only.")).toBeTruthy();
  });

  it("does not open gaps in a deleted file", () => {
    render(view(diff({}, "deleted")));
    expect(screen.queryByRole("button", { name: /unchanged lines/ })).toBeNull();
  });

  it("shows a comment under its line, and says which are outdated", () => {
    render(
      view(diff(), [
        on({ id: "a", text: "why two?" }),
        on({ id: "b", text: "gone", line: 9, excerpt: "was here" }),
        on({ id: "c", text: "whole file", line: null, excerpt: null }),
      ]),
    );
    expect(
      screen.getByText("why two?").closest("tr")?.previousElementSibling?.textContent,
    ).toContain("const retry = 2");
    expect(screen.getByTestId("outdated-comments").textContent).toContain("gone");
    expect(screen.getByText("whole file")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Remove comment" })[0]!);
    expect(remove).toHaveBeenCalledWith("c");
  });

  it("takes a comment on a deleted line on the old side", () => {
    render(view(diff()));
    fireEvent.click(screen.getAllByRole("button", { name: "Comment on line 5" })[0]!);
    expect(comment).toHaveBeenCalledWith({
      file: "a.ts",
      line: 5,
      side: "old",
      excerpt: "const retry = 1",
    });
  });

  it("goes side by side only where two columns fit, and not once one was chosen", async () => {
    const { unmount } = render(view(diff()));
    expect(screen.queryByRole("radiogroup", { name: "Diff layout" })).toBeNull();
    unmount();
    width = 1000;
    const wide = render(view(diff()));
    await screen.findByRole("button", { name: "Comment on deleted line 5" });
    fireEvent.click(screen.getByRole("radio", { name: "Unified" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Comment on deleted line 5" })).toBeNull(),
    );
    wide.unmount();
    render(view(diff()));
    expect(screen.queryByRole("button", { name: "Comment on deleted line 5" })).toBeNull();
  });
});
