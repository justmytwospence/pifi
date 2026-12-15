import type { AutomationBatchSummary, Task } from "@pifi/protocol";
import { Layers } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ROUTES } from "../../app/routes";
import { cn } from "../../lib/cn";
import { apiGet } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { batchTitle } from "./BatchOverview";
import { isMissingBatches, useBatches } from "./useBatches";

/*
 * Where an automation-created session or task comes from: the automation run (the coordinated
 * planning pass) that created it. A run is found among the shared summaries by the task's exact
 * item ID; a run that is not among them (an old finished one) is asked for once by that item over
 * REST, for the open session or task only, never for every row. Anything that is not exactly a
 * member of a run keeps the old link to the automation's settings, and manual work shows nothing.
 */

/** The run page, on its overview, with the change the link came from highlighted. */
export function runLink(seedId: string, fromItemId?: string | null): string {
  const base = `${ROUTES.batch(seedId)}?view=overview`;
  return fromItemId ? `${base}&from=${encodeURIComponent(fromItemId)}` : base;
}

type Member = { status: "done"; batch: AutomationBatchSummary | null } | { status: "failed" };

/** Answers kept for a while, so the header and the details of one session ask once. */
const NEGATIVE_MS = 30_000;
const known = new Map<string, { member: Member; at: number }>();
const inflight = new Map<
  string,
  { promise: Promise<Member>; ctrl: AbortController; refs: number }
>();

/** Forgets what was asked (tests). */
export function resetRunOrigin() {
  for (const f of inflight.values()) f.ctrl.abort();
  inflight.clear();
  known.clear();
}

function cached(itemId: string): Member | null {
  const hit = known.get(itemId);
  if (!hit) return null;
  if (hit.member.status === "done" && hit.member.batch) return hit.member;
  if (Date.now() - hit.at < NEGATIVE_MS) return hit.member;
  known.delete(itemId);
  return null;
}

/** One request for an item's run, shared by every component that asks while it is in flight. */
function request(itemId: string): { promise: Promise<Member>; release: () => void } {
  let f = inflight.get(itemId);
  if (!f) {
    const ctrl = new AbortController();
    const promise = apiGet<{ batch?: AutomationBatchSummary | null }>(
      `/api/automations/items/${encodeURIComponent(itemId)}/batch`,
      undefined,
      ctrl.signal,
    )
      .then((res): Member => ({ status: "done", batch: res?.batch ?? null }))
      .catch((e): Member => {
        if (isMissingBatches(e)) return { status: "done", batch: null };
        return { status: "failed" };
      })
      .then((member) => {
        if (!ctrl.signal.aborted) known.set(itemId, { member, at: Date.now() });
        if (inflight.get(itemId)?.ctrl === ctrl) inflight.delete(itemId);
        return member;
      });
    f = { promise, ctrl, refs: 0 };
    inflight.set(itemId, f);
  }
  f.refs += 1;
  const mine = f;
  return {
    promise: mine.promise,
    release: () => {
      mine.refs -= 1;
      if (mine.refs <= 0) {
        mine.ctrl.abort();
        if (inflight.get(itemId) === mine) inflight.delete(itemId);
      }
    },
  };
}

/** The run (summary) a task's automation work belongs to, when it exactly does. */
export function useRunOrigin(task: Task | null | undefined, sessionId?: string | null) {
  const origin = task?.origin.kind === "automation" ? task.origin : null;
  const itemId = origin?.itemId ?? null;
  const { batches, status } = useBatches({ enabled: !!origin });
  const listed = origin
    ? batches.find(
        (b) =>
          b.automationId === origin.automationId &&
          b.projectId === task?.projectId &&
          ((itemId && b.memberIds.includes(itemId)) ||
            (!itemId &&
              (b.taskIds.includes(task?.id ?? "") ||
                (!!sessionId && b.sessionIds.includes(sessionId))))),
      )
    : undefined;
  const listLoaded = status === "done" || status === "error";
  const [asked, setAsked] = useState<{ itemId: string; member: Member } | null>(null);
  const lookup = !!itemId && !listed && listLoaded;
  useEffect(() => {
    if (!lookup || !itemId) return;
    const hit = cached(itemId);
    if (hit) {
      setAsked({ itemId, member: hit });
      return;
    }
    let current = true;
    const { promise, release } = request(itemId);
    void promise.then((member) => {
      // An answer for another item, or after this one went away, is dropped.
      if (current) setAsked({ itemId, member });
    });
    return () => {
      current = false;
      release();
    };
  }, [lookup, itemId]);
  const fetched =
    lookup && asked?.itemId === itemId && asked.member.status === "done"
      ? asked.member.batch
      : null;
  // The answer must be this very automation's run, holding this very item.
  const verified =
    fetched &&
    origin &&
    fetched.automationId === origin.automationId &&
    itemId &&
    fetched.memberIds.includes(itemId)
      ? fetched
      : null;
  return { origin, itemId, batch: listed ?? verified ?? null };
}

/**
 * One breadcrumb: `Run: uplft workdays · Dec 15, 11:12 AM`, or the compact `View run`, linking to
 * the run overview with this change highlighted. Without an exact run it links to the
 * automation's settings as before; manual work shows nothing.
 */
export function RunOrigin({
  task,
  sessionId,
  compact = false,
  className,
}: {
  task: Task | null | undefined;
  sessionId?: string | null;
  compact?: boolean;
  className?: string;
}) {
  const { origin, itemId, batch } = useRunOrigin(task, sessionId);
  const automationName = useSyncStore((st) =>
    origin ? (st.automations[origin.automationId]?.name ?? null) : null,
  );
  if (!origin) return null;
  if (batch) {
    const title = `Run: ${batchTitle(batch)}`;
    return (
      <Link
        to={runLink(batch.id, itemId)}
        data-testid="run-origin"
        title={compact ? title : `Started by this automation run: ${title}`}
        aria-label={compact ? `View run. ${title}` : undefined}
        className={cn(
          "inline-flex min-w-0 shrink items-center gap-1 truncate rounded-full border border-border px-2 py-0.5 text-xs text-muted hover:text-text",
          className,
        )}
      >
        <Layers aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 truncate">{compact ? "View run" : title}</span>
      </Link>
    );
  }
  if (!automationName) return null;
  return (
    <Link
      to={ROUTES.automation(origin.automationId)}
      data-testid="started-by-automation"
      title={`Started by the automation ${automationName}`}
      className={cn(
        "min-w-0 shrink truncate rounded-full border border-border px-2 py-0.5 text-xs text-muted hover:text-text",
        className,
      )}
    >
      Automation: {automationName}
    </Link>
  );
}
