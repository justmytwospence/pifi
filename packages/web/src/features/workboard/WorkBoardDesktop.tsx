import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { ChevronsLeft, ChevronsRight, SquareKanban } from "lucide-react";
import { useRef, useState } from "react";
import { ListDensityContext, useFitDensity } from "../../app/fitDensity";
import { IconButton } from "../../components/ui/IconButton";
import { Drawer } from "../../components/ui/Overlay";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { StatusPill } from "../../components/ui/StatusPill";
import { EmptyState, PageLoading } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { usePrefs } from "../../prefs";
import { ScopeSelect } from "../scopes/ScopeSelect";
import {
  BoardColumnCoverage,
  BoardIssueDetail,
  BoardIssueList,
  BoardStartNotice,
  LayoutControl,
  RepositoryControl,
  useRestoreColumnAnchor,
} from "./BoardIssues";
import { BoardSearch } from "./BoardSearch";
import { columnStatus } from "./columnStatus";
import type { BoardCard, BoardColumn } from "./model";
import type { WorkBoard } from "./useWorkBoard";
import { WorkBoardList } from "./WorkBoardList";
import { WorkCard } from "./WorkCard";

/** Desktop and compact Board: one column per stage (or GitHub board column); drag to move. */
export function WorkBoardDesktop({ board }: { board: WorkBoard }) {
  useRestoreColumnAnchor(board);
  const columnsRef = useRef<HTMLElement>(null);
  const fit = useFitDensity(
    () => [...(columnsRef.current?.querySelectorAll<HTMLElement>("[data-board-lane]") ?? [])],
    { locked: board.prefs.query !== "" },
  );
  const colWidth = usePrefs((s) => s.paneSizes.boardColumn);
  const [active, setActive] = useState<{ card: BoardCard; from: BoardColumn } | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const find = (key: string) => {
    for (const c of board.columns) {
      const card = c.cards.find((x) => x.key === key);
      if (card) return { card, from: c };
    }
    return null;
  };
  const onDragStart = (e: DragStartEvent) => setActive(find(String(e.active.id)));
  const onDragEnd = (e: DragEndEvent) => {
    const a = active;
    setActive(null);
    if (!a || !e.over) return;
    const to = board.columns.find((c) => c.id === String(e.over!.id));
    if (!to || to.id === a.from.id) return;
    void board.move(a.card, to);
  };

  return (
    <div data-testid="workboard" className="absolute inset-0 flex min-w-0 flex-col">
      <header className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
        <h1 className="mr-2 text-lg font-semibold">Board</h1>
        <ScopeSelect allLabel="All work" />
        <RepositoryControl board={board} chip />
        <LayoutControl board={board} />
        <BoardSearch board={board} className="w-56 max-w-full" />
        {board.prefs.layout !== "issues" && board.githubBoard && <ColumnsControl board={board} />}
        {board.prefs.layout !== "issues" && <EmptyWorktreesToggle board={board} />}
        <BoardStartNotice board={board} />
        {board.hydrated && board.prefs.layout !== "issues" && (
          <BoardColumnCoverage board={board} hint className="basis-full" />
        )}
      </header>
      {!board.hydrated ? (
        <PageLoading label="Loading the board…" />
      ) : board.prefs.layout === "issues" ? (
        <div className="flex min-h-0 flex-1">
          <BoardIssueList board={board} />
          <aside
            aria-label="Issue details"
            className="w-[min(40%,520px)] min-w-64 overflow-y-auto border-l border-border p-4"
          >
            <BoardIssueDetail board={board} />
          </aside>
        </div>
      ) : board.total === 0 ? (
        <BoardEmpty board={board} />
      ) : board.prefs.layout === "list" ? (
        <WorkBoardList board={board} />
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={pointerWithin}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDragCancel={() => setActive(null)}
        >
          <ListDensityContext.Provider value={fit.density}>
            <section
              ref={columnsRef}
              aria-label="Board columns"
              data-density-animate={fit.animate ? "" : undefined}
              data-board-column-root
              tabIndex={-1}
              data-keyboard-columns
              data-keyboard-default
              className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden overscroll-x-contain"
            >
              <div className="flex h-full w-max gap-3 p-4">
                {board.columns.map((c) => (
                  <Column
                    key={c.id}
                    column={c}
                    board={board}
                    width={colWidth}
                    collapsed={board.prefs.collapsed.includes(c.id)}
                    onToggle={() => board.toggleCollapsed(c.id)}
                    drop={
                      active && active.from.id !== c.id
                        ? board.canDrop(active.card, c).ok
                          ? "valid"
                          : "invalid"
                        : null
                    }
                    reason={
                      active && active.from.id !== c.id
                        ? (() => {
                            const r = board.canDrop(active.card, c);
                            return r.ok ? null : r.reason;
                          })()
                        : null
                    }
                  />
                ))}
              </div>
            </section>
            <DragOverlay dropAnimation={null}>
              {active && (
                <div
                  className="rotate-1 shadow-pop"
                  style={{ width: `clamp(272px, ${colWidth - 16}px, 344px)` }}
                >
                  <WorkCard card={active.card} board={board} column={active.from} />
                </div>
              )}
            </DragOverlay>
          </ListDensityContext.Provider>
        </DndContext>
      )}
      <Drawer
        open={board.prefs.layout !== "issues" && !!board.selectedItem}
        onClose={() => board.inspect(null)}
        title="Issue details"
      >
        <BoardIssueDetail board={board} />
      </Drawer>
    </div>
  );
}

