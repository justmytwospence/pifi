/**
 * Each session's workspace state (`workspace.ts`), kept in memory for this page: what was focused
 * beside its conversation, so coming back to a session or closing a view returns to where the
 * person was. Nothing here is persisted or put in history entries; sign-out forgets it all.
 */
import { useCallback, useEffect, useMemo } from "react";
import { create } from "zustand";
import { useSyncStore } from "../../sync/store";
import type { InspectorTab } from "./context";
import { useDocuments, useSessionDocuments } from "./documents";
import {
  canGoBack,
  canGoForward,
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

export const useWorkspaceStore = create<WorkspaceStore>()((set) => ({
  sessions: {},
  dispatch: (sessionId, action) =>
    set((st) => {
      const prev = st.sessions[sessionId] ?? INITIAL_WORKSPACE;
      const next = moveWorkspace(prev, action);
      return next === prev ? st : { sessions: { ...st.sessions, [sessionId]: next } };
    }),
  clear: () => set({ sessions: {} }),
}));

// Sign-out resets the sync store (`hydrated` falls): the workspace and its open documents go too.
useSyncStore.subscribe((s, prev) => {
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
  open(focus: WorkspaceFocus): void;
  close(focus?: WorkspaceFocus): void;
  /** Step through what was shown; returns what shows now, for the layout to reveal. */
  back(): WorkspaceFocus;
  forward(): WorkspaceFocus;
  canBack: boolean;
  canForward: boolean;
  reset(): void;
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
  const reconciled = useMemo(
    () =>
      moveWorkspace(stored, {
        type: "reconcile",
        available: { tabs: available, documents, steps },
      }),
    [stored, tabsKey, documents, stepsKey],
  );
  useEffect(() => {
    if (reconciled !== stored)
      dispatch(sessionId, {
        type: "reconcile",
        available: { tabs: tabsKey.split("\n") as InspectorTab[], documents, steps },
      });
  }, [reconciled, stored, dispatch, sessionId, tabsKey, documents, steps]);

  // The documents store's active document is the document focus.
  const active = docs.active;
  useEffect(() => {
    const st = useWorkspaceStore.getState().sessions[sessionId] ?? INITIAL_WORKSPACE;
    if (active !== null)
      dispatch(sessionId, { type: "open", focus: { kind: "document", id: active } });
    else if (st.focus.kind === "document") {
      // Put away with its tab still open: Back returns to it. Closed: it leaves the history.
      const id = st.focus.id;
      const kept = useDocuments.getState().sessions[sessionId]?.docs.some((d) => d.id === id);
      dispatch(sessionId, kept ? { type: "open", focus: PRIMARY } : { type: "close" });
    }
  }, [active, dispatch, sessionId]);

  // `?tab=` wins over the remembered focus, once per navigation.
  const requestKey = request ? `${request.tab}:${request.key}` : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: applied once per request key
  useEffect(() => {
    if (request)
      dispatch(sessionId, { type: "open", focus: { kind: "inspector", tab: request.tab } });
  }, [requestKey, sessionId]);

  const open = useCallback(
    (focus: WorkspaceFocus) => dispatch(sessionId, { type: "open", focus }),
    [dispatch, sessionId],
  );
  const close = useCallback(
    (focus?: WorkspaceFocus) =>
      dispatch(sessionId, focus ? { type: "close", focus } : { type: "close" }),
    [dispatch, sessionId],
  );
  const back = useCallback(() => stepWorkspace(sessionId, "back"), [sessionId]);
  const forward = useCallback(() => stepWorkspace(sessionId, "forward"), [sessionId]);
  const reset = useCallback(() => dispatch(sessionId, { type: "reset" }), [dispatch, sessionId]);
  return {
    state: reconciled,
    open,
    close,
    back,
    forward,
    canBack: canGoBack(reconciled),
    canForward: canGoForward(reconciled),
    reset,
  };
}

/**
 * One step back or forward, with the viewer following: a step onto a document shows it, and a step
 * back off one puts it away (its tab stays). The workspace moves first, so the documents store's
 * change finds the focus already there and adds nothing to the history.
 */
export function stepWorkspace(sessionId: string, dir: "back" | "forward"): WorkspaceFocus {
  const before = useWorkspaceStore.getState().sessions[sessionId] ?? INITIAL_WORKSPACE;
  useWorkspaceStore.getState().dispatch(sessionId, { type: dir });
  const { focus } = useWorkspaceStore.getState().sessions[sessionId] ?? INITIAL_WORKSPACE;
  const docs = useDocuments.getState();
  if (focus.kind === "document") docs.activate(sessionId, focus.id);
  else if (dir === "back" && before.focus.kind === "document") docs.activate(sessionId, null);
  return focus;
}

function stepKeys(s: WorkspaceState): string[] {
  return [s.focus, ...s.recent, ...s.forward].flatMap((f) => (f.kind === "steps" ? [f.key] : []));
}
