import { Archive, ArrowRight, ChevronRight, MoreHorizontal, Play, Trash2, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Menu } from "../../components/ui/Menu";
import { ConfirmDialog } from "../../components/ui/Overlay";
import { ProjectAvatar } from "../../components/ui/ProjectAvatar";
import { RUNTIME_STATUS } from "../../components/ui/StatusChip";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { StatusPill } from "../../components/ui/StatusPill";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { apiPost } from "../../sync/api";
import { codeApi } from "../code/api";
import { columnStatus } from "./columnStatus";
import { type BoardCard, type BoardColumn, bulkTargets } from "./model";
import type { WorkBoard } from "./useWorkBoard";
import { useCardActions, WorkCard } from "./WorkCard";

const ROW =
  "grid grid-cols-[1.75rem_minmax(0,1fr)_minmax(0,11rem)_minmax(0,14rem)_minmax(0,9rem)_4.5rem_4.5rem] items-center gap-x-2";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The Board as grouped rows: one group per column, foldable; desktop rows can be selected. */
export function WorkBoardList({ board, phone }: { board: WorkBoard; phone?: boolean }) {
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const cards = useMemo(() => board.columns.flatMap((c) => c.cards), [board.columns]);
  const selected = useMemo(() => cards.filter((c) => selection.has(c.key)), [cards, selection]);
  const targets = useMemo(() => bulkTargets(selected), [selected]);
  const selecting = selected.length > 0;
  const clear = () => setSelection(new Set());
  const select = (key: string, on: boolean) =>
    setSelection((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const archive = async () => {
    setBusy(true);
    const results = await Promise.allSettled(targets.sessionIds.map((id) => codeApi.archive(id)));
    setBusy(false);
    const ok = results.filter((r) => r.status === "fulfilled").length;
    const failed = results.length - ok;
    if (ok > 0) toast.success(`Archived ${plural(ok, "session", "sessions")}`);
    if (failed > 0) toast.error(`${failed} could not be archived`);
    clear();
  };
  const remove = async () => {
    setBusy(true);
    const results = await Promise.allSettled(
      targets.workspaceIds.map((id) =>
        apiPost(`/api/workspaces/${encodeURIComponent(id)}/remove`, {
          force: { dirty: false, unmerged: false },
        }),
      ),
    );
    setBusy(false);
    setRemoving(false);
    const removed = results.filter((r) => r.status === "fulfilled").length;
    const kept = results.length - removed;
    const keptNote = `kept ${kept} with uncommitted, unmerged or running work`;
    if (removed > 0) {
      toast.success(
        `Removed ${plural(removed, "worktree", "worktrees")}${kept > 0 ? `; ${keptNote}` : ""}`,
      );
    } else
      toast.info(
        `Kept ${plural(kept, "worktree", "worktrees")}: uncommitted, unmerged or running work`,
      );
    clear();
  };

  return (
    <section
      aria-label="Board list"
      data-testid="work-list"
      data-board-column-root
      tabIndex={-1}
      className={cn(
        "relative min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3 md:px-4",
        phone ? "pb-[calc(var(--shell-bottom,0px)+0.75rem)]" : "pb-20",
      )}
    >
      {!phone && (
        <div
          aria-hidden
          className={cn(
            ROW,
            "sticky top-0 z-10 h-8 border-b border-border bg-bg text-[11.5px] font-semibold text-subtle",
          )}
        >
          <span />
          <span>Name</span>
          <span>Repository</span>
          <span>Branch</span>
          <span>Issue / PR</span>
          <span className="text-right">Activity</span>
          <span />
        </div>
      )}
      {board.columns.map((c) => (
        <Group
          key={c.id}
          column={c}
          board={board}
          phone={phone}
          selection={selection}
          selecting={selecting}
          onSelect={select}
        />
      ))}
      {!phone && selecting && (
        <div
          role="toolbar"
          aria-label="Selected branches"
          className="sticky bottom-4 z-20 mx-auto mt-4 flex w-fit items-center gap-1 rounded-xl bg-text py-1.5 pr-1.5 pl-3 text-sm text-bg shadow-pop"
        >
          <span className="mr-2 font-semibold tabular-nums">{selected.length} selected</span>
          <button
            type="button"
            disabled={busy || targets.sessionIds.length === 0}
            onClick={() => void archive()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 hover:bg-bg/15 disabled:opacity-50"
          >
            <Archive aria-hidden className="size-4" />
            Archive sessions
          </button>
          <button
            type="button"
            disabled={busy || targets.workspaceIds.length === 0}
            onClick={() => setRemoving(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 hover:bg-bg/15 disabled:opacity-50"
          >
            <Trash2 aria-hidden className="size-4" />
            Remove worktrees
          </button>
          <button
            type="button"
            aria-label="Clear selection"
            onClick={clear}
            className="inline-flex size-8 items-center justify-center rounded-lg hover:bg-bg/15"
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
      )}
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        title={`Remove ${plural(targets.workspaceIds.length, "worktree", "worktrees")}?`}
        description="Worktrees with uncommitted or unmerged work, or a session still running, are kept. Branches are not deleted."
        confirmLabel="Remove worktrees"
        busy={busy}
        onConfirm={() => void remove()}
      />
    </section>
  );
}

function Group({
  column,
  board,
  phone,
  selection,
  selecting,
  onSelect,
}: {
  column: BoardColumn;
  board: WorkBoard;
  phone?: boolean;
  selection: Set<string>;
  selecting: boolean;
  onSelect: (key: string, on: boolean) => void;
}) {
  const headingId = useId();
  const listId = useId();
  const folded = board.prefs.collapsed.includes(column.id);
  return (
    <section data-testid={`work-group-${column.id}`} aria-labelledby={headingId}>
      <h2 id={headingId} className="flex items-center gap-2 pt-3 pb-1">
        <button
          type="button"
          aria-expanded={!folded}
          aria-controls={listId}
          aria-label={`${folded ? "Expand" : "Collapse"} ${column.label}`}
          onClick={() => board.toggleCollapsed(column.id)}
          className="tap -ml-1 inline-flex size-6 items-center justify-center rounded text-subtle hover:bg-surface-2 hover:text-text"
        >
          <ChevronRight
            aria-hidden
            className={cn("size-3.5 transition-transform", !folded && "rotate-90")}
          />
        </button>
        <StatusPill status={columnStatus(column)} />
        <span className="text-xs text-subtle tabular-nums">
          {column.cards.length}
          <span className="sr-only"> branches</span>
        </span>
      </h2>
      {!folded && (
        <ul id={listId} data-board-lane={column.id} className="flex flex-col">
          {column.cards.length === 0 ? (
            <li className="px-9 py-2 text-sm text-muted">Nothing here</li>
          ) : (
            column.cards.map((card) =>
              phone ? (
                <li key={card.key} className="py-1">
                  <WorkCard card={card} board={board} column={column} phone />
                </li>
              ) : (
                <Row
                  key={card.key}
                  card={card}
                  column={column}
                  board={board}
                  selected={selection.has(card.key)}
                  selecting={selecting}
                  onSelect={(on) => onSelect(card.key, on)}
                />
              ),
            )
          )}
        </ul>
      )}
    </section>
  );
}

function Row({
  card,
  column,
  board,
  selected,
  selecting,
  onSelect,
}: {
  card: BoardCard;
  column: BoardColumn;
  board: WorkBoard;
  selected: boolean;
  selecting: boolean;
  onSelect: (on: boolean) => void;
}) {
  const a = useCardActions(card, board, column);
  const pr = card.branch?.pullRequest ?? card.issue?.pullRequest ?? null;
  const [menuOpen, setMenuOpen] = useState(false);
  const hoverOnly =
    "pointer-fine:opacity-0 pointer-fine:group-focus-within/row:opacity-100 pointer-fine:group-hover/row:opacity-100";
  return (
    <>
      <li
        data-testid="work-row"
        data-board-card-id={card.issue?.id ?? card.key}
        className={cn(
          "group/row h-9 rounded-md text-sm",
          ROW,
          selected ? "bg-accent-soft" : "hover:bg-surface-2/70",
        )}
      >
        {card.branch ? (
          <input
            type="checkbox"
            aria-label={`Select ${card.title}`}
            checked={selected}
            onChange={(e) => onSelect(e.target.checked)}
            className={cn(
              "size-4 justify-self-center accent-[var(--pifi-accent)]",
              !selecting &&
                !selected &&
                "focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100",
            )}
          />
        ) : (
          <span />
        )}
        <span className="flex min-w-0 items-center gap-2">
          {a.status && <StatusGlyph status={a.status} size="sm" />}
          {a.titleIsButton ? (
            <button
              type="button"
              data-board-card-focus
              className="tap min-w-0 truncate text-left font-medium"
              onClick={a.onTitle}
            >
              {card.title}
            </button>
          ) : (
            <span className="min-w-0 truncate font-medium">{card.title}</span>
          )}
          {card.attention ? (
            <StatusPill size="sm" status={RUNTIME_STATUS.waiting_input} />
          ) : card.bucket === "failed" ? (
            <StatusPill size="sm" status={RUNTIME_STATUS.failed} />
          ) : null}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-muted">
          {card.project && <ProjectAvatar name={card.project} />}
          <span className="truncate">{card.project}</span>
        </span>
        <span className="truncate font-mono text-xs text-muted">
          {card.branchLabel ? (
            `${card.branchLabel}${card.host ? ` · ${card.host}` : ""}`
          ) : (
            <span className="font-sans text-subtle">No branch yet</span>
          )}
        </span>
        <span className="truncate text-muted">
          {card.issue || pr ? (
            <>
              {card.issue && (
                <a
                  href={card.issue.url}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:underline"
                >
                  #{card.issue.number}
                </a>
              )}
              {card.issue && pr && " · "}
              {pr && (
                <a href={pr.url} target="_blank" rel="noreferrer" className="hover:underline">
                  PR #{pr.number}
                  {pr.state === "MERGED" ? " merged" : ""}
                </a>
              )}
            </>
          ) : (
            <span className="text-subtle">—</span>
          )}
        </span>
        <span className="text-right text-xs text-subtle tabular-nums">
          {formatRelative(card.lastActivityAt)}
        </span>
        <span className={cn("flex justify-end gap-0.5", hoverOnly)}>
          {a.showAction && (
            <button
              type="button"
              data-board-card-focus
              aria-label={a.actionLabel}
              title={a.startProblem ?? [a.actionLabel, a.detail].filter(Boolean).join(": ")}
              aria-disabled={a.startProblem ? true : undefined}
              disabled={board.pending}
              onClick={() => (a.startProblem ? toast.info(a.startProblem) : a.openWork())}
              className="tap inline-flex size-7 items-center justify-center rounded-md bg-accent-soft text-accent hover:bg-accent hover:text-accent-fg disabled:opacity-55"
            >
              {card.sessionId ? (
                <ArrowRight aria-hidden className="size-3.5" />
              ) : (
                <Play aria-hidden className="size-3.5" />
              )}
            </button>
          )}
          {a.menuItems.length > 0 && (
            <Menu
              label={`Actions for ${card.title}`}
              items={a.menuItems}
              open={menuOpen}
              onOpenChange={setMenuOpen}
              trigger={(p) => (
                <button
                  type="button"
                  {...p}
                  aria-label={`Actions for ${card.title}`}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-text aria-expanded:opacity-100"
                >
                  <MoreHorizontal aria-hidden className="size-4" />
                </button>
              )}
            />
          )}
        </span>
      </li>
      {board.actionError && card.issue && (
        <li role="alert" className="px-9 text-xs text-danger">
          {board.actionError}
        </li>
      )}
    </>
  );
}
