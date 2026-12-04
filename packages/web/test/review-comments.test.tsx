// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { loadReviewComments, useReviewComments } from "../src/drafts";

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
