import type { StreamDelta } from "@pifi/protocol";
import { describe, expect, it, vi } from "vitest";
import { applyStream, emptySyncData } from "../src/sync/reduce";
import { createStreamBatch, STREAM_BATCH_MAX, STREAM_BATCH_MS } from "../src/sync/streamBatch";

const d = (n: number, itemId = "it1", sessionId = "s1"): StreamDelta =>
  ({ sessionId, itemId, kind: "text", delta: `${n}`, order: 1 }) as StreamDelta;

function fakeScheduler() {
  const frames = new Map<number, () => void>();
  let next = 1;
  return {
    frames,
    runFrame() {
      const [id, cb] = [...frames.entries()][0] ?? [];
      if (id !== undefined) {
        frames.delete(id);
        cb?.();
      }
    },
    frame: (cb: () => void) => {
      const id = next++;
      frames.set(id, cb);
      return id;
    },
    cancelFrame: (id: number) => frames.delete(id),
    timeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  };
}

describe("createStreamBatch", () => {
  it("applies the fragments of one frame together, in order", () => {
    const s = fakeScheduler();
    const apply = vi.fn();
    const b = createStreamBatch(apply, s);
    b.push(d(1));
    b.push(d(2));
    b.push(d(3));
    expect(apply).not.toHaveBeenCalled();
    s.runFrame();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]![0].map((x: StreamDelta) => x.delta)).toEqual(["1", "2", "3"]);
    // The text reads as if each fragment had been applied alone.
    const state = apply.mock.calls[0]![0].reduce(applyStream, emptySyncData());
    expect(state.streaming.it1?.text).toBe("123");
  });

  it("applies at the bound without waiting for a frame", () => {
    const s = fakeScheduler();
    const apply = vi.fn();
    const b = createStreamBatch(apply, s);
    for (let i = 0; i < STREAM_BATCH_MAX; i++) b.push(d(i));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]![0]).toHaveLength(STREAM_BATCH_MAX);
    expect(s.frames.size).toBe(0);
  });

  it("a hidden tab (no frames) still applies after the timer", () => {
    vi.useFakeTimers();
    try {
      const s = fakeScheduler();
      const apply = vi.fn();
      const b = createStreamBatch(apply, s);
      b.push(d(1));
      vi.advanceTimersByTime(STREAM_BATCH_MS);
      expect(apply).toHaveBeenCalledTimes(1);
      // The frame that never came is cancelled, so nothing applies twice.
      expect(s.frames.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flush applies at once; cancel drops; an empty flush does nothing", () => {
    const s = fakeScheduler();
    const apply = vi.fn();
    const b = createStreamBatch(apply, s);
    b.flush();
    expect(apply).not.toHaveBeenCalled();
    b.push(d(1));
    b.flush();
    expect(apply).toHaveBeenCalledTimes(1);
    b.push(d(2));
    b.cancel();
    s.runFrame();
    expect(apply).toHaveBeenCalledTimes(1);
  });
});
