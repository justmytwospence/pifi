import {
  newId,
  type WorkspaceAction,
  type WorkspaceActionRun,
  type WorkspaceActionState,
  type WorkspaceActionsResult,
} from "@pifi/protocol";
import { CircleStop, Play, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { ConfirmDialog } from "../../components/ui/Overlay";
import { PaneSection } from "../../components/ui/PropertyGrid";
import { ErrorState, LoadingState } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { formatDuration, formatRelative } from "../../lib/time";
import { errorMessage, isApiError } from "../../sync/api";
import { codeApi } from "./api";
import type { InspectorTab } from "./context";
import type { SessionContext } from "./hooks";
import { useWorkspaceTools } from "./useWorkspaceTools";

const POLL_MS = 2000;
const SECTION_ID = "pifi-quick-actions";

const STATE: Record<WorkspaceActionState, { label: string; tone: string }> = {
  running: { label: "Running", tone: "text-info" },
  succeeded: { label: "Succeeded", tone: "text-success" },
  failed: { label: "Failed", tone: "text-danger" },
  canceled: { label: "Canceled", tone: "text-muted" },
  timed_out: { label: "Timed out", tone: "text-danger" },
  interrupted: { label: "Interrupted", tone: "text-warning" },
};

/** Show Details at its Quick Actions, from the session's menu. */
export function openQuickActions(openInspector: ((t: InspectorTab) => void) | undefined): void {
  openInspector?.("task");
  // The tab may only mount now, or slide in on a phone.
  setTimeout(() => document.getElementById(SECTION_ID)?.scrollIntoView({ block: "start" }), 300);
}

/** Whether the page can be seen; what polls stops while it cannot. */
function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState !== "hidden");
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

interface Confirming {
  action: WorkspaceAction;
  /** One per confirmation, so confirming twice cannot run it twice. */
  requestId: string;
}

/**
 * The commands the owner of the host named for this project, run in this worktree. The host has
 * them in a file of its own; here one can only be reviewed, started, watched and stopped.
 */
export function QuickActions({ ctx }: { ctx: SessionContext }) {
  const ws = ctx.workspace;
  const { tools } = useWorkspaceTools(ctx);
  if (!ws || ctx.link !== "connected" || !tools) return null;
  return (
    <div id={SECTION_ID}>
      <PaneSection title="Quick Actions">
        {tools.actions ? (
          <Actions key={ws.id} ctx={ctx} workspaceId={ws.id} />
        ) : (
          <p className="text-xs text-muted">
            Not available on {ctx.hostName}. They need a current host agent, connected over HTTPS.
          </p>
        )}
      </PaneSection>
    </div>
  );
}

