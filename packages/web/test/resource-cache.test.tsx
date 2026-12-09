// @vitest-environment happy-dom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearResourceCache, prefetchResource, useResource } from "../src/lib/useResource";

beforeEach(() => clearResourceCache());

describe("useResource with a cache", () => {
  it("shows the last answer at once on a second mount and does not ask again while it is current", async () => {
    const fetcher = vi.fn(async () => "a");
    const first = renderHook(() => useResource("k", fetcher, { cache: true }));
    expect(first.result.current.data).toBeUndefined();
    await waitFor(() => expect(first.result.current.data).toBe("a"));
    first.unmount();
    const second = renderHook(() => useResource("k", fetcher, { cache: true }));
    expect(second.result.current.data).toBe("a");
    expect(second.result.current.loading).toBe(false);
    await act(async () => {});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("refreshes behind a cached answer that is no longer current", async () => {
    let n = 0;
    const fetcher = vi.fn(async () => `v${++n}`);
    const first = renderHook(() => useResource("k", fetcher, { cache: true, freshMs: 0 }));
    await waitFor(() => expect(first.result.current.data).toBe("v1"));
    first.unmount();
    const second = renderHook(() => useResource("k", fetcher, { cache: true, freshMs: 0 }));
    expect(second.result.current.data).toBe("v1");
    await waitFor(() => expect(second.result.current.data).toBe("v2"));
  });

  it("uses a prefetched answer", async () => {
    const fetcher = vi.fn(async () => "warm");
    prefetchResource("p", fetcher);
    await act(async () => {});
    const h = renderHook(() => useResource("p", fetcher, { cache: true }));
    expect(h.result.current.data).toBe("warm");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("marks data stale while a new key loads, and jumps to a cached key at once", async () => {
    const answers: Record<string, string> = { a: "A", b: "B" };
    const fetcher = (key: string) => async () => answers[key]!;
    const h = renderHook(({ k }) => useResource(k, fetcher(k), { cache: true }), {
      initialProps: { k: "a" },
    });
    await waitFor(() => expect(h.result.current.data).toBe("A"));
    h.rerender({ k: "b" });
    expect(h.result.current.data).toBe("A");
    expect(h.result.current.stale).toBe(true);
    await waitFor(() => expect(h.result.current.data).toBe("B"));
    expect(h.result.current.stale).toBe(false);
    h.rerender({ k: "a" });
    expect(h.result.current.data).toBe("A");
    expect(h.result.current.stale).toBe(false);
  });

  it("keeps the uncached behaviour: every mount asks", async () => {
    const fetcher = vi.fn(async () => "x");
    const first = renderHook(() => useResource("u", fetcher));
    await waitFor(() => expect(first.result.current.data).toBe("x"));
    first.unmount();
    const second = renderHook(() => useResource("u", fetcher));
    expect(second.result.current.data).toBeUndefined();
    await waitFor(() => expect(second.result.current.data).toBe("x"));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
