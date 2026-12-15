import type { AutomationBatchGroup, AutomationBatchSummary, AutomationItem } from "@pifi/protocol";
import { Layers } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { Link } from "react-router";
import { ROUTES } from "../../app/routes";
import { Badge } from "../../components/ui/Badge";
import { ErrorState, LoadingState } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { useSyncStore } from "../../sync/store";
import { isRevisionQueued, itemGroup, itemLabel, itemStatus } from "./items";
import type { BatchState } from "./useBatches";

/*
 * One planning pass for one project, as the compact list of its changes: what needs you, what is
 * working, what waits and what finished. Attention and the Batches page both show it as the
 * sidebar of the same workspace, beside the one change being read. Everything comes from the
 * coordinator's snapshot, never from an issue's title or a notification's words.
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

/** "8 issues → 8 proposed changes → 6 sessions": what each step produced, never "8 PRs". */
export function batchFunnel(b: AutomationBatchSummary): string {
  const issues = plural(b.issueCount, "issue", "issues");
  if (b.changeCount === 0 && b.phase === "planning") return `${issues} → planning`;
  return [
    issues,
    plural(b.changeCount, "proposed change", "proposed changes"),
    plural(b.sessionCount, "session", "sessions"),
  ].join(" → ");
}

export const BATCH_PHASE_LABEL: Record<AutomationBatchSummary["phase"], string> = {
  planning: "Planning",
  active: "Working",
  waiting: "Waiting",
  finished: "Finished",
  discarded: "Discarded",
};

/** "Working" only while something runs: a batch waiting only on you says so. */
export function phaseLabel(
  b: Pick<AutomationBatchSummary, "phase" | "runningCount" | "decisionIds">,
) {
  if (b.phase === "active" && b.runningCount === 0) return "Needs you";
  return BATCH_PHASE_LABEL[b.phase];
}

export function phaseTone(
  b: Pick<AutomationBatchSummary, "phase" | "runningCount" | "decisionIds">,
  discarded: boolean,
) {
  if (discarded) return "neutral" as const;
  if (b.phase === "finished") return "success" as const;
  return phaseLabel(b) === "Needs you" ? ("warning" as const) : ("info" as const);
}

/** Where a change shows: the order is what to look at first. */
export type BatchSection = "needs" | "working" | "waiting" | "finished";

export const BATCH_SECTIONS: { id: BatchSection; title: string; count: string }[] = [
  { id: "needs", title: "Needs you", count: "need you" },
  { id: "working", title: "Working", count: "working" },
  { id: "waiting", title: "Waiting", count: "waiting" },
  { id: "finished", title: "Finished", count: "finished" },
];

/** The section of a change: from its live item, and whether a request of yours waits on it. */
export function sectionOf(item: AutomationItem | null, hasRequest: boolean): BatchSection {
  if (hasRequest) return "needs";
  if (!item) return "finished";
  // A plan that waits for evidence asks nothing of you until you provide it.
  if (item.state === "prepared" && item.assessmentDisposition === "verification") return "waiting";
  const group = itemGroup(item);
  if (group === "ready" || group === "needs_you" || group === "failed") return "needs";
  if (group === "nothing" || group === "landed") return "finished";
  if (group === "held" || (item.state === "queued" && !item.taskId) || isRevisionQueued(item))
    return "waiting";
  return "working";
}

