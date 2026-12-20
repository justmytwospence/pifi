import type { Task, TaskState } from "@pifi/protocol";
import { ArrowRightLeft, Columns3, List, Plus, Search, SquareKanban } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ListDensityContext, useFitDensity } from "../../app/fitDensity";
import { ROUTES } from "../../app/routes";
import { BACK_STATE, useBackTo } from "../../app/useBackTo";
import { Badge } from "../../components/ui/Badge";
import { Sheet } from "../../components/ui/Overlay";
import { Screen } from "../../components/ui/Screen";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { TASK_STATUS } from "../../components/ui/StatusChip";
import { EmptyState, LoadingState } from "../../components/ui/states";
import { TabPanel, Tabs } from "../../components/ui/Tabs";
import { TextLink } from "../../components/ui/TextLink";
import { useSwipeTabs } from "../../lib/useSwipeTabs";
import { useFilter } from "../../prefs";
import { isActiveProject, useSyncStore, useTask } from "../../sync/store";
import { ScopeSelect } from "../scopes/ScopeSelect";
import {
  BoardNotices,
  DispatchChip,
  FilterButton,
  FilterChips,
  ProjectSelect,
  SearchBox,
} from "./BoardChrome";
import {
  ALL_STATES,
  columnTreeRows,
  DEFAULT_FILTERS,
  moveHint,
  moveTargets,
  planMove,
  STATE_LABELS,
} from "./logic";
import { useTaskMover } from "./MoveProvider";
import { NewTaskForm } from "./NewTaskForm";
import { moveLabel, StateIcon, TaskCard } from "./TaskCard";
import { PrimaryAction, TaskDetailBody, useEligibility } from "./TaskDetail";
import { boardMemory, useBoard } from "./useBoard";

/** Where the board was scrolled when a task was opened, restored when it comes back. */
let returnScroll = 0;

interface MobilePrefs {
  tab: TaskState;
  layout: "column" | "list";
}

