import { useMemo, useState } from "react";
import { useWorkspaceDiff } from "./Changes";
import { CodeContext, type InspectorTab, useCodeContext } from "./context";
import { DocumentTabs, DocumentView } from "./DocumentView";
import { type DocRef, useDocuments, useSessionDocuments, workspaceRelative } from "./documents";
import { FilesTab } from "./Files";
import type { SessionContext } from "./hooks";
import { useWorkspace } from "./useWorkspace";
import { WorkspaceHistory } from "./WorkspaceHistory";

/** What a phone's workspace can return to: its files. The other tabs are panels of their own. */
const AVAILABLE: readonly InspectorTab[] = ["changes", "files", "task"];

/**
 * A phone's Files panel: the same tree, search and viewer as the wide layout, one at a time. The
 * list stays mounted behind an open file, so it comes back with its search and place.
 */
export function MobileFiles({ ctx, active }: { ctx: SessionContext; active: boolean }) {
  const outer = useCodeContext();
  const sessionId = ctx.session.id;
  const docs = useSessionDocuments(sessionId);
  const diff = useWorkspaceDiff(ctx, "all", active);
  const workspace = useWorkspace(sessionId, AVAILABLE, null);
  const [reveal, setReveal] = useState<{ dir: string; nonce: number } | null>(null);
  const wsPath = ctx.workspace?.path ?? null;
  const context = useMemo(() => {
    const openDocument = (ref: DocRef, opts?: { pin?: boolean }) =>
      useDocuments.getState().open(sessionId, ref, opts?.pin ?? false);
    return {
      ...outer,
      openDocument,
      openFile: (path: string) =>
        openDocument({ kind: "file", path: workspaceRelative(path, wsPath) }),
      revealInFiles: (dir: string) => {
        setReveal({ dir, nonce: Date.now() });
        useDocuments.getState().activate(sessionId, null);
      },
    };
  }, [outer, sessionId, wsPath]);
  const viewing = docs.active !== null;
  return (
    <CodeContext.Provider value={context}>
      <div className="flex h-full min-h-0 min-w-0 flex-col">
        {docs.docs.length > 0 && (
          <div data-no-swipe className="flex shrink-0 items-center border-b border-border">
            <WorkspaceHistory
              canBack={workspace.canBack}
              canForward={workspace.canForward}
              onBack={workspace.back}
              onForward={workspace.forward}
            />
            <div className="min-w-0 flex-1">
              <DocumentTabs ctx={ctx} chat="chat" placement="panel" />
            </div>
          </div>
        )}
        <div
          className={
            viewing ? "hidden" : "min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain"
          }
        >
          <FilesTab ctx={ctx} diff={diff} reveal={reveal} />
        </div>
        {docs.docs.length > 0 && (
          // Code scrolls sideways here: the panel's swipe must not take the gesture.
          <div data-no-swipe className={viewing ? "flex min-h-0 min-w-0 flex-1" : "hidden"}>
            <DocumentView ctx={ctx} diff={diff} hidden={!viewing} />
          </div>
        )}
      </div>
    </CodeContext.Provider>
  );
}
