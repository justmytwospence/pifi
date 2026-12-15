import type { AutomationBatch, AutomationBatchSummary } from "@pifi/protocol";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { apiGet, isApiError } from "../../sync/api";
import { useVisiblePoll } from "./items";

/*
 * Coordinated batches (one planning pass for one project) are read over REST, not synced. One
 * module-level cache of the summaries serves the nav badge, the Attention page and the Batches
 * list: a single request, one visible 30 second refresh, and every subscriber updates together.
 * The cache loads only while something asks for it (`enabled`), so a coordinator without
 * coordinated work is never polled for batches.
 */

export const BATCHES_REFRESH_MS = 30_000;

/** True for "this endpoint does not exist on this coordinator" (an older one). */
export function isMissingBatches(e: unknown): boolean {
  return isApiError(e) && (e.status === 404 || e.status === 405 || e.status === 501);
}

export type BatchesStatus = "idle" | "loading" | "done" | "error" | "unsupported";

export interface BatchesSnapshot {
  batches: AutomationBatchSummary[];
  status: BatchesStatus;
  error: unknown;
}

const EMPTY: BatchesSnapshot = { batches: [], status: "idle", error: null };

let snapshot: BatchesSnapshot = EMPTY;
const listeners = new Set<() => void>();
/** How many mounted components want the summaries loaded. */
let interest = 0;
let timer: number | null = null;
let inflight: { seq: number; promise: Promise<void>; ctrl: AbortController } | null = null;
/** A refresh was asked for while one was in flight: it starts again once that one ends. */
let again = false;
/** Each request's number, so a response that a newer request or a reset outdated is dropped. */
let seq = 0;

function set(next: BatchesSnapshot) {
  snapshot = next;
  for (const l of listeners) l();
}

/** A request ended: the next one starts when a refresh was asked for meanwhile. */
function finished(mine: number) {
  if (inflight?.seq !== mine) return;
  inflight = null;
  if (again && interest > 0) {
    again = false;
    void refreshBatches();
  }
}

/**
 * Loads the batch summaries now. A request in flight is shared; a refresh asked for meanwhile
 * runs once more when it ends, so a change that happened after it started is not missed.
 */
export function refreshBatches(): Promise<void> {
  if (inflight) {
    again = true;
    return inflight.promise;
  }
  const mine = ++seq;
  const ctrl = new AbortController();
  const current = () => mine === seq && !ctrl.signal.aborted;
  const promise = (async () => {
    try {
      if (snapshot.status === "idle") set({ ...snapshot, status: "loading" });
      const res = await apiGet<{ batches?: AutomationBatchSummary[] }>(
        "/api/automations/batches",
        undefined,
        ctrl.signal,
      );
      if (!current()) return;
      set({
        batches: Array.isArray(res?.batches) ? res.batches : [],
        status: "done",
        error: null,
      });
    } catch (e) {
      if (!current()) return;
      if (isMissingBatches(e)) set({ batches: [], status: "unsupported", error: e });
      // A failed refresh keeps what was shown.
      else if (snapshot.status === "done") return;
      else set({ batches: [], status: "error", error: e });
    } finally {
      finished(mine);
    }
  })();
  inflight = { seq: mine, promise, ctrl };
  return promise;
}

/** Registers a wish to have the summaries loaded; the returned function withdraws it. */
function want(): () => void {
  interest += 1;
  if (interest === 1) {
    void refreshBatches();
    timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshBatches();
    }, BATCHES_REFRESH_MS);
  }
  return () => {
    interest -= 1;
    if (interest === 0 && timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => snapshot;

/** Forgets everything the cache holds (tests). */
export function resetBatches() {
  inflight?.ctrl.abort();
  inflight = null;
  again = false;
  seq += 1;
  snapshot = EMPTY;
  for (const l of listeners) l();
}

/**
 * The batch summaries, shared. `enabled` says whether this component needs them at all (a
 * badge with no automation work does not); `refreshKey` asks for a fresh read when the records
 * that decide a batch's state (attention, decision and task ids) change.
 */
export function useBatches(
  options: { enabled?: boolean; refreshKey?: string } = {},
): BatchesSnapshot & { refresh(): void } {
  const { enabled = true, refreshKey = "" } = options;
  const s = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => (enabled ? want() : undefined), [enabled]);
  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is what triggers the read
  useEffect(() => {
    // The subscription's own first load covers the first render.
    if (first.current) {
      first.current = false;
      return;
    }
    if (enabled) void refreshBatches();
  }, [refreshKey]);
  const refresh = useCallback(() => void refreshBatches(), []);
  return enabled ? { ...s, refresh } : { ...EMPTY, refresh };
}

export type BatchState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; batch: AutomationBatch }
  | { status: "error"; error: unknown }
  | { status: "unsupported" }
  | { status: "missing" };

/**
 * The selected batch in full (`GET /api/automations/batches/:id`), again every 30 seconds while
 * visible and whenever `refreshKey` changes. A newer request replaces one in flight; a new
 * selection starts from loading, and an answer for another selection is dropped.
 */
export function useBatch(
  seedId: string | null,
  refreshKey = "",
): { state: BatchState; reload: () => void } {
  const [state, setState] = useState<{ key: string | null; value: BatchState }>({
    key: null,
    value: { status: "loading" },
  });
  const inflight = useRef<AbortController | null>(null);
  const current = useRef(seedId);
  current.current = seedId;

  const load = useCallback(async () => {
    const id = current.current;
    inflight.current?.abort();
    if (!id) return;
    const ctrl = new AbortController();
    inflight.current = ctrl;
    const fresh = () => !ctrl.signal.aborted && inflight.current === ctrl && current.current === id;
    try {
      const res = await apiGet<{ batch?: AutomationBatch }>(
        `/api/automations/batches/${encodeURIComponent(id)}`,
        undefined,
        ctrl.signal,
      );
      if (!fresh()) return;
      setState({
        key: id,
        value: res?.batch ? { status: "done", batch: res.batch } : { status: "missing" },
      });
    } catch (e) {
      if (!fresh()) return;
      setState((s) => {
        // 404 is an unknown seed (or a coordinator without the route); 405 and 501 only the latter.
        if (isApiError(e) && e.status === 404) return { key: id, value: { status: "missing" } };
        if (isMissingBatches(e)) return { key: id, value: { status: "unsupported" } };
        // A failed refresh keeps the batch that was shown for this selection.
        if (s.key === id && s.value.status === "done") return s;
        return { key: id, value: { status: "error", error: e } };
      });
    }
  }, []);
  useVisiblePoll(() => void load(), `${seedId ?? ""}|${refreshKey}`);
  useEffect(() => () => inflight.current?.abort(), []);

  return {
    state: !seedId
      ? { status: "idle" }
      : state.key === seedId
        ? state.value
        : { status: "loading" },
    reload: () => void load(),
  };
}