/** Worktrees with no session, issue or pull request stay off the Board until asked for. */
export function EmptyWorktreesToggle({ board }: { board: WorkBoard }) {
  if (board.emptyCount === 0) return null;
  const n = board.emptyCount;
  return (
    <button
      type="button"
      aria-pressed={board.prefs.empty}
      aria-label={`${board.prefs.empty ? "Hide" : "Show"} ${n} ${n === 1 ? "worktree" : "worktrees"} without a session`}
      onClick={() => board.setPrefs({ ...board.prefs, empty: !board.prefs.empty })}
      title={`${board.prefs.empty ? "Hide" : "Show"} ${n} ${n === 1 ? "worktree" : "worktrees"} with no session, issue or pull request`}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-subhead font-medium transition-colors",
        board.prefs.empty
          ? "border-transparent bg-text text-bg"
          : "border-border bg-surface text-muted hover:text-text",
      )}
    >
      Empty worktrees
      <span className="tabular-nums opacity-60">{n}</span>
    </button>
  );
}

export function ColumnsControl({ board, block }: { board: WorkBoard; block?: boolean }) {
  if (!board.githubBoard) return null;
  return (
    <SegmentedControl
      label="Columns"
      block={block}
      value={board.mode}
      onChange={(mode) => board.setPrefs({ ...board.prefs, mode })}
      options={[
        { value: "stage", label: "Stage" },
        { value: "github", label: `${board.githubBoard.scope.name} board` },
      ]}
    />
  );
}

export function BoardEmpty({ board }: { board: WorkBoard }) {
  return (
    <EmptyState
      icon={<SquareKanban className="size-8" />}
      title={board.scope ? "No branches in this scope" : "No branches yet"}
      description={
        board.scope
          ? board.describe(board.scope)
          : "Start a session or an issue and its branch appears here."
      }
      action={board.scope ? { label: "All work", onClick: board.clearScope } : undefined}
    />
  );
}

function Column({
  column,
  board,
  width,
  collapsed,
  onToggle,
  drop,
  reason,
}: {
  column: BoardColumn;
  board: WorkBoard;
  width: number;
  collapsed: boolean;
  onToggle: () => void;
  drop: "valid" | "invalid" | null;
  reason: string | null;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: column.id });
  const headingId = `work-col-${column.id}-title`;
  const status = columnStatus(column);
  const count = (
    <span className="text-xs font-medium text-subtle tabular-nums">
      {column.cards.length}
      <span className="sr-only"> cards</span>
    </span>
  );
  const common = {
    ref: setNodeRef,
    "data-testid": `work-column-${column.id}`,
    "aria-labelledby": headingId,
    tabIndex: -1,
    "data-keyboard-scope": true,
    "data-keyboard-column": true,
    "data-drop": drop ?? undefined,
  } as const;
  const edge = cn(
    drop === "invalid"
      ? cn("border-dashed opacity-50", isOver ? "border-danger" : "border-border")
      : isOver
        ? "border-accent"
        : "border-transparent",
  );
  if (collapsed) {
    return (
      <section
        {...common}
        style={{ width: 44 }}
        className={cn(
          "flex h-full shrink-0 flex-col items-center gap-2 rounded-xl border bg-surface-2/40 py-2",
          edge,
        )}
      >
        <IconButton
          size="sm"
          label={`Expand ${column.label}`}
          icon={<ChevronsRight aria-hidden className="size-4" />}
          onClick={onToggle}
        />
        <h2
          id={headingId}
          className="flex items-center gap-2 text-sm font-semibold [writing-mode:vertical-rl]"
        >
          <StatusGlyph status={status} decorative still />
          {column.label}
          {count}
        </h2>
      </section>
    );
  }
  return (
    <section
      {...common}
      style={{ width: `clamp(288px, ${width}px, 360px)` }}
      className={cn(
        "group/col flex h-full shrink-0 flex-col rounded-xl border bg-surface-2/40",
        edge,
      )}
    >
      <div
        data-board-lane={column.id}
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain"
      >
        <h2
          id={headingId}
          className="sticky top-0 z-10 flex items-center gap-2 rounded-t-xl bg-bg/80 px-3 py-2 text-sm font-semibold backdrop-blur-sm"
        >
          <StatusPill status={status} />
          {reason && (
            <span className="truncate text-xs font-normal text-muted" title={reason}>
              {reason}
            </span>
          )}
          <span className="flex-1" />
          {count}
          <IconButton
            size="sm"
            label={`Collapse ${column.label}`}
            icon={<ChevronsLeft aria-hidden className="size-4" />}
            onClick={onToggle}
            className="size-7 focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover/col:opacity-100"
          />
        </h2>
        <ul className="flex flex-col gap-2 p-2">
          {column.cards.length === 0 ? (
            <li className="px-1 py-2 text-sm text-muted">Nothing here</li>
          ) : (
            column.cards.map((card) => (
              <li key={card.key}>
                <DraggableCard card={card} column={column} board={board} />
              </li>
            ))
          )}
        </ul>
        <div data-fit-end="" aria-hidden />
      </div>
    </section>
  );
}

function DraggableCard({
  card,
  column,
  board,
}: {
  card: BoardCard;
  column: BoardColumn;
  board: WorkBoard;
}) {
  const drag = useDraggable({ id: card.key, disabled: board.mode === "stage" });
  // A derived stage disables dragging, not the card's Start/Open controls.
  if (board.mode === "stage") return <WorkCard card={card} board={board} column={column} />;
  return (
    <WorkCard
      card={card}
      board={board}
      column={column}
      dragRef={drag.setNodeRef}
      dragProps={{ ...drag.attributes, ...drag.listeners, role: undefined, tabIndex: undefined }}
      dragging={drag.isDragging}
    />
  );
}
