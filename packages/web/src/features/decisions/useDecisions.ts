import type { DecisionRequest } from "@pifi/protocol";
import { useCallback, useSyncExternalStore } from "react";
import { apiGet, apiPost } from "../../sync/api";

/*
 * Decision requests are fetched over REST, not synced. One module-level cache serves every
 * component on the page: a single request and poll, and all of them update after an answer.
 */

export const DECISIONS_REFRESH_MS = 30_000;

interface Snapshot {
  decisions: DecisionRequest[];
  loading: boolean;
  error: string | null;
}

let snapshot: Snapshot = { decisions: [], loading: true, error: null };
const listeners = new Set<() => void>();
let timer: number | null = null;
let inflight: { seq: number; promise: Promise<void> } | null = null;
/** Each request's number, so a response that a newer request or an answer outdated is dropped. */
let seq = 0;
/** The last request number started before the latest answer in this tab. */
let answeredAt = 0;
/**
 * Ids answered in this tab, with the last request number started before the answer: they stay
 * hidden until a response that started after the answer no longer lists them open and awake.
 */
const answered = new Map<string, number>();

function set(next: Snapshot) {
  snapshot = next;
  for (const l of listeners) l();
}

/** A response's list without what this tab answered since that response's request started. */
function settle(decisions: DecisionRequest[], started: number): DecisionRequest[] {
  for (const [id, at] of answered) {
    if (started <= at) continue;
    const d = decisions.find((x) => x.id === id);
    if (!d || isSnoozed(d)) answered.delete(id);
  }
  return decisions.filter((d) => !answered.has(d.id) || isSnoozed(d));
}

/**
 * Loads the open decision requests now. A request in flight is shared, unless it started before
 * the latest answer: its response would bring the answered request back, so a new one starts.
 */
export function refreshDecisions(): Promise<void> {
  if (inflight && inflight.seq > answeredAt) return inflight.promise;
  const mine = ++seq;
  const current = () => mine === seq && mine > answeredAt;
  const promise = (async () => {
    try {
      const res = await apiGet<{ decisions: DecisionRequest[] }>("/api/decisions", {
        state: "open",
      });
      if (!current()) return;
      set({
        decisions: settle(Array.isArray(res?.decisions) ? res.decisions : [], mine),
        loading: false,
        error: null,
      });
    } catch (e) {
      if (!current()) return;
      set({
        ...snapshot,
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      if (inflight?.seq === mine) inflight = null;
    }
  })();
  inflight = { seq: mine, promise };
  return promise;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refreshDecisions();
    timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshDecisions();
    }, DECISIONS_REFRESH_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };
}

const getSnapshot = () => snapshot;

/** Forgets everything the cache holds (tests). */
export function resetDecisions() {
  snapshot = { decisions: [], loading: true, error: null };
  inflight = null;
  answeredAt = seq;
  answered.clear();
}

/** Open decision requests, snoozed ones included, polled while the page is visible. */
export function useOpenDecisions(): {
  decisions: DecisionRequest[];
  loading: boolean;
  error: string | null;
  refresh(): void;
} {
  const s = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const refresh = useCallback(() => void refreshDecisions(), []);
  return { decisions: s.decisions, loading: s.loading, error: s.error, refresh };
}

/** One request from the shared list; null when it is not there (answered, withdrawn or unknown). */
export function useDecision(id: string | null): DecisionRequest | null {
  const { decisions } = useOpenDecisions();
  return id ? (decisions.find((d) => d.id === id) ?? null) : null;
}

/** Whether a request is hidden by a snooze that has not run out. */
export function isSnoozed(d: DecisionRequest, now = Date.now()): boolean {
  return !!d.snoozedUntil && Date.parse(d.snoozedUntil) > now;
}

/**
 * Posts an answer, puts the result in the shared list at once, and reloads it. A request that
 * was already answered (409) is hidden too, and the list reloaded, before the error is thrown.
 */
export async function answerDecision(
  id: string,
  body: { choice: string; hours?: number },
): Promise<DecisionRequest> {
  let updated: DecisionRequest;
  try {
    updated = await apiPost<DecisionRequest>(
      `/api/decisions/${encodeURIComponent(id)}/answer`,
      body,
    );
  } catch (e) {
    if ((e as { status?: number } | null)?.status === 409) {
      markAnswered(id, null);
      void refreshDecisions();
    }
    throw e;
  }
  markAnswered(id, updated && typeof updated === "object" && "id" in updated ? updated : null);
  void refreshDecisions();
  return updated;
}

/** Whatever is in flight was asked before the answer: its response is dropped. */
function markAnswered(id: string, updated: DecisionRequest | null) {
  answeredAt = seq;
  if (updated?.state !== "open") answered.set(id, seq);
  set({
    ...snapshot,
    decisions:
      updated?.state === "open"
        ? snapshot.decisions.map((d) => (d.id === id ? updated : d))
        : snapshot.decisions.filter((d) => d.id !== id),
  });
}