/** Mobile board: one status at a time with scrollable tabs, or a grouped list. No drag-and-drop. */
export function BoardMobile() {
  const board = useBoard();
  const hydrated = useSyncStore((s) => s.hydrated);
  const projects = useSyncStore((s) => s.projects);
  const navigate = useNavigate();
  const [prefs, setPrefs] = useFilter<MobilePrefs>("board-mobile", {
    tab: "ready",
    layout: "column",
  });
  const [newOpen, setNewOpen] = useState(false);
  const searchId = useId();
  const [searchOpen, setSearchOpen] = useState(() => board.filters.search !== "");
  const searchShown = searchOpen || board.filters.search !== "";
  const tasksRef = useRef<HTMLElement>(null);
  // The screen's own scroller (Screen scrolls its children).
  const scroller = () => tasksRef.current?.closest<HTMLElement>("[data-screen-scroll]") ?? null;
  const fit = useFitDensity(
    () => {
      const el = scroller();
      return el ? [el] : [];
    },
    { locked: board.filters.search !== "" },
  );
  const tab = board.states.includes(prefs.tab) ? prefs.tab : "ready";
  const swipe = useSwipeTabs(
    board.states,
    tab,
    (id) => setPrefs({ ...prefs, tab: id as TaskState }),
    prefs.layout === "column",
  );

  // The stack keeps this screen mounted under the task detail and restores its scroll position,
  // but the tab bar (hidden by the detail) comes back a moment later and lengthens the scroller,
  // so a position near the end was clamped: apply it again once the layout settled. Then put the
  // focus on the card that was opened.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroller reads a ref
  useLayoutEffect(() => {
    if (!hydrated) return;
    const el = scroller();
    const target = returnScroll;
    returnScroll = 0;
    let raf = 0;
    if (el && target > 0) {
      el.scrollTop = target;
      raf = requestAnimationFrame(() => {
        raf = requestAnimationFrame(() => {
          if (el.scrollTop < target) el.scrollTop = target;
        });
      });
    }
    const focusId = boardMemory.focusTaskId;
    boardMemory.focusTaskId = null;
    const focus = focusId
      ? requestAnimationFrame(() =>
          document
            .querySelector<HTMLElement>(`[data-card-open="${CSS.escape(focusId)}"]`)
            ?.focus({ preventScroll: true }),
        )
      : 0;
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(focus);
    };
  }, [hydrated]);

  const open = (t: Task) => {
    boardMemory.focusTaskId = t.id;
    navigate(ROUTES.task(t.id), { state: BACK_STATE });
  };

  const noProjects = hydrated && !Object.values(projects).some(isActiveProject);
  const renderList = (state: TaskState) =>
    board.columns[state].length === 0 ? (
      <p className="px-1 py-3 text-sm text-muted">No {STATE_LABELS[state]} tasks.</p>
    ) : (
      <ul className="flex flex-col gap-2">
        {columnTreeRows(board.trees[state]).map(({ task, depth, ancestors }) => (
          <li key={task.id}>
            <TaskCard
              task={task}
              depth={depth}
              ancestors={ancestors}
              progress={board.childProgress.get(task.id)}
              full
              showProject={board.showProject}
              wait={board.waits.get(task.id)}
              onOpen={open}
            />
          </li>
        ))}
      </ul>
    );

  return (
    <Screen
      title="Tasks"
      testId="board"
      primaryAction={{
        label: "New task",
        icon: <Plus />,
        symbol: "plus",
        disabled: noProjects,
        onPress: () => setNewOpen(true),
      }}
      actions={[
        {
          id: "search",
          label: searchShown ? "Hide search" : "Show search",
          icon: <Search />,
          symbol: "magnifyingglass",
          ariaExpanded: searchShown,
          ariaControls: searchId,
          onPress: () => {
            if (searchShown) {
              board.setFilters({ ...board.filters, search: "" });
              setSearchOpen(false);
            } else setSearchOpen(true);
          },
        },
        {
          id: "filters",
          label: "Filters",
          node: (
            <FilterButton
              board={board}
              mobile
              extraCount={(board.projectId ? 1 : 0) + (board.scope ? 1 : 0)}
              extra={
                <>
                  <ScopeSelect allLabel="All tasks" subject="tasks" labelVisible />
                  <ProjectSelect board={board} labelVisible />
                  <div className="flex flex-col gap-1">
                    <span className="text-sm font-medium">Layout</span>
                    <SegmentedControl
                      label="Board layout"
                      block
                      value={prefs.layout}
                      onChange={(layout) => setPrefs({ ...prefs, layout })}
                      options={[
                        {
                          value: "column",
                          label: "Columns",
                          icon: <Columns3 aria-hidden className="size-4" />,
                        },
                        {
                          value: "list",
                          label: "List",
                          icon: <List aria-hidden className="size-4" />,
                        },
                      ]}
                    />
                  </div>
                </>
              }
            />
          ),
        },
      ]}
      subheader={
        <div data-testid="board-header" className="flex min-w-0 flex-col">
          {noProjects && (
            <p className="px-3 pb-2 text-xs text-muted">Connect a repository to create tasks.</p>
          )}
          {searchShown && (
            <div id={searchId} className="px-3 pb-2">
              <SearchBox board={board} autoFocus={searchOpen && !board.filters.search} />
            </div>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-2 px-3 pb-2">
            <DispatchChip queueCount={board.queueCount} />
            <FilterChips board={board} />
          </div>
          {prefs.layout === "column" && (
            <div data-testid="status-tabs" className="px-1">
              <Tabs
                label="Task status"
                idPrefix="board-tab"
                progress={swipe.progress}
                scrollable
                className="border-b-0"
                value={tab}
                onChange={(id) => setPrefs({ ...prefs, tab: id as TaskState })}
                tabs={board.states.map((s) => {
                  const Icon = TASK_STATUS[s].icon;
                  return {
                    id: s,
                    label: (
                      <>
                        <Icon aria-hidden className="size-4" />
                        {STATE_LABELS[s]}
                      </>
                    ),
                    badge: (
                      <Badge label={`${board.columns[s].length} tasks`}>
                        {board.columns[s].length}
                      </Badge>
                    ),
                  };
                })}
              />
            </div>
          )}
        </div>
      }
    >
      <div className="flex min-h-full min-w-0 flex-col">
        <BoardNotices board={board} />

        <section
          ref={tasksRef}
          aria-label="Board tasks"
          tabIndex={-1}
          data-keyboard-scope
          data-keyboard-default
          data-density-animate={fit.animate ? "" : undefined}
          {...swipe.bind}
          // Opening a task (or a parent from its card) remembers where the board was.
          onClickCapture={(e) => {
            returnScroll = scroller()?.scrollTop ?? 0;
            swipe.bind.onClickCapture(e);
          }}
          className="flex min-w-0 flex-1 touch-pan-y flex-col gap-3 overflow-x-clip px-3 py-3"
        >
          <ListDensityContext.Provider value={fit.density}>
            {!hydrated ? (
              <LoadingState label="Loading tasks…" />
            ) : noProjects && board.totalTasks === 0 ? (
              <EmptyState
                icon={<SquareKanban className="size-8" />}
                title="No active projects"
                description="Share a repository on GitHub to start planning tasks."
                action={{ label: "Open Projects", to: ROUTES.settings("projects") }}
              />
            ) : board.totalTasks === 0 ? (
              <EmptyState
                icon={<SquareKanban className="size-8" />}
                title="No tasks yet"
                description="Create a task in Backlog, or make it ready so the dispatcher starts it."
                action={{ label: "New task", onClick: () => setNewOpen(true) }}
              />
            ) : board.visibleCount === 0 ? (
              <EmptyState
                title="No tasks match the filters"
                action={{
                  label: "Clear filters",
                  onClick: () => board.setFilters({ ...DEFAULT_FILTERS, sort: board.filters.sort }),
                }}
              />
            ) : prefs.layout === "column" ? (
              <TabPanel idPrefix="board-tab" id={tab}>
                <div ref={swipe.innerRef}>
                  {tab === "done" && !board.filters.showCompleted ? (
                    <p className="text-sm text-muted">
                      Completed tasks are hidden.{" "}
                      <TextLink
                        onClick={() => board.setFilters({ ...board.filters, showCompleted: true })}
                      >
                        Show completed
                      </TextLink>
                    </p>
                  ) : board.columns[tab].length === 0 ? (
                    <div className="flex flex-col items-center gap-1 px-6 pt-16 text-center">
                      <p className="text-sm font-medium">No {STATE_LABELS[tab]} tasks</p>
                      <p className="text-xs text-muted">Swipe sideways for the other columns.</p>
                    </div>
                  ) : (
                    renderList(tab)
                  )}
                </div>
              </TabPanel>
            ) : (
              board.states
                .filter((s) => s !== "done" || board.filters.showCompleted)
                .map((s) => (
                  <section
                    key={s}
                    aria-labelledby={`grp-${s}`}
                    data-testid={`column-${s}`}
                    className="flex flex-col gap-2"
                  >
                    <h2
                      id={`grp-${s}`}
                      className="flex items-center gap-2 pt-1 text-sm font-semibold"
                    >
                      <StateIcon state={s} className="text-muted" />
                      {STATE_LABELS[s]}
                      <span className="text-muted">({board.columns[s].length})</span>
                    </h2>
                    {renderList(s)}
                  </section>
                ))
            )}
            <div data-fit-end="12" aria-hidden />
          </ListDensityContext.Provider>
        </section>

        <Sheet open={newOpen} onClose={() => setNewOpen(false)} title="New task">
          <NewTaskForm
            defaultProjectId={board.projectId}
            onCancel={() => setNewOpen(false)}
            onCreated={(t) => {
              setNewOpen(false);
              setPrefs({ ...prefs, tab: t.state });
            }}
          />
        </Sheet>
      </div>
    </Screen>
  );
}

/** Mobile full-screen task detail (/tasks/:taskId). Back returns to the board position. */
export function TaskDetailPage({ taskId }: { taskId: string }) {
  const task = useTask(taskId);
  const hydrated = useSyncStore((s) => s.hydrated);
  const [moveOpen, setMoveOpen] = useState(false);
  const { eligibility } = useEligibility(task);
  const back = useBackTo(ROUTES.tasks);

  return (
    <Screen
      tabBar="hidden"
      testId="task-page"
      title={task?.title ?? "Task"}
      back={{ label: "Back to tasks", onBack: back }}
      actions={
        task
          ? [
              {
                id: "move",
                label: "Move task",
                icon: <ArrowRightLeft />,
                symbol: "arrow.left.arrow.right",
                onPress: () => setMoveOpen(true),
              },
            ]
          : []
      }
    >
      {!task ? (
        hydrated ? (
          <EmptyState
            title="Task not found"
            description="It may have been deleted."
            action={{ label: "Back to tasks", to: ROUTES.tasks }}
          />
        ) : (
          <LoadingState label="Loading task…" />
        )
      ) : (
        <div className="flex min-w-0 flex-col px-4 pt-3 pb-8">
          <div>
            <PrimaryAction task={task} eligibility={eligibility} block />
          </div>
          <TaskDetailBody task={task} onDeleted={back} />
          <MoveSheet task={task} open={moveOpen} onClose={() => setMoveOpen(false)} />
        </div>
      )}
    </Screen>
  );
}

/** Action sheet with every valid destination state (and why some need a decision). */
export function MoveSheet({
  task,
  open,
  onClose,
}: {
  task: Task;
  open: boolean;
  onClose: () => void;
}) {
  const mover = useTaskMover();
  const runs = useSyncStore((s) => s.runs);
  const run = task.currentRunId ? runs[task.currentRunId] : undefined;
  const valid = new Set(moveTargets(task));
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Move task"
      description={`Currently ${STATE_LABELS[task.state]}`}
    >
      <ul data-testid="move-sheet" className="flex flex-col">
        {ALL_STATES.filter((s) => s !== task.state).map((s) => {
          const plan = planMove(task, s, run);
          const hint = moveHint(plan);
          return (
            <li key={s}>
              <button
                type="button"
                disabled={!valid.has(s)}
                onClick={() => {
                  onClose();
                  void mover.move(task, s);
                }}
                className="tap flex w-full items-start gap-3 rounded-md px-2 py-3 text-left hover:bg-surface-2 disabled:opacity-60"
              >
                <StateIcon state={s} className="mt-0.5 text-muted" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{moveLabel(task.state, s)}</span>
                  {hint && <span className="block text-sm text-muted">{hint}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
