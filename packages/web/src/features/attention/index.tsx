import type { AttentionItem, DecisionRequest } from "@pifi/protocol";
import {
  Bell,
  BellOff,
  CheckCheck,
  CircleCheck,
  ExternalLink,
  Eye,
  History,
  ListTodo,
  Server,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, type NavigateFunction, useNavigate, useSearchParams } from "react-router";
import { ROUTES } from "../../app/routes";
import { useBreakpoint } from "../../app/useBreakpoint";
import { InteractionCard, isDocumentPresentation } from "../../components/intent/InteractionCard";
import { UNSUPPORTED_FALLBACK_COPY } from "../../components/intent/unsupported";
import { Button, buttonClasses } from "../../components/ui/Button";
import { ChipTabs } from "../../components/ui/ChipTabs";
import { Sheet } from "../../components/ui/Overlay";
import { PageHeader, TITLE } from "../../components/ui/PageHeader";
import { ATTENTION_STATUS, StatusChip } from "../../components/ui/StatusChip";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { type SwipeAction, SwipeRow } from "../../components/ui/SwipeRow";
import {
  EmptyState,
  ErrorState,
  HostUnavailable,
  LastKnownNote,
  ListLoading,
  LoadingState,
  UnsupportedCapability,
} from "../../components/ui/states";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { useFilter } from "../../prefs";
import { apiPost, errorMessage } from "../../sync/api";
import { useOpenAttention, useSyncStore } from "../../sync/store";
import { dismissAttentionItem } from "../code/SessionActions";
import { DecisionCard } from "../decisions/DecisionCard";
import { isSnoozed, useOpenDecisions } from "../decisions/useDecisions";
import { useFamilies } from "../families/useFamilies";
import { UnfilteredNote } from "../scopes/UnfilteredNote";
import {
  type AssessmentContext,
  AssessmentDetail,
  type AttentionNav,
  assessmentStatus,
  ItemDecisions,
  ItemNav,
} from "./AssessmentDetail";
import {
  ASSESSMENT_LABEL,
  ATTENTION_ACTION_HELP,
  type AttentionDisplayGroup,
  type AttentionShow,
  annotateAttention,
  assessmentKind,
  attachDecisions,
  attentionMeta,
  DISPLAY_GROUPS,
  displayAttention,
  type FamilyAttentionItem,
  normalizeShow,
  openAttentionCount,
  reviewTargetOf,
  visibleAttention,
} from "./logic";
import { type AutomationItemsState, useAutomationItemLists } from "./useAssessment";
import { HISTORY_LIMIT, useAttentionHistory } from "./useAttentionHistory";

export type { AttentionNav } from "./AssessmentDetail";

const GROUP_HINT: Record<AttentionDisplayGroup, string> = {
  plans: "Plans automations assessed, waiting for your approval or to read.",
  needs_input: "Questions from Pi waiting for your answer.",
  failed: "Runs that failed or were blocked. Open the task to see why.",
  ready_for_review: "Finished runs waiting for your review.",
  unsupported_interaction:
    "Questions this client cannot display. Answer them in a terminal attached to the session.",
  host_unreachable:
    "Running work on hosts that stopped responding. Nothing is restarted elsewhere.",
  cache_expiring:
    "Idle sessions whose prompt cache is about to expire. Send a message to keep it warm.",
};

const GROUP_LABEL = (g: AttentionDisplayGroup) =>
  g === "plans" ? "Plans to review" : ATTENTION_STATUS[g].label;

/**
 * What the page knows about a Ready for review item whose task works on an automation item:
 * whether that item's list is loaded and, when the item is an assessed plan, its context.
 */
export interface ReviewState {
  status: AutomationItemsState["status"];
  context: AssessmentContext | null;
  error: unknown;
  reload: () => void;
}

const count = (n: number) => <span className="text-xs tabular-nums opacity-60">{n}</span>;

/**
 * /attention: a queue of one-line items (Needs input, Failed, Ready for review, ...). An item
 * opens in a full-height sheet on the phone and beside the list on wider screens (`?item=`).
 */
