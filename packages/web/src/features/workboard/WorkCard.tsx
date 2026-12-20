import type { Session } from "@pifi/protocol";
import { ArrowRight, MoreHorizontal, Play } from "lucide-react";
import {
  type CSSProperties,
  Fragment,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  useState,
} from "react";
import { Link } from "react-router";
import { Menu, type MenuHeading, type MenuItem } from "../../components/ui/Menu";
import { ProjectAvatar } from "../../components/ui/ProjectAvatar";
import { Reveal } from "../../components/ui/Reveal";
import {
  outcomeStatus,
  REVIEW_STATUS,
  RUNTIME_STATUS,
  type StatusInfo,
  sessionRuntimeStatus,
} from "../../components/ui/StatusChip";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { LONG_PRESS_CLASS, useLongPress } from "../../lib/useLongPress";
import { rowPreview, type StatusBucket } from "../code/model";
import { saveBoardAnchor } from "./BoardIssues";
import {
  type BoardCard,
  type BoardColumn,
  overlapChipOf,
  STARTED_NEEDS_YOU,
  type StartedRow,
} from "./model";
import type { WorkBoard } from "./useWorkBoard";

/** A session's status as a card draws it: the same for the primary and for the ones it started. */
function sessionStatusOf(s: Session, bucket: StatusBucket | null, attention: boolean): StatusInfo {
  if (attention) return RUNTIME_STATUS.waiting_input;
  if (bucket === "review") return REVIEW_STATUS;
  if (bucket === "failed") return RUNTIME_STATUS.failed;
  const o = outcomeStatus(s);
  if (o) return o;
  const st = sessionRuntimeStatus(s);
  return s.runtime === "interrupted" ? { ...st, tone: "neutral" } : st;
}

export function statusOf(card: BoardCard): StatusInfo | null {
  const s = card.branch?.primary;
  if (card.attention) return RUNTIME_STATUS.waiting_input;
  if (!s) return null;
  return sessionStatusOf(s, card.bucket, false);
}

/** What a Board card or row shows and does; shared by the card and the List row. */
export function useCardActions(card: BoardCard, board: WorkBoard, column: BoardColumn) {
  const status = statusOf(card);
  const inspectable = !!card.issue && card.issueInspectable !== false;
  const startProblem =
    inspectable && card.issue && !card.sessionId ? board.cardActionProblem(card.issue.id) : null;
  const actionLabel = card.sessionId
    ? "Open session"
    : inspectable && card.issue
      ? board.cardActionLabel(card.issue.id)
      : "Start session";
  const openWork = () => {
    saveBoardAnchor(board, card.issue?.id ?? card.key);
    void (inspectable && card.issue && !card.sessionId
      ? board.action(card.issue.id)
      : board.activate(card));
  };
  const pr = card.branch?.pullRequest ?? card.issue?.pullRequest ?? null;
  const context = [card.project, card.branchLabel, card.host].filter(Boolean).join(" · ");
  const targets: MenuItem[] = board.columns
    .filter((c) => board.mode !== "stage" && c.id !== column.id)
    .map((c) => {
      const check = board.canDrop(card, c);
      return {
        id: `move-${c.id}`,
        label: c.label,
        disabled: !check.ok,
        hint: check.ok ? undefined : check.reason,
        onSelect: () => void board.move(card, c),
      };
    });
  const pr0 = card.branch?.pullRequest ?? card.issue?.pullRequest ?? null;
  const menuItems: (MenuItem | MenuHeading)[] = [
    ...(targets.length > 0 ? [{ id: "move", heading: "Move to" }] : []),
    ...targets,
    ...(card.issue
      ? [
          {
            id: "issue",
            label: `Open issue #${card.issue.number}`,
            onSelect: () => void window.open(card.issue?.url, "_blank", "noopener"),
          },
        ]
      : []),
    ...(pr0
      ? [
          {
            id: "pr",
            label: `Open pull request #${pr0.number}`,
            onSelect: () => void window.open(pr0.url, "_blank", "noopener"),
          },
        ]
      : []),
  ];
  const stopLink = (e: { stopPropagation: () => void }) => e.stopPropagation();
  const facts: ReactNode[] = [
    context || null,
    card.branch && !card.sessionId ? "No session" : null,
    !card.branch && card.branchLabel ? "Linked branch · no worktree yet" : null,
    card.leaves ? (
      <span
        key="no-issue"
        title={`In ${board.scope?.name ?? "this scope"} only while it is live. Pin it or link an issue to keep it.`}
      >
        No issue
      </span>
    ) : null,
    card.extraCount > 0 ? `+${card.extraCount}` : null,
    overlapChip(card),
    card.issue ? (
      <a
        key="issue"
        href={card.issue.url}
        target="_blank"
        rel="noreferrer"
        className="hover:underline"
        onClick={stopLink}
      >
        #{card.issue.number}
      </a>
    ) : null,
    card.issue?.board?.priority ? (
      <span key="priority" data-testid="card-priority" title="Priority on the board">
        {card.issue.board.priority.name}
      </span>
    ) : null,
    card.issue?.parent ? (
      <a
        key="parent"
        href={card.issue.parent.url}
        target="_blank"
        rel="noreferrer"
        title={`Part of #${card.issue.parent.number}: ${card.issue.parent.title}`}
        className="hover:underline"
        onClick={stopLink}
      >
        in #{card.issue.parent.number}
      </a>
    ) : null,
    card.issue?.subIssues
      ? `${card.issue.subIssues.completed}/${card.issue.subIssues.total} sub-issues`
      : null,
    pr ? (
      <a
        key="pr"
        href={pr.url}
        target="_blank"
        rel="noreferrer"
        className="hover:underline"
        onClick={stopLink}
      >
        PR #{pr.number}
      </a>
    ) : null,
  ].filter((f) => f !== null);
  const merged = card.issue?.pullRequest?.state === "MERGED";
  const showAction =
    (!card.branch && !!card.issue && (!!card.sessionId || !merged)) ||
    (!!card.branch && !!card.sessionId && inspectable) ||
    (!!card.branch && !card.sessionId && (!inspectable || !merged));
  const detail =
    inspectable && card.issue && !card.sessionId ? board.cardActionDetail(card.issue.id) : "";
  const titleIsButton = inspectable || !!card.sessionId;
  const onTitle = () => (inspectable && card.issue ? board.inspect(card.issue.id) : openWork());
  return {
    status,
    inspectable,
    startProblem,
    actionLabel,
    openWork,
    pr,
    menuItems,
    facts,
    showAction,
    detail,
    titleIsButton,
    onTitle,
  };
}

