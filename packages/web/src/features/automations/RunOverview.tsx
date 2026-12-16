import type {
  AutomationBatch,
  AutomationBatchGroup,
  AutomationBatchSummary,
  BatchSelection,
} from "@pifi/protocol";
import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { ROUTES } from "../../app/routes";
import { Badge } from "../../components/ui/Badge";
import { Button, buttonClasses } from "../../components/ui/Button";
import { ErrorState, LoadingState } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { openInClient } from "../clients/OpenInClient";
import {
  BATCH_SECTIONS,
  type BatchSection,
  batchCountsLine,
  batchFunnel,
  batchSessionsLine,
  batchStart,
  batchTitle,
  classify,
  ExternalA,
  GroupTitle,
  groupState,
  issueNumbers,
  phaseLabel,
  phaseTone,
} from "./BatchOverview";
import { itemStatus } from "./items";
import type { BatchState } from "./useBatches";

/*
 * One automation run as a document: why these issues were selected, how the planner divided
 * them, and what is waiting (and why). Everything comes from the run's own records (the recorded
 * selection, the plan and the live items), never from an assessment's text, and a run from before
 * selections were recorded says so instead of guessing.
 */

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Dec 15, 11:12 AM" for a time inside a sentence. */
const when = batchStart;

const TRIGGER = {
  manual: "Started manually",
  watch: "Found by a poll",
} as const;

/** The rules that matched, in words: the assignment rule alone reads as one. */
function rulesPhrase(rules: BatchSelection["rules"]): string {
  const parts: string[] = [];
  if (rules.assigned) parts.push("assigned to you");
  if (rules.statuses.length > 0) parts.push(`in ${rules.statuses.join(" or ")}`);
  if (rules.labels.length > 0) parts.push(`labeled ${rules.labels.join(" or ")}`);
  if (parts.length === 1 && rules.assigned && rules.statuses.length === 0)
    return "your assignment rule";
  return parts.length > 0 ? `the source rules (${parts.join(", ")})` : "the source rules";
}

/** How the planner divided the set that was taken, as one sentence. */
function divided(batch: AutomationBatchSummary, taken: "remaining" | "its"): string {
  if (batch.changeCount === 0)
    return batch.phase === "planning"
      ? "PiFi is still planning them."
      : "No changes were proposed.";
  if (batch.issueCount === 1)
    return taken === "remaining"
      ? "PiFi assessed the remaining issue on its own."
      : "PiFi assessed it on its own.";
  const changes =
    batch.changeCount === batch.issueCount
      ? `${batch.changeCount} separate changes`
      : plural(batch.changeCount, "change", "changes");
  const set =
    taken === "remaining" ? `the remaining ${batch.issueCount}` : `its ${batch.issueCount} issues`;
  return `PiFi planned ${set} as ${changes}.`;
}

/** "Why these issues?": one plain sentence from what was recorded, or what was not. */
export function whySentence(batch: AutomationBatchSummary, selection: BatchSelection): string {
  const listed = selection.excluded;
  const complete = listed.length === selection.excludedCount;
  const cooling = listed.filter((e) => e.until).length;
  const sentences = [
    `${plural(selection.matchedCount, "open issue", "open issues")} matched ${rulesPhrase(selection.rules)}.`,
  ];
  if (selection.excludedCount > 0) {
    if (complete && cooling === listed.length)
      sentences.push(`${cooling} ${cooling === 1 ? "was" : "were"} still in the retry cooldown.`);
    else if (complete && cooling > 0)
      sentences.push(
        `${cooling} ${cooling === 1 ? "was" : "were"} still in the retry cooldown and ${listed.length - cooling} left out for other reasons.`,
      );
    else
      sentences.push(
        `${selection.excludedCount} ${selection.excludedCount === 1 ? "was" : "were"} left out.`,
      );
  }
  sentences.push(divided(batch, selection.excludedCount > 0 ? "remaining" : "its"));
  if (!selection.complete)
    sentences.push(
      "The scan stopped before every matching issue was read, so this is not the whole repository.",
    );
  return sentences.join(" ");
}

function Section({
  title,
  testId,
  children,
}: {
  title: string;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <section data-testid={testId} className="flex max-w-[80ch] min-w-0 flex-col gap-1.5">
      <h3 className="text-xs font-semibold text-subtle uppercase">{title}</h3>
      {children}
    </section>
  );
}