export default function AttentionView() {
  const all = useOpenAttention();
  const hydrated = useSyncStore((s) => s.hydrated);
  const [stored, setStored] = useFilter<AttentionShow | "all">("attentionShow", "open");
  const show = normalizeShow(stored);
  const setShow = (v: AttentionShow) => setStored(v);
  const sessions = useSyncStore((s) => s.sessions);
  const families = useFamilies();
  const { decisions } = useOpenDecisions();
  // A decision about a session sits with that session's item; the others form their own group.
  const { items, loose } = useMemo(() => {
    const now = Date.now();
    const annotated = annotateAttention(visibleAttention(all, show), sessions, families);
    const due = show === "open" ? decisions.filter((d) => !isSnoozed(d, now)) : [];
    const split = attachDecisions(annotated, due);
    const snoozed = show === "open" ? decisions.filter((d) => isSnoozed(d, now)) : [];
    return { items: split.items, loose: [...split.loose, ...snoozed] };
  }, [all, show, sessions, families, decisions]);
  // The same count as the nav badge: open items and the decisions that sit with none of them.
  const openCount = useMemo(() => openAttentionCount(all, decisions), [all, decisions]);
  const dismissedCount = useMemo(() => visibleAttention(all, "dismissed").length, [all]);
  // Ready for review items from an automation's tasks may be assessed plans: their automations'
  // items say so. Only those automations are read, once each.
  const tasks = useSyncStore((s) => s.tasks);
  const targets = useMemo(() => {
    const out = new Map<string, NonNullable<ReturnType<typeof reviewTargetOf>>>();
    for (const a of items) {
      const t = reviewTargetOf(a, tasks);
      if (t) out.set(a.id, t);
    }
    return out;
  }, [items, tasks]);
  const automationIds = useMemo(
    () => [...new Set([...targets.values()].map((t) => t.automationId))],
    [targets],
  );
  const refreshKey = useMemo(
    () =>
      [
        ...[...targets.values()].map(
          (t) => `${t.task.id}:${t.task.state}:${t.task.currentRunId}:${t.task.updatedAt}`,
        ),
        ...decisions.map((d) => d.id),
      ].join(","),
    [targets, decisions],
  );
  const { lists, reload: reloadItems } = useAutomationItemLists(automationIds, refreshKey);
  const reviews = useMemo(() => {
    const out = new Map<string, ReviewState>();
    for (const a of items) {
      const t = targets.get(a.id);
      const list = t ? lists[t.automationId] : undefined;
      if (!t || !list) continue;
      const item = list.items.find((i) => i.id === t.itemId);
      const kind = list.status === "done" ? assessmentKind(a, t.task, item) : null;
      out.set(a.id, {
        status: list.status,
        context: kind && item ? { kind, item, siblings: list.items, capped: list.capped } : null,
        error: list.error,
        reload: reloadItems,
      });
    }
    return out;
  }, [items, targets, lists, reloadItems]);
  const { groups, ordered } = useMemo(
    () => displayAttention(items, (a) => reviews.get(a.id)?.context?.kind ?? null),
    [items, reviews],
  );
  const history = useAttentionHistory(show === "history");
  const phone = useBreakpoint() === "mobile";

  const [params, setParams] = useSearchParams();
  const selectedId = params.get("item");
  const select = (id: string | null, replace = false) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (id) next.set("item", id);
        else next.delete("item");
        return next;
      },
      { replace },
    );
  const index = ordered.findIndex((a) => a.id === selectedId);
  const selected = index >= 0 ? ordered[index]! : null;

  // An answered or dismissed item leaves the list: the next one takes its place.
  const lastIndex = useRef(-1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: select is rebuilt each render
  useEffect(() => {
    if (!hydrated) return;
    if (index >= 0) {
      lastIndex.current = index;
      return;
    }
    if (!selectedId) {
      if (!phone && show !== "history" && ordered[0]) select(ordered[0].id, true);
      return;
    }
    const next = ordered[Math.min(Math.max(lastIndex.current, 0), ordered.length - 1)] ?? null;
    select(next ? next.id : null, true);
  }, [index, selectedId, ordered, phone, show, hydrated]);

  const nav: AttentionNav = {
    position: index + 1,
    total: ordered.length,
    onPrev: index > 0 ? () => select(ordered[index - 1]!.id, true) : undefined,
    onNext:
      index >= 0 && index < ordered.length - 1
        ? () => select(ordered[index + 1]!.id, true)
        : undefined,
  };

  const hasDecisions = loose.length > 0;
  const decisionTarget = params.get("decision");
  const decisionsGroup = hasDecisions ? (
    <DecisionsGroup decisions={loose} targetId={decisionTarget} />
  ) : null;
  // A link to a decision that sits with an item opens that item.
  const targetItemId = decisionTarget
    ? (items.find((a) => a.decisions.some((d) => d.id === decisionTarget))?.id ?? null)
    : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: select is rebuilt each render
  useEffect(() => {
    if (targetItemId && targetItemId !== selectedId) select(targetItemId, true);
  }, [targetItemId]);

  const header = (
    <PageHeader
      className="safe-pt-1.5"
      title={<h1 className={cn(TITLE, "min-w-0 flex-1")}>Attention</h1>}
    >
      <ChipTabs
        label="Show"
        className="pb-1"
        value={show}
        onChange={setShow}
        options={[
          { value: "open", label: "Open", badge: openCount > 0 ? count(openCount) : undefined },
          {
            value: "dismissed",
            label: "Dismissed",
            badge: dismissedCount > 0 ? count(dismissedCount) : undefined,
          },
          { value: "history", label: "History" },
        ]}
      />
    </PageHeader>
  );
  const notes = (
    <div className="flex min-w-0 flex-col gap-2 px-3.5 empty:hidden pointer-fine:px-3">
      <UnfilteredNote what="sessions" />
      <LastKnownNote
        subject="attention items"
        consequence="Answers are sent once the connection is back."
        show={hydrated}
      />
    </div>
  );
  let body: ReactNode;
  if (show === "history") {
    body = (
      <div data-testid="attention-history" className="flex min-w-0 flex-col gap-2 px-1.5">
        {!history.data && history.loading ? (
          <LoadingState label="Loading history…" />
        ) : !history.data && history.error ? (
          <ErrorState
            compact
            title="Could not load history"
            error={errorMessage(history.error)}
            onRetry={history.reload}
          />
        ) : !history.data || history.data.length === 0 ? (
          <EmptyState
            icon={<History className="size-8" />}
            title="No history yet"
            description="Resolved questions, failures and reviews show up here."
          />
        ) : (
          <>
            <ul className="flex min-w-0 flex-col gap-2">
              {history.data.map((a) => (
                <li key={a.id} className="min-w-0">
                  <HistoryRow item={a} />
                </li>
              ))}
            </ul>
            {history.data.length >= HISTORY_LIMIT && (
              <p className="px-1 text-sm text-muted">Showing the {HISTORY_LIMIT} most recent.</p>
            )}
          </>
        )}
      </div>
    );
  } else if (!hydrated) {
    body = <ListLoading label="Loading attention…" rows={4} />;
  } else if (items.length === 0 && !hasDecisions) {
    body =
      show === "dismissed" ? (
        <EmptyState
          icon={<Bell className="size-8" />}
          title="No dismissed items"
          description="Items you dismiss stay here until their question or task is resolved."
          action={{ label: "Show open", onClick: () => setShow("open") }}
        />
      ) : (
        <EmptyState
          icon={<Bell className="size-8" />}
          title={dismissedCount > 0 ? "All caught up" : "Nothing needs your attention"}
          description={
            dismissedCount > 0
              ? `${dismissedCount} dismissed ${dismissedCount === 1 ? "item is" : "items are"} still open.`
              : "Questions, failures and finished work show up here."
          }
          action={
            dismissedCount > 0
              ? { label: "Show dismissed", onClick: () => setShow("dismissed") }
              : { label: "Go to Sessions", to: ROUTES.code }
          }
          secondaryAction={
            dismissedCount > 0
              ? { label: "Go to Sessions", to: ROUTES.code }
              : { label: "Go to Tasks", to: ROUTES.tasks }
          }
        />
      );
  } else {
    const section = (reason: AttentionDisplayGroup) => {
      if (groups[reason].length === 0) return null;
      return (
        <section
          key={reason}
          data-testid={`attention-group-${reason}`}
          aria-labelledby={`att-${reason}`}
          className="flex min-w-0 flex-col"
        >
          <h2
            id={`att-${reason}`}
            title={GROUP_HINT[reason]}
            className="flex items-center justify-between px-2 pt-2 pb-0.5 text-xs font-semibold text-subtle"
          >
            <span>{GROUP_LABEL(reason)}</span>
            <span className="tabular-nums">{groups[reason].length}</span>
          </h2>
          <ul className="flex min-w-0 flex-col">
            {groups[reason].map((a) => (
              <AttentionListRow
                key={a.id}
                item={a}
                assessment={reviews.get(a.id)?.context ?? undefined}
                selected={a.id === selectedId}
                onOpen={() => select(a.id)}
              />
            ))}
          </ul>
        </section>
      );
    };
    // One order for the page: what waits on your answer first (questions in live sessions, then
    // decisions), then failures, reviews and the rest; inside a group, what blocks something else.
    const [first, ...rest] = DISPLAY_GROUPS;
    body = (
      <>
        {section(first!)}
        {decisionsGroup}
        {rest.map(section)}
      </>
    );
  }
  const list = (
    <section
      aria-label="Attention items"
      tabIndex={-1}
      data-keyboard-scope
      data-keyboard-default
      className="flex min-w-0 flex-col gap-2 px-1.5 pb-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      {body}
    </section>
  );

  if (phone) {
    return (
      <div className="flex w-full min-w-0 flex-col gap-1">
        {header}
        {notes}
        {list}
        <Sheet open={!!selected} onClose={() => select(null)} title="Attention item" fullHeight>
          {selected && <SelectedItem item={selected} nav={nav} review={reviews.get(selected.id)} />}
        </Sheet>
      </div>
    );
  }
  return (
    <div className="absolute inset-0 flex min-w-0">
      <div className="flex w-[360px] shrink-0 flex-col gap-1 border-r border-border">
        {header}
        {notes}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{list}</div>
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain">
        {selected && show !== "history" ? (
          <div
            data-testid="attention-detail"
            className="@container w-full min-w-0 px-4 py-4 @[40rem]:px-6 @[40rem]:py-5"
          >
            <SelectedItem item={selected} nav={nav} review={reviews.get(selected.id)} />
          </div>
        ) : (
          <EmptyState
            icon={<Bell className="size-8" />}
            title="Nothing selected"
            description="Choose an item on the left."
          />
        )}
      </div>
    </div>
  );
}

