import type { AutomationBatchGroup, AutomationBatchSummary } from "@pifi/protocol";
import { ArrowLeft, Layers } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, type To } from "react-router";
import { ROUTES } from "../../app/routes";
import { useBreakpoint } from "../../app/useBreakpoint";
import { Badge } from "../../components/ui/Badge";
import { Button, buttonClasses } from "../../components/ui/Button";
import type { StatusInfo } from "../../components/ui/StatusChip";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { EmptyState } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import {
  BatchOverview,
  batchTitle,
  ExternalA,
  GroupTitle,
  groupState,
  groupWhy,
  issueNumbers,
  sectionOf,
} from "../automations/BatchOverview";
import { itemStatus } from "../automations/items";
import { RunOverview } from "../automations/RunOverview";
import type { BatchState } from "../automations/useBatches";
import { DecisionCard } from "../decisions/DecisionCard";
import { type AttentionNav, EvidencePanel, ItemNav } from "./AssessmentDetail";
import type { BatchChild } from "./logic";
import { ReaderScroll } from "./Reader";

/** "1 needs you", "3 need you". */
export const needsYou = (n: number) => `${n} ${n === 1 ? "needs" : "need"} you`;

/**
 * One batch as one row of the queue: named by its automation and start time, never by an
 * issue. Its second line counts the requests waiting on you and the changes not yet started.
 * There is no swipe: a batch is never dismissed or cleared as a whole.
 */
export function BatchListRow({
  batch,
  requests,
  status,
  createdAt,
  selected,
  onOpen,
}: {
  batch: AutomationBatchSummary;
  requests: number;
  status: StatusInfo;
  /** When the most urgent request began. */
  createdAt: string;
  selected: boolean;
  onOpen: () => void;
}) {
  const meta = [needsYou(requests), batch.queuedCount > 0 ? `${batch.queuedCount} queued` : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="min-w-0">
      <button
        type="button"
        data-testid="attention-row"
        data-kind="batch"
        data-batch={batch.id}
        data-keyboard-item
        aria-current={selected ? "true" : undefined}
        onClick={onOpen}
        className={cn(
          "flex h-[60px] w-full min-w-0 items-center gap-3 rounded-lg px-2 text-left outline-offset-[-2px] pointer-fine:h-[52px]",
          selected ? "bg-surface-2" : "hover:bg-surface-2",
        )}
      >
        <StatusGlyph status={status} />
        <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-callout leading-5 font-semibold pointer-fine:text-sm">
              {batchTitle(batch)}
            </span>
            <time dateTime={createdAt} className="shrink-0 text-xs text-subtle tabular-nums">
              {formatRelative(createdAt)}
            </time>
          </span>
          <span data-testid="batch-row-meta" className="truncate text-xs leading-4 text-muted">
            {meta}
          </span>
        </span>
      </button>
    </li>
  );
}

/** The requests a change holds, by the exact task, session or decision the change holds. */
export function requestKeysFor<T extends { taskId: string | null; sessionId: string | null }>(
  group: AutomationBatchGroup,
  requests: BatchChild<T>[],
): string[] {
  const item = group.item;
  if (!item) return [];
  const keys: string[] = [];
  for (const c of requests) {
    if (c.kind === "decision") {
      if (item.decisionId && item.decisionId === c.decision.id) keys.push(c.key);
      continue;
    }
    if (item.taskId && c.item.taskId === item.taskId) keys.push(c.key);
    else if (item.sessionId && !c.item.taskId && c.item.sessionId === item.sessionId)
      keys.push(c.key);
  }
  return keys;
}

/** The first request of a change, or null. */
export function requestKeyFor<T extends { taskId: string | null; sessionId: string | null }>(
  group: AutomationBatchGroup,
  requests: BatchChild<T>[],
): string | null {
  return requestKeysFor(group, requests)[0] ?? null;
}