export function ExternalA({ href, children }: { href: string; children: ReactNode }) {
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
export function GroupTitle({ group }: { group: AutomationBatchGroup }) {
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

export const issueNumbers = (g: AutomationBatchGroup) =>
  g.issues.map((i) => `#${i.number}`).join(" + ");

/** What a change is doing, in words: its real state, never a guess. */
export function groupState(group: AutomationBatchGroup, batch: AutomationBatchSummary): string {
  const item = group.item;
  if (!item) return batch.phase === "discarded" ? "Discarded" : "No longer in this batch";
  if (item.state === "queued" && !item.taskId && !isRevisionQueued(item)) return "Not started";
  return itemLabel(item);
}

/** Why a change is where it is, when its item says so. */
export function groupWhy(group: AutomationBatchGroup): string | null {
  const item = group.item;
  if (!item) return null;
  return item.blocked?.message ?? item.hold?.message ?? item.waitReason?.message ?? item.note;
}

/** The changes a request of yours waits on are marked by `requestKeysOf`. */
interface Classified {
  group: AutomationBatchGroup;
  keys: string[];
  section: BatchSection;
}

export function classify(
  groups: AutomationBatchGroup[],
  requestKeysOf?: (g: AutomationBatchGroup) => string[],
): Classified[] {
  return groups.map((group) => {
    const keys = requestKeysOf?.(group) ?? [];
    return { group, keys, section: sectionOf(group.item, keys.length > 0) };
  });
}

const DOT: Record<BatchSection, string> = {
  needs: "bg-warning",
  working: "border-2 border-info",
  waiting: "border-2 border-border-strong",
  finished: "bg-success",
};
const SEGMENT: Record<BatchSection, string> = {
  needs: "bg-warning",
  working: "bg-info",
  waiting: "bg-border-strong",
  finished: "bg-success",
};

function GroupRow({
  row,
  batch,
  groups,
  selected,
  onSelect,
}: {
  row: Classified;
  batch: AutomationBatchSummary;
  groups: AutomationBatchGroup[];
  selected: boolean;
  onSelect?: (group: AutomationBatchGroup) => void;
}) {
  const { group, section } = row;
  const item = group.item;
  const state = groupState(group, batch);
  const failed = !!item && itemStatus(item.state).tone === "danger";
  const title = group.title.trim() || group.issues[0]?.title || "Untitled change";
  const after = group.after
    .map((id) => groups.find((g) => g.id === id))
    .filter((g): g is AutomationBatchGroup => !!g);
  return (
    <li
      id={`batch-group-${group.id}`}
      data-testid="batch-group"
      data-state={item?.state ?? "missing"}
      className="min-w-0"
    >
      <button
        type="button"
        data-testid="batch-group-button"
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect?.(group)}
        className={cn(
          "flex w-full min-w-0 items-start gap-2.5 rounded-md px-2 py-1.5 text-left outline-offset-[-2px] hover:bg-surface-2",
          selected && "bg-accent-soft shadow-[inset_3px_0_0_var(--color-accent)]",
        )}
      >
        <span
          aria-hidden
          title={state}
          className={cn(
            "mt-[7px] size-2.5 shrink-0 rounded-full",
            failed ? "bg-danger" : DOT[section],
          )}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 min-w-0 text-sm leading-5 font-medium break-words">
            <span className="sr-only">{state}. </span>
            <span data-testid="batch-group-numbers" className="font-normal text-muted tabular-nums">
              {issueNumbers(group)}
            </span>{" "}
            {title}
          </span>
          {after.length > 0 && (
            <span
              data-testid="batch-group-after"
              className="min-w-0 text-xs break-words text-muted"
            >
              After {after.map(issueNumbers).join(", ")}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

/** One segment for each change, coloured by where it shows, with the counts as text. */
function Progress({ rows }: { rows: Classified[] }) {
  const ordered = BATCH_SECTIONS.map((s) => ({
    ...s,
    n: rows.filter((r) => r.section === s.id).length,
  }));
  return (
    <div data-testid="batch-progress" className="flex min-w-0 flex-col gap-1.5">
      <div aria-hidden className="flex min-w-0 gap-1">
        {ordered.flatMap((s) =>
          Array.from({ length: s.n }, (_, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: segments of one section have no identity
              key={`${s.id}-${i}`}
              className={cn("h-1 min-w-1 flex-1 rounded-full", SEGMENT[s.id])}
            />
          )),
        )}
      </div>
      <ul className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
        {ordered
          .filter((s) => s.n > 0)
          .map((s) => (
            <li key={s.id} data-testid={`batch-count-${s.id}`}>
              <span className="font-medium tabular-nums">{s.n}</span> {s.count}
            </li>
          ))}
      </ul>
    </div>
  );
}

/**
 * The sidebar of a batch workspace: the automation's name, when the batch started and how many
 * changes it has, a strip of how far they are, the selectable Run overview (which carries why
 * the issues were taken, the planner's reasoning and the full counts), then every change as one
 * selectable row, and the links to the automation. A detail
 * that is loading, failed or not offered by an older coordinator says so without hiding the
 * header. `requestKeysOf` marks the changes that a request of yours waits on.
 */
export function BatchOverview({
  summary,
  detail,
  heading = "h2",
  onRetry,
  requestKeysOf,
  requestCount,
  selectedGroupId,
  onSelectGroup,
  top,
  footerLink,
  overviewSelected = false,
  onSelectOverview,
  className,
}: {
  summary: AutomationBatchSummary;
  detail: BatchState;
  heading?: "h1" | "h2" | "h3";
  onRetry?: () => void;
  requestKeysOf?: (group: AutomationBatchGroup) => string[];
  /** Requests waiting on you, when that differs from the changes. */
  requestCount?: number;
  selectedGroupId?: string | null;
  onSelectGroup?: (group: AutomationBatchGroup) => void;
  /** Above the header: the way back. */
  top?: ReactNode;
  /** A link to this batch's own page, for where it is not already open. */
  footerLink?: ReactNode;
  /** The run overview is what the reader shows. */
  overviewSelected?: boolean;
  /** Makes the run overview selectable above the changes. */
  onSelectOverview?: () => void;
  className?: string;
}) {
  const automation = useSyncStore((s) => s.automations?.[summary.automationId]);
  const disabled = !!automation && automation.enabled === false;
  const Heading = heading;
  const batch = detail.status === "done" ? detail.batch : null;
  const groups = batch?.groups ?? [];
  const discarded = summary.phase === "discarded";
  const rows = classify(groups, requestKeysOf);
  const planning = summary.changeCount === 0 && summary.phase === "planning";
  const meta = planning
    ? batchCountsLine(summary)
    : [
        batchStart(summary.startedAt),
        plural(summary.changeCount, "change", "changes"),
        requestCount && requestCount !== summary.changeCount
          ? plural(requestCount, "request", "requests")
          : null,
      ]
        .filter(Boolean)
        .join(" · ");
  const paused = disabled && !discarded && summary.phase !== "finished";

  let changes: ReactNode;
  if (detail.status === "loading" || detail.status === "idle") {
    changes = <LoadingState label="Loading the plan…" className="py-4" />;
  } else if (detail.status === "error") {
    changes = (
      <ErrorState compact title="Could not load the plan" error={detail.error} onRetry={onRetry} />
    );
  } else if (detail.status === "unsupported" || detail.status === "missing") {
    changes = (
      <p data-testid="batch-unavailable" className="px-2 text-sm text-muted">
        {detail.status === "missing"
          ? "This batch's plan is not available."
          : "This coordinator does not describe the plan of a batch."}
      </p>
    );
  } else if (groups.length === 0) {
    changes = (
      <p data-testid="batch-no-changes" className="px-2 text-sm text-muted">
        {summary.phase === "planning"
          ? "The planner has not proposed changes yet."
          : "No changes were proposed."}
      </p>
    );
  } else {
    changes = (
      <div className="flex min-w-0 flex-col gap-2">
        {BATCH_SECTIONS.map(({ id, title }) => {
          const inSection = rows.filter((r) => r.section === id);
          if (inSection.length === 0) return null;
          return (
            <section
              key={id}
              data-testid={`batch-section-${id}`}
              aria-label={title}
              className="flex min-w-0 flex-col gap-0.5"
            >
              <h3 className="flex items-center gap-2 px-2 pt-1 text-xs font-semibold text-subtle">
                <span>{title}</span>
                <span className="tabular-nums">{inSection.length}</span>
              </h3>
              <ul className="flex min-w-0 flex-col">
                {inSection.map((row) => (
                  <GroupRow
                    key={row.group.id}
                    row={row}
                    batch={summary}
                    groups={groups}
                    selected={row.group.id === selectedGroupId}
                    onSelect={onSelectGroup}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <article
      data-testid="batch-overview"
      data-phase={summary.phase}
      aria-label={`Batch: ${batchTitle(summary)}`}
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col", className)}
    >
      {top}
      <header className="flex min-w-0 flex-col gap-1.5 px-4 pt-3 pb-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Heading
            data-testid="batch-title"
            className="min-w-0 text-lg leading-snug font-semibold break-words"
          >
            {summary.automationName}
          </Heading>
          {paused ? (
            <Badge tone="warning" label="Paused: the automation is off">
              Paused
            </Badge>
          ) : (
            <Badge tone={phaseTone(summary, discarded)}>{phaseLabel(summary)}</Badge>
          )}
        </div>
        <p data-testid="batch-header-meta" className="min-w-0 text-sm break-words text-muted">
          {meta}
        </p>
        {discarded && (
          <p data-testid="batch-discarded" className="min-w-0 text-sm text-muted">
            This plan was discarded before its changes started. It is a record only.
          </p>
        )}
        {rows.length > 0 && <Progress rows={rows} />}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        {onSelectOverview && (
          <button
            type="button"
            data-testid="run-overview-button"
            aria-current={overviewSelected ? "true" : undefined}
            onClick={onSelectOverview}
            className={cn(
              "mb-2 flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left outline-offset-[-2px] hover:bg-surface-2",
              overviewSelected && "bg-accent-soft shadow-[inset_3px_0_0_var(--color-accent)]",
            )}
          >
            <span className="flex min-w-0 items-center gap-2 text-sm leading-5 font-medium">
              <Layers aria-hidden className="size-3.5 shrink-0 text-muted" />
              Run overview
            </span>
            <span
              data-testid="run-overview-funnel"
              className="min-w-0 pl-[22px] text-xs break-words text-muted"
            >
              {batchFunnel(summary)}
            </span>
          </button>
        )}
        {changes}
      </div>
      <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2.5">
        {paused && (
          <p data-testid="batch-disabled" className="min-w-0 basis-full text-sm text-muted">
            The automation is off, so unstarted changes will not start until it is turned back on.
          </p>
        )}
        <Link
          to={ROUTES.automation(summary.automationId)}
          data-testid="batch-automation-link"
          className="min-w-0 text-sm break-words text-accent hover:underline"
        >
          Automation settings
        </Link>
        {footerLink}
      </div>
    </article>
  );
}
