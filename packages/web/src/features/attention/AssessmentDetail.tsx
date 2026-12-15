import type {
  AssessmentReview,
  AttentionItem,
  AutomationItem,
  DecisionRequest,
} from "@pifi/protocol";
import {
  Bot,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  ListTodo,
  MessageSquareReply,
} from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Link } from "react-router";
import { ROUTES } from "../../app/routes";
import { Markdown } from "../../components/intent/Markdown";
import { Badge, TONE_TEXT } from "../../components/ui/Badge";
import { Button, buttonClasses } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { ATTENTION_STATUS, type StatusInfo } from "../../components/ui/StatusChip";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { ErrorState, LoadingState } from "../../components/ui/states";
import { TextArea } from "../../components/ui/TextArea";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { itemLabel, itemStatus } from "../automations/items";
import { DecisionCard } from "../decisions/DecisionCard";
import { ASSESSMENT_LABEL, type AssessmentKind, type BatchSummary, batchOf } from "./logic";
import {
  type AssessmentState,
  GUIDANCE_MAX,
  reviseAssessment,
  useAssessmentReview,
} from "./useAssessment";

/** Position in the queue and the way to its neighbours, for the item view. */
export interface AttentionNav {
  position: number;
  total: number;
  onPrev?: () => void;
  onNext?: () => void;
  /** What the queue holds, said after the position: "1 of 3 requests". */
  unit?: string;
}

/** "2 of 5" with previous and next; nothing when the queue holds only this item. */
export function ItemNav({ nav }: { nav?: AttentionNav }) {
  if (!nav || nav.total <= 1) return null;
  return (
    <>
      <span className="shrink-0 px-1.5 text-xs text-subtle tabular-nums">
        {nav.position} of {nav.total}
        {nav.unit ? ` ${nav.unit}` : ""}
      </span>
      <IconButton
        label="Previous item"
        icon={<ChevronUp className="size-4" />}
        disabled={!nav.onPrev}
        onClick={nav.onPrev}
      />
      <IconButton
        label="Next item"
        icon={<ChevronDown className="size-4" />}
        disabled={!nav.onNext}
        onClick={nav.onNext}
      />
    </>
  );
}

/** The decision requests that sit with an item, under it where the item is open. */
export function ItemDecisions({ decisions }: { decisions: DecisionRequest[] }) {
  if (decisions.length === 0) return null;
  return (
    <ul data-testid="attention-item-decisions" className="flex min-w-0 flex-col gap-2 pt-3">
      {decisions.map((d) => (
        <li key={d.id} className="min-w-0">
          <DecisionCard decision={d} />
        </li>
      ))}
    </ul>
  );
}

/** What the page knows about an assessed plan from the automation's item list. */
export interface AssessmentContext {
  kind: AssessmentKind;
  item: AutomationItem;
  /** The automation's items, for the batch the plan belongs to. */
  siblings: AutomationItem[];
  /** The item list was cut at its limit: batch totals may be incomplete. */
  capped: boolean;
}

export const PLAN_STATUS: StatusInfo = {
  label: "Plan to review",
  icon: FileText,
  tone: "warning",
};

/** The glyph of an assessed plan's row and page: a question for a blocked plan, else a plan. */
export function assessmentStatus(kind: AssessmentKind): StatusInfo {
  return kind === "blocked" ? ATTENTION_STATUS.needs_input : PLAN_STATUS;
}

const WIDE = 900;

/** Width of the element `ref` is attached to (0 where it cannot be measured). */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** "#12 + #13: Title", the numbers linking to their issues. */
function IssueTitle({ item }: { item: AutomationItem }) {
  const subject = item.subject;
  const title = item.coordination?.phase === "grouped" ? item.coordination.title : item.title;
  if (subject.kind !== "issue") return <>{title}</>;
  return (
    <>
      <a href={subject.url} target="_blank" rel="noreferrer" className="hover:underline">
        #{subject.number}
      </a>
      {subject.also.map((a) => (
        <Fragment key={a.url}>
          {" + "}
          <a href={a.url} target="_blank" rel="noreferrer" className="hover:underline">
            #{a.number}
          </a>
        </Fragment>
      ))}
      {": "}
      {title}
    </>
  );
}

/** "#12 + #13", as text. */
function issueNumbers(item: AutomationItem): string {
  const s = item.subject;
  return s.kind === "issue"
    ? [s.number, ...s.also.map((a) => a.number)].map((n) => `#${n}`).join(" + ")
    : "";
}

/**
 * An automation's assessed plan, as the selected Attention item: what it needs from you first,
 * a way to send guidance for another assessment, the plan itself and the batch it belongs to.
 */
