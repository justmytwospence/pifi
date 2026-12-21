import type { AttentionItem, AutomationBatchSummary, DecisionRequest } from "@pifi/protocol";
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
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, type NavigateFunction, useNavigate, useSearchParams } from "react-router";
import { ROUTES } from "../../app/routes";
import { useBreakpoint } from "../../app/useBreakpoint";
import {
  draftKeyOf,
  InteractionCard,
  InteractionDrafts,
  isDocumentPresentation,
} from "../../components/intent/InteractionCard";
import { UNSUPPORTED_FALLBACK_COPY } from "../../components/intent/unsupported";
import { Button, buttonClasses } from "../../components/ui/Button";
import { ChipTabs } from "../../components/ui/ChipTabs";
import { Sheet } from "../../components/ui/Overlay";
import { PageHeader, TITLE } from "../../components/ui/PageHeader";
import { Screen } from "../../components/ui/Screen";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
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
import { shell } from "../../native/native";
import { useFilter } from "../../prefs";
import { errorMessage } from "../../sync/api";
import { useOpenAttention, useSyncStore } from "../../sync/store";
import { type BatchState, refreshBatches, useBatch, useBatches } from "../automations/useBatches";
import { dismissAttentionItem } from "../code/SessionActions";
import { DecisionCard } from "../decisions/DecisionCard";
import { isSnoozed, useOpenDecisions } from "../decisions/useDecisions";
import { useFamilies } from "../families/useFamilies";
import { FeedRow } from "../feeds/FeedRows";
import { feedAttention } from "../feeds/model";
import { useSessionFeeds } from "../feeds/store";
import { UnfilteredNote } from "../scopes/UnfilteredNote";
import {
  type AssessmentContext,
  AssessmentDetail,
  type AttentionNav,
  assessmentStatus,
  ItemDecisions,
  ItemNav,
} from "./AssessmentDetail";
import { BackLink, BatchAttention, BatchListRow } from "./BatchAttention";
import {
  ATTENTION_ACTION_HELP,
  type AttentionDisplayGroup,
  type AttentionRowView,
  type AttentionShow,
  acknowledgeItem,
  annotateAttention,
  assessmentKind,
  attentionMeta,
  batchRefreshKey,
  DISPLAY_GROUPS,
  describeAttentionRow,
  type FamilyAttentionItem,
  GROUP_LABEL,
  inboxRows,
  type ListedRow,
  linkedToAutomation,
  normalizeShow,
  openAttentionCount,
  reviewTargetOf,
  sessionHrefOf,
} from "./logic";
import { ReaderScroll } from "./Reader";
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
 * The Attention page's data, shared with a batch's own page: what is open, the decisions, the
 * assessed plans behind Ready for review items, and the one projection (`inboxRows`) of them
 * that the count, the list and the selection all use. Batches are read only when some open item
 * belongs to an automation's task (or `forceBatches`): a declined or missing read leaves every
 * request listed on its own.
 */
export function useInbox(show: AttentionShow, forceBatches = false) {
  const all = useOpenAttention();
  const sessions = useSyncStore((s) => s.sessions);
  const tasks = useSyncStore((s) => s.tasks);
  const families = useFamilies();
  const { decisions, loading: decisionsLoading } = useOpenDecisions();
  const linked = useMemo(() => linkedToAutomation(all, tasks, decisions), [all, tasks, decisions]);
  const batchKey = useMemo(() => batchRefreshKey(all, decisions, tasks), [all, decisions, tasks]);
  const { batches, status: batchStatus } = useBatches({
    enabled: forceBatches || linked,
    refreshKey: batchKey,
  });
  const annotated = useMemo(
    () => annotateAttention(all, sessions, families),
    [all, sessions, families],
  );
  // Which items exist does not depend on how they are grouped or ordered.
  const items = useMemo(
    () => inboxRows(annotated, decisions, tasks, batches, show).items,
    [annotated, decisions, tasks, batches, show],
  );
  // Ready for review items from an automation's tasks may be assessed plans: their automations'
  // items say so. Only those automations are read, once each.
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
  const inbox = useMemo(
    () =>
      inboxRows(annotated, decisions, tasks, batches, show, Date.now(), (a) => {
        return reviews.get(a.id)?.context?.kind ?? null;
      }),
    [annotated, decisions, tasks, batches, show, reviews],
  );
  // The same selector as the nav badge for Open; Dismissed groups its own tab the same way.
  const openCount = useMemo(
    () => openAttentionCount(all, decisions, Date.now(), tasks, batches),
    [all, decisions, tasks, batches],
  );
  const dismissedCount = useMemo(
    () => inboxRows(all, decisions, tasks, batches, "dismissed").count,
    [all, decisions, tasks, batches],
  );
  return { inbox, reviews, openCount, dismissedCount, batchStatus, linked, decisionsLoading };
}