function Actions({ ctx, workspaceId }: { ctx: SessionContext; workspaceId: string }) {
  const [list, setList] = useState<WorkspaceActionsResult | null>(null);
  const [run, setRun] = useState<WorkspaceActionRun | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const visible = usePageVisible();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Ask the host for its list, each action with a confirmation good for the next few minutes. */
  const load = useCallback(async (): Promise<WorkspaceActionsResult | null> => {
    try {
      const r = await codeApi.actions(workspaceId);
      if (!mounted.current) return null;
      setList(r);
      setRun(r.latest);
      setError(null);
      return r;
    } catch (e) {
      if (mounted.current) setError(e);
      return null;
    }
  }, [workspaceId]);
  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  const runId = run?.state === "running" ? run.runId : null;
  useEffect(() => {
    if (!runId || !visible) return;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const r = await codeApi.actionStatus(workspaceId, runId, ac.signal);
        if (ac.signal.aborted) return;
        setRun(r);
        if (r.state !== "running") {
          setCanceling(false);
          return;
        }
      } catch (e) {
        if (ac.signal.aborted) return;
        // Forgotten by a host that restarted: its list says how the run ended.
        if (isApiError(e, "not_found")) {
          void load();
          return;
        }
      }
      timer = setTimeout(() => void poll(), POLL_MS);
    };
    timer = setTimeout(() => void poll(), POLL_MS);
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
  }, [runId, visible, workspaceId, load]);

  const review = async (id: string) => {
    setNotice(null);
    setPreparing(id);
    const fresh = await load();
    if (!mounted.current) return;
    setPreparing(null);
    const action = fresh?.actions.find((a) => a.id === id);
    if (action) setConfirming({ action, requestId: newId("run") });
    else if (fresh) setNotice("The host no longer has this action.");
  };

  const start = async () => {
    if (!confirming || starting) return;
    const { action, requestId } = confirming;
    setStarting(true);
    try {
      const { runId: id } = await codeApi.startAction(workspaceId, {
        id: action.id,
        digest: action.digest,
        requestId,
      });
      if (!mounted.current) return;
      setRun({
        runId: id,
        id: action.id,
        state: "running",
        startedAt: Date.now(),
        endedAt: null,
        exitCode: null,
        tail: "",
      });
    } catch (e) {
      if (!mounted.current) return;
      const unknown =
        !isApiError(e) || ["network", "http", "timeout", "host_unreachable"].includes(e.code);
      setNotice(
        unknown
          ? "The host did not answer, so it may have started. Check the last run before you run it again."
          : errorMessage(e),
      );
      // Never sent again from here: the list says whether a run began.
      void load();
    } finally {
      if (mounted.current) {
        setStarting(false);
        setConfirming(null);
      }
    }
  };

  const cancel = async () => {
    if (!runId) return;
    setCanceling(true);
    try {
      await codeApi.cancelAction(workspaceId, runId);
    } catch (e) {
      if (!mounted.current) return;
      setCanceling(false);
      setNotice(errorMessage(e));
    }
  };

  if (error !== null && !list)
    return (
      <ErrorState
        compact
        title="Could not read the actions"
        error={error}
        onRetry={() => void load()}
      />
    );
  if (!list) return <LoadingState label="Loading actions…" />;
  const labelOf = (id: string) => list.actions.find((a) => a.id === id)?.label ?? id;

  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      {list.problem && (
        <p role="alert" className="text-xs text-warning">
          {list.problem}
        </p>
      )}
      {list.actions.length === 0 && !list.problem && (
        <p className="text-xs text-muted">
          None yet. Name commands for project{" "}
          <code className="font-mono select-all">{ctx.project?.id ?? "this project"}</code> in{" "}
          <code className="font-mono">quick-actions.json</code>, in the host agent's state directory
          on {ctx.hostName}.
        </p>
      )}
      {list.actions.length > 0 && (
        <ul className="flex min-w-0 flex-col">
          {list.actions.map((a) => (
            <li key={a.id} className="flex min-h-9 min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate">{a.label}</span>
                <span className="block truncate font-mono text-xs text-muted" title={a.command}>
                  {a.command}
                </span>
              </span>
              <Button
                size="sm"
                icon={<Play className="size-3.5" />}
                aria-label={`Run ${a.label}`}
                disabled={!!runId || starting}
                busy={preparing === a.id}
                onClick={() => void review(a.id)}
              >
                Run
              </Button>
            </li>
          ))}
        </ul>
      )}
      {notice && (
        <p role="alert" className="text-xs text-warning">
          {notice}
        </p>
      )}
      {run && (
        <section
          aria-label="Last run"
          className="flex min-w-0 flex-col gap-1 rounded-lg border border-border p-2"
        >
          <div className="flex min-w-0 items-center gap-2 text-xs">
            <span className="min-w-0 flex-1 truncate font-medium">{labelOf(run.id)}</span>
            <span role="status" className={cn("shrink-0 font-medium", STATE[run.state].tone)}>
              {canceling && run.state === "running" ? "Canceling…" : STATE[run.state].label}
              {run.exitCode !== null && ` · exit ${run.exitCode}`}
            </span>
            {run.state === "running" ? (
              <IconButton
                size="sm"
                label="Cancel this run"
                icon={<CircleStop className="size-4" />}
                disabled={canceling}
                onClick={() => void cancel()}
              />
            ) : (
              <IconButton
                size="sm"
                label="Refresh actions"
                icon={<RefreshCw className="size-3.5" />}
                onClick={() => void load()}
              />
            )}
          </div>
          <p className="text-xs text-muted">
            {run.state === "running"
              ? `For ${formatDuration(Date.now() - run.startedAt)}`
              : run.endedAt !== null
                ? `${formatRelative(new Date(run.endedAt).toISOString())}, after ${formatDuration(run.endedAt - run.startedAt)}`
                : `Started ${formatRelative(new Date(run.startedAt).toISOString())}`}
            {run.state === "interrupted" &&
              ". The host agent stopped while it ran: what it did is not known."}
          </p>
          {run.tail && (
            <section aria-label="Output" className="min-w-0">
              <pre
                // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs the keyboard
                tabIndex={0}
                className="max-h-72 min-w-0 overflow-auto overscroll-contain rounded bg-surface-2 p-2 font-mono text-xs whitespace-pre-wrap break-words"
              >
                {run.tail}
              </pre>
            </section>
          )}
        </section>
      )}
      <ConfirmDialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        title={`Run ${confirming?.action.label ?? ""}?`}
        description="Runs code from this checkout as the host user."
        confirmLabel="Run"
        danger={false}
        busy={starting}
        onConfirm={() => void start()}
      >
        {confirming && (
          <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
            <dt className="text-muted">Command</dt>
            <dd>
              <pre className="max-h-40 overflow-auto rounded bg-surface-2 px-2 py-1 font-mono text-xs whitespace-pre-wrap break-words">
                {confirming.action.command}
              </pre>
            </dd>
            <dt className="text-muted">Host</dt>
            <dd className="break-words">{ctx.hostName}</dd>
            <dt className="text-muted">Worktree</dt>
            <dd className="font-mono text-xs leading-5 break-all">{ctx.workspace?.path}</dd>
            <dt className="text-muted">Branch</dt>
            <dd className="font-mono text-xs leading-5 break-all">
              {ctx.workspace?.branch ?? "detached"}
            </dd>
            <dt className="text-muted">Time limit</dt>
            <dd>{formatDuration(confirming.action.timeoutSeconds * 1000)}</dd>
          </dl>
        )}
      </ConfirmDialog>
    </div>
  );
}