export function AssessmentDetail({
  attention,
  context,
  nav,
  actions,
  onChanged,
  embedded = false,
}: {
  attention: AttentionItem & { decisions?: DecisionRequest[] };
  context: AssessmentContext;
  nav?: AttentionNav;
  /** Clear and Dismiss, kept apart from the reply. */
  actions?: ReactNode;
  /** After a reply: reload the item list. */
  onChanged?: () => void;
  /** Shown inside a batch's pane, which lists the whole batch itself: no batch sidebar here. */
  embedded?: boolean;
}) {
  const { item } = context;
  const project = useSyncStore((s) => s.projects[item.projectId]);
  const task = useSyncStore((s) => (item.taskId ? s.tasks[item.taskId] : undefined));
  const automation = useSyncStore((s) => s.automations[item.automationId]);
  const decisions = attention.decisions ?? [];
  const refreshKey = [
    task?.currentRunId ?? "",
    task?.updatedAt ?? "",
    item.updatedAt,
    decisions.map((d) => d.id).join(","),
  ].join("|");
  const { state, reload } = useAssessmentReview(item.id, refreshKey);
  const [ref, width] = useWidth<HTMLDivElement>();
  const wide = width >= WIDE;

  const review = state.status === "done" ? state.assessment : null;
  const kind: AssessmentKind = review?.status ?? context.kind;
  const sessionId = review?.sessionId ?? item.sessionId ?? attention.sessionId;
  const batch = embedded ? null : batchOf(item, context.siblings);
  const reason = item.coordination?.phase === "grouped" ? item.coordination.reason : null;

  // The decision to approve is the real one attached to this item, shown once.
  const approvalId = kind === "approval" ? (review?.decisionId ?? item.decisionId) : null;
  const approval = approvalId ? (decisions.find((d) => d.id === approvalId) ?? null) : null;
  const others = decisions.filter((d) => d.id !== approval?.id);

  const changed = () => {
    reload();
    onChanged?.();
  };

  const header = (
    <header className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-1">
        <StatusGlyph status={assessmentStatus(kind)} className="mr-1" />
        <span
          data-testid="assessment-status"
          className={cn(
            "min-w-0 flex-1 truncate text-sm font-medium",
            kind === "prepared" ? "text-muted" : TONE_TEXT.warning,
          )}
        >
          {ASSESSMENT_LABEL[kind]}
        </span>
        <ItemNav nav={nav} />
      </div>
      <h2
        data-testid="assessment-title"
        className="min-w-0 text-lg leading-snug font-semibold break-words"
      >
        <IssueTitle item={item} />
      </h2>
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
        {project && <span className="min-w-0 break-words">{project.name}</span>}
        {automation && (
          <>
            <span aria-hidden>·</span>
            <span className="min-w-0 break-words">{automation.name}</span>
          </>
        )}
        <span aria-hidden>·</span>
        <time dateTime={attention.createdAt}>{formatRelative(attention.createdAt)}</time>
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-1" data-testid="assessment-links">
        {sessionId && (
          <Link to={ROUTES.session(sessionId)} className={buttonClasses("ghost", "sm")}>
            <ExternalLink aria-hidden className="size-3.5" />
            Open session
          </Link>
        )}
        {item.taskId && (
          <Link to={ROUTES.task(item.taskId)} className={buttonClasses("ghost", "sm")}>
            <ListTodo aria-hidden className="size-3.5" />
            Task
          </Link>
        )}
        <Link to={ROUTES.automation(item.automationId)} className={buttonClasses("ghost", "sm")}>
          <Bot aria-hidden className="size-3.5" />
          Automation
        </Link>
      </div>
    </header>
  );

  const batchPanel = batch ? (
    <BatchPanel
      batch={batch}
      current={item}
      reason={reason}
      capped={context.capped}
      disclosure={!wide}
    />
  ) : null;

  const main = (
    <div className="flex min-w-0 flex-col gap-4">
      <AssessmentBody
        state={state}
        kind={kind}
        attention={attention}
        item={item}
        approval={approval}
        batchPanel={wide ? null : batchPanel}
        onRetry={reload}
        onChanged={changed}
      />
      <ItemDecisions decisions={others} />
      {actions && (
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          {actions}
        </div>
      )}
    </div>
  );

  return (
    <article
      ref={ref}
      aria-label={`${ASSESSMENT_LABEL[kind]}: ${issueNumbers(item)} ${item.coordination?.phase === "grouped" ? item.coordination.title : item.title}`.trim()}
      data-testid="assessment-detail"
      data-kind={kind}
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      {header}
      {wide && batchPanel ? (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(260px,300px)] gap-6">
          {main}
          <aside aria-label="This batch" className="min-w-0 border-l border-border pl-6">
            {batchPanel}
          </aside>
        </div>
      ) : (
        main
      )}
    </article>
  );
}

