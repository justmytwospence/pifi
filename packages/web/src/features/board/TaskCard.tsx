import type { Eligibility, Task, TaskState } from "@pifi/protocol";
import {
  Bell,
  ExternalLink,
  GitBranch,
  GripVertical,
  Link2,
  MessageCircleQuestion,
  MessageSquare,
  MoreHorizontal,
  PanelRightOpen,
  Server,
} from "lucide-react";
import { type HTMLAttributes, type ReactNode, type Ref, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ASK_LABEL } from "../../app/ask";
import { ROUTES } from "../../app/routes";
import { activeFrame } from "../../app/stack/StackHost";
import { BACK_STATE } from "../../app/useBackTo";
import { TONE_TEXT } from "../../components/ui/Badge";
import { Menu, type MenuItem } from "../../components/ui/Menu";
import { PriorityLabel } from "../../components/ui/Priority";
import { Reveal } from "../../components/ui/Reveal";
import { Spinner } from "../../components/ui/Spinner";
import { ATTENTION_STATUS, TASK_STATUS } from "../../components/ui/StatusChip";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { LONG_PRESS_CLASS, useLongPress } from "../../lib/useLongPress";
import { useSyncStore } from "../../sync/store";
import { rowPreview } from "../code/model";
import { createdByDesk } from "../desk/provenance";
import { type ChildProgress, dependencySummary, moveTargets, STATE_LABELS } from "./logic";
import { useTaskMover } from "./MoveProvider";
import { executionLine, useTaskInfo } from "./taskInfo";
import { boardMemory } from "./useBoard";

export interface DragBindings {
  setNodeRef: Ref<HTMLElement>;
  setHandleRef: Ref<HTMLButtonElement>;
  /** Pointer listeners for the whole card. */
  cardProps: HTMLAttributes<HTMLElement>;
  /** Keyboard listeners + attributes for the handle. */
  handleProps: HTMLAttributes<HTMLButtonElement>;
  dragging: boolean;
  style?: React.CSSProperties;
}

export interface TaskCardProps {
  task: Task;
  showProject: boolean;
  wait?: Eligibility;
  onOpen: (task: Task) => void;
  drag?: DragBindings;
  /** Card occupies full width (mobile). */
  full?: boolean;
  selected?: boolean;
  depth?: number;
  ancestors?: Task[];
  progress?: ChildProgress;
}

/**
 * Board card. Always: title (2 lines), priority, project, parent, execution/blocked reason and
 * attention. Standard adds child progress, host, branch, dependencies and activity; Comfortable
 * adds the objective, the GitHub issue, acceptance criteria and the session's latest reply.
 */
