/**
 * Each session's workspace state (`workspace.ts`), kept in memory for this page: what was focused
 * beside its conversation, so coming back to a session or closing a view returns to where the
 * person was. Nothing here is persisted or put in history entries; sign-out forgets it all.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { create } from "zustand";
import { syncStore } from "../../sync/store";
import type { InspectorTab } from "./context";
import { useDocuments, useSessionDocuments } from "./documents";
import {
  canGoBack,
  canGoForward,
  focusKey,
  INITIAL_WORKSPACE,
  moveWorkspace,
  PRIMARY,
  type WorkspaceAction,
  type WorkspaceFocus,
  type WorkspaceState,
} from "./workspace";

interface WorkspaceStore {
  sessions: Record<string, WorkspaceState>;
  dispatch(sessionId: string, action: WorkspaceAction): void;
  clear(): void;
}

/**
 * What each session's reader opened since the conversation last had the place to itself, oldest
 * first (focus keys). Back out of a view returns along this trail, never to one put away earlier.
 */
const trails = new Map<string, string[]>();
/** The `?tab=` request each session applied last, so mounting it again does not repeat it. */
const applied = new Map<string, string>();

function follow(sessionId: string, state: WorkspaceState): void {
  if (state.focus.kind === "primary") {
    trails.delete(sessionId);
    return;
  }
  const key = focusKey(state.focus);
  const trail = trails.get(sessionId) ?? [];
  const at = trail.indexOf(key);
  trails.set(sessionId, at >= 0 ? trail.slice(0, at + 1) : [...trail, key]);
}

export const useWorkspaceStore = create<WorkspaceStore>()((set, get) => ({
  sessions: {},
  dispatch: (sessionId, action) => {
    const prev = get().sessions[sessionId] ?? INITIAL_WORKSPACE;
    const next = moveWorkspace(prev, action);
    if (next === prev) return;
    follow(sessionId, next);
    set((st) => ({ sessions: { ...st.sessions, [sessionId]: next } }));
  },
  clear: () => {
    trails.clear();
    applied.clear();
    set({ sessions: {} });
  },
}));

const stateOf = (sessionId: string): WorkspaceState =>
  useWorkspaceStore.getState().sessions[sessionId] ?? INITIAL_WORKSPACE;

/** Whether Back stays in the reader: the view before this one was opened in the same visit. */
export function canStepWithin(sessionId: string): boolean {
  const before = stateOf(sessionId).recent.at(-1);
  return !!before && (trails.get(sessionId) ?? []).includes(focusKey(before));
}

/** What shows once `focus` is over: the view it was opened from in this visit, else nothing. */
function without(
  state: WorkspaceState,
  focus: WorkspaceFocus,
  trail: readonly string[],
): WorkspaceState {
  const next = moveWorkspace(state, { type: "close", focus });
  return next.focus.kind === "primary" || trail.includes(focusKey(next.focus))
    ? next
    : moveWorkspace(next, { type: "open", focus: PRIMARY });
}

/** `focus` is over: return to the view it was opened from, or to the conversation. */
export function leaveFocus(sessionId: string, focus: WorkspaceFocus): void {
  const { dispatch } = useWorkspaceStore.getState();
  const trail = trails.get(sessionId) ?? [];
  dispatch(sessionId, { type: "close", focus });
  const now = stateOf(sessionId).focus;
  if (now.kind !== "primary" && !trail.includes(focusKey(now)))
    dispatch(sessionId, { type: "open", focus: PRIMARY });
}

/** Give the conversation its place back; what was shown stays in the history, its tabs open. */
export function showConversation(sessionId: string): void {
  // The workspace first: the documents store's change then finds nothing left to follow.
  useWorkspaceStore.getState().dispatch(sessionId, { type: "open", focus: PRIMARY });
  useDocuments.getState().activate(sessionId, null);
}

/** Close the sidebar. A document read beside it stays. */
export function closePanels(sessionId: string): void {
  useWorkspaceStore.getState().dispatch(sessionId, { type: "closePanels" });
}

// Sign-out resets the sync store (`hydrated` falls): the workspace and its open documents go too.
syncStore.subscribe((s, prev) => {
  if (prev.hydrated && !s.hydrated) {
    useWorkspaceStore.getState().clear();
    useDocuments.getState().clear();
  }
});

export interface WorkspaceRequest {
  /** An inspector tab asked for by the address (`?tab=`), once per location key. */
  tab: InspectorTab;
  key: string;
}

export interface Workspace {
  state: WorkspaceState;
  /** Show `focus`; anything but a document puts the open one away (its tab stays). */
  open(focus: WorkspaceFocus): void;
  /** Step through what was shown; returns what shows now, for the layout to reveal. */
  back(): WorkspaceFocus;
  forward(): WorkspaceFocus;
  canBack: boolean;
  canForward: boolean;
}

