import type { AutomationBatchGroup, AutomationBatchSummary, AutomationItem } from "@pifi/protocol";
import { Fragment, type ReactNode } from "react";
import { Link } from "react-router";
import { ROUTES } from "../../app/routes";
import { Badge } from "../../components/ui/Badge";
import { Button, buttonClasses } from "../../components/ui/Button";
import { ErrorState, LoadingState } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { useSyncStore } from "../../sync/store";
import { itemGroup, itemLabel, itemStatus } from "./items";
import type { BatchState } from "./useBatches";

/*
 * One planning pass for one project, as one overview: what the planner decided, which changes
 * started and what the rest waits for. The Batches page shows it full width; Attention shows the
 * same overview beside the one request being answered. Everything comes from the coordinator's
 * snapshot, never from an issue's title or a notification's words.
 */

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Dec 15, 9:34 AM": the local date and time a batch started (never a poll date or an issue). */
export function batchStart(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** "uplft workdays · Dec 15, 9:34 AM": how a batch is named everywhere. */
export function batchTitle(b: Pick<AutomationBatchSummary, "automationName" | "startedAt">) {
  return `${b.automationName} · ${batchStart(b.startedAt)}`;
}

/** "9 issues · 9 proposed changes · 1 assessed · 8 queued", or "Planning 9 issues" before any proposal. */
export function batchCountsLine(b: AutomationBatchSummary): string {
  if (b.changeCount === 0 && b.phase === "planning")
    return `Planning ${plural(b.issueCount, "issue", "issues")}`;
  return [
    plural(b.issueCount, "issue", "issues"),
    plural(b.changeCount, "proposed change", "proposed changes"),
    `${b.assessedCount} assessed`,
    ...(b.runningCount > 0 ? [`${b.runningCount} working`] : []),
    `${b.queuedCount} queued`,
  ].join(" · ");
}

/** "1 session · 1 worktree": what actually exists, which need not equal the issues. */
export function batchSessionsLine(b: AutomationBatchSummary): string {
  return `${plural(b.sessionCount, "session", "sessions")} · ${plural(b.workspaceCount, "worktree", "worktrees")}`;
}

export const BATCH_PHASE_LABEL: Record<AutomationBatchSummary["phase"], string> = {
  planning: "Planning",
  active: "Working",
  waiting: "Waiting",
  finished: "Finished",
  discarded: "Discarded",
};

/** Where a change shows: the order is what to look at first. */
export type BatchSection = "needs" | "working" | "waiting" | "finished";

export const BATCH_SECTIONS: { id: BatchSection; title: string }[] = [
  { id: "needs", title: "Needs you" },
  { id: "working", title: "Working" },
  { id: "waiting", title: "Waiting to start" },
  { id: "finished", title: "Finished" },
];

/** The section of a change: from its live item, and whether a request of yours waits on it. */
export function sectionOf(item: AutomationItem | null, hasRequest: boolean): BatchSection {
  if (hasRequest) return "needs";
  if (!item) return "finished";
  const group = itemGroup(item);
  if (group === "ready" || group === "needs_you" || group === "failed") return "needs";
  if (group === "nothing" || group === "landed") return "finished";
  if (group === "held" || (item.state === "queued" && !item.taskId)) return "waiting";
  return "working";
}

function ExternalA({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-accent hover:underline"
      data-external
    >
      {children}
    </a>
  );
}

/** "#12 + #13: Title", the numbers linking to their issues. */
function GroupTitle({ group }: { group: AutomationBatchGroup }) {
  const title = group.title.trim() || group.issues[0]?.title || "Untitled change";
  return (
    <>
      {group.issues.map((i, n) => (
        <Fragment key={i.url || i.nodeId}>
          {n > 0 && " + "}
          <ExternalA href={i.url}>#{i.number}</ExternalA>
        </Fragment>
      ))}
      {": "}
      {title}
    </>
  );
}

const issueNumbers = (g: AutomationBatchGroup) => g.issues.map((i) => `#${i.number}`).join(" + ");

function GroupRow({
  group,
  batch,
  groups,
  disabled,
  requestKey,
  selectedKey,
  onSelectRequest,
}: {
  group: AutomationBatchGroup;
  batch: AutomationBatchSummary;
  groups: AutomationBatchGroup[];
  /** The automation is turned off: a queued change will not start by itself. */
  disabled: boolean;
  requestKey: string | null;
  selectedKey?: string | null;
  onSelectRequest?: (key: string) => void;
}) {
  const item = group.item;
  const discarded = batch.phase === "discarded";
  const status = item ? itemStatus(item.state) : null;
  const notStarted = !!item && !item.taskId && item.state === "queued";
  const state = !item
    ? discarded
      ? "Discarded"
      : "No longer in this batch"
    : notStarted
      ? "Not started"
      : itemLabel(item);
  const why = item
    ? (item.blocked?.message ??
      item.hold?.message ??
      (notStarted && disabled
        ? "The automation is off, so this will not start until it is turned back on."
        : (item.waitReason?.message ?? item.note)))
    : null;
  const after = group.after
    .map((id) => groups.find((g) => g.id === id))
    .filter((g): g is AutomationBatchGroup => !!g);
  const selected = requestKey !== null && requestKey === selectedKey;
  const reviewable =
    !!item?.sessionId &&
    (item.reached === "commit" || item.reached === "push" || item.reached === "pr");
  return (
    <li
      id={`batch-group-${group.id}`}
      data-testid="batch-group"
      data-state={item?.state ?? "missing"}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-lg border border-border px-3 py-2",
        selected && "bg-surface-2",
      )}
    >
      <p className="min-w-0 text-sm font-medium break-words">
        <GroupTitle group={group} />
      </p>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <Badge tone={status?.tone ?? "neutral"}>{state}</Badge>
        {why && <span className="min-w-0 break-words">{why}</span>}
      </span>
      {group.reason && (
        <p data-testid="batch-group-reason" className="min-w-0 text-sm break-words text-muted">
          {group.reason}
        </p>
      )}
      {after.length > 0 && (
        <p data-testid="batch-group-after" className="min-w-0 text-xs break-words text-muted">
          After{" "}
          {after.map((a, n) => (
            <Fragment key={a.id}>
              {n > 0 && ", "}
              <button
                type="button"
                className="text-accent hover:underline"
                onClick={() =>
                  document
                    .getElementById(`batch-group-${a.id}`)
                    ?.scrollIntoView?.({ block: "center" })
                }
              >
                {issueNumbers(a)}
              </button>
            </Fragment>
          ))}
        </p>
      )}
      {item && !discarded && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          {item.branch && !item.pullRequest && (
            <span className="min-w-0 font-mono break-all">{item.branch}</span>
          )}
          {item.pullRequest && (
            <ExternalA href={item.pullRequest.url}>PR #{item.pullRequest.number}</ExternalA>
          )}
        </div>
      )}
      {(requestKey !== null || (item && !discarded && (item.taskId || item.sessionId))) && (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {requestKey !== null && onSelectRequest && (
            <Button
              size="sm"
              variant={selected ? "primary" : "secondary"}
              aria-pressed={selected}
              onClick={() => onSelectRequest(requestKey)}
            >
              {selected ? "Showing its request" : "Show its request"}
            </Button>
          )}
          {item && !discarded && item.sessionId && (
            <Link to={ROUTES.session(item.sessionId)} className={buttonClasses("ghost", "sm")}>
              Open session
            </Link>
          )}
          {item && !discarded && reviewable && item.sessionId && (
            <Link
              to={`${ROUTES.session(item.sessionId)}?tab=changes`}
              className={buttonClasses("ghost", "sm")}
            >
              Review changes
            </Link>
          )}
          {item && !discarded && item.taskId && (
            <Link to={ROUTES.task(item.taskId)} className={buttonClasses("ghost", "sm")}>
              Task
            </Link>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Why the planner grouped the issues as it did, from the plan's own snapshot. A plan that kept
 * every issue on its own says so.
 */
function WhyGrouping({ summary, groups }: { summary: string; groups: AutomationBatchGroup[] }) {
  const separate = groups.length > 1 && groups.every((g) => g.issues.length === 1);
  if (!summary.trim() && !separate) return null;
  return (
    <section data-testid="batch-why" className="flex max-w-[80ch] min-w-0 flex-col gap-1">
      <h3 className="text-xs font-semibold text-subtle uppercase">Why this grouping</h3>
      {summary.trim() && (
        <p className="min-w-0 text-sm whitespace-pre-wrap break-words">{summary.trim()}</p>
      )}
      {separate && <p className="min-w-0 text-sm">The planner kept these issues separate.</p>}
    </section>
  );
}

/**
 * The batch as one overview: its name and counts from the summary (always known), then, once its
 * detail loads, why it was grouped so and every proposed change in four compact sections. A
 * detail that is loading, failed or not offered by an older coordinator says so without hiding
 * the header. `requestKeyOf` marks the changes that a request of yours waits on.
 */
export function BatchOverview({
  summary,
  detail,
  heading = "h2",
  compact = false,
  onRetry,
  requestKeyOf,
  selectedKey,
  onSelectRequest,
  className,
}: {
  summary: AutomationBatchSummary;
  detail: BatchState;
  heading?: "h1" | "h2" | "h3";
  /** Narrow: the changes fold into a disclosure under the header. */
  compact?: boolean;
  onRetry?: () => void;
  requestKeyOf?: (group: AutomationBatchGroup) => string | null;
  selectedKey?: string | null;
  onSelectRequest?: (key: string) => void;
  className?: string;
}) {
  const automation = useSyncStore((s) => s.automations?.[summary.automationId]);
  const disabled = !!automation && automation.enabled === false;
  const Heading = heading;
  const batch = detail.status === "done" ? detail.batch : null;
  const groups = batch?.groups ?? [];
  const discarded = summary.phase === "discarded";

  let changes: ReactNode;
  if (detail.status === "loading" || detail.status === "idle") {
    changes = <LoadingState label="Loading the plan…" className="py-4" />;
  } else if (detail.status === "error") {
    changes = (
      <ErrorState compact title="Could not load the plan" error={detail.error} onRetry={onRetry} />
    );
  } else if (detail.status === "unsupported" || detail.status === "missing") {
    changes = (
      <p data-testid="batch-unavailable" className="text-sm text-muted">
        {detail.status === "missing"
          ? "This batch's plan is not available."
          : "This coordinator does not describe the plan of a batch."}
      </p>
    );
  } else if (groups.length === 0) {
    changes = (
      <p data-testid="batch-no-changes" className="text-sm text-muted">
        {summary.phase === "planning"
          ? "The planner has not proposed changes yet."
          : "No changes were proposed."}
      </p>
    );
  } else {
    const keyed = groups.map((g) => ({ group: g, key: requestKeyOf?.(g) ?? null }));
    const list = (
      <div className="flex min-w-0 flex-col gap-3">
        {BATCH_SECTIONS.map(({ id, title }) => {
          const rows = keyed.filter((k) => sectionOf(k.group.item, k.key !== null) === id);
          if (rows.length === 0) return null;
          return (
            <section
              key={id}
              data-testid={`batch-section-${id}`}
              aria-label={title}
              className="flex min-w-0 flex-col gap-1.5"
            >
              <h3 className="flex items-center justify-between text-xs font-semibold text-subtle">
                <span>{title}</span>
                <span className="tabular-nums">{rows.length}</span>
              </h3>
              <ul className="flex min-w-0 flex-col gap-1.5">
                {rows.map(({ group, key }) => (
                  <GroupRow
                    key={group.id}
                    group={group}
                    batch={summary}
                    groups={groups}
                    disabled={disabled}
                    requestKey={key}
                    selectedKey={selectedKey}
                    onSelectRequest={onSelectRequest}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    );
    changes = compact ? (
      <details data-testid="batch-changes-fold" className="min-w-0">
        <summary className="cursor-pointer text-sm font-semibold">
          Changes <span className="font-normal text-muted">· {groups.length}</span>
        </summary>
        <div className="pt-2">{list}</div>
      </details>
    ) : (
      list
    );
  }

  return (
    <article
      data-testid="batch-overview"
      data-phase={summary.phase}
      aria-label={`Batch: ${batchTitle(summary)}`}
      className={cn("flex min-w-0 flex-col gap-3", className)}
    >
      <header className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Heading
            data-testid="batch-title"
            className="min-w-0 text-lg leading-snug font-semibold break-words"
          >
            {batchTitle(summary)}
          </Heading>
          <Badge tone={discarded ? "neutral" : summary.phase === "finished" ? "success" : "info"}>
            {BATCH_PHASE_LABEL[summary.phase]}
          </Badge>
        </div>
        <p className="min-w-0 text-sm break-words text-muted">{summary.projectName}</p>
        <p data-testid="batch-header-counts" className="min-w-0 text-sm">
          {batchCountsLine(summary)}
        </p>
        {!(summary.changeCount === 0 && summary.phase === "planning") && (
          <p data-testid="batch-header-sessions" className="min-w-0 text-sm text-muted">
            {batchSessionsLine(summary)}
          </p>
        )}
        {disabled && !discarded && (
          <p data-testid="batch-disabled" className="min-w-0 text-sm text-muted">
            The automation is off, so nothing here starts by itself.
          </p>
        )}
        {discarded && (
          <p data-testid="batch-discarded" className="min-w-0 text-sm text-muted">
            This plan was discarded before its changes started. It is a record only.
          </p>
        )}
      </header>
      {batch && <WhyGrouping summary={batch.summary} groups={groups} />}
      {changes}
    </article>
  );
}