function BriefBlock({ label, text, testId }: { label: string; text: string; testId: string }) {
  if (!text.trim()) return null;
  return (
    <section data-testid={testId} className="flex min-w-0 flex-col gap-1">
      <h3 className="text-xs font-semibold text-subtle uppercase">{label}</h3>
      <p className="min-w-0 text-sm whitespace-pre-wrap break-words">{text.trim()}</p>
    </section>
  );
}

function AssessmentBody({
  state,
  kind,
  attention,
  item,
  approval,
  batchPanel,
  onRetry,
  onChanged,
}: {
  state: AssessmentState;
  kind: AssessmentKind;
  attention: AttentionItem;
  item: AutomationItem;
  approval: DecisionRequest | null;
  batchPanel: ReactNode;
  onRetry: () => void;
  onChanged: () => void;
}) {
  if (state.status === "loading")
    return <LoadingState label="Loading the plan…" className="py-6" />;
  if (state.status === "error")
    return (
      <div className="flex min-w-0 flex-col gap-3">
        <ErrorState
          compact
          title="Could not load the plan"
          error={errorMessage(state.error)}
          onRetry={onRetry}
        />
        <p className="max-w-[80ch] min-w-0 text-sm break-words">{attention.summary}</p>
        {batchPanel}
      </div>
    );
  const review: AssessmentReview | null = state.status === "done" ? state.assessment : null;
  if (!review)
    return (
      <div className="flex min-w-0 flex-col gap-3">
        <p className="max-w-[80ch] min-w-0 text-sm break-words">{attention.summary}</p>
        <p className="text-sm text-muted">The plan is in its session.</p>
        {batchPanel}
      </div>
    );
  const brief = review.brief;
  const blockers = brief?.blockers.trim() || (kind === "blocked" ? (item.note ?? "") : "");
  const guidance = (
    <GuidanceBox key={`${review.taskId}:${review.runId}`} review={review} onChanged={onChanged} />
  );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {kind === "blocked" && (
        <section
          data-testid="assessment-blockers"
          aria-label="Needs your answer"
          className="flex max-w-[80ch] min-w-0 flex-col gap-1 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2"
        >
          <h3 className={cn("text-sm font-semibold", TONE_TEXT.warning)}>Needs your answer</h3>
          <p className="min-w-0 text-sm whitespace-pre-wrap break-words">
            {blockers || attention.summary}
          </p>
        </section>
      )}
      {kind === "blocked" && guidance}
      {kind === "approval" && approval && (
        <div className="max-w-[80ch] min-w-0" data-testid="assessment-approval">
          <DecisionCard decision={approval} onAnswered={onChanged} />
        </div>
      )}
      {kind === "approval" && (
        <details data-testid="assessment-request-revision" className="max-w-[80ch] min-w-0">
          <summary className="cursor-pointer text-sm font-medium">Request a revision</summary>
          <div className="pt-2">{guidance}</div>
        </details>
      )}
      {kind !== "blocked" && blockers && (
        <BriefBlock label="Open questions" text={blockers} testId="assessment-blockers" />
      )}
      {brief && (
        <div className="flex max-w-[80ch] min-w-0 flex-col gap-3">
          <BriefBlock label="Change" text={brief.change} testId="assessment-change" />
          <BriefBlock label="Assumptions" text={brief.defaults} testId="assessment-defaults" />
          <BriefBlock label="Follow-up" text={brief.followUp} testId="assessment-follow-up" />
        </div>
      )}
      {!brief && !review.plan && !approval && (
        <p className="max-w-[80ch] min-w-0 text-sm break-words">{attention.summary}</p>
      )}
      {batchPanel}
      {review.plan ? (
        <details open data-testid="assessment-plan" className="min-w-0">
          <summary className="cursor-pointer text-sm font-semibold">Full assessment</summary>
          <div className="max-w-[80ch] min-w-0 pt-2">
            <Markdown text={review.plan} variant="ui" />
          </div>
        </details>
      ) : (
        <p className="text-sm text-muted">The full assessment is in its session.</p>
      )}
    </div>
  );
}

const draftKey = (taskId: string, runId: string) => `pifi:assessment-guidance:${taskId}:${runId}`;

