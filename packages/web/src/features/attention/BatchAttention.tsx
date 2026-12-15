import type { AutomationBatchGroup, AutomationBatchSummary } from "@pifi/protocol";
import { type ReactNode, useEffect, useRef } from "react";
import { Link } from "react-router";
import { ROUTES } from "../../app/routes";
import { useBreakpoint } from "../../app/useBreakpoint";
import { buttonClasses } from "../../components/ui/Button";
import type { StatusInfo } from "../../components/ui/StatusChip";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { BatchOverview, batchTitle } from "../automations/BatchOverview";
import type { BatchState } from "../automations/useBatches";
import { DecisionCard } from "../decisions/DecisionCard";
import { type AttentionNav, ItemNav } from "./AssessmentDetail";
import type { BatchChild } from "./logic";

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
            <span className="min-w-0 flex-1 truncate text-[15px] leading-5 font-semibold pointer-fine:text-sm">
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

/** The change a request belongs to, by the exact task, session or decision the change holds. */
export function requestKeyFor<T extends { taskId: string | null; sessionId: string | null }>(
  group: AutomationBatchGroup,
  requests: BatchChild<T>[],
): string | null {
  const item = group.item;
  if (!item) return null;
  for (const c of requests) {
    if (c.kind === "decision") {
      if (item.decisionId && item.decisionId === c.decision.id) return c.key;
      continue;
    }
    if (item.taskId && c.item.taskId === item.taskId) return c.key;
    if (item.sessionId && !c.item.taskId && c.item.sessionId === item.sessionId) return c.key;
  }
  return null;
}

/**
 * The batch's outstanding requests, one expanded at a time with "1 of 3 requests" to move
 * between them. `renderItem` draws an item with the page's own presentation, so replies,
 * approvals and dismissals act on that one request only; a decision is its own card.
 */
export function BatchRequests<T extends { taskId: string | null; sessionId: string | null }>({
  requests,
  focusKey,
  onFocus,
  renderItem,
}: {
  requests: BatchChild<T>[];
  focusKey: string | null;
  onFocus: (key: string) => void;
  renderItem: (
    item: Extract<BatchChild<T>, { kind: "item" }>["item"],
    nav: AttentionNav,
  ) => ReactNode;
}) {
  const found = requests.findIndex((c) => c.key === focusKey);
  // The request answered or dismissed leaves: the next one takes its place.
  const last = useRef(0);
  const index = found >= 0 ? found : Math.min(last.current, requests.length - 1);
  useEffect(() => {
    if (index >= 0) last.current = index;
  }, [index]);
  const current = requests[index];
  if (!current) return null;
  const nav: AttentionNav = {
    position: index + 1,
    total: requests.length,
    unit: "requests",
    onPrev: index > 0 ? () => onFocus(requests[index - 1]!.key) : undefined,
    onNext: index < requests.length - 1 ? () => onFocus(requests[index + 1]!.key) : undefined,
  };
  return (
    <div
      data-testid="batch-request"
      data-request={current.key}
      key={current.key}
      className="min-w-0"
    >
      {current.kind === "item" ? (
        renderItem(current.item, nav)
      ) : (
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 items-center justify-end gap-1 empty:hidden">
            <ItemNav nav={nav} />
          </div>
          <DecisionCard decision={current.decision} />
        </div>
      )}
    </div>
  );
}

/**
 * A batch in Attention, or on its own page: the shared overview of the whole batch, then the
 * one request being answered. Wide panes put the overview (300 to 360px) beside the request;
 * a phone shows a compact header with the changes folded away. A batch whose detail did not
 * load still shows its header and every request.
 */
export function BatchAttention<T extends { taskId: string | null; sessionId: string | null }>({
  batch,
  detail,
  onRetry,
  requests,
  focusKey,
  onFocus,
  renderItem,
  layout = "split",
}: {
  batch: AutomationBatchSummary;
  detail: BatchState;
  onRetry?: () => void;
  requests: BatchChild<T>[];
  focusKey: string | null;
  onFocus: (key: string) => void;
  renderItem: (
    item: Extract<BatchChild<T>, { kind: "item" }>["item"],
    nav: AttentionNav,
  ) => ReactNode;
  /** `split`: inside Attention; `stack`: the Batches page, with the overview full width. */
  layout?: "split" | "stack";
}) {
  const phone = useBreakpoint() === "mobile";
  const found = requests.findIndex((c) => c.key === focusKey);
  const selectedKey = requests[Math.max(found, 0)]?.key ?? null;
  const overview = (
    <BatchOverview
      summary={batch}
      detail={detail}
      heading={layout === "stack" ? "h1" : "h2"}
      compact={phone && layout === "split"}
      onRetry={onRetry}
      requestKeyOf={(g) => requestKeyFor(g, requests)}
      selectedKey={selectedKey}
      onSelectRequest={onFocus}
    />
  );
  const pane =
    requests.length > 0 ? (
      <BatchRequests
        requests={requests}
        focusKey={focusKey}
        onFocus={onFocus}
        renderItem={renderItem}
      />
    ) : null;

  if (layout === "stack")
    return (
      <div data-testid="batch-page-body" className="flex min-w-0 flex-col gap-5">
        {overview}
        {pane && (
          <section
            aria-label="Requests waiting on you"
            className="flex min-w-0 flex-col gap-3 border-t border-border pt-4"
          >
            <h2 className="text-sm font-semibold">Waiting on you</h2>
            {pane}
          </section>
        )}
      </div>
    );
  return (
    <div data-testid="batch-attention" data-batch={batch.id} className="@container min-w-0">
      <div
        className={cn(
          "grid min-w-0 gap-4",
          !phone && "@[48rem]:grid-cols-[minmax(300px,360px)_minmax(0,1fr)] @[48rem]:gap-6",
        )}
      >
        <div className="flex min-w-0 flex-col gap-2">
          {overview}
          <Link
            to={ROUTES.batch(batch.id)}
            data-testid="open-full-batch"
            className={buttonClasses("ghost", "sm", "self-start")}
          >
            Open full batch
          </Link>
        </div>
        <div className="min-w-0">{pane}</div>
      </div>
    </div>
  );
}
