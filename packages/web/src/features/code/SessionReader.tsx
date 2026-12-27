import type { WorkspaceDiff } from "./Changes";
import { DocumentTabs, DocumentView } from "./DocumentView";
import { useDocuments, useSessionDocuments } from "./documents";
import type { SessionContext } from "./hooks";
import type { ReaderFrame } from "./sessionLayout";
import type { Surface } from "./surface";
import { WorkspaceBoundary } from "./WorkspaceBoundary";
import { WorkspaceHistory, type WorkspaceHistoryProps } from "./WorkspaceHistory";
import type { WorkspaceFocus } from "./workspace";

/**
 * The session's reader: an open document or the steps of a run, one at a time (its views are in
 * the sidebar). It is the same at every width; `frame` says what surrounds it, and so which bar it
 * needs of its own.
 */
export function SessionReader({
  ctx,
  frame,
  focus,
  surface,
  diff,
  history,
  setStepsTarget,
}: {
  ctx: SessionContext;
  frame: ReaderFrame;
  focus: WorkspaceFocus;
  surface: Surface;
  diff: WorkspaceDiff;
  history: WorkspaceHistoryProps;
  /** Where the transcript draws the steps it was asked for. */
  setStepsTarget: (el: HTMLElement | null) => void;
}) {
  const sessionId = ctx.session.id;
  const docs = useSessionDocuments(sessionId);
  const viewing = focus.kind === "document";
  const stepping = focus.kind === "steps";
  return (
    <div data-testid="session-reader" className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-bg">
      {viewing && (frame === "beside" || frame === "page") && (
        <div className="flex min-w-0 shrink-0 items-center border-b border-border bg-surface">
          <WorkspaceHistory {...history} />
          <div className="min-w-0 flex-1">
            <DocumentTabs
              ctx={ctx}
              chat={surface}
              placement={frame === "page" ? "panel" : "beside"}
            />
          </div>
        </div>
      )}
      {docs.docs.length > 0 && (
        <div className={viewing ? "flex min-h-0 min-w-0 flex-1" : "hidden"}>
          <WorkspaceBoundary
            identity={`${sessionId}:viewer`}
            onClose={() => useDocuments.getState().closeAll(sessionId)}
          >
            <DocumentView ctx={ctx} diff={diff} hidden={!viewing} />
          </WorkspaceBoundary>
        </div>
      )}
      <div
        ref={setStepsTarget}
        data-testid="steps-target"
        className={stepping ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}
      />
    </div>
  );
}