/** The selected item in full, on the phone's sheet and beside the list alike. */
function SelectedItem({
  item,
  nav,
  review,
}: {
  item: AttentionItem & { decisions: DecisionRequest[] };
  nav: AttentionNav;
  review?: ReviewState;
}) {
  // An assessed plan shows its own decisions, once.
  if (review?.context) return <AttentionRow item={item} nav={nav} review={review} />;
  return (
    <>
      <AttentionRow item={item} nav={nav} review={review} />
      <ItemDecisions decisions={item.decisions} />
    </>
  );
}

/**
 * Open decision requests, any requester's, that no item on the page stands for, as cards: the
 * ones to answer now (oldest first), then the snoozed ones in a disclosure. `?decision=<id>`
 * scrolls to one and rings it briefly.
 */
function DecisionsGroup({
  decisions,
  targetId,
}: {
  decisions: DecisionRequest[];
  targetId: string | null;
}) {
  const { due, snoozed } = useMemo(() => {
    const now = Date.now();
    const sorted = [...decisions].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return {
      due: sorted.filter((d) => !isSnoozed(d, now)),
      snoozed: sorted.filter((d) => isSnoozed(d, now)),
    };
  }, [decisions]);
  const targetSnoozed = snoozed.some((d) => d.id === targetId);
  const [snoozedOpen, setSnoozedOpen] = useState(false);
  const [ringed, setRinged] = useState<string | null>(null);
  const present = decisions.some((d) => d.id === targetId);
  const refs = useRef<Record<string, HTMLLIElement | null>>({});

  useEffect(() => {
    if (targetSnoozed) setSnoozedOpen(true);
  }, [targetSnoozed]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: targetSnoozed opens the disclosure first
  useEffect(() => {
    if (!targetId || !present) return;
    refs.current[targetId]?.scrollIntoView?.({ block: "center" });
    setRinged(targetId);
    const t = window.setTimeout(() => setRinged(null), 2500);
    return () => window.clearTimeout(t);
  }, [targetId, present, snoozedOpen]);

  const card = (d: DecisionRequest) => (
    <li
      key={d.id}
      ref={(el) => {
        refs.current[d.id] = el;
      }}
      className={cn(
        "min-w-0 rounded-lg transition-shadow",
        ringed === d.id && "ring-2 ring-accent",
      )}
    >
      <DecisionCard decision={d} />
    </li>
  );
  return (
    <section
      data-testid="attention-group-decisions"
      aria-labelledby="att-decisions"
      className="flex min-w-0 flex-col"
    >
      <h2
        id="att-decisions"
        title="Requests waiting for your decision."
        className="flex items-center justify-between px-2 pt-2 pb-0.5 text-xs font-semibold text-subtle"
      >
        <span>Decisions</span>
        <span className="tabular-nums">{due.length}</span>
      </h2>
      {due.length > 0 && <ul className="flex min-w-0 flex-col gap-2 pt-1">{due.map(card)}</ul>}
      {snoozed.length > 0 && (
        <details
          data-testid="decisions-snoozed"
          className="px-1 pt-2"
          open={snoozedOpen}
          onToggle={(e) => setSnoozedOpen(e.currentTarget.open)}
        >
          <summary className="cursor-pointer px-1 text-xs text-subtle">
            {snoozed.length} snoozed
          </summary>
          <ul className="flex min-w-0 flex-col gap-2 pt-2">{snoozed.map(card)}</ul>
        </details>
      )}
    </section>
  );
}

/** One fixed-height row of the queue. */
function AttentionListRow({
  item,
  assessment,
  selected,
  onOpen,
}: {
  item: FamilyAttentionItem & { decisions: DecisionRequest[] };
  /** The item is an automation's assessed plan: its issue and what it waits for. */
  assessment?: AssessmentContext;
  selected: boolean;
  onOpen: () => void;
}) {
  const project = useSyncStore((s) => (item.projectId ? s.projects[item.projectId] : undefined));
  const task = useSyncStore((s) => (item.taskId ? s.tasks[item.taskId] : undefined));
  const session = useSyncStore((s) => (item.sessionId ? s.sessions[item.sessionId] : undefined));
  const interaction = useSyncStore((s) =>
    item.interactionId ? s.interactions[item.interactionId] : undefined,
  );
  const phone = useBreakpoint() === "mobile";
  const navigate = useNavigate();
  const planned = assessment?.item;
  const title = planned
    ? `${planned.subject.kind === "issue" ? `#${planned.subject.number} ` : ""}${
        planned.coordination?.phase === "grouped" ? planned.coordination.title : planned.title
      }`
    : interaction?.title?.trim() || task?.title || session?.title || item.summary;
  const meta = [
    assessment
      ? [project?.name, ASSESSMENT_LABEL[assessment.kind]].filter(Boolean).join(" · ")
      : attentionMeta(project, task, session),
    item.acknowledgedAt ? `Dismissed ${formatRelative(item.acknowledgedAt)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const button = (
    <button
      type="button"
      data-testid="attention-row"
      data-keyboard-item
      aria-current={selected ? "true" : undefined}
      onClick={onOpen}
      className={cn(
        "flex h-[60px] w-full min-w-0 items-center gap-3 rounded-lg px-2 text-left outline-offset-[-2px] pointer-fine:h-[52px]",
        selected ? "bg-surface-2" : "hover:bg-surface-2",
      )}
    >
      <StatusGlyph
        status={assessment ? assessmentStatus(assessment.kind) : ATTENTION_STATUS[item.reason]}
      />
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-[15px] leading-5 font-semibold pointer-fine:text-sm">
            {title}
          </span>
          {item.decisions.length > 0 && (
            <span
              data-testid="attention-decision"
              title={item.decisions.map((d) => d.title).join("\n")}
              className="shrink-0 rounded-full bg-warning-soft px-1.5 text-xs leading-4 font-medium text-warning"
            >
              {item.decisions.length === 1 ? "decision" : `${item.decisions.length} decisions`}
            </span>
          )}
          <time dateTime={item.createdAt} className="shrink-0 text-xs text-subtle tabular-nums">
            {formatRelative(item.createdAt)}
          </time>
        </span>
        <span
          className={cn("truncate text-xs leading-4 text-muted", item.starter && "pr-[10.5rem]")}
        >
          {meta}
        </span>
      </span>
    </button>
  );
  // The context is a link, which cannot sit inside the row's button: it overlays the meta line.
  const row = (
    <div className="relative min-w-0">
      {button}
      {item.starter && <StarterContext starter={item.starter} awaited={item.awaited} />}
    </div>
  );
  if (!phone) return <li className="min-w-0">{row}</li>;
  return (
    <li className="min-w-0">
      <SwipeRow
        className="rounded-lg"
        {...attentionSwipeActions(item, {
          clearable: interaction?.state !== "pending",
          sessionHref: sessionHrefOf(item),
          navigate,
        })}
      >
        {row}
      </SwipeRow>
    </li>
  );
}

/** "for <starter>" under a started session's item; "blocking <starter>" when the starter waits on it. */
function StarterContext({
  starter,
  awaited,
}: {
  starter: NonNullable<FamilyAttentionItem["starter"]>;
  awaited: boolean;
}) {
  const name = starter.title ?? "another session";
  return (
    <Link
      to={ROUTES.session(starter.id)}
      data-testid={awaited ? "attention-blocking" : "attention-starter"}
      title={awaited ? `${name} is waiting on this session's reply` : `Started by ${name}`}
      className={cn(
        // The meta line leaves exactly this much room (its padding above), so the two never overlap.
        "absolute right-2 bottom-1 max-w-[10rem] truncate text-xs leading-4",
        awaited
          ? "rounded-full bg-warning-soft px-1.5 font-medium text-warning"
          : "text-muted hover:text-text",
      )}
    >
      {awaited ? "blocking" : "for"} {name}
    </Link>
  );
}

function sessionHrefOf(item: AttentionItem): string | null {
  return item.sessionId
    ? item.interactionId
      ? ROUTES.interaction(item.sessionId, item.interactionId)
      : ROUTES.session(item.sessionId)
    : null;
}

async function acknowledgeItem(item: AttentionItem): Promise<void> {
  const res = await apiPost<AttentionItem>(
    `/api/attention/${encodeURIComponent(item.id)}/acknowledge`,
  );
  const next =
    res && typeof res === "object" && "id" in res
      ? res
      : { ...item, acknowledgedAt: new Date().toISOString() };
  useSyncStore.setState((s) =>
    s.attention[item.id] ? { attention: { ...s.attention, [item.id]: next } } : {},
  );
}

/** The phone's swipes on an item: right opens its session, left clears or dismisses it. */
function attentionSwipeActions(
  item: AttentionItem,
  {
    clearable,
    sessionHref,
    navigate,
  }: { clearable: boolean; sessionHref: string | null; navigate: NavigateFunction },
): { leading: SwipeAction[]; trailing: SwipeAction[] } {
  const trailing: SwipeAction[] = [];
  if (clearable) {
    trailing.push({
      id: "clear",
      label: "Clear",
      icon: <CheckCheck aria-hidden className="size-5" />,
      tone: "green",
      removes: true,
      onAction: async () => {
        try {
          await dismissAttentionItem(item);
          toast.success("Cleared. It is in History.");
        } catch (e) {
          toast.error(errorMessage(e));
          throw e;
        }
      },
    });
  }
  if (!item.acknowledgedAt) {
    trailing.push({
      id: "dismiss",
      label: "Dismiss",
      icon: <BellOff aria-hidden className="size-5" />,
      tone: "gray",
      onAction: async () => {
        try {
          await acknowledgeItem(item);
          toast.success("Dismissed from the badge. Clear it to stop flagging the session.");
        } catch (e) {
          toast.error(errorMessage(e));
        }
      },
    });
  }
  const leading: SwipeAction[] = sessionHref
    ? [
        {
          id: "open",
          label: "Open",
          icon: <ExternalLink aria-hidden className="size-5" />,
          tone: "blue",
          onAction: () => navigate(sessionHref),
        },
      ]
    : [];
  return { leading, trailing };
}

/** Clear and Dismiss for an item, with their errors: kept apart from answering it. */
function ItemActions({ item, clearable }: { item: AttentionItem; clearable: boolean }) {
  const [busy, setBusy] = useState(false);
  const [ackError, setAckError] = useState<unknown>(null);
  const acknowledge = async () => {
    setBusy(true);
    setAckError(null);
    try {
      await acknowledgeItem(item);
      toast.success("Dismissed from the badge. Clear it to stop flagging the session.");
    } catch (e) {
      setAckError(e);
    } finally {
      setBusy(false);
    }
  };

  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<unknown>(null);
  const clear = async () => {
    setClearing(true);
    setClearError(null);
    try {
      await dismissAttentionItem(item);
      toast.success("Cleared. It is in History.");
    } catch (e) {
      setClearError(e);
    } finally {
      setClearing(false);
    }
  };
  return (
    <>
      {clearable && (
        <Button
          size="sm"
          variant="ghost"
          busy={clearing}
          onClick={() => void clear()}
          description={ATTENTION_ACTION_HELP.clear}
        >
          Clear
        </Button>
      )}
      {item.acknowledgedAt ? (
        <span className="inline-flex items-center gap-1 text-xs text-muted">
          <CircleCheck aria-hidden className="size-3.5" />
          Dismissed {formatRelative(item.acknowledgedAt)}
        </span>
      ) : (
        <Button
          size="sm"
          busy={busy}
          onClick={() => void acknowledge()}
          description={ATTENTION_ACTION_HELP.dismiss}
        >
          Dismiss
        </Button>
      )}
      {ackError !== null && (
        <ErrorState
          compact
          className="basis-full"
          title="Could not dismiss"
          error={errorMessage(ackError)}
          onRetry={() => void acknowledge()}
        />
      )}
      {clearError !== null && (
        <ErrorState
          compact
          className="basis-full"
          title="Could not clear"
          error={errorMessage(clearError)}
          onRetry={() => void clear()}
        />
      )}
    </>
  );
}

/**
 * One attention item in full: its question or plan, and what you can do about it. A Ready for
 * review item whose automation item is an assessed plan (`review.context`) shows that plan.
 */
export function AttentionRow({
  item,
  nav,
  review,
}: {
  item: AttentionItem & { decisions?: DecisionRequest[] };
  nav?: AttentionNav;
  /** Set when the item's task works on an automation item. */
  review?: ReviewState;
}) {
  const project = useSyncStore((s) => (item.projectId ? s.projects[item.projectId] : undefined));
  const task = useSyncStore((s) => (item.taskId ? s.tasks[item.taskId] : undefined));
  const session = useSyncStore((s) => (item.sessionId ? s.sessions[item.sessionId] : undefined));
  const host = useSyncStore((s) => (session ? s.hosts[session.hostId] : undefined));
  const interaction = useSyncStore((s) =>
    item.interactionId ? s.interactions[item.interactionId] : undefined,
  );

  // A question Pi is still waiting on is answered, not cleared.
  const clearable = interaction?.state !== "pending";
  const actions = <ItemActions item={item} clearable={clearable} />;

  if (review?.context) {
    return (
      <AssessmentDetail
        attention={item}
        context={review.context}
        nav={nav}
        actions={actions}
        onChanged={review.reload}
      />
    );
  }

  const sessionHref = sessionHrefOf(item);
  const hostOffline = !!host && host.connectivity !== "connected";
  // An automation's item that is still loading may be a plan, not finished work: no diff link yet.
  const pendingReview = item.reason === "ready_for_review" && review?.status === "loading";
  const reviewFailed = item.reason === "ready_for_review" && review?.status === "error";

  let action: React.ReactNode = null;
  switch (item.reason) {
    case "needs_input":
      action =
        interaction && interaction.state === "pending" ? (
          <InteractionCard
            flush
            // The row already says Needs input: the question shows as it does in a session's dock.
            mode={isDocumentPresentation(interaction.presentation) ? "card" : "dock"}
            keys={false}
            className="w-full"
            interaction={interaction}
            readOnlyReason={
              hostOffline
                ? `Host ${host?.name} is offline. You can answer once it reconnects.`
                : session?.readOnly
                  ? "This session is read-only."
                  : null
            }
          />
        ) : interaction ? (
          <InteractionCard flush interaction={interaction} />
        ) : sessionHref ? (
          <Link to={sessionHref} className={buttonClasses("primary", "sm")}>
            <ExternalLink aria-hidden className="size-3.5" />
            Answer in session
          </Link>
        ) : null;
      break;
    case "failed":
      action = item.taskId ? (
        <Link to={ROUTES.task(item.taskId)} className={buttonClasses("primary", "sm")}>
          <ListTodo aria-hidden className="size-3.5" />
          Open task
        </Link>
      ) : null;
      break;
    case "ready_for_review":
      action = pendingReview ? (
        <LoadingState label="Loading its automation…" className="py-3" />
      ) : reviewFailed ? (
        <div className="flex min-w-0 flex-col items-start gap-2">
          <ErrorState
            compact
            title="Could not load its automation"
            error={errorMessage(review?.error)}
            onRetry={review?.reload}
          />
          {item.sessionId && (
            <Link to={ROUTES.session(item.sessionId)} className={buttonClasses("primary", "sm")}>
              <ExternalLink aria-hidden className="size-3.5" />
              Open session
            </Link>
          )}
        </div>
      ) : item.sessionId ? (
        <Link
          to={`${ROUTES.session(item.sessionId)}?tab=changes`}
          className={buttonClasses("primary", "sm")}
        >
          <Eye aria-hidden className="size-3.5" />
          Review changes
        </Link>
      ) : item.taskId ? (
        <Link to={ROUTES.task(item.taskId)} className={buttonClasses("primary", "sm")}>
          <Eye aria-hidden className="size-3.5" />
          Open review
        </Link>
      ) : null;
      break;
    case "unsupported_interaction":
      action = interaction ? (
        <InteractionCard
          interaction={interaction}
          readOnlyReason={
            hostOffline
              ? `Host ${host?.name} is offline. You can choose once it reconnects.`
              : session?.readOnly
                ? "This session is read-only."
                : null
          }
        />
      ) : (
        <UnsupportedCapability capability="This dialog" reason={UNSUPPORTED_FALLBACK_COPY} />
      );
      break;
    case "host_unreachable":
      action = host ? (
        <HostUnavailable
          compact
          hostName={host.name}
          connectivity={host.connectivity === "reconnecting" ? "reconnecting" : "unreachable"}
          lastSeenAt={host.lastSeenAt}
        />
      ) : null;
      break;
  }

  const metaText = attentionMeta(project, task, session);
  const title = task?.title ?? session?.title ?? item.summary;
  // The title stands on its own line: the line above names what else there is, once each.
  const context = [
    project?.name,
    task && session && session.title !== task.title ? session.title : null,
  ].filter(Boolean);

  const showsCard =
    !!interaction && (item.reason === "needs_input" || item.reason === "unsupported_interaction");

  const plan =
    item.reason === "needs_input" &&
    interaction?.state === "pending" &&
    isDocumentPresentation(interaction.presentation);
  return (
    <article
      aria-label={
        plan
          ? `Plan awaiting approval: ${metaText}`
          : `${ATTENTION_STATUS[item.reason].label}: ${title}`
      }
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      <div className="flex min-w-0 items-center gap-1">
        <StatusGlyph status={ATTENTION_STATUS[item.reason]} className="mr-1" />
        <span
          className="flex min-w-0 flex-1 items-baseline gap-1.5 truncate text-sm text-muted"
          title={metaText}
        >
          <span className="shrink-0 font-medium">{ATTENTION_STATUS[item.reason].label}</span>
          {context.map((c) => (
            <span key={c} className="min-w-0 truncate">
              <span aria-hidden>· </span>
              {c}
            </span>
          ))}
          <span aria-hidden>·</span>
          <time dateTime={item.createdAt} className="shrink-0 text-xs text-subtle">
            {formatRelative(item.createdAt)}
          </time>
        </span>
        <ItemNav nav={nav} />
        {sessionHref && (
          <Link
            to={sessionHref}
            aria-label="Open session"
            title="Open session"
            className={buttonClasses("ghost", "sm", "size-9 px-0")}
          >
            <ExternalLink aria-hidden className="size-4" />
          </Link>
        )}
      </div>
      <h2
        data-testid="attention-title"
        className="min-w-0 text-base leading-snug font-semibold break-words"
      >
        {title}
      </h2>
      {!showsCard && title !== item.summary && (
        <p className="max-w-[80ch] min-w-0 text-sm break-words">{item.summary}</p>
      )}
      {action && (
        <div className={cn("flex min-w-0 flex-col", showsCard ? "items-stretch" : "items-start")}>
          {action}
        </div>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {item.reason !== "failed" && item.taskId && (
          <Link to={ROUTES.task(item.taskId)} className={buttonClasses("ghost", "sm")}>
            <ListTodo aria-hidden className="size-3.5" />
            Task
          </Link>
        )}
        {item.reason === "host_unreachable" && host && (
          <Link
            to={`${ROUTES.settings("hosts")}/${encodeURIComponent(host.id)}`}
            className={buttonClasses("ghost", "sm")}
          >
            <Server aria-hidden className="size-3.5" />
            Host details
          </Link>
        )}
        <span className="ml-auto" />
        {actions}
      </div>
    </article>
  );
}

function HistoryRow({ item }: { item: AttentionItem }) {
  const project = useSyncStore((s) => (item.projectId ? s.projects[item.projectId] : undefined));
  const task = useSyncStore((s) => (item.taskId ? s.tasks[item.taskId] : undefined));
  const session = useSyncStore((s) => (item.sessionId ? s.sessions[item.sessionId] : undefined));
  return (
    <article
      aria-label={`${ATTENTION_STATUS[item.reason].label}: ${task?.title ?? session?.title ?? item.summary}`}
      tabIndex={-1}
      data-keyboard-item
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-surface p-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <StatusChip kind="attention" value={item.reason} size="sm" />
        <span className="min-w-0 flex-1 truncate text-xs text-muted">
          {attentionMeta(project, task, session)}
        </span>
        {item.resolvedAt && (
          <time dateTime={item.resolvedAt} className="shrink-0 text-xs text-subtle">
            Resolved {formatRelative(item.resolvedAt)}
          </time>
        )}
      </div>
      <p className="min-w-0 text-sm break-words">{item.summary}</p>
      {(item.taskId || item.sessionId) && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {item.taskId && (
            <Link to={ROUTES.task(item.taskId)} className={buttonClasses("ghost", "sm")}>
              <ListTodo aria-hidden className="size-3.5" />
              Task
            </Link>
          )}
          {item.sessionId && (
            <Link to={ROUTES.session(item.sessionId)} className={buttonClasses("ghost", "sm")}>
              <ExternalLink aria-hidden className="size-3.5" />
              Open session
            </Link>
          )}
        </div>
      )}
    </article>
  );
}
