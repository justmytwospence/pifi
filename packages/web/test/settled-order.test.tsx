// @vitest-environment happy-dom
import type { Session } from "@pifi/protocol";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavRow, SessionList } from "../src/features/code/model";
import {
  inOrder,
  orderOf,
  SETTLE_MAX_MS,
  SETTLE_MS,
  sameMembership,
  useSettledOrder,
} from "../src/features/code/settledOrder";

const row = (id: string, title = id): NavRow =>
  ({ session: { id, title } as Session }) as unknown as NavRow;
const flat = (...ids: string[]): SessionList => ({ rows: ids.map((i) => row(i)), sections: [] });
const ids = (l: SessionList) => l.rows.map((r) => r.session.id);
const grouped = (...sections: [string, string[]][]): SessionList => ({
  rows: [],
  sections: sections.map(([key, rows]) => ({ key, label: key, rows: rows.map((i) => row(i)) })),
});

describe("order helpers", () => {
  it("applies a held order to the latest rows", () => {
    const live = flat("a", "b", "c");
    live.rows[1] = row("b", "renamed");
    const out = inOrder(live, orderOf(flat("c", "b", "a")));
    expect(ids(out)).toEqual(["c", "b", "a"]);
    expect((out.rows[1]!.session as { title: string }).title).toBe("renamed");
  });

  it("holds the order of sections and of the rows inside them", () => {
    const live = grouped(["x", ["a", "b"]], ["y", ["c"]]);
    const out = inOrder(live, orderOf(grouped(["y", ["c"]], ["x", ["b", "a"]])));
    expect(out.sections.map((s) => s.key)).toEqual(["y", "x"]);
    expect(out.sections[1]!.rows.map((r) => r.session.id)).toEqual(["b", "a"]);
  });

  it("sees a row that came or went, or moved between sections", () => {
    expect(sameMembership(orderOf(flat("a", "b")), orderOf(flat("b", "a")))).toBe(true);
    expect(sameMembership(orderOf(flat("a", "b")), orderOf(flat("a")))).toBe(false);
    expect(
      sameMembership(
        orderOf(grouped(["x", ["a"]], ["y", ["b"]])),
        orderOf(grouped(["x", ["a", "b"]], ["y", []])),
      ),
    ).toBe(false);
  });
});

describe("useSettledOrder", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = (initial: SessionList) =>
    renderHook(({ list, key }) => useSettledOrder(list, key), {
      initialProps: { list: initial, key: "k" },
    });

  it("keeps the shown order until the new one has held still", () => {
    const h = setup(flat("a", "b"));
    h.rerender({ list: flat("b", "a"), key: "k" });
    expect(ids(h.result.current)).toEqual(["a", "b"]);
    act(() => vi.advanceTimersByTime(SETTLE_MS - 1));
    expect(ids(h.result.current)).toEqual(["a", "b"]);
    act(() => vi.advanceTimersByTime(2));
    expect(ids(h.result.current)).toEqual(["b", "a"]);
  });

  it("never moves for a swap that undoes itself", () => {
    const h = setup(flat("a", "b"));
    h.rerender({ list: flat("b", "a"), key: "k" });
    act(() => vi.advanceTimersByTime(SETTLE_MS - 200));
    h.rerender({ list: flat("a", "b"), key: "k" });
    act(() => vi.advanceTimersByTime(SETTLE_MS * 3));
    expect(ids(h.result.current)).toEqual(["a", "b"]);
  });

  it("waits again while the order keeps changing, up to a limit", () => {
    const h = setup(flat("a", "b", "c"));
    const flicker = [flat("b", "a", "c"), flat("c", "a", "b")];
    let n = 0;
    // A change every second never lets the order hold still for 1.5 s.
    for (let t = 0; t < SETTLE_MAX_MS - 1000; t += 1000) {
      h.rerender({ list: flicker[n++ % 2]!, key: "k" });
      act(() => vi.advanceTimersByTime(1000));
    }
    expect(ids(h.result.current)).toEqual(["a", "b", "c"]);
    h.rerender({ list: flicker[n++ % 2]!, key: "k" });
    act(() => vi.advanceTimersByTime(SETTLE_MAX_MS));
    expect(ids(h.result.current)).toEqual(ids(flicker[(n - 1) % 2]!));
  });

  it("shows rows that came or went at once", () => {
    const h = setup(flat("a", "b"));
    h.rerender({ list: flat("c", "a", "b"), key: "k" });
    expect(ids(h.result.current)).toEqual(["c", "a", "b"]);
    h.rerender({ list: flat("c", "b"), key: "k" });
    expect(ids(h.result.current)).toEqual(["c", "b"]);
  });

  it("shows a new filter or sort at once", () => {
    const h = setup(flat("a", "b"));
    h.rerender({ list: flat("b", "a"), key: "sorted by name" });
    expect(ids(h.result.current)).toEqual(["b", "a"]);
  });

  it("shows details at once while a row holds its place", () => {
    const h = setup(flat("a", "b"));
    const next = flat("b", "a");
    next.rows[1] = row("a", "busy now");
    h.rerender({ list: next, key: "k" });
    expect(ids(h.result.current)).toEqual(["a", "b"]);
    expect((h.result.current.rows[0]!.session as { title: string }).title).toBe("busy now");
  });
});