/** Guidance for another assessment of the same plan: kept as a draft in this tab until sent. */
function GuidanceBox({ review, onChanged }: { review: AssessmentReview; onChanged: () => void }) {
  const key = draftKey(review.taskId, review.runId);
  const [draft, setDraft] = useState(() => sessionStorage.getItem(key) ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const id = useId();
  useEffect(() => {
    if (draft) sessionStorage.setItem(key, draft);
    else sessionStorage.removeItem(key);
  }, [draft, key]);
  const text = draft.trim();
  const tooLong = text.length > GUIDANCE_MAX;
  const unavailable = review.replyUnavailable;

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await reviseAssessment(review.itemId, {
        runId: review.runId,
        decisionId: review.decisionId,
        feedback: text,
      });
      setDraft("");
      sessionStorage.removeItem(key);
      toast.success("Plan revision queued");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  if (review.status === "prepared") return null;
  return (
    <section
      data-testid="assessment-guidance"
      className="flex max-w-[80ch] min-w-0 flex-col gap-1.5"
    >
      <label htmlFor={id} className="text-sm font-medium">
        Your guidance
      </label>
      <TextArea
        id={id}
        minRows={3}
        maxHeight="40vh"
        value={draft}
        aria-invalid={tooLong || undefined}
        aria-describedby={`${id}-help`}
        disabled={busy}
        onChange={(e) => setDraft(e.target.value)}
      />
      <p id={`${id}-help`} className="text-xs text-muted">
        Sends your guidance for another assessment. Does not approve implementation.
        {tooLong && (
          <span className="text-danger">
            {" "}
            {text.length - GUIDANCE_MAX} characters over the {GUIDANCE_MAX} limit.
          </span>
        )}
      </p>
      {unavailable && (
        <p data-testid="assessment-reply-unavailable" className="text-sm text-muted">
          {unavailable}
        </p>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          variant="primary"
          size="sm"
          icon={<MessageSquareReply className="size-3.5" />}
          busy={busy}
          disabled={!text || tooLong || !!unavailable}
          onClick={() => void send()}
        >
          Revise plan
        </Button>
      </div>
      {error !== null && (
        <ErrorState
          compact
          title="Could not send your guidance"
          error={errorMessage(error)}
          onRetry={text && !tooLong && !unavailable ? () => void send() : undefined}
        />
      )}
    </section>
  );
}

/** The groups planned together with this one: how far each got, and why it waits. */
function BatchPanel({
  batch,
  current,
  reason,
  capped,
  disclosure,
}: {
  batch: BatchSummary;
  current: AutomationItem;
  reason: string | null;
  capped: boolean;
  disclosure: boolean;
}) {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const counts = [
    plural(batch.issues, "issue", "issues"),
    plural(batch.changes, "change", "changes"),
    plural(batch.sessions, "session", "sessions"),
    `${batch.queued} queued`,
  ].join(" · ");
  const content = (
    <div className="flex min-w-0 flex-col gap-3">
      <p data-testid="batch-counts" className="text-sm text-muted">
        {counts}
      </p>
      {capped && <p className="text-xs text-subtle">Showing recent items</p>}
      {reason && <p className="min-w-0 text-sm whitespace-pre-wrap break-words">{reason}</p>}
      <ul className="flex min-w-0 flex-col gap-1">
        {batch.members.map((m) => {
          const status = itemStatus(m.state);
          const wait = m.hold?.message ?? m.waitReason?.message ?? null;
          const isCurrent = m.id === current.id;
          const title = m.coordination?.phase === "grouped" ? m.coordination.title : m.title;
          return (
            <li
              key={m.id}
              data-testid="batch-member"
              aria-current={isCurrent ? "true" : undefined}
              className={cn(
                "flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5",
                isCurrent && "bg-surface-2",
              )}
            >
              <Link
                to={m.sessionId ? ROUTES.session(m.sessionId) : ROUTES.automation(m.automationId)}
                className="min-w-0 text-sm font-medium break-words hover:underline"
              >
                {issueNumbers(m)} {title}
              </Link>
              <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted">
                <Badge tone={status.tone}>{itemLabel(m)}</Badge>
                {wait && <span className="min-w-0 break-words">{wait}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      <Link to={ROUTES.batch(batch.seedId)} className="text-sm text-accent hover:underline">
        Open the full batch
      </Link>
    </div>
  );
  if (disclosure)
    return (
      <details
        data-testid="assessment-batch"
        className="min-w-0 rounded-lg border border-border px-3 py-2"
      >
        <summary className="cursor-pointer text-sm font-semibold">
          This batch{" "}
          <span className="font-normal text-muted">
            · {plural(batch.issues, "issue", "issues")}
          </span>
        </summary>
        <div className="pt-2">{content}</div>
      </details>
    );
  return (
    <section
      data-testid="assessment-batch"
      aria-label="This batch"
      className="flex min-w-0 flex-col gap-2"
    >
      <h3 className="text-sm font-semibold">This batch</h3>
      {content}
    </section>
  );
}
