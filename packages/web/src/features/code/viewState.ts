/**
 * Where a reader was in a session's views, kept for the life of the page: a change of shell (phone
 * to wide) mounts every view again, and this brings back the place and the searches. Session ids,
 * row keys and typed text only. The sessions used longest ago are forgotten, and all of them on
 * sign-out.
 */
import { useCallback, useRef, useState } from "react";
import { useSyncStore } from "../../sync/store";

export const VIEW_STATE_SESSIONS = 50;
const QUERY_MAX = 500;

/** A transcript position above the bottom, by row keys rather than pixels from the top. */
export interface ReadingPlace {
  /** The first row in view, then the rows before it in case it is gone. */
  keys: string[];
  /** The first row's top, from the scroller's top. */
  offset: number;
  /** The last row there was when the reader left the bottom, for the unseen count. */
  baseline: string | null;
}

export interface FilesSearch {
  mode: "name" | "contents";
  filter: string;
  changedOnly: boolean;
}

export interface ViewState {
  /** Absent while the transcript follows the bottom. */
  place?: ReadingPlace | undefined;
  /** The `?interaction=` arrival already scrolled to. */
  focused?: string;
  tools?: string;
  files?: FilesSearch;
  folders?: Set<string>;
  contents?: { query: string; caseSensitive: boolean };
  /** The breadcrumb request the file tree last opened for. */
  revealed?: number;
}

const kept = new Map<string, ViewState>();

export function readViewState(sessionId: string): ViewState {
  return kept.get(sessionId) ?? {};
}

export function keepViewState(sessionId: string, patch: Partial<ViewState>): void {
  const next = { ...readViewState(sessionId), ...patch };
  if (next.tools !== undefined) next.tools = next.tools.slice(0, QUERY_MAX);
  if (next.files) next.files = { ...next.files, filter: next.files.filter.slice(0, QUERY_MAX) };
  if (next.contents)
    next.contents = { ...next.contents, query: next.contents.query.slice(0, QUERY_MAX) };
  // Insertion order is the order of use.
  kept.delete(sessionId);
  kept.set(sessionId, next);
  for (const id of kept.keys()) {
    if (kept.size <= VIEW_STATE_SESSIONS) break;
    kept.delete(id);
  }
}

export function clearViewState(): void {
  kept.clear();
}

// Sign-out and a revoked device reset the store: unhydrated, with a new and empty session map.
useSyncStore.subscribe((s, prev) => {
  if (!s.hydrated && s.sessions !== prev.sessions && Object.keys(s.sessions).length === 0) {
    clearViewState();
  }
});

/** `useState` that a new mount for the same session starts from. */
export function useKeptState<K extends "tools" | "files" | "folders" | "contents">(
  sessionId: string,
  slot: K,
  initial: NonNullable<ViewState[K]>,
) {
  type Value = NonNullable<ViewState[K]>;
  const read = () => ({
    sessionId,
    value: (readViewState(sessionId)[slot] as Value | undefined) ?? initial,
  });
  const [state, setState] = useState(read);
  let current = state;
  if (state.sessionId !== sessionId) {
    current = read();
    setState(current);
  }
  const latest = useRef(current);
  latest.current = current;
  const set = useCallback(
    (next: Value | ((value: Value) => Value)) => {
      const value = typeof next === "function" ? next(latest.current.value) : next;
      latest.current = { sessionId, value };
      keepViewState(sessionId, { [slot]: value });
      setState(latest.current);
    },
    [sessionId, slot],
  );
  return [current.value, set] as const;
}