/** The way back out of a batch: to the inbox or to the list of batches. */
export function BackLink({ to, label, onClick }: { to: To; label: string; onClick?: () => void }) {
  return (
    <Link
      to={to}
      onClick={onClick}
      data-testid="batch-back"
      className="tap inline-flex items-center gap-1.5 self-start rounded text-sm font-medium text-muted hover:text-text"
    >
      <ArrowLeft aria-hidden className="size-4" />
      {label}
    </Link>
  );
}

/**
 * The batch's outstanding requests, one expanded at a time with "1 of 3 requests" to move
 * between them. `renderItem` draws an item with the page's own presentation, so replies,
 * approvals and dismissals act on that one request only; a decision is its own card. The one
 * expanded is `focusKey`, chosen by the workspace, which also marks it in the change list.
 */
export function BatchRequests<T extends { taskId: string | null; sessionId: string | null }>({
  requests,
  focusKey,
  onFocus,
  renderItem,
  extraFor,
}: {
  requests: BatchChild<T>[];
  focusKey: string | null;
  onFocus: (key: string) => void;
  renderItem: (
    item: Extract<BatchChild<T>, { kind: "item" }>["item"],
    nav: AttentionNav,
    extra: ReactNode,
  ) => ReactNode;
  /** What closes the document of a request: why it is a change of its own. */
  extraFor?: (key: string) => ReactNode;
}) {
  const index = requests.findIndex((c) => c.key === focusKey);
  const current = requests[index];
  if (!current) return null;
  const nav: AttentionNav = {
    position: index + 1,
    total: requests.length,
    unit: "requests",
    onPrev: index > 0 ? () => onFocus(requests[index - 1]!.key) : undefined,
    onNext: index < requests.length - 1 ? () => onFocus(requests[index + 1]!.key) : undefined,
  };
  const extra = extraFor?.(current.key) ?? null;
  return (
    <div
      data-testid="batch-request"
      data-request={current.key}
      key={current.key}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {current.kind === "item" ? (
        renderItem(current.item, nav, extra)
      ) : (
        <ReaderScroll className="flex flex-col gap-2">
          <div className="flex min-w-0 items-center justify-end gap-1 empty:hidden">
            <ItemNav nav={nav} />
          </div>
          <DecisionCard decision={current.decision} />
          {extra}
        </ReaderScroll>
      )}
    </div>
  );
}

