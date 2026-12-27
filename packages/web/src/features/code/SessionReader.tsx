import { X } from "lucide-react";
import type { ReactNode } from "react";
import { IconButton } from "../../components/ui/IconButton";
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
 * The session's one reader: a view, an open document or the steps of a run, one at a time. It is
 * the same at every width; `frame` says what surrounds it, and so which bar it needs of its own.
 */
export function SessionReader({
  ctx,
  frame,
  focus,
  title,
  surface,
  diff,
  history,
  onClose,
  setStepsTarget,
  children,
}: {
  ctx: SessionContext;
  frame: ReaderFrame;
  focus: WorkspaceFocus;
  title: string;
  surface: Surface;
  diff: WorkspaceDiff;
  history: WorkspaceHistoryProps;
  onClose: () => void;
  /** Where the transcript draws the steps it was asked for. */
  setStepsTarget: (el: HTMLElement | null) => void;
  /** The session's views (`Inspector`). */
  children: ReactNode;
}) {
  const sessionId = ctx.session.id;
  const docs = useSessionDocuments(sessionId);
  const viewing = focus.kind === "document";
  const stepping = focus.kind === "steps";
  return (
    <div data-testid="session-reader" className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-bg">
      {frame === "beside" && !viewing && !stepping && (
        <div className="flex h-11 min-w-0 shrink-0 items-center gap-1 border-b border-border px-1">
          <WorkspaceHistory {...history} />
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
          <IconButton label={`Close ${title}`} icon={<X className="size-4" />} onClick={onClose} />
        </div>
      )}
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
      <div className={viewing || stepping ? "hidden" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
        {children}
      </div>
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