function IssueNumber({ n, batch }: { n: number; batch: AutomationBatch | null }) {
  const issue = batch?.groups.flatMap((g) => g.issues).find((i) => i.number === n);
  return issue ? <ExternalA href={issue.url}>#{n}</ExternalA> : <span>#{n}</span>;
}

/** The recorded selection, issue by issue: what matched, what was left out and until when. */
function SelectionDetails({
  selection,
  batch,
}: {
  selection: BatchSelection;
  batch: AutomationBatch | null;
}) {
  const hidden = selection.excludedCount - selection.excluded.length;
  return (
    <details data-testid="run-selection-details" className="min-w-0">
      <summary className="cursor-pointer text-sm font-medium">See selection details</summary>
      <div className="flex min-w-0 flex-col gap-3 pt-2 text-sm">
        <p className="text-muted">
          {TRIGGER[selection.trigger]} on {when(selection.at)}.
          {!selection.complete && " The scan was partial: more issues may match than are listed."}
        </p>
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-medium">Taken ({selection.included.length})</p>
          <ul className="flex min-w-0 flex-col gap-0.5">
            {selection.included.map((i) => (
              <li key={i.nodeId} className="min-w-0 break-words">
                <IssueNumber n={i.number} batch={batch} />
                {i.matchedBy.length > 0 && (
                  <span className="text-muted"> · matched by {i.matchedBy.join(", ")}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
        {selection.excludedCount > 0 && (
          <div className="flex min-w-0 flex-col gap-1">
            <p className="font-medium">Left out ({selection.excludedCount})</p>
            <ul className="flex min-w-0 flex-col gap-0.5">
              {selection.excluded.map((e) => (
                <li key={e.number} className="min-w-0 break-words">
                  <IssueNumber n={e.number} batch={batch} />
                  <span className="text-muted">
                    {" "}
                    · {e.reason}
                    {e.until ? ` · can retry ${when(e.until)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
            {hidden > 0 && (
              <p className="text-muted">And {hidden} more, not listed individually.</p>
            )}
          </div>
        )}
      </div>
    </details>
  );
}

/** A run from before selections were recorded: its issues and the history of earlier attempts. */
function LegacySelection({ batch }: { batch: AutomationBatch | null }) {
  const issues = batch?.groups.flatMap((g) => g.issues) ?? [];
  const cooldowns = batch?.priorCooldowns ?? [];
  if (issues.length === 0 && cooldowns.length === 0) return null;
  return (
    <details data-testid="run-selection-details" className="min-w-0" open>
      <summary className="cursor-pointer text-sm font-medium">See selection details</summary>
      <div className="flex min-w-0 flex-col gap-3 pt-2 text-sm">
        {issues.length > 0 && (
          <div className="flex min-w-0 flex-col gap-1">
            <p className="font-medium">Included issues ({issues.length})</p>
            <ul className="flex min-w-0 flex-col gap-0.5">
              {issues.map((i) => (
                <li key={i.url || i.nodeId} className="min-w-0 break-words">
                  <ExternalA href={i.url}>#{i.number}</ExternalA>{" "}
                  <span className="text-muted">{i.title}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {cooldowns.length > 0 && (
          <div data-testid="run-cooldowns" className="flex min-w-0 flex-col gap-1">
            <p className="font-medium">Earlier attempts in their retry gap ({cooldowns.length})</p>
            <p className="text-muted">
              History, not proof that these issues matched the source when this run started.
            </p>
            <ul className="flex min-w-0 flex-col gap-0.5">
              {cooldowns.map((c) => (
                <li key={c.number} className="min-w-0 break-words">
                  <IssueNumber n={c.number} batch={batch} />
                  <span className="text-muted"> · could retry {when(c.until)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}

/** What stops a change from moving, in the item's own words: a limit and a prerequisite are both shown. */
function waits(group: AutomationBatchGroup, groups: AutomationBatchGroup[]) {
  const item = group.item;
  const lines: { key: string; text: string }[] = [];
  if (item?.hold) lines.push({ key: "hold", text: item.hold.message });
  if (item?.waitReason && item.waitReason.code !== "stacked")
    lines.push({ key: "wait", text: item.waitReason.message });
  const before = group.after
    .map((id) => groups.find((g) => g.id === id))
    .filter((g): g is AutomationBatchGroup => !!g);
  if (before.length > 0)
    lines.push({
      key: "after",
      text: `Waits for ${before.map(issueNumbers).join(", ")} to finish first`,
    });
  return lines;
}

function GroupRow({
  group,
  groups,
  summary,
  from,
  reviewable,
  onReview,
}: {
  group: AutomationBatchGroup;
  groups: AutomationBatchGroup[];
  summary: AutomationBatchSummary;
  from: boolean;
  reviewable: boolean;
  onReview?: (group: AutomationBatchGroup) => void;
}) {
  const item = group.item;
  const discarded = summary.phase === "discarded";
  const live = !!item && !discarded;
  const lines = discarded ? [] : waits(group, groups);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (from) ref.current?.scrollIntoView?.({ block: "center" });
  }, [from]);
  return (
    <li
      ref={ref}
      id={`run-group-${group.id}`}
      data-testid="run-group"
      data-from={from ? "true" : undefined}
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-surface px-3 py-2.5",
        from && "border-accent bg-accent-soft",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Badge tone={item ? itemStatus(item.state).tone : "neutral"} className="shrink-0">
          {groupState(group, summary)}
        </Badge>
        {from && (
          <span data-testid="run-from" className="text-xs font-medium text-accent">
            You came from this change
          </span>
        )}
      </div>
      <p className="min-w-0 text-sm leading-5 font-medium break-words">
        <GroupTitle group={group} />
      </p>
      {group.reason.trim() && (
        <p data-testid="run-group-reason" className="min-w-0 text-sm break-words text-muted">
          {group.reason}
        </p>
      )}
      {lines.map((l) => (
        <p
          key={l.key}
          data-testid={`run-group-${l.key}`}
          className="min-w-0 text-sm break-words text-muted"
        >
          {l.text}
        </p>
      ))}
      {(reviewable || (live && (item.sessionId || item.taskId || item.pullRequest))) && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {reviewable && onReview && (
            <Button size="sm" variant="primary" onClick={() => onReview(group)}>
              Review
            </Button>
          )}
          {live && item.sessionId && (
            <Link to={ROUTES.session(item.sessionId)} className={buttonClasses("ghost", "sm")}>
              Open session
            </Link>
          )}
          {live && item.taskId && (
            <Link to={ROUTES.task(item.taskId)} className={buttonClasses("ghost", "sm")}>
              Task
            </Link>
          )}
          {live && item.pullRequest && (
            <ExternalA href={item.pullRequest.url}>PR #{item.pullRequest.number}</ExternalA>
          )}
        </div>
      )}
    </li>
  );
}

/** "2 need you · 4 waiting": where the changes are, in the sidebar's own words. */
function waitingLine(counts: Record<BatchSection, number>): string {
  return BATCH_SECTIONS.filter((s) => counts[s.id] > 0)
    .map((s) => `${counts[s.id]} ${s.count}`)
    .join(" · ");
}

/**
 * The run as one reader: name and time, why these issues, how the work was divided and what is
 * waiting. `fromId` (an item ID, from a session or task link) marks the change it came from, when
 * the run really holds it. `requestKeysOf` says which changes have a request of yours, which
 * `onReview` opens.
 */
export function RunOverview({
  summary,
  detail,
  fromId,
  requestKeysOf,
  onReview,
  onRetry,
  heading = "h2",
}: {
  summary: AutomationBatchSummary;
  detail: BatchState;
  fromId?: string | null;
  requestKeysOf?: (group: AutomationBatchGroup) => string[];
  onReview?: (group: AutomationBatchGroup) => void;
  onRetry?: () => void;
  heading?: "h1" | "h2";
}) {
  const Heading = heading;
  const batch = detail.status === "done" ? detail.batch : null;
  const groups = batch?.groups ?? [];
  const rows = classify(groups, requestKeysOf);
  const counts: Record<BatchSection, number> = { needs: 0, working: 0, waiting: 0, finished: 0 };
  for (const r of rows) counts[r.section] += 1;
  const selection = batch?.selection;
  const trigger = selection?.trigger ?? summary.startKind;
  const isFrom = (g: AutomationBatchGroup) =>
    !!fromId && (g.id === fromId || g.item?.id === fromId);
  const label = phaseLabel(summary);
  const discarded = summary.phase === "discarded";

  let why: React.ReactNode;
  if (selection) {
    why = (
      <>
        <p data-testid="run-why" className="min-w-0 text-sm leading-6 break-words">
          {whySentence(summary, selection)}
        </p>
        <SelectionDetails selection={selection} batch={batch} />
      </>
    );
  } else if (batch) {
    why = (
      <>
        <p data-testid="run-why" className="min-w-0 text-sm leading-6 break-words">
          Selection rules weren&apos;t recorded for this run. {divided(summary, "its")}
        </p>
        <LegacySelection batch={batch} />
      </>
    );
  } else {
    why = (
      <div data-testid="run-why" className="min-w-0 text-sm text-muted">
        {detail.status === "error" ? (
          <ErrorState
            compact
            title="Could not load the run"
            error={detail.error}
            onRetry={onRetry}
          />
        ) : detail.status === "loading" || detail.status === "idle" ? (
          <LoadingState label="Loading the run…" className="py-2" />
        ) : (
          "This coordinator does not describe why a run took its issues."
        )}
      </div>
    );
  }

  return (
    <article
      data-testid="run-overview"
      aria-label={`Run overview: ${batchTitle(summary)}`}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="flex min-w-0 flex-col gap-5 px-4 py-4 md:px-6">
          <header className="flex min-w-0 flex-col gap-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <Heading
                data-testid="run-overview-title"
                className="min-w-0 text-xl leading-snug font-semibold break-words"
              >
                {batchTitle(summary)}
              </Heading>
              <Badge tone={phaseTone(summary, discarded)}>{label}</Badge>
              {!discarded && (
                <Button
                  size="sm"
                  data-testid="run-open-in"
                  onClick={() => openInClient({ kind: "run", id: summary.id }, batchTitle(summary))}
                >
                  Open in…
                </Button>
              )}
            </div>
            <p className="min-w-0 text-sm break-words text-muted">
              {[summary.projectName, trigger ? TRIGGER[trigger] : null].filter(Boolean).join(" · ")}
            </p>
            <p data-testid="run-funnel" className="min-w-0 text-sm break-words">
              {batchFunnel(summary)}
            </p>
            <p data-testid="batch-header-counts" className="min-w-0 text-xs text-muted">
              {batchCountsLine(summary)}
            </p>
            {!(summary.changeCount === 0 && summary.phase === "planning") && (
              <p data-testid="batch-header-sessions" className="min-w-0 text-xs text-muted">
                {batchSessionsLine(summary)}
              </p>
            )}
            {discarded && (
              <p data-testid="run-discarded" className="min-w-0 text-sm text-muted">
                This plan was discarded before its changes started. It is a record only.
              </p>
            )}
          </header>

          <Section title="Why these issues?" testId="run-section-why">
            {why}
          </Section>

          <Section title="How the work was divided" testId="run-section-divided">
            {batch?.summary.trim() ? (
              <p
                data-testid="batch-why-summary"
                className="min-w-0 text-sm leading-6 break-words whitespace-pre-wrap"
              >
                {batch.summary.trim()}
              </p>
            ) : (
              batch &&
              groups.length > 1 &&
              groups.every((g) => g.issues.length === 1) && (
                <p className="min-w-0 text-sm">The planner kept these issues separate.</p>
              )
            )}
            {batch && groups.length === 0 && (
              <p className="min-w-0 text-sm text-muted">{divided(summary, "its")}</p>
            )}
          </Section>

          {batch && groups.length > 0 && (
            <Section title="What's waiting" testId="run-section-waiting">
              {waitingLine(counts) && (
                <p data-testid="run-waiting-summary" className="min-w-0 text-sm">
                  {waitingLine(counts)}
                </p>
              )}
              <ul className="flex min-w-0 flex-col gap-2">
                {groups.map((g) => (
                  <GroupRow
                    key={g.id}
                    group={g}
                    groups={groups}
                    summary={summary}
                    from={isFrom(g)}
                    reviewable={!discarded && (requestKeysOf?.(g).length ?? 0) > 0}
                    onReview={onReview}
                  />
                ))}
              </ul>
            </Section>
          )}

          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
            <Link
              to={ROUTES.automation(summary.automationId)}
              data-testid="run-automation-link"
              className="min-w-0 text-sm break-words text-muted hover:text-text hover:underline"
            >
              Automation settings
            </Link>
          </div>
        </div>
      </div>
    </article>
  );
}