/** Why a change is a change of its own, and every issue it holds, folded under the document. */
function GroupContext({ group }: { group: AutomationBatchGroup }) {
  const reason = group.reason.trim();
  if (!reason && group.issues.length < 2) return null;
  return (
    <details data-testid="batch-group-context" className="max-w-[80ch] min-w-0">
      <summary className="cursor-pointer text-sm font-semibold">
        {group.issues.length > 1
          ? "Why these issues are one change"
          : "Why this is a separate change"}
      </summary>
      <div className="flex min-w-0 flex-col gap-2 pt-2">
        {reason && (
          <p data-testid="batch-group-reason" className="min-w-0 text-sm break-words text-muted">
            {reason}
          </p>
        )}
        {group.issues.length > 1 && (
          <ul className="flex min-w-0 flex-col gap-0.5 text-sm">
            {group.issues.map((i) => (
              <li key={i.url || i.nodeId} className="min-w-0 break-words">
                <ExternalA href={i.url}>#{i.number}</ExternalA> {i.title}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

/**
 * A change nothing is asked about: its title, its real state, why it waits, what it follows,
 * the planner's reason and the links its work already has. It makes up no assessment and offers
 * no reply; a discarded plan has no links at all.
 */
function ChangeReader({
  group,
  batch,
  groups,
  nextRequest,
  onSelectChange,
}: {
  group: AutomationBatchGroup;
  batch: AutomationBatchSummary;
  groups: AutomationBatchGroup[];
  nextRequest?: { count: number; open: () => void };
  onSelectChange: (id: string) => void;
}) {
  const item = group.item;
  const discarded = batch.phase === "discarded";
  const state = groupState(group, batch);
  const tone = item ? itemStatus(item.state).tone : "neutral";
  const why = groupWhy(group);
  const after = group.after
    .map((id) => groups.find((g) => g.id === id))
    .filter((g): g is AutomationBatchGroup => !!g);
  const reviewable =
    !!item?.sessionId &&
    (item.reached === "commit" || item.reached === "push" || item.reached === "pr");
  const live = !!item && !discarded;
  return (
    <article
      data-testid="batch-change"
      data-change={group.id}
      aria-label={`Change: ${issueNumbers(group)} ${group.title}`.trim()}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <ReaderScroll className="flex flex-col gap-4">
        <header className="flex min-w-0 flex-col gap-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <Badge tone={tone} className="shrink-0">
              {state}
            </Badge>
            <span className="min-w-0 truncate text-sm text-muted">{batch.projectName}</span>
          </div>
          <h2
            data-testid="change-title"
            className="min-w-0 text-xl leading-snug font-semibold break-words"
          >
            <GroupTitle group={group} />
          </h2>
        </header>
        {why && (
          <p data-testid="change-why" className="max-w-[80ch] min-w-0 text-sm break-words">
            {why}
          </p>
        )}
        {live && item.state === "prepared" && item.assessmentDisposition === "verification" && (
          <EvidencePanel item={item} />
        )}
        {after.length > 0 && (
          <p data-testid="batch-group-after" className="min-w-0 text-sm break-words text-muted">
            After{" "}
            {after.map((a, n) => (
              <span key={a.id}>
                {n > 0 && ", "}
                <button
                  type="button"
                  className="text-accent hover:underline"
                  onClick={() => onSelectChange(a.id)}
                >
                  {issueNumbers(a)}
                </button>
              </span>
            ))}
          </p>
        )}
        {group.reason.trim() && (
          <section className="flex max-w-[80ch] min-w-0 flex-col gap-1">
            <h3 className="text-xs font-semibold text-subtle uppercase">Why this change</h3>
            <p data-testid="batch-group-reason" className="min-w-0 text-sm break-words">
              {group.reason}
            </p>
          </section>
        )}
        {live && (item.pullRequest || item.sessionId || item.taskId || item.branch) && (
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {item.sessionId && (
              <Link to={ROUTES.session(item.sessionId)} className={buttonClasses("ghost", "sm")}>
                Open session
              </Link>
            )}
            {reviewable && item.sessionId && (
              <Link
                to={`${ROUTES.session(item.sessionId)}?tab=changes`}
                className={buttonClasses("ghost", "sm")}
              >
                Review changes
              </Link>
            )}
            {item.taskId && (
              <Link to={ROUTES.task(item.taskId)} className={buttonClasses("ghost", "sm")}>
                Task
              </Link>
            )}
            {item.pullRequest && (
              <ExternalA href={item.pullRequest.url}>PR #{item.pullRequest.number}</ExternalA>
            )}
            {item.branch && !item.pullRequest && (
              <span className="min-w-0 font-mono text-xs break-all text-muted">{item.branch}</span>
            )}
          </div>
        )}
        {nextRequest && (
          <div className="flex min-w-0">
            <Button size="sm" variant="primary" onClick={nextRequest.open}>
              {nextRequest.count === 1
                ? "Show the request waiting on you"
                : `Show the next of ${nextRequest.count} requests`}
            </Button>
          </div>
        )}
      </ReaderScroll>
    </article>
  );
}

/** Below this usable width the workspace shows one pane at a time. */
export const NARROW_PX = 720;

/** Whether the element has less than NARROW_PX to work with (the window's class where it cannot be measured). */
function useNarrow<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const mobile = useBreakpoint() === "mobile";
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
  return [ref, width > 0 ? width < NARROW_PX : mobile] as const;
}

type Selection =
  | { kind: "overview" }
  | { kind: "request"; key: string }
  | { kind: "change"; group: AutomationBatchGroup }
  | { kind: "none" };

/**
 * A batch in Attention, or on its own page, as one workspace: a compact list of its changes
 * (280 to 360px) beside the one thing being read, each scrolling on its own. The selection is
 * one thing: the run overview (why these issues, how they were divided, what waits), a request
 * waiting on you (the document and its pinned reply) or any other change (what it is doing and
 * why). Below 720px only one pane shows, with a Batch button between
 * them. A batch whose detail did not load still shows its header and every request.
 */
export function BatchAttention<T extends { taskId: string | null; sessionId: string | null }>({
  batch,
  detail,
  onRetry,
  requests: incoming,
  focusKey,
  onFocus,
  changeId,
  onSelectChange,
  renderItem,
  back,
  variant = "attention",
  footerLink,
  overview = false,
  onSelectOverview,
  fromId,
}: {
  batch: AutomationBatchSummary;
  detail: BatchState;
  onRetry?: () => void;
  requests: BatchChild<T>[];
  focusKey: string | null;
  /** Choose a request: it also leaves any other change that was selected. */
  onFocus: (key: string) => void;
  /** The selected change that no request waits on, from the link. */
  changeId?: string | null;
  onSelectChange: (id: string) => void;
  renderItem: (
    item: Extract<BatchChild<T>, { kind: "item" }>["item"],
    nav: AttentionNav,
    extra: ReactNode,
  ) => ReactNode;
  /** The way back, above the changes. */
  back?: ReactNode;
  /** `attention`: inside Attention; `page`: the Batches page. */
  variant?: "attention" | "page";
  footerLink?: ReactNode;
  /**
   * The run overview is asked for (the caller has already let a request or change link take
   * precedence over a stale overview). A request that is explicitly focused or a change that is
   * chosen still wins here.
   */
  overview?: boolean;
  /** Choose the run overview: it also leaves any request or change that was selected. */
  onSelectOverview?: () => void;
  /** The change (item ID) a session or task link came from, marked in the overview. */
  fromId?: string | null;
}) {
  const [ref, narrow] = useNarrow<HTMLDivElement>();
  const [pane, setPane] = useState<"list" | "reader">("reader");
  const groups = detail.status === "done" ? detail.batch.groups : [];
  // Requests in the order the list shows their changes (the planner's), so "2 of 6" and the
  // highlighted row agree; a request of no known change keeps its place after them.
  const requests = useMemo(() => {
    if (groups.length === 0) return incoming;
    const rank = (c: BatchChild<T>) => {
      const i = groups.findIndex((g) => requestKeysFor(g, incoming).includes(c.key));
      return i < 0 ? groups.length : i;
    };
    return incoming
      .map((c, i) => ({ c, i, r: rank(c) }))
      .sort((x, y) => x.r - y.r || x.i - y.i)
      .map((x) => x.c);
  }, [groups, incoming]);

  // One effective request: the one linked, else the one that took the place of an answered one.
  const last = useRef(0);
  const found = requests.findIndex((c) => c.key === focusKey);
  const reqIndex =
    requests.length === 0 ? -1 : found >= 0 ? found : Math.min(last.current, requests.length - 1);
  useEffect(() => {
    if (reqIndex >= 0) last.current = reqIndex;
  }, [reqIndex]);
  const requestKey = requests[reqIndex]?.key ?? null;

  const chosen = changeId ? groups.find((g) => g.id === changeId) : undefined;
  const live = groups.find((g) => g.item && sectionOf(g.item, false) !== "finished");
  const fallback = requests.length === 0 ? (live ?? groups[0]) : undefined;
  const selection: Selection = chosen
    ? { kind: "change", group: chosen }
    : found >= 0
      ? { kind: "request", key: requestKey! }
      : overview
        ? { kind: "overview" }
        : requestKey
          ? { kind: "request", key: requestKey }
          : fallback
            ? { kind: "change", group: fallback }
            : { kind: "none" };
  const requestKeysOf = (g: AutomationBatchGroup) => requestKeysFor(g, requests);
  const requestGroup = (key: string) => groups.find((g) => requestKeysOf(g).includes(key));
  const selectedGroupId =
    selection.kind === "change"
      ? selection.group.id
      : selection.kind === "request"
        ? (requestGroup(selection.key)?.id ?? null)
        : null;

  const selectGroup = (g: AutomationBatchGroup) => {
    setPane("reader");
    const keys = requestKeysOf(g);
    if (keys.length === 0) return onSelectChange(g.id);
    onFocus(
      selection.kind === "request" && keys.includes(selection.key) ? selection.key : keys[0]!,
    );
  };
  const focusRequest = (key: string) => {
    setPane("reader");
    onFocus(key);
  };
  const selectOverview = () => {
    setPane("reader");
    onSelectOverview?.();
  };

  const showList = narrow && (pane === "list" || selection.kind === "none");
  const top =
    back || (narrow && selection.kind !== "none") ? (
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        {back}
        {narrow && selection.kind !== "none" && (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            data-testid="batch-pane-toggle"
            onClick={() => setPane("reader")}
          >
            Back to change
          </Button>
        )}
      </div>
    ) : null;

  const sidebar = (
    <BatchOverview
      summary={batch}
      detail={detail}
      heading={variant === "page" ? "h1" : "h2"}
      onRetry={onRetry}
      requestKeysOf={requestKeysOf}
      requestCount={requests.length}
      selectedGroupId={selectedGroupId}
      onSelectGroup={selectGroup}
      overviewSelected={selection.kind === "overview"}
      onSelectOverview={onSelectOverview ? selectOverview : undefined}
      top={top}
      footerLink={footerLink}
    />
  );

  let reader: ReactNode;
  if (selection.kind === "overview") {
    reader = (
      <RunOverview
        summary={batch}
        detail={detail}
        fromId={fromId}
        requestKeysOf={requestKeysOf}
        onReview={selectGroup}
        // The list beside it already offers the retry; alone (narrow) the overview does.
        onRetry={narrow ? onRetry : undefined}
        heading="h2"
      />
    );
  } else if (selection.kind === "request") {
    reader = (
      <BatchRequests
        requests={requests}
        focusKey={selection.key}
        onFocus={focusRequest}
        renderItem={renderItem}
        extraFor={(key) => {
          const g = requestGroup(key);
          return g ? <GroupContext group={g} /> : null;
        }}
      />
    );
  } else if (selection.kind === "change") {
    reader = (
      <ChangeReader
        key={selection.group.id}
        group={selection.group}
        batch={batch}
        groups={groups}
        onSelectChange={(id) => {
          const g = groups.find((x) => x.id === id);
          if (g) selectGroup(g);
        }}
        nextRequest={
          requests.length > 0
            ? { count: requests.length, open: () => focusRequest(requests[0]!.key) }
            : undefined
        }
      />
    );
  } else {
    reader = (
      <EmptyState
        icon={<Layers className="size-8" />}
        title="Nothing selected"
        description="Choose a change in the list."
      />
    );
  }

  const readerPane = (
    <div data-testid="batch-reader" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {narrow && selection.kind !== "none" && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
          <Button
            size="sm"
            variant="ghost"
            icon={<Layers className="size-3.5" />}
            data-testid="batch-pane-toggle"
            onClick={() => setPane("list")}
          >
            Batch
          </Button>
          <span className="min-w-0 truncate text-xs text-muted">
            {batch.automationName} · {batch.changeCount}{" "}
            {batch.changeCount === 1 ? "change" : "changes"}
          </span>
        </div>
      )}
      {reader}
    </div>
  );

  return (
    <div
      ref={ref}
      data-testid={variant === "page" ? "batch-page-body" : "batch-attention"}
      data-batch={batch.id}
      className="@container flex min-h-0 min-w-0 flex-1"
    >
      {narrow ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {showList ? sidebar : readerPane}
        </div>
      ) : (
        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[clamp(280px,26%,360px)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)]">
          <aside className="flex min-h-0 min-w-0 flex-col border-r border-border">{sidebar}</aside>
          {readerPane}
        </div>
      )}
    </div>
  );
}
