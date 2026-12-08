import { Search, SlidersHorizontal, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { ListDensityContext, useFitDensity } from "../../app/fitDensity";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { Sheet } from "../../components/ui/Overlay";
import { PageHeader, TITLE } from "../../components/ui/PageHeader";
import { CardsLoading } from "../../components/ui/states";
import { panelId, Tabs, tabId } from "../../components/ui/Tabs";
import { cn } from "../../lib/cn";
import { useSwipeTabs } from "../../lib/useSwipeTabs";
import { useFilter } from "../../prefs";
import { discoveryContext, scopeRepositoryLabel } from "../discovery/model";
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
import type { WorkBoard } from "./useWorkBoard";
import { BoardEmpty, ColumnsControl, EmptyWorktreesToggle } from "./WorkBoardDesktop";
import { WorkBoardList } from "./WorkBoardList";
import { WorkCard } from "./WorkCard";

/** Mobile Board: one column at a time (tabs or a sideways swipe); cards move from their actions menu. */
export function WorkBoardMobile({ board }: { board: WorkBoard }) {
  useRestoreColumnAnchor(board);
  const [prefs, setPrefs] = useFilter<{ tab: string }>("workboard-mobile", { tab: "working" });
  const column = board.columns.find((c) => c.id === prefs.tab) ?? board.columns[0];
  const [viewOpen, setViewOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(() => board.prefs.query !== "");
  const searchId = useId();
  const searchShown = searchOpen || board.prefs.query !== "";
  const fixedId = discoveryContext(board.scope, Object.values(board.projects)).fixedProjectId;
  const fixedProject = fixedId ? board.projects[fixedId] : null;
  const fixedLabel =
    board.scope && fixedProject ? scopeRepositoryLabel(board.scope, fixedProject, true) : null;
  const cardsRef = useRef<HTMLElement>(null);
  const fit = useFitDensity(
    () => [...(cardsRef.current?.querySelectorAll<HTMLElement>("[data-board-lane]") ?? [])],
    { locked: board.prefs.query !== "" },
  );
  const swipe = useSwipeTabs(
    board.columns.map((c) => c.id),
    column?.id ?? "",
    (tab) => setPrefs({ tab }),
    true,
    undefined,
    true,
  );
  const n =
    (board.scope ? 1 : 0) +
    (board.githubBoard && board.mode !== "stage" ? 1 : 0) +
    (board.prefs.empty ? 1 : 0);
  return (
    <div data-testid="workboard" className="absolute inset-0 flex min-w-0 flex-col">
      <header className="z-20 flex min-w-0 shrink-0 flex-col bg-bg safe-pt">
        <PageHeader
          className="px-0 pointer-fine:px-0"
          title={<h1 className={cn(TITLE, "min-w-0 flex-1 px-3.5")}>Board</h1>}
          actions={
            <div className="flex shrink-0 items-center pr-2">
              <IconButton
                label="Show search"
                aria-expanded={false}
                aria-controls={searchId}
                className="size-11"
                icon={<Search className="size-5" />}
                onClick={() => setSearchOpen(true)}
              />
              <IconButton
                label={n ? `View options, ${n} set` : "View options"}
                className="relative size-11"
                icon={
                  <>
                    <SlidersHorizontal className="size-5" />
                    {n > 0 && (
                      <span
                        aria-hidden
                        className="absolute top-2 right-2 size-1.5 rounded-full bg-accent"
                      />
                    )}
                  </>
                }
                onClick={() => setViewOpen(true)}
              />
            </div>
          }
          search={
            searchShown
              ? {
                  field: (
                    <div id={searchId} className="min-w-0 flex-1 pl-3.5">
                      <BoardSearch board={board} />
                    </div>
                  ),
                  onCancel: () => {
                    board.setPrefs({ ...board.prefs, query: "" });
                    setSearchOpen(false);
                  },
                }
              : null
          }
        />
        {board.scope && (
          <div className="px-3 pb-2">
            <button
              type="button"
              aria-label={`Clear scope ${board.scope.name}`}
              onClick={board.clearScope}
              className="inline-flex h-8 items-center gap-1 rounded-full border border-border px-3 text-xs"
            >
              {board.scope.name}
              <X aria-hidden className="size-3.5" />
            </button>
          </div>
        )}
        {(board.projectId || fixedLabel) && (
          <p className="px-3 pb-2 text-xs text-muted">
            Repository: {board.projectId ? board.projects[board.projectId]?.name : fixedLabel}
          </p>
        )}
        {board.prefs.layout === "columns" && (
          <Tabs
            label="Board columns"
            idPrefix="work-tab"
            progress={swipe.progress}
            scrollable
            className="border-b border-border"
            value={column?.id ?? ""}
            onChange={(tab) => setPrefs({ tab })}
            tabs={board.columns.map((c) => ({
              id: c.id,
              label: c.label,
              badge: <Badge label={`${c.cards.length} cards`}>{c.cards.length}</Badge>,
            }))}
          />
        )}
      </header>
      {board.prefs.layout === "issues" ? (
        <BoardIssueList board={board} />
      ) : board.prefs.layout === "list" ? (
        board.total === 0 ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-3">
            {board.hydrated ? (
              <BoardEmpty board={board} />
            ) : (
              <CardsLoading label="Loading the board…" />
            )}
          </div>
        ) : (
          <WorkBoardList board={board} phone />
        )
      ) : (
        <section
          ref={cardsRef}
          aria-label="Board cards"
          data-density-animate={fit.animate ? "" : undefined}
          data-board-column-root
          tabIndex={-1}
          {...swipe.bind}
          // The columns sit side by side and slide with the finger; each scrolls on its own,
          // under a header that stays put (as the session list does).
          className="flex min-h-0 min-w-0 flex-1 touch-pan-y flex-col overflow-clip"
        >
          <ListDensityContext.Provider value={fit.density}>
            <BoardStartNotice board={board} className="mx-3 mt-3 -mb-1" />
            <div ref={swipe.innerRef} className="pifi-pager min-h-0 flex-1">
              {board.columns.length === 0 && (
                <div className="min-h-0 overflow-y-auto px-3 pt-3">
                  {board.hydrated ? (
                    <BoardEmpty board={board} />
                  ) : (
                    <CardsLoading label="Loading the board…" />
                  )}
                </div>
              )}
              {board.columns.map((c) => (
                <div
                  key={c.id}
                  role="tabpanel"
                  id={panelId("work-tab", c.id)}
                  aria-labelledby={tabId("work-tab", c.id)}
                  data-board-lane={c.id}
                  data-scroll-root
                  {...swipe.pane(c.id)}
                  className="min-h-0 touch-pan-y overflow-y-auto overscroll-contain px-3 pt-3 pb-[calc(var(--shell-bottom,0px)+0.75rem)]"
                >
                  {!board.hydrated ? (
                    c.id === column?.id && <CardsLoading label="Loading the board…" />
                  ) : board.total === 0 ? (
                    c.id === column?.id && <BoardEmpty board={board} />
                  ) : c.cards.length === 0 ? (
                    <div className="flex flex-col items-center gap-1 px-6 pt-16 text-center">
                      <p className="text-sm font-medium">Nothing in {c.label}</p>
                      <p className="text-xs text-muted">Swipe sideways for the other columns.</p>
                    </div>
                  ) : (
                    <ul className="flex flex-col gap-2">
                      {c.cards.map((card) => (
                        <li key={card.key}>
                          <WorkCard card={card} board={board} column={c} phone />
                        </li>
                      ))}
                    </ul>
                  )}
                  <div data-fit-end="" aria-hidden />
                </div>
              ))}
            </div>
          </ListDensityContext.Provider>
        </section>
      )}
      <Sheet
        open={!!board.selectedItem}
        onClose={() => board.inspect(null)}
        title="Issue details"
        fullHeight
      >
        <BoardIssueDetail board={board} />
      </Sheet>
      <Sheet
        open={viewOpen}
        onClose={() => setViewOpen(false)}
        title="Board view"
        footer={
          <Button variant="primary" onClick={() => setViewOpen(false)}>
            Done
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          {board.hydrated && board.prefs.layout !== "issues" && (
            <BoardColumnCoverage board={board} className="" />
          )}
          <ScopeSelect allLabel="All work" labelVisible />
          <RepositoryControl board={board} />
          <LayoutControl board={board} block />
          {board.prefs.layout !== "issues" && board.githubBoard && (
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">Columns</span>
              <ColumnsControl board={board} block />
            </div>
          )}
          {board.prefs.layout !== "issues" && <EmptyWorktreesToggle board={board} />}
        </div>
      </Sheet>
    </div>
  );
}