export function TaskCard({
  task,
  showProject,
  wait,
  onOpen,
  drag,
  full,
  selected,
  depth = 0,
  ancestors = [],
  progress,
}: TaskCardProps) {
  const info = useTaskInfo(task);
  const [menuOpen, setMenuOpen] = useState(false);
  const press = useLongPress(() => setMenuOpen(true), { enabled: !!full });
  const tasks = useSyncStore((s) => s.tasks);
  const byDesk = useSyncStore((s) => createdByDesk(task, s.sessions) !== null);
  const mover = useTaskMover();
  const navigate = useNavigate();
  const busy = mover.isBusy(task.id);
  const exec = executionLine(task, info.run, wait);
  const deps = dependencySummary(task, tasks);
  const attention = info.attention[0];
  const session = useSyncStore((s) => (task.sessionId ? s.sessions[task.sessionId] : undefined));
  const reply = session ? rowPreview(session, null) : null;
  const objective = task.objective.trim();
  const showObjective = objective !== "" && objective !== task.title.trim();
  const criteria = task.acceptanceCriteria.length;
  const roomyFacts = [
    task.githubIssue ? `#${task.githubIssue.number}` : null,
    criteria > 0 ? `${criteria} acceptance ${criteria === 1 ? "criterion" : "criteria"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const parent = task.parentTaskId ? tasks[task.parentTaskId] : undefined;
  const ancestryLabel = ancestors.length
    ? `, depth ${ancestors.length}, under ${ancestors.map((t) => t.title).join(" / ")}`
    : "";

  const items: (MenuItem | "separator")[] = [
    {
      id: "open",
      label: "Open details",
      icon: <PanelRightOpen className="size-4" />,
      onSelect: () => onOpen(task),
    },
  ];
  if (task.sessionId) {
    const sid = task.sessionId;
    items.push({
      id: "session",
      label: "Open session",
      icon: <ExternalLink className="size-4" />,
      onSelect: () => navigate(ROUTES.session(sid)),
    });
  }
  items.push("separator");
  for (const to of moveTargets(task)) {
    items.push({
      id: `move-${to}`,
      label: moveLabel(task.state, to),
      icon: <StateIcon state={to} />,
      onSelect: () => void mover.move(task, to),
    });
  }

  return (
    <article
      ref={drag?.setNodeRef as Ref<HTMLElement>}
      data-testid="task-card"
      data-task-id={task.id}
      aria-label={`${task.title}${ancestryLabel}`}
      aria-busy={busy || undefined}
      data-depth={depth}
      style={{ marginInlineStart: `${Math.min(depth, 3) * 12}px`, ...drag?.style }}
      {...drag?.cardProps}
      {...(full ? press : {})}
      className={cn(
        "group relative flex min-w-0 flex-col rounded-lg border bg-surface p-3 text-sm shadow-sm",
        full && LONG_PRESS_CLASS,
        selected ? "border-accent" : "border-border",
        drag?.dragging && "opacity-60",
        full ? "self-stretch" : "",
      )}
    >
      <div className="flex min-w-0 items-start gap-1">
        {drag && (
          <button
            type="button"
            ref={drag.setHandleRef}
            {...drag.handleProps}
            data-keyboard-ignore
            aria-label={`Drag ${task.title}${ancestryLabel}`}
            title="Drag to move (Space to pick up, arrows to move, Space to drop)"
            className="tap -ml-1.5 inline-flex h-7 w-5 shrink-0 cursor-grab items-center justify-center rounded text-subtle hover:bg-surface-2 hover:text-text"
          >
            <GripVertical aria-hidden className="size-4" />
          </button>
        )}
        <button
          type="button"
          data-card-open={task.id}
          data-keyboard-item
          onClick={() => onOpen(task)}
          className="tap min-w-0 flex-1 rounded text-left font-medium leading-snug"
        >
          <span className="line-clamp-2 break-words">{task.title}</span>
        </button>
        {busy && <Spinner label="Updating" className="mt-0.5 shrink-0" />}
        <Menu
          label={`Actions for ${task.title}`}
          sheetTitle={task.title}
          sheetDescription={STATE_LABELS[task.state]}
          items={items}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          trigger={(p) => (
            <button
              type="button"
              {...p}
              aria-label={`Move to… and other actions for ${task.title}`}
              title="Move to…"
              className="tap -mr-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-text"
            >
              <MoreHorizontal aria-hidden className="size-4" />
            </button>
          )}
        />
      </div>

      <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <PriorityLabel priority={task.priority} />
        {showProject && info.projectName && (
          <span className="min-w-0 truncate">{info.projectName}</span>
        )}
        {byDesk && <span data-testid="created-by-desk">Created from {ASK_LABEL}</span>}
      </div>

      {task.parentTaskId && (
        <Link
          to={ROUTES.task(task.parentTaskId)}
          state={full ? BACK_STATE : undefined}
          onClick={(e) => {
            if (
              !full ||
              e.defaultPrevented ||
              e.button !== 0 ||
              e.metaKey ||
              e.ctrlKey ||
              e.shiftKey ||
              e.altKey
            )
              return;
            boardMemory.mainScrollTop =
              (activeFrame() ?? document.getElementById("main"))?.scrollTop ?? 0;
            boardMemory.focusTaskId = task.id;
          }}
          className="tap mt-1.5 min-w-0 truncate rounded text-xs text-muted hover:underline"
        >
          Parent: {parent?.title ?? "Unavailable task"}
        </Link>
      )}
      {exec && (
        <Line
          icon={
            exec.spin ? (
              <Spinner className="size-3.5" />
            ) : (
              <exec.icon aria-hidden className={cn("size-3.5", exec.pulse && "animate-pulse")} />
            )
          }
          className={cn("mt-1.5", TONE_TEXT[exec.tone])}
        >
          {exec.text}
        </Line>
      )}

      {info.pendingInteraction && task.sessionId ? (
        <Link
          to={ROUTES.interaction(task.sessionId, info.pendingInteraction.id)}
          className="tap mt-1.5 inline-flex min-w-0 items-center gap-1 rounded text-xs font-medium text-warning hover:underline"
        >
          <MessageCircleQuestion aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">Needs input: {info.pendingInteraction.title}</span>
        </Link>
      ) : attention ? (
        <Line
          icon={<Bell aria-hidden className="size-3.5" />}
          className={cn("mt-1.5", TONE_TEXT[ATTENTION_STATUS[attention.reason].tone])}
        >
          {ATTENTION_STATUS[attention.reason].label}
          {info.attention.length > 1 ? ` (+${info.attention.length - 1})` : ""}
        </Line>
      ) : null}

      <Reveal at={["standard", "comfortable"]} className="flex flex-col gap-1.5 pt-1.5">
        {progress && progress.total > 0 && (
          <p className="text-xs text-muted">
            {progress.done}/{progress.total} done
            {progress.canceled > 0 && ` · ${progress.canceled} canceled`}
          </p>
        )}

        {(info.hostName || info.branch) && (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            {info.hostName && (
              <span className="inline-flex min-w-0 items-center gap-1">
                <Server aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">
                  {info.hostName}
                  {info.hostOffline ? " (offline)" : ""}
                </span>
              </span>
            )}
            {info.branch && (
              <span className="inline-flex min-w-0 items-center gap-1">
                <GitBranch aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{info.branch}</span>
              </span>
            )}
          </div>
        )}

        {deps && (
          <Line icon={<Link2 aria-hidden className="size-3.5" />} className="text-muted">
            {deps}
          </Line>
        )}

        <div className="text-xs text-subtle">
          Updated <time dateTime={task.lastActivityAt}>{formatRelative(task.lastActivityAt)}</time>
        </div>
      </Reveal>
      {(showObjective || roomyFacts || reply) && (
        <Reveal at={["comfortable"]} className="flex flex-col gap-1.5 pt-1.5">
          {showObjective && (
            <p
              data-testid="card-objective"
              className="line-clamp-3 whitespace-pre-line break-words text-xs text-muted"
            >
              {objective}
            </p>
          )}
          {roomyFacts && <p className="text-xs text-muted">{roomyFacts}</p>}
          {reply && (
            <Line icon={<MessageSquare aria-hidden className="size-3.5" />} className="text-muted">
              {reply}
            </Line>
          )}
        </Reveal>
      )}
    </article>
  );
}

function Line({
  icon,
  children,
  className,
}: {
  icon: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 items-start gap-1 text-xs", className)}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span className="min-w-0 break-words line-clamp-2">{children}</span>
    </div>
  );
}

export function StateIcon({ state, className }: { state: TaskState; className?: string }) {
  const Icon = TASK_STATUS[state].icon;
  return <Icon aria-hidden className={cn("size-4", className)} />;
}

export function moveLabel(from: TaskState, to: TaskState): string {
  if (from === "ready" && to === "in_progress") return "Run now (In progress)";
  if (from === "review" && to === "in_progress") return "Start new attempt (In progress)";
  if (from === "backlog" && to === "ready") return "Make ready";
  if ((from === "done" || from === "canceled") && to !== "canceled")
    return `Reopen to ${STATE_LABELS[to]}`;
  if (to === "canceled") return "Cancel task";
  if (to === "done") return "Accept (Done)";
  return `Move to ${STATE_LABELS[to]}`;
}