/** One branch or not-started issue on the Board. */
export function WorkCard({
  card,
  board,
  column,
  dragRef,
  dragProps,
  style,
  dragging,
  phone,
}: {
  card: BoardCard;
  board: WorkBoard;
  column: BoardColumn;
  dragRef?: Ref<HTMLDivElement>;
  dragProps?: HTMLAttributes<HTMLDivElement>;
  style?: CSSProperties;
  dragging?: boolean;
  /** Phone layout: the actions menu opens with a long-press. */
  phone?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const press = useLongPress(() => setMenuOpen(true), { enabled: !!phone });
  const {
    status,
    inspectable,
    startProblem,
    actionLabel,
    openWork,
    menuItems,
    facts,
    showAction,
    detail,
  } = useCardActions(card, board, column);
  const primary = card.branch?.primary ?? null;
  const reply = primary ? rowPreview(primary, null) : null;
  const showReply = !!reply && reply.trim() !== card.title.trim();
  const assignees = card.issue?.assignees ?? [];
  return (
    <div
      ref={dragRef}
      {...dragProps}
      {...(phone ? press : {})}
      style={style}
      data-testid="work-card"
      data-board-card-id={card.issue?.id ?? card.key}
      className={cn(
        "group/card flex min-w-0 items-stretch gap-2 rounded-xl phone:rounded-card phone:border-transparent border border-border bg-surface px-3 py-2.5 shadow-xs transition-colors pointer-fine:hover:border-border-strong pointer-fine:hover:bg-surface-2",
        phone && LONG_PRESS_CLASS,
        dragging && "opacity-40",
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        {inspectable || card.sessionId ? (
          <button
            type="button"
            className="tap min-w-0 text-left"
            data-board-card-focus
            onClick={() => (inspectable && card.issue ? board.inspect(card.issue.id) : openWork())}
          >
            <span className="line-clamp-2 text-sm leading-5 font-semibold break-words phone:text-headline">
              {card.title}
            </span>
          </button>
        ) : (
          <span className="line-clamp-2 text-sm leading-5 font-semibold break-words phone:text-headline">
            {card.title}
          </span>
        )}
        <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs text-muted phone:text-subhead">
          {status && <StatusGlyph status={status} size="sm" />}
          {card.project && <ProjectAvatar name={card.project} />}
          <span className="min-w-0 flex-1 truncate">
            {facts.map((f, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of facts
              <Fragment key={i}>
                {i > 0 && " · "}
                {f}
              </Fragment>
            ))}
          </span>
          <span className="shrink-0 text-subtle tabular-nums">
            {formatRelative(card.lastActivityAt)}
          </span>
        </div>
        {card.startedBy && (
          <p data-testid="card-started-by" className="mt-1 truncate text-xs text-subtle">
            Started by{" "}
            <Link
              to={`/code/${encodeURIComponent(card.startedBy.id)}`}
              className="hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              {card.startedBy.title ?? "another session"}
            </Link>
          </p>
        )}
        {board.actionError && card.issue && (
          <p role="alert" className="mt-1.5 text-xs text-danger">
            {board.actionError}
          </p>
        )}
        {showReply && (
          <>
            <Reveal at={["standard"]} className="pt-1.5">
              <p data-testid="card-reply" className="truncate text-xs text-muted" title={reply}>
                {reply}
              </p>
            </Reveal>
            <Reveal at={["comfortable"]} className="pt-1.5">
              <p
                data-testid="card-reply-full"
                className="line-clamp-2 break-words text-xs text-muted"
              >
                {reply}
              </p>
            </Reveal>
          </>
        )}
        {assignees.length > 0 && (
          <Reveal at={["comfortable"]} className="pt-1.5">
            <p data-testid="card-assignees" className="truncate text-xs text-subtle">
              Assigned to {assignees.join(", ")}
            </p>
          </Reveal>
        )}
        {card.started && (
          <ul data-testid="card-started" aria-label="Started sessions" className="mt-1.5 space-y-1">
            {card.started.map((row) => (
              <StartedItem key={row.session.id} row={row} />
            ))}
            {!!card.startedMore && (
              <li data-testid="card-started-more" className="text-xs text-subtle">
                +{card.startedMore} more
              </li>
            )}
          </ul>
        )}
      </div>
      <div className="flex shrink-0 items-start gap-0.5">
        {showAction && (
          <button
            type="button"
            data-board-card-focus
            aria-label={actionLabel}
            title={startProblem ?? [actionLabel, detail].filter(Boolean).join(": ")}
            aria-disabled={startProblem ? true : undefined}
            disabled={board.pending}
            onClick={() => (startProblem ? toast.info(startProblem) : openWork())}
            className={cn(
              "tap inline-flex size-control-sm items-center justify-center rounded-full transition-colors disabled:opacity-55",
              !phone &&
                "pointer-fine:opacity-0 pointer-fine:group-focus-within/card:opacity-100 pointer-fine:group-hover/card:opacity-100",
              startProblem
                ? "bg-surface-2 text-subtle"
                : "bg-accent-soft text-accent hover:bg-accent hover:text-accent-fg",
            )}
          >
            {card.sessionId ? (
              <ArrowRight aria-hidden className="size-4" />
            ) : (
              <Play aria-hidden className="size-4" />
            )}
          </button>
        )}
        {menuItems.length > 0 && (
          <Menu
            label={`Actions for ${card.title}`}
            items={menuItems}
            open={menuOpen}
            onOpenChange={setMenuOpen}
            trigger={(p) => (
              <button
                type="button"
                {...p}
                aria-label={`Actions for ${card.title}`}
                className={
                  phone
                    ? "sr-only focus:not-sr-only"
                    : "inline-flex size-7 items-center justify-center rounded-md text-muted opacity-0 transition-opacity group-hover/card:opacity-100 hover:bg-surface-2 hover:text-text focus-visible:opacity-100 aria-expanded:opacity-100"
                }
              >
                <MoreHorizontal aria-hidden className="size-4" />
              </button>
            )}
          />
        )}
      </div>
    </div>
  );
}

function overlapChip(card: BoardCard) {
  const chip = overlapChipOf(card);
  if (!chip) return null;
  return (
    <span
      key="overlap"
      data-testid="card-overlap"
      className="rounded bg-warning-soft px-1 text-warning"
      title={chip.title}
    >
      {chip.label}
    </span>
  );
}

/** A session the card's primary started: status, title as a link, and what is true of its work. */
function StartedItem({ row }: { row: StartedRow }) {
  const { session } = row;
  return (
    <li data-testid="card-started-row" className="min-w-0 text-xs">
      <span className="flex min-w-0 items-center gap-1.5">
        <StatusGlyph status={sessionStatusOf(session, row.bucket, row.attention)} size="sm" />
        <Link
          to={`/code/${encodeURIComponent(session.id)}`}
          title={session.title}
          className="min-w-0 flex-1 truncate font-medium hover:underline"
          onClick={(e) => e.stopPropagation()}
        >
          {session.title}
        </Link>
      </span>
      {row.chips.length > 0 && (
        // Under the title, so neither is clipped on a narrow card.
        <span className="mt-0.5 flex min-w-0 flex-wrap gap-1 pl-5">
          {row.chips.map((chip) => (
            <span
              key={chip}
              data-testid="started-chip"
              className={cn(
                "rounded px-1 whitespace-nowrap",
                chip === "needs you" || chip === STARTED_NEEDS_YOU
                  ? "bg-warning-soft text-warning"
                  : "bg-surface-2 text-muted",
              )}
            >
              {chip}
            </span>
          ))}
        </span>
      )}
    </li>
  );
}
