import type {
  AssessmentBrief,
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
  TriangleAlert,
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
import {
  ASSESSMENT_LABEL,
  type AssessmentKind,
  assessmentKindOf,
  type BatchSummary,
  batchOf,
} from "./logic";
import { ReaderScroll } from "./Reader";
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

/** The glyph of an assessed plan's row and page: a question for a choice or blocked plan, else a plan. */
export function assessmentStatus(kind: AssessmentKind): StatusInfo {
  return kind === "blocked" || kind === "choice" ? ATTENTION_STATUS.needs_input : PLAN_STATUS;
}

/** What a choice says about itself: answering asks for a revised plan, never for coding. */
export const CHOICE_HELPER =
  "Choosing an option requests a revised plan. It does not approve coding.";

/** The guidance an older blocked plan sends when you ask it for a recommendation. */
export const RECOMMENDATION_REQUEST =
  "Reassess this plan. Separate checks from decisions, recommend a path and ask one concrete question only if my judgment is required.";

/** Whether a decision is an assessment's own guidance question (its requester's data says so). */
function isAssessmentGuidance(d: DecisionRequest): boolean {
  const data = d.data;
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { purpose?: unknown }).purpose === "assessment_guidance"
  );
}

/** The decision with the agent's recommended choice first, as the brief names it. */
function recommendedFirst(
  decision: DecisionRequest,
  brief: AssessmentBrief | null,
): DecisionRequest {
  const q = brief?.question;
  const label = q ? q.choices[q.recommended] : undefined;
  const at = label ? decision.choices.findIndex((c) => c.label === label) : -1;
  if (at <= 0) return decision;
  const first = decision.choices[at];
  if (!first) return decision;
  return { ...decision, choices: [first, ...decision.choices.filter((_, i) => i !== at)] };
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
 * the plan itself as the one document, and, pinned under that document, the reply that asks for
 * a revised plan. The document scrolls; the reply does not.
 */
export function AssessmentDetail({
  attention,
  context,
  nav,
  actions,
  onChanged,
  embedded = false,
  extra,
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
  /** More for the end of the document, such as why this is a separate change. */
  extra?: ReactNode;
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
  const [revising, setRevising] = useState(false);

  const review = state.status === "done" ? state.assessment : null;
  const kind: AssessmentKind = review ? assessmentKindOf(review.status, item) : context.kind;
  const sessionId = review?.sessionId ?? item.sessionId ?? attention.sessionId;
  const batch = embedded ? null : batchOf(item, context.siblings);
  const reason = item.coordination?.phase === "grouped" ? item.coordination.reason : null;
  const number = item.subject.kind === "issue" ? item.subject.number : null;

  // The decision to approve, or the choice to make, is the real one attached to this item,
  // shown once.
  const asksYou = kind === "approval" || kind === "choice";
  const approvalId = asksYou ? (review?.decisionId ?? item.decisionId) : null;
  const approval = asksYou
    ? ((approvalId ? decisions.find((d) => d.id === approvalId) : undefined) ??
      (kind === "choice" ? decisions.find(isAssessmentGuidance) : undefined) ??
      null)
    : null;
  const others = decisions.filter((d) => d.id !== approval?.id);

  const changed = () => {
    reload();
    onChanged?.();
  };

  const header = (
    <header className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-1">
        <StatusGlyph status={assessmentStatus(kind)} className="mr-1" />
        <span
          data-testid="assessment-status"
          className={cn(
            "min-w-0 flex-1 truncate text-sm font-medium",
            kind === "prepared" || kind === "evidence" ? "text-muted" : TONE_TEXT.warning,
          )}
        >
          {ASSESSMENT_LABEL[kind]}
        </span>
        <ItemNav nav={nav} />
      </div>
      <h2
        data-testid="assessment-title"
        className="min-w-0 text-xl leading-snug font-semibold break-words"
      >
        <IssueTitle item={item} />
      </h2>
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
        {project && <span className="min-w-0 break-words">{project.name}</span>}
        {!embedded && automation && (
          <>
            <span aria-hidden>·</span>
            <span className="min-w-0 break-words">{automation.name}</span>
          </>
        )}
        <span aria-hidden>·</span>
        <time dateTime={attention.createdAt}>{formatRelative(attention.createdAt)}</time>
      </p>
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

  const links = (
    <details data-testid="assessment-details" className="max-w-[80ch] min-w-0">
      <summary className="cursor-pointer text-sm font-medium text-muted">Details</summary>
      <div
        className="flex min-w-0 flex-wrap items-center gap-1 pt-1"
        data-testid="assessment-links"
      >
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
    </details>
  );

  const main = (
    <div className="flex min-w-0 flex-col gap-4">
      <AssessmentBody
        state={state}
        kind={kind}
        attention={attention}
        item={item}
        approval={approval}
        revising={revising}
        onToggleRevising={() => setRevising((v) => !v)}
        batchPanel={wide ? null : batchPanel}
        onRetry={reload}
        onChanged={changed}
      />
      <ItemDecisions decisions={others} />
      {extra}
      {links}
      {actions && (
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          {actions}
        </div>
      )}
    </div>
  );

  // A choice without its open question can only be answered in words.
  const composing =
    review &&
    (kind === "evidence"
      ? revising
      : review.status !== "prepared" &&
        (kind === "blocked" || revising || (kind === "choice" && !approval)));
  return (
    <article
      aria-label={`${ASSESSMENT_LABEL[kind]}: ${issueNumbers(item)} ${item.coordination?.phase === "grouped" ? item.coordination.title : item.title}`.trim()}
      data-testid="assessment-detail"
      data-kind={kind}
      tabIndex={-1}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      <ReaderScroll scrollRef={ref} className="flex flex-col gap-4">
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
      </ReaderScroll>
      {composing && (
        <GuidanceBox
          key={`${review.taskId}:${review.runId}`}
          review={review}
          number={number}
          autoFocus={kind !== "blocked"}
          onChanged={changed}
        />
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
  revising,
  onToggleRevising,
  batchPanel,
  onRetry,
  onChanged,
}: {
  state: AssessmentState;
  kind: AssessmentKind;
  attention: AttentionItem;
  item: AutomationItem;
  approval: DecisionRequest | null;
  revising: boolean;
  onToggleRevising: () => void;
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
  const legacy = kind === "blocked";
  // What the agent said it needs, as it said it; the status line above already names the state.
  const blockers = brief?.blockers.trim() || (legacy ? (item.note ?? "") : "");
  const callout = blockers || (legacy ? attention.summary : "");
  const verification = brief?.verification?.trim() || item.verification?.trim() || "";
  const recommendation = brief?.recommendation?.trim() || "";
  const question = brief?.question ?? null;
  // The first thing each kind shows; the rest of the brief goes with the investigation.
  const lead = brief
    ? [
        { label: "Change", text: brief.change, testId: "assessment-change", at: "lead" },
        {
          label: legacy ? "Proposed approach" : "Assumptions",
          text: brief.defaults,
          testId: "assessment-defaults",
          at: legacy ? "lead" : "rest",
        },
        { label: "Follow-up", text: brief.followUp, testId: "assessment-follow-up", at: "rest" },
      ]
        .filter((b) => b.text.trim())
        .map((b) => ({ ...b, at: kind === "choice" && b.at === "lead" ? "rest" : b.at }))
    : [];
  const render = (at: string) => {
    const blocks = lead.filter((b) => b.at === at);
    return blocks.length > 0 ? (
      <div className="flex max-w-[80ch] min-w-0 flex-col gap-3">
        {blocks.map((b) => (
          <BriefBlock key={b.testId} label={b.label} text={b.text} testId={b.testId} />
        ))}
      </div>
    ) : null;
  };
  const rest = render("rest");
  const choice =
    kind === "choice" && approval ? (
      <div className="max-w-[80ch] min-w-0" data-testid="assessment-choice">
        <DecisionCard
          decision={recommendedFirst(approval, brief)}
          helper={CHOICE_HELPER}
          secondary={
            review.replyUnavailable
              ? undefined
              : {
                  label: "Give other instructions",
                  expanded: revising,
                  onClick: onToggleRevising,
                }
          }
          onAnswered={onChanged}
        />
      </div>
    ) : kind === "choice" ? (
      <section
        data-testid="assessment-question"
        className="flex max-w-[80ch] min-w-0 flex-col gap-1"
      >
        <h3 className="text-sm font-semibold break-words">{question?.text ?? attention.summary}</h3>
        {recommendation && (
          <p className="min-w-0 text-sm break-words text-muted">Recommended: {recommendation}</p>
        )}
        <p className="text-sm text-muted">
          This question is no longer open. Give instructions below.
        </p>
      </section>
    ) : null;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {choice}
      {kind !== "choice" && recommendation && (
        <BriefBlock
          label="Recommendation"
          text={recommendation}
          testId="assessment-recommendation"
        />
      )}
      {kind !== "choice" && render("lead")}
      {verification && (
        <section
          data-testid="assessment-verification"
          className="flex max-w-[80ch] min-w-0 flex-col gap-1"
        >
          <h3 className="text-xs font-semibold text-subtle uppercase">
            {kind === "evidence" ? "Evidence needed" : "Still to verify"}
          </h3>
          <p className="min-w-0 text-sm whitespace-pre-wrap break-words">{verification}</p>
        </section>
      )}
      {callout && (
        <section
          data-testid="assessment-blockers"
          aria-label={legacy ? "Still unresolved" : "Open questions"}
          className="flex max-w-[80ch] min-w-0 items-start gap-2 rounded-lg bg-warning-soft px-3 py-2.5"
        >
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="min-w-0">
            {legacy && (
              <h3 className="pb-1 text-xs font-semibold text-subtle uppercase">Still unresolved</h3>
            )}
            <p className="min-w-0 text-sm font-medium whitespace-pre-wrap break-words text-text">
              {callout}
            </p>
          </div>
        </section>
      )}
      {legacy && !review.replyUnavailable && (
        <RequestRecommendation review={review} onChanged={onChanged} />
      )}
      {kind === "approval" && approval && (
        <div className="max-w-[80ch] min-w-0" data-testid="assessment-approval">
          <DecisionCard decision={approval} onAnswered={onChanged} />
        </div>
      )}
      {kind === "approval" && !review.replyUnavailable && (
        <div className="max-w-[80ch] min-w-0">
          <Button
            size="sm"
            variant="secondary"
            data-testid="assessment-request-revision"
            aria-expanded={revising}
            onClick={onToggleRevising}
          >
            Request a revision
          </Button>
        </div>
      )}
      {kind === "evidence" && !review.replyUnavailable && (
        <div className="max-w-[80ch] min-w-0">
          <Button
            size="sm"
            variant="secondary"
            data-testid="assessment-reassess"
            aria-expanded={revising}
            onClick={onToggleRevising}
          >
            Reassess with evidence
          </Button>
        </div>
      )}
      {review.plan ? (
        <details data-testid="assessment-investigation" className="max-w-[80ch] min-w-0">
          <summary className="cursor-pointer text-sm font-semibold">
            Investigation and evidence
          </summary>
          <div className="flex min-w-0 flex-col gap-3 pt-2">
            <section data-testid="assessment-plan" className="min-w-0">
              <Markdown text={review.plan} variant="ui" />
            </section>
            {rest}
          </div>
        </details>
      ) : (
        <>
          {rest}
          {!brief && !approval && (
            <p className="max-w-[80ch] min-w-0 text-sm break-words">{attention.summary}</p>
          )}
          <p className="text-sm text-muted">The full assessment is in its session.</p>
        </>
      )}
      {batchPanel}
      {(kind === "approval" || kind === "evidence") && review.replyUnavailable && (
        <p data-testid="assessment-reply-unavailable" className="max-w-[80ch] text-sm text-muted">
          {review.replyUnavailable}
        </p>
      )}
    </div>
  );
}

/** An older blocked plan, asked once for a recommendation: an explicit action, never automatic. */
function RequestRecommendation({
  review,
  onChanged,
}: {
  review: AssessmentReview;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await reviseAssessment(review.itemId, {
        runId: review.runId,
        decisionId: review.decisionId,
        feedback: RECOMMENDATION_REQUEST,
      });
      toast.success("Plan revision queued");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  return (
    <div className="flex max-w-[80ch] min-w-0 flex-col gap-1.5">
      <div>
        <Button
          size="sm"
          variant="secondary"
          data-testid="assessment-request-recommendation"
          busy={busy}
          onClick={() => void send()}
        >
          Request a recommendation
        </Button>
      </div>
      {error !== null && (
        <ErrorState
          compact
          title="Could not request a recommendation"
          error={errorMessage(error)}
          onRetry={() => void send()}
        />
      )}
    </div>
  );
}

const draftKey = (taskId: string, runId: string) => `pifi:assessment-guidance:${taskId}:${runId}`;

/**
 * The reply that asks for another assessment of the same plan, pinned under the document: kept
 * as a draft in this tab until it is queued. It requests a revised plan; it never approves.
 */
function GuidanceBox({
  review,
  number,
  autoFocus,
  inline,
  submitLabel = "Queue reply",
  onChanged,
}: {
  review: AssessmentReview;
  number: number | null;
  autoFocus?: boolean;
  /** Within a document instead of pinned under it. */
  inline?: boolean;
  submitLabel?: string;
  onChanged: () => void;
}) {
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

  return (
    <section
      data-testid="assessment-guidance"
      className={cn(
        "flex flex-col gap-1.5",
        inline
          ? "max-w-[80ch] min-w-0"
          : "shrink-0 border-t border-border bg-surface px-4 py-3 @[40rem]:px-6",
      )}
    >
      {unavailable && (
        <p data-testid="assessment-reply-unavailable" className="min-w-0 text-sm text-muted">
          {unavailable}
        </p>
      )}
      {error !== null && (
        <ErrorState
          compact
          title="Could not send your guidance"
          error={errorMessage(error)}
          onRetry={text && !tooLong && !unavailable ? () => void send() : undefined}
        />
      )}
      <label htmlFor={id} className="sr-only">
        Your guidance
      </label>
      <div className="flex min-w-0 flex-col rounded-lg border border-border bg-bg focus-within:border-accent">
        <TextArea
          bare
          id={id}
          minRows={2}
          maxHeight="30dvh"
          value={draft}
          placeholder={number !== null ? `Reply about #${number}…` : "Reply about this plan…"}
          aria-invalid={tooLong || undefined}
          aria-describedby={`${id}-help`}
          disabled={busy}
          autoFocus={autoFocus}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className="flex min-w-0 items-center gap-2 px-3 pb-2">
          <p id={`${id}-help`} className="min-w-0 flex-1 text-xs text-muted">
            Requests a revised plan. Does not approve implementation.
            {tooLong && (
              <span className="text-danger">
                {" "}
                {text.length - GUIDANCE_MAX} characters over the {GUIDANCE_MAX} limit.
              </span>
            )}
          </p>
          <Button
            variant="primary"
            size="sm"
            icon={<MessageSquareReply className="size-3.5" />}
            busy={busy}
            disabled={!text || tooLong || !!unavailable}
            onClick={() => void send()}
          >
            {submitLabel}
          </Button>
        </div>
      </div>
    </section>
  );
}

/**
 * What a plan that waits for evidence needs, with the way to hand it over: the same assessment
 * read and revision as an assessed plan's page, by item ID, in the run's own change reader. It
 * raises no notification; a reassessment is asked for here, never retried by the scheduler.
 */
export function EvidencePanel({
  item,
  onChanged,
}: {
  item: AutomationItem;
  onChanged?: () => void;
}) {
  const { state, reload } = useAssessmentReview(item.id, item.updatedAt);
  const [revising, setRevising] = useState(false);
  const review = state.status === "done" ? state.assessment : null;
  const verification = review?.brief?.verification?.trim() || item.verification?.trim() || "";
  const number = item.subject.kind === "issue" ? item.subject.number : null;
  const changed = () => {
    reload();
    onChanged?.();
  };
  return (
    <section data-testid="change-evidence" className="flex max-w-[80ch] min-w-0 flex-col gap-2">
      <h3 className="text-xs font-semibold text-subtle uppercase">Waiting for evidence</h3>
      {verification && (
        <p className="min-w-0 text-sm whitespace-pre-wrap break-words">{verification}</p>
      )}
      <p className="text-sm text-muted">
        Nothing is asked of you until you have this. No code is written meanwhile.
      </p>
      {review?.replyUnavailable && (
        <p data-testid="assessment-reply-unavailable" className="min-w-0 text-sm text-muted">
          {review.replyUnavailable}
        </p>
      )}
      {review && !review.replyUnavailable && (
        <>
          <div>
            <Button
              size="sm"
              variant="secondary"
              data-testid="assessment-reassess"
              aria-expanded={revising}
              onClick={() => setRevising((v) => !v)}
            >
              Reassess with evidence
            </Button>
          </div>
          {revising && (
            <GuidanceBox
              key={`${review.taskId}:${review.runId}`}
              review={review}
              number={number}
              autoFocus
              inline
              submitLabel="Queue reassessment"
              onChanged={changed}
            />
          )}
        </>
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