/** The links that select a row; selecting one clears the others (and the list-only state). */
const EMPTY_PARAMS = ["item", "batch", "change", "inbox", "view", "from"] as const;

/**
 * /attention: a queue of one-line items (Needs input, Failed, Ready for review, ...) and one
 * row for each coordinated batch with requests waiting. A row opens in a full-height sheet on
 * the phone and beside the list on wider screens (`?item=` a request, `?batch=` a batch row,
 * `?decision=` a decision request, which opens the row it sits with). A batch takes the whole
 * content area, with an `Attention` link back to the list alone (`?inbox=1`, which selects
 * nothing); `?change=` selects a change of the batch that no request waits on.
 */
/** Attention, with a reader-local memory of unsent messages while it stays open. */
export default function AttentionView() {
  return (
    <InteractionDrafts>
      <AttentionPage />
    </InteractionDrafts>
  );
}

function AttentionPage() {
  const hydrated = useSyncStore((s) => s.hydrated);
  const [stored, setStored] = useFilter<AttentionShow | "all">("attentionShow", "open");
  const show = normalizeShow(stored);
  const setShow = (v: AttentionShow) => setStored(v);
  const { inbox, reviews, openCount, dismissedCount, batchStatus, linked, decisionsLoading } =
    useInbox(show);
  const { groups, ordered, loose, items } = inbox;
  // Sessions other runtimes own that wait on you or failed: listed after PiFi's own, read-only.
  const feeds = useSessionFeeds();
  const feedHosts = useSyncStore((s) => s.hosts);
  const externalRows = useMemo(
    () => (show === "open" ? feedAttention(feeds, feedHosts) : []),
    [feeds, feedHosts, show],
  );
  const externalOpen = useMemo(() => feedAttention(feeds, feedHosts).length, [feeds, feedHosts]);
  const history = useAttentionHistory(show === "history");
  const phone = useBreakpoint() === "mobile";

  const [params, setParams] = useSearchParams();
  const itemParam = params.get("item");
  const batchParam = params.get("batch");
  const decisionTarget = params.get("decision");
  const changeParam = params.get("change");
  /** `?view=overview` asks for the run overview; `?from=` is the change a link came from. */
  const overviewParam = params.get("view") === "overview";
  const fromParam = params.get("from");
  /** The list alone, from the batch's back link: nothing is selected until you choose. */
  const inboxOnly =
    params.get("inbox") === "1" && !itemParam && !batchParam && !decisionTarget && !changeParam;
  /** The batch whose row takes focus again when its back link was used. */
  const returnTo = useRef<string | null>(null);
  /** The list's scroll position, kept across a batch that replaces it. */
  const listScroll = useRef(0);
  const listRef = useCallback((el: HTMLDivElement | null) => {
    if (el) el.scrollTop = listScroll.current;
  }, []);
  /** Selecting a row clears what another row's link left in the URL. */
  const selectRow = (row: ListedRow<AnnotatedItem> | null, replace = false) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        for (const k of EMPTY_PARAMS) next.delete(k);
        if (row?.kind === "item") next.set("item", row.item.id);
        if (row?.kind === "batch") {
          next.set("batch", row.seedId);
          next.delete("decision");
        }
        return next;
      },
      { replace },
    );
  /** Chooses one request of a batch: the batch stays selected, the request is its child link. */
  const focusChild = (row: Extract<ListedRow<AnnotatedItem>, { kind: "batch" }>, key: string) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        const child = row.children.find((c) => c.key === key);
        next.set("batch", row.seedId);
        next.delete("item");
        next.delete("decision");
        next.delete("change");
        next.delete("view");
        next.delete("from");
        if (child?.kind === "item") next.set("item", key);
        if (child?.kind === "decision") next.set("decision", key);
        return next;
      },
      { replace: true },
    );
  /** Chooses a change of the batch that no request waits on. */
  const focusChange = (row: Extract<ListedRow<AnnotatedItem>, { kind: "batch" }>, id: string) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.set("batch", row.seedId);
        next.delete("item");
        next.delete("decision");
        next.delete("view");
        next.delete("from");
        next.set("change", id);
        return next;
      },
      { replace: true },
    );
  /** Chooses the run overview of the batch; it leaves any request or change. */
  const focusOverview = (row: Extract<ListedRow<AnnotatedItem>, { kind: "batch" }>) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.set("batch", row.seedId);
        next.delete("item");
        next.delete("decision");
        next.delete("change");
        next.delete("from");
        next.set("view", "overview");
        return next;
      },
      { replace: true },
    );
  const holds = (r: ListedRow<AnnotatedItem>, key: string) =>
    r.kind === "item" ? r.item.id === key : r.children.some((c) => c.key === key);
  // An exact request link finds its row, alone or in its batch; a batch link finds the batch.
  let index = itemParam ? ordered.findIndex((r) => holds(r, itemParam)) : -1;
  if (index < 0 && decisionTarget)
    index = ordered.findIndex((r) => r.kind === "batch" && holds(r, decisionTarget));
  if (index < 0 && batchParam)
    index = ordered.findIndex((r) => r.kind === "batch" && r.seedId === batchParam);
  const selected = index >= 0 ? ordered[index]! : null;
  const selectedKey = itemParam ?? batchParam;
  const focusKey =
    selected?.kind === "batch"
      ? ([itemParam, decisionTarget].find((k) => !!k && holds(selected, k)) ?? null)
      : null;
  const batchesLoading = linked && (batchStatus === "idle" || batchStatus === "loading");

  // An answered or dismissed item leaves the list: the next one takes its place.
  const lastIndex = useRef(-1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: selectRow is rebuilt each render
  useEffect(() => {
    if (!hydrated) return;
    if (index >= 0) {
      lastIndex.current = index;
      return;
    }
    if (!selectedKey) {
      // A link to a decision may name a batch's request: its row cannot exist before both load.
      if (decisionTarget && (decisionsLoading || batchesLoading)) return;
      if (!phone && !inboxOnly && show !== "history" && ordered[0]) selectRow(ordered[0], true);
      return;
    }
    // A batch link waits for the batches: its row cannot exist before they load.
    if (batchParam && !itemParam && batchesLoading) return;
    const next = ordered[Math.min(Math.max(lastIndex.current, 0), ordered.length - 1)] ?? null;
    selectRow(next, true);
  }, [
    index,
    selectedKey,
    ordered,
    phone,
    show,
    hydrated,
    batchesLoading,
    decisionsLoading,
    inboxOnly,
  ]);
  // The list comes back with the focus on the batch row it came from.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the row exists once `ordered` has it
  useEffect(() => {
    const seed = returnTo.current;
    if (!inboxOnly || !seed) return;
    const row = [...document.querySelectorAll<HTMLElement>('[data-testid="attention-row"]')].find(
      (r) => r.dataset.batch === seed,
    );
    if (!row) return;
    returnTo.current = null;
    row.focus();
  }, [inboxOnly, ordered]);
  // A request of the selected batch that is gone from it (answered) leaves the link: the next
  // outstanding one of the same batch is shown.
  const knownDecision = (id: string) =>
    loose.some((d) => d.id === id) || items.some((a) => a.decisions.some((d) => d.id === id));
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the link and the batch matter
  useEffect(() => {
    if (selected?.kind !== "batch" || batchParam !== selected.seedId) return;
    const itemGone = !!itemParam && !holds(selected, itemParam);
    const decisionGone =
      !!decisionTarget && !holds(selected, decisionTarget) && !knownDecision(decisionTarget);
    if (!itemGone && !decisionGone) return;
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (itemGone) next.delete("item");
        if (decisionGone) next.delete("decision");
        return next;
      },
      { replace: true },
    );
  }, [selected, itemParam, decisionTarget, batchParam]);

  const nav: AttentionNav = {
    position: index + 1,
    total: ordered.length,
    onPrev: index > 0 ? () => selectRow(ordered[index - 1]!, true) : undefined,
    onNext:
      index >= 0 && index < ordered.length - 1
        ? () => selectRow(ordered[index + 1]!, true)
        : undefined,
  };

  const hasDecisions = loose.length > 0;
  const decisionsGroup = hasDecisions ? (
    <DecisionsGroup decisions={loose} targetId={decisionTarget} />
  ) : null;
  // A link to a decision that sits with an item opens that item.
  const targetItemId = decisionTarget
    ? (items.find((a) => a.decisions.some((d) => d.id === decisionTarget))?.id ?? null)
    : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the target decides
  useEffect(() => {
    if (!targetItemId || targetItemId === itemParam) return;
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.set("item", targetItemId);
        next.delete("batch");
        return next;
      },
      { replace: true },
    );
  }, [targetItemId]);

  const showOptions: { value: AttentionShow; label: string; badge?: ReactNode }[] = [
    {
      value: "open",
      label: "Open",
      badge: openCount + externalOpen > 0 ? count(openCount + externalOpen) : undefined,
    },
    {
      value: "dismissed",
      label: "Dismissed",
      badge: dismissedCount > 0 ? count(dismissedCount) : undefined,
    },
    { value: "history", label: "History" },
  ];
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
        options={showOptions}
      />
    </PageHeader>
  );
  const notes = (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-2 empty:hidden",
        phone ? "px-screen" : "px-3.5 pointer-fine:px-3",
      )}
    >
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
      <div
        data-testid="attention-history"
        className={cn("flex min-w-0 flex-col gap-2", phone ? "px-screen" : "px-1.5")}
      >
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
  } else if (ordered.length === 0 && !hasDecisions && externalRows.length === 0) {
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
          <ul className="flex min-w-0 flex-col gap-0.5">
            {groups[reason].map((row) =>
              row.kind === "item" ? (
                <AttentionListRow
                  key={row.key}
                  row={row}
                  assessment={reviews.get(row.item.id)?.context ?? undefined}
                  selected={row === selected}
                  onOpen={() => selectRow(row)}
                />
              ) : (
                <BatchListRow
                  key={row.key}
                  batch={row.batch}
                  requests={row.children.length}
                  status={leadStatus(row, reviews)}
                  createdAt={leadCreatedAt(row)}
                  selected={row === selected}
                  onOpen={() => selectRow(row)}
                />
              ),
            )}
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
      className={cn(
        "flex min-w-0 flex-col gap-2 px-1.5 pb-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent",
      )}
    >
      {body}
      {externalRows.length > 0 && (
        <section
          aria-label="Waiting in other runtimes"
          data-testid="feed-attention"
          className="flex min-w-0 flex-col gap-0.5"
        >
          <h2 className="px-2 pt-2 text-xs font-semibold text-muted">Other runtimes</h2>
          <ul className="flex min-w-0 flex-col gap-0.5">
            {externalRows.map((r) => (
              <FeedRow key={r.key} row={r} />
            ))}
          </ul>
        </section>
      )}
    </section>
  );
  const scrollingList = (
    <div
      ref={listRef}
      onScroll={(e) => {
        listScroll.current = e.currentTarget.scrollTop;
      }}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
    >
      {list}
    </div>
  );

  const renderSelected = (row: ListedRow<AnnotatedItem>) =>
    row.kind === "item" ? (
      <SelectedItem item={row.item} nav={nav} review={reviews.get(row.item.id)} />
    ) : (
      <SelectedBatch
        key={row.key}
        row={row}
        focusKey={focusKey}
        onFocus={(key) => focusChild(row, key)}
        changeId={changeParam}
        onSelectChange={(id) => focusChange(row, id)}
        overview={overviewParam && !changeParam}
        fromId={fromParam}
        onSelectOverview={() => focusOverview(row)}
        reviews={reviews}
        back={
          phone ? null : (
            <BackLink
              to={{ search: "?inbox=1" }}
              label="Attention"
              onClick={() => {
                returnTo.current = row.seedId;
              }}
            />
          )
        }
      />
    );

  // In the native app the item is a screen of its own, pushed over the app's Attention list.
  if (phone && selected && shell() === "native") {
    return (
      <Screen title="Attention item">
        <div className="@container flex flex-col">{renderSelected(selected)}</div>
      </Screen>
    );
  }
  if (phone) {
    return (
      <Screen
        largeTitle
        title="Attention"
        subheader={
          <div className="px-screen pb-2">
            <SegmentedControl
              variant="tabs"
              block
              label="Show"
              value={show}
              onChange={setShow}
              options={showOptions}
            />
          </div>
        }
      >
        {notes}
        {list}
        <Sheet
          open={!!selected}
          onClose={() => selectRow(null)}
          title="Attention item"
          fullHeight
          flush
          bodyClassName="flex flex-col"
        >
          {selected && (
            <div className="@container flex min-h-0 flex-1 flex-col">
              {renderSelected(selected)}
            </div>
          )}
        </Sheet>
      </Screen>
    );
  }
  // A batch takes the whole content area: its own list of changes replaces the inbox's.
  if (selected?.kind === "batch" && show !== "history") {
    return (
      <div data-testid="attention-detail" className="absolute inset-0 flex min-w-0 flex-col">
        {renderSelected(selected)}
      </div>
    );
  }
  // From a batch's back link: the list alone, with no empty half beside it.
  if (inboxOnly) {
    return (
      <div className="absolute inset-0 flex min-w-0 flex-col">
        <div
          data-testid="attention-inbox"
          className="mx-auto flex min-h-0 w-full max-w-[640px] flex-1 flex-col gap-1"
        >
          {header}
          {notes}
          {scrollingList}
        </div>
      </div>
    );
  }
  return (
    <div className="absolute inset-0 flex min-w-0">
      <div className="flex w-[360px] shrink-0 flex-col gap-1 border-r border-border">
        {header}
        {notes}
        {scrollingList}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {selected && show !== "history" ? (
          <div
            data-testid="attention-detail"
            className="@container flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {renderSelected(selected)}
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
  embedded,
  extra,
}: {
  item: AttentionItem & { decisions: DecisionRequest[] };
  nav: AttentionNav;
  review?: ReviewState;
  /** Inside a batch's pane, which already lists the whole batch. */
  embedded?: boolean;
  /** For the end of the document: why this is a change of its own. */
  extra?: ReactNode;
}) {
  // An assessed plan shows its own decisions, once, and scrolls its own document.
  if (review?.context)
    return <AttentionRow item={item} nav={nav} review={review} embedded={embedded} extra={extra} />;
  return (
    <ReaderScroll>
      <AttentionRow item={item} nav={nav} review={review} embedded={embedded} />
      <ItemDecisions decisions={item.decisions} />
      {extra && <div className="pt-4">{extra}</div>}
    </ReaderScroll>
  );
}

type AnnotatedItem = FamilyAttentionItem;

/** The glyph of a batch row: that of its most urgent request. */
function leadStatus(
  row: Extract<ListedRow<AnnotatedItem>, { kind: "batch" }>,
  reviews: Map<string, ReviewState>,
) {
  const lead = row.children[0];
  if (!lead || lead.kind === "decision") return ATTENTION_STATUS.needs_input;
  const kind = reviews.get(lead.item.id)?.context?.kind;
  return kind ? assessmentStatus(kind) : ATTENTION_STATUS[lead.item.reason];
}

function leadCreatedAt(row: Extract<ListedRow<AnnotatedItem>, { kind: "batch" }>): string {
  const lead = row.children[0];
  if (!lead) return row.batch.updatedAt;
  return lead.kind === "item" ? lead.item.createdAt : lead.decision.createdAt;
}

/**
 * A batch selected in Attention: its overview and one expanded request at a time. The request
 * is drawn by `SelectedItem` and `DecisionCard`, so a reply, approval, dismissal or diff review
 * acts on that request only. After one, the batch and its requests are read again.
 */
function SelectedBatch({
  row,
  focusKey,
  onFocus,
  changeId,
  onSelectChange,
  overview,
  fromId,
  onSelectOverview,
  reviews,
  back,
}: {
  row: Extract<ListedRow<AnnotatedItem>, { kind: "batch" }>;
  focusKey: string | null;
  onFocus: (key: string) => void;
  changeId: string | null;
  onSelectChange: (id: string) => void;
  /** The run overview was asked for; an explicit request or change still wins. */
  overview: boolean;
  fromId: string | null;
  onSelectOverview: () => void;
  reviews: Map<string, ReviewState>;
  back: ReactNode;
}) {
  const { state, reload } = useBatch(row.seedId, row.children.map((c) => c.key).join(","));
  const changed = () => {
    reload();
    void refreshBatches();
  };
  return (
    <BatchAttention
      batch={row.batch}
      detail={state}
      onRetry={reload}
      requests={row.children}
      focusKey={focusKey}
      onFocus={onFocus}
      changeId={changeId}
      onSelectChange={onSelectChange}
      overview={overview}
      fromId={fromId}
      onSelectOverview={onSelectOverview}
      back={back}
      footerLink={
        <Link
          to={ROUTES.batch(row.seedId)}
          data-testid="open-full-batch"
          className="text-sm text-accent hover:underline"
        >
          Open run page
        </Link>
      }
      renderItem={(item, nav, extra) => {
        const review = reviews.get(item.id);
        return (
          <SelectedItem
            item={item}
            nav={nav}
            extra={extra}
            embedded
            review={
              review
                ? {
                    ...review,
                    reload: () => {
                      review.reload();
                      changed();
                    },
                  }
                : undefined
            }
          />
        );
      }}
    />
  );
}

/**
 * One batch on its own page: the same workspace and requests, drawn the same way, outside the
 * Attention queue. A batch with nothing waiting on you opens on its first live change.
 */
export function StandaloneBatch({
  summary,
  detail,
  onReload,
  back,
}: {
  summary: AutomationBatchSummary;
  detail: BatchState;
  onReload: () => void;
  /** The way back to the list of batches. */
  back: ReactNode;
}) {
  const { inbox, reviews } = useInbox("open", true);
  const row = inbox.ordered.find((r) => r.kind === "batch" && r.seedId === summary.id);
  const children = row?.kind === "batch" ? row.children : [];
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const changeId = params.get("change");
  const fromId = params.get("from");
  /** What a request or change link leaves behind when it is chosen: the overview params. */
  const leaveOverview = (next: URLSearchParams) => {
    next.delete("view");
    next.delete("from");
  };
  const changed = () => {
    onReload();
    void refreshBatches();
  };
  return (
    <BatchAttention
      variant="page"
      batch={summary}
      detail={detail}
      onRetry={onReload}
      requests={children}
      focusKey={focusKey}
      onFocus={(key) => {
        setFocusKey(key);
        setParams(
          (p) => {
            const next = new URLSearchParams(p);
            next.delete("change");
            leaveOverview(next);
            return next;
          },
          { replace: true },
        );
      }}
      changeId={changeId}
      onSelectChange={(id) =>
        setParams(
          (p) => {
            const next = new URLSearchParams(p);
            next.set("change", id);
            leaveOverview(next);
            return next;
          },
          { replace: true },
        )
      }
      // A standalone run opens on its overview; a request or change that was chosen wins.
      overview={!changeId && !focusKey}
      fromId={fromId}
      onSelectOverview={() => {
        setFocusKey(null);
        setParams(
          (p) => {
            const next = new URLSearchParams(p);
            next.delete("change");
            next.delete("from");
            next.set("view", "overview");
            return next;
          },
          { replace: true },
        );
      }}
      back={back}
      renderItem={(item, nav, extra) => {
        const review = reviews.get(item.id);
        return (
          <SelectedItem
            item={item}
            nav={nav}
            extra={extra}
            embedded
            review={
              review
                ? {
                    ...review,
                    reload: () => {
                      review.reload();
                      changed();
                    },
                  }
                : undefined
            }
          />
        );
      }}
    />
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

/** One row of the queue: fixed height wide, as tall as its text on a phone. */
function AttentionListRow({
  row: listed,
  assessment,
  selected,
  onOpen,
}: {
  row: Extract<ListedRow<FamilyAttentionItem>, { kind: "item" }>;
  /** The item is an automation's assessed plan: its issue and what it waits for. */
  assessment?: AssessmentContext;
  selected: boolean;
  onOpen: () => void;
}) {
  const item = listed.item;
  const project = useSyncStore((s) => (item.projectId ? s.projects[item.projectId] : undefined));
  const task = useSyncStore((s) => (item.taskId ? s.tasks[item.taskId] : undefined));
  const session = useSyncStore((s) => (item.sessionId ? s.sessions[item.sessionId] : undefined));
  const interaction = useSyncStore((s) =>
    item.interactionId ? s.interactions[item.interactionId] : undefined,
  );
  const phone = useBreakpoint() === "mobile";
  const navigate = useNavigate();
  const view = describeAttentionRow(listed, {
    project: () => project,
    task: () => task,
    session: () => session,
    interaction: () => interaction,
    assessment: () =>
      assessment ? { context: assessment, status: assessmentStatus(assessment.kind) } : undefined,
  });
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
      <StatusGlyph status={view.status} />
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-callout leading-5 font-semibold pointer-fine:text-sm phone:text-subhead">
            {view.title}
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
            {view.time}
          </time>
        </span>
        <span
          className={cn("truncate text-xs leading-4 text-muted", item.starter && "pr-[10.5rem]")}
        >
          {view.meta}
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
      <SwipeRow {...attentionSwipeActions(item, view, navigate)} className="rounded-lg" tile>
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

/** The phone's swipes on an item: right opens its session, left clears or dismisses it. */
function attentionSwipeActions(
  item: AttentionItem,
  view: Pick<AttentionRowView, "canClear" | "canDismiss" | "sessionPath">,
  navigate: NavigateFunction,
): { leading: SwipeAction[]; trailing: SwipeAction[] } {
  const trailing: SwipeAction[] = [];
  if (view.canClear) {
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
  if (view.canDismiss) {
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
  const sessionHref = view.sessionPath;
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
  embedded,
  extra,
}: {
  item: AttentionItem & { decisions?: DecisionRequest[] };
  nav?: AttentionNav;
  /** Set when the item's task works on an automation item. */
  review?: ReviewState;
  /** Shown inside a batch's pane: its plan leaves the batch sidebar to the pane. */
  embedded?: boolean;
  /** For the end of an assessed plan's document. */
  extra?: ReactNode;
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
        embedded={embedded}
        extra={extra}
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
            key={draftKeyOf(interaction)}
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
          <InteractionCard key={draftKeyOf(interaction)} flush interaction={interaction} />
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
          key={draftKeyOf(interaction)}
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