/**
 * A session's workspace. `available` names the inspector tabs it has now (from
 * `useInspectorTabs`); a focus on a tab, document or run that went away is reconciled before it is
 * shown. The documents store stays the authority for open files: when its active document changes
 * the workspace follows, recording only the id.
 */
export function useWorkspace(
  sessionId: string,
  available: readonly InspectorTab[],
  request: WorkspaceRequest | null,
  /** Where putting the shown document away leads: the conversation, or on a phone the file list. */
  putAway: WorkspaceFocus = PRIMARY,
): Workspace {
  const stored = useWorkspaceStore((s) => s.sessions[sessionId] ?? INITIAL_WORKSPACE);
  // A run's steps are the transcript's to know: it closes a fold's reader when the fold goes
  // (`StepsView`), so here every remembered one counts as present.
  const steps = useMemo(() => stepKeys(stored), [stored]);
  const dispatch = useWorkspaceStore((s) => s.dispatch);
  const docs = useSessionDocuments(sessionId);
  const documents = useMemo(() => docs.docs.map((d) => d.id), [docs.docs]);
  const tabsKey = available.join("\n");
  const stepsKey = steps.join("\n");
  // Derived synchronously, so nothing renders a view that went away; the store catches up below.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the joined lists
  const reconciled = useMemo(() => {
    const f = stored.focus;
    const closed = f.kind === "document" && !documents.includes(f.id);
    return moveWorkspace(closed ? without(stored, f, trails.get(sessionId) ?? []) : stored, {
      type: "reconcile",
      available: { tabs: available, documents, steps },
    });
  }, [stored, tabsKey, documents, stepsKey]);

  // The documents store's active document is the document focus; followed before the paint.
  const active = docs.active;
  const away = useRef(putAway);
  away.current = putAway;
  useLayoutEffect(() => {
    const st = stateOf(sessionId);
    if (active !== null)
      dispatch(sessionId, { type: "open", focus: { kind: "document", id: active } });
    else if (st.focus.kind === "document") {
      // Put away with its tab still open: Back returns to it. Closed: it leaves the history.
      const id = st.focus.id;
      const kept = useDocuments.getState().sessions[sessionId]?.docs.some((d) => d.id === id);
      if (kept) dispatch(sessionId, { type: "open", focus: away.current });
      else leaveFocus(sessionId, st.focus);
    }
  }, [active, dispatch, sessionId]);
  useEffect(() => {
    if (reconciled !== stored)
      dispatch(sessionId, {
        type: "reconcile",
        available: { tabs: tabsKey.split("\n") as InspectorTab[], documents, steps },
      });
  }, [reconciled, stored, dispatch, sessionId, tabsKey, documents, steps]);

  // `?tab=` wins over the remembered focus, once per navigation.
  const requestKey = request ? `${request.tab}:${request.key}` : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: applied once per request key
  useEffect(() => {
    if (!request || !requestKey || applied.get(sessionId) === requestKey) return;
    applied.set(sessionId, requestKey);
    openFocus(sessionId, { kind: "inspector", tab: request.tab });
  }, [requestKey, sessionId]);

  const open = useCallback((focus: WorkspaceFocus) => openFocus(sessionId, focus), [sessionId]);
  const back = useCallback(() => stepWorkspace(sessionId, "back"), [sessionId]);
  const forward = useCallback(() => stepWorkspace(sessionId, "forward"), [sessionId]);
  return {
    state: reconciled,
    open,
    back,
    forward,
    canBack: canGoBack(reconciled),
    canForward: canGoForward(reconciled),
  };
}

function openFocus(sessionId: string, focus: WorkspaceFocus): void {
  useWorkspaceStore.getState().dispatch(sessionId, { type: "open", focus });
  // A shown document left behind would not count as opened when it is picked again.
  if (focus.kind !== "document") useDocuments.getState().activate(sessionId, null);
}

/**
 * One step back or forward, with the viewer following: a step onto a document shows it, and a step
 * back off one puts it away (its tab stays). The workspace moves first, so the documents store's
 * change finds the focus already there and adds nothing to the history.
 */
export function stepWorkspace(sessionId: string, dir: "back" | "forward"): WorkspaceFocus {
  const before = stateOf(sessionId);
  useWorkspaceStore.getState().dispatch(sessionId, { type: dir });
  const { focus } = stateOf(sessionId);
  const docs = useDocuments.getState();
  if (focus.kind === "document") docs.activate(sessionId, focus.id);
  else if (before.focus.kind === "document") docs.activate(sessionId, null);
  return focus;
}

function stepKeys(s: WorkspaceState): string[] {
  return [s.focus, ...s.recent, ...s.forward].flatMap((f) => (f.kind === "steps" ? [f.key] : []));
}
