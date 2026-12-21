import type { StreamDelta } from "@pifi/protocol";

/** At most this many fragments wait for one apply. */
export const STREAM_BATCH_MAX = 128;
/** A hidden tab gets no animation frames: this applies a batch anyway. */
export const STREAM_BATCH_MS = 50;

export interface StreamBatch {
  /** Queue a fragment; it is applied with the others at the next frame. */
  push(delta: StreamDelta): void;
  /** Apply what is queued now (before an event, a snapshot or a replay, so order holds). */
  flush(): void;
  /** Drop what is queued (stop, disconnect, sign-out). */
  cancel(): void;
}

/**
 * Streamed text arrives fragment by fragment, often many per frame. They are applied together,
 * in order, once per animation frame (or after 50 ms without one, or at 128 queued), so a fast
 * stream costs one render per frame instead of one per fragment. Only stream fragments wait:
 * durable events, approvals, terminal bytes and presence never pass through here.
 */
export function createStreamBatch(
  apply: (batch: readonly StreamDelta[]) => void,
  scheduler: {
    frame: (cb: () => void) => number | null;
    cancelFrame: (id: number) => void;
    timeout: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
  } = defaultScheduler,
): StreamBatch {
  let queue: StreamDelta[] = [];
  let frame: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clear = () => {
    if (frame !== null) scheduler.cancelFrame(frame);
    if (timer !== null) scheduler.clearTimeout(timer);
    frame = null;
    timer = null;
  };
  const flush = () => {
    clear();
    if (queue.length === 0) return;
    const batch = queue;
    queue = [];
    apply(batch);
  };
  return {
    push(delta) {
      queue.push(delta);
      if (queue.length >= STREAM_BATCH_MAX) {
        flush();
        return;
      }
      if (frame === null && timer === null) {
        frame = scheduler.frame(flush);
        timer = scheduler.timeout(flush, STREAM_BATCH_MS);
      }
    },
    flush,
    cancel() {
      clear();
      queue = [];
    },
  };
}

const defaultScheduler = {
  frame: (cb: () => void) =>
    typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : null,
  cancelFrame: (id: number) => {
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
  },
  timeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
  clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
};
