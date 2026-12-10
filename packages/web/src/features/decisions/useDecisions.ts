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
let inflight: Promise<void> | null = null;

function set(next: Snapshot) {
  snapshot = next;
  for (const l of listeners) l();
}

/** Loads the open decision requests now (one request at a time). */
export function refreshDecisions(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const res = await apiGet<{ decisions: DecisionRequest[] }>("/api/decisions", {
        state: "open",
      });
      set({
        decisions: Array.isArray(res?.decisions) ? res.decisions : [],
        loading: false,
        error: null,
      });
    } catch (e) {
      set({
        ...snapshot,
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      inflight = null;
    }
  })();
  return inflight;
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

/** Posts an answer, puts the result in the shared list at once, and reloads it. */
export async function answerDecision(
  id: string,
  body: { choice: string; hours?: number },
): Promise<DecisionRequest> {
  const updated = await apiPost<DecisionRequest>(
    `/api/decisions/${encodeURIComponent(id)}/answer`,
    body,
  );
  if (updated && typeof updated === "object" && "id" in updated) {
    set({
      ...snapshot,
      decisions:
        updated.state === "open"
          ? snapshot.decisions.map((d) => (d.id === id ? updated : d))
          : snapshot.decisions.filter((d) => d.id !== id),
    });
  }
  void refreshDecisions();
  return updated;
}
