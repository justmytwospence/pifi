import { liveTerminal, type Scope } from "@pifi/protocol";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  BellOff,
  Bot,
  CircleDot,
  EllipsisVertical,
  Hand,
  Info,
  Link2,
  ListTree,
  MessagesSquare,
  Pencil,
  Plus,
  Server,
  Square,
  SquareArrowOutUpRight,
  SquareKanban,
  SquarePlay,
  Unlink2,
} from "lucide-react";
import { useMemo } from "react";
import { Link, useNavigate } from "react-router";
import { ASK_LABEL } from "../../app/ask";
import { buttonClasses } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { Menu, type MenuItem } from "../../components/ui/Menu";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { StatusChip, sessionRuntimeStatus } from "../../components/ui/StatusChip";
import { cn } from "../../lib/cn";
import { useSyncStore } from "../../sync/store";
import { ATTENTION_ACTION_HELP } from "../attention/logic";
import { RunOrigin } from "../automations/RunOrigin";
import { openInClient } from "../clients/OpenInClient";
import { startedByDesk, startedBySession } from "../desk/provenance";
import { familyPills } from "../families/attentionFamily";
import { useFamilies } from "../families/useFamilies";
import { canStep, useNavState } from "../keymap/navState";
import { runAction } from "../keymap/runAction";
import { usePalette } from "../palette/registry";
import { type CodeViewContext, useCodeContext } from "./context";
import { type SessionContext, useElementWidth } from "./hooks";
import { AUTOMATION_LABEL, scopeNote, sessionNameTooltip } from "./model";
import { useSessionName, useSessionPlace } from "./place";
import { openQuickActions } from "./QuickActions";
import type { SessionActions } from "./SessionActions";
import type { Surface } from "./surface";

/**
 * The header's family pills ("Started by", "Waiting on", "needs you"): a long title is cut, and in
 * a narrow column they give up room with the title, so neither runs over the row's end.
 */
const FAMILY_PILL = "max-w-48 min-w-12 shrink truncate rounded-full px-2 py-0.5 text-xs";

/** "Waiting on <title>": a long title is cut, like the "needs you" pill, not the header's row. */
export const WAITING_PILL = `${FAMILY_PILL} border border-border`;

/** Automation-control state as icon + text. */
export function ControlChip({ ctx, className }: { ctx: SessionContext; className?: string }) {
  if (ctx.control === "none") return null;
  const automation = ctx.control === "automation";
  return (
    <StatusChip
      kind="custom"
      size="sm"
      className={className}
      status={{
        label: AUTOMATION_LABEL[ctx.control],
        icon: automation ? Bot : Hand,
        tone: automation ? "info" : "neutral",
      }}
    />
  );
}

export function HostChip({ ctx }: { ctx: SessionContext }) {
  return (
    <span className="inline-flex h-6 min-w-0 items-center gap-1 rounded-md border border-border px-1.5 text-xs text-text [&>svg]:text-subtle">
      <Server aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{ctx.hostName}</span>
      {ctx.link !== "connected" && (
        <StatusChip kind="host" value={ctx.link} size="sm" className="ml-1" />
      )}
    </span>
  );
}

/** The open session's way to the others: in its own menu, not in every row's. */
export function switchSessionItem(): MenuItem {
  return {
    id: "switch",
    label: "Go to session…",
    icon: <MessagesSquare className="size-4" />,
    onSelect: () => usePalette.getState().openSessions(),
  };
}

/** The commands named for this project's worktrees, in Details. */
export function quickActionsItem(
  ctx: SessionContext,
  openInspector: CodeViewContext["openInspector"],
): MenuItem[] {
  if (!ctx.workspace || !openInspector) return [];
  return [
    {
      id: "quick-actions",
      label: "Quick Actions",
      icon: <SquarePlay className="size-4" />,
      onSelect: () => openQuickActions(openInspector),
    },
  ];
}

const HISTORY = [
  { dir: -1, action: "session.back", label: "Back to the previous session", icon: ArrowLeft },
  { dir: 1, action: "session.forward", label: "Forward to the next session", icon: ArrowRight },
] as const;

/** Back and forward through the sessions you opened: what each would do now. */
export function useSessionHistory() {
  const navigate = useNavigate();
  // What a step can reach depends on the history and on which sessions are still open.
  useNavState((s) => s.history);
  useNavState((s) => s.index);
  useSyncStore((s) => s.sessions);
  return HISTORY.map(({ dir, action, label, icon }) => ({
    id: action,
    label,
    Icon: icon,
    disabled: !canStep(dir),
    onSelect: () => void runAction(action, { navigate, target: null }),
  }));
}

/** The steps that go somewhere, as menu items, where the header has no room for buttons. */
export function historyItems(steps: ReturnType<typeof useSessionHistory>): MenuItem[] {
  return steps
    .filter((s) => !s.disabled)
    .map(({ Icon, ...s }) => ({ ...s, icon: <Icon className="size-4" /> }));
}

export function sessionMenuItems(
  ctx: SessionContext,
  a: SessionActions,
  scopes: Scope[] = [],
): MenuItem[] {
  return [
    {
      id: "rename",
      label: "Rename",
      icon: <Pencil className="size-4" />,
      onSelect: a.openRename,
      disabled: ctx.session.readOnly,
    },
    ctx.session.archivedAt
      ? {
          id: "unarchive",
          label: "Unarchive",
          icon: <ArchiveRestore className="size-4" />,
          onSelect: a.unarchive,
        }
      : {
          id: "archive",
          label: "Archive",
          icon: <Archive className="size-4" />,
          onSelect: a.requestArchive,
          disabled: !!a.archiveBlocked,
          hint: a.archiveBlocked ?? undefined,
        },
    ...(a.dismissAttention
      ? [
          {
            id: "dismiss-attention",
            label: "Clear Needs input",
            description: ATTENTION_ACTION_HELP.clearNeedsInput,
            icon: <BellOff className="size-4" />,
            onSelect: a.dismissAttention,
          },
        ]
      : []),
    ...(ctx.session.provenance !== "subagent" && !ctx.session.archivedAt
      ? [
          {
            id: "primary",
            label: "Primary session of this branch",
            kind: "checkbox" as const,
            checked: a.isPrimary,
            onSelect: () => a.setPrimary(!a.isPrimary),
          },
        ]
      : []),
    ...(a.newInBranch
      ? [
          {
            id: "another",
            label: "New session in this branch",
            icon: <Plus className="size-4" />,
            onSelect: a.newInBranch,
          },
        ]
      : []),
    ...(a.issueLink?.linked && a.issueLink.canUnlink
      ? [
          {
            id: "unlink-issue",
            label: `Unlink from #${a.issueLink.linked.number}`,
            icon: <Unlink2 className="size-4" />,
            onSelect: a.issueLink.unlink,
          },
        ]
      : a.issueLink && !a.issueLink.linked && a.issueLink.candidates.length > 0
        ? [
            {
              id: "link-issue",
              label: "Link to issue…",
              icon: <Link2 className="size-4" />,
              onSelect: a.issueLink.open,
            },
          ]
        : []),
    ...(liveTerminal(ctx.session)
      ? [
          {
            id: "open-in",
            label: "Open in…",
            description: "Show this session once in a terminal client",
            icon: <SquareArrowOutUpRight className="size-4" />,
            onSelect: () =>
              openInClient({ kind: "session", id: ctx.session.id }, ctx.session.title),
          },
        ]
      : []),
    ...(ctx.session.archivedAt ? [] : scopes).map(
      (v): MenuItem => ({
        id: `scope-${v.id}`,
        label: `Pin to ${v.name}`,
        kind: "checkbox",
        checked: v.sessionIds.includes(ctx.session.id),
        onSelect: () => a.setPinned(v.id, !v.sessionIds.includes(ctx.session.id)),
      }),
    ),
    {
      id: "cache-alert",
      label: "Warn before the prompt cache expires",
      kind: "checkbox",
      checked: !!ctx.session.cacheAlert,
      onSelect: a.toggleCacheAlert,
    },
    {
      id: "info",
      label: "Session info",
      icon: <Info className="size-4" />,
      onSelect: a.openInfo,
    },
  ];
}

/** Desktop/compact conversation header: identity, status, control state and actions. */
export function ConversationHeader({
  ctx,
  actions,
  surface,
  outputItem,
  onOpenTree,
}: {
  ctx: SessionContext;
  actions: SessionActions;
  /** Chat/Terminal switch, shown when the session has a terminal. */
  surface?: { value: Surface; onChange: (v: Surface) => void } | null;
  outputItem: MenuItem;
  onOpenTree?: () => void;
}) {
  const { session, task } = ctx;
  const name = useSessionName(session);
  const navigate = useNavigate();
  const scopes = useSyncStore((st) => st.scopes);
  const [ref, width] = useElementWidth<HTMLElement>();
  const place = useSessionPlace(session);
  const note = scopeNote(place, session);
  const narrow = width > 0 && width < 640;
  const steps = useSessionHistory();
  const { openInspector } = useCodeContext();
  const menuItems: MenuItem[] = [
    switchSessionItem(),
    ...(narrow ? historyItems(steps) : []),
    ...quickActionsItem(ctx, openInspector),
    ...(narrow && task
      ? [
          {
            id: "task",
            label: "Open linked task",
            icon: <SquareKanban className="size-4" />,
            onSelect: () => navigate(`/tasks/${encodeURIComponent(task.id)}`),
          },
        ]
      : []),
    ...(surface?.value === "terminal" ? [] : [outputItem]),
    // The composer has the Stop button; this one also works in the Terminal surface.
    ...(actions.canStop
      ? [
          {
            id: "stop",
            label: "Stop",
            icon: <Square className="size-4" />,
            danger: true,
            onSelect: actions.requestStop,
          },
        ]
      : []),
    ...sessionMenuItems(ctx, actions, Object.values(scopes)),
  ];
  const byDesk = useSyncStore((st) => startedByDesk(session, st.sessions, st.tasks) !== null);
  const parentId = startedBySession(session);
  const parentTitle = useSyncStore((st) =>
    parentId ? (st.sessions[parentId]?.title ?? null) : null,
  );
  const sessions = useSyncStore((st) => st.sessions);
  const attention = useSyncStore((st) => st.attention);
  const families = useFamilies(session.lastActivityAt);
  const { waitingOn, childNeedsInput } = useMemo(
    () => familyPills(session, sessions, families, attention),
    [session, sessions, families, attention],
  );
  // One row: what does not fit is in the inspector's Details and in Session info.
  const wide = (min: number) => width === 0 || width >= min;
  return (
    <header
      ref={ref}
      className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border bg-bg px-4 py-2 short:py-1"
    >
      {!narrow && (
        <div className="-ml-1.5 flex shrink-0 items-center">
          {steps.map(({ id, label, Icon, disabled, onSelect }) => (
            <IconButton
              key={id}
              label={label}
              icon={<Icon className="size-4" />}
              disabled={disabled}
              onClick={onSelect}
            />
          ))}
        </div>
      )}
      {/* The title and its state read together; where it runs is a row of facts at the far end. */}
      <div className="flex min-w-24 flex-[1_1_16rem] items-center gap-2.5">
        {/* A shrink factor below 1 leaves overflow when the title is the only shrinking item. */}
        <h1
          className="min-w-0 truncate text-base font-semibold"
          title={sessionNameTooltip(name, session.title)}
        >
          {name.header}
        </h1>
        <StatusChip
          kind="custom"
          status={sessionRuntimeStatus(session)}
          size="sm"
          className="shrink-0"
        />
        <ControlChip ctx={ctx} className="shrink-0" />
        {byDesk && (
          <Link
            to="/ask"
            data-testid="started-by-desk"
            className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs text-muted hover:text-text"
          >
            Started from {ASK_LABEL}
          </Link>
        )}
        {/* The least urgent pill: a narrow header leaves it to the Sessions tab when another shows. */}
        {parentId && (wide(560) || (!waitingOn && !childNeedsInput)) && (
          <Link
            to={`/code/${parentId}`}
            data-testid="started-by-session"
            title={`Started by ${parentTitle ?? "another session"}`}
            className={cn(FAMILY_PILL, "border border-border text-muted hover:text-text")}
          >
            Started by {parentTitle ?? "another session"}
          </Link>
        )}
        {/* Narrow headers keep it unless the more urgent "needs you" pill takes the room. */}
        {waitingOn &&
          (wide(760) || !childNeedsInput) &&
          (waitingOn.to ? (
            <Link
              to={waitingOn.to}
              data-testid="waiting-on"
              title={waitingOn.title}
              className={cn(WAITING_PILL, "text-muted hover:text-text")}
            >
              {waitingOn.label}
            </Link>
          ) : (
            <span
              data-testid="waiting-on"
              title={waitingOn.title}
              className={cn(WAITING_PILL, "text-muted")}
            >
              {waitingOn.label}
            </span>
          ))}
        {childNeedsInput && (
          <Link
            to={childNeedsInput.to}
            data-testid="child-needs-input"
            title={childNeedsInput.title}
            className={cn(FAMILY_PILL, "bg-warning-soft font-medium text-warning hover:underline")}
          >
            {childNeedsInput.label}
          </Link>
        )}
        {/* The run that created the session; its settings link where there is no run. */}
        <RunOrigin task={task} sessionId={session.id} compact={!wide(900)} />
      </div>
      <div
        data-testid="session-meta"
        className="flex min-w-0 shrink items-center justify-end gap-x-1.5"
      >
        {(wide(760) || ctx.link !== "connected") && <HostChip ctx={ctx} />}
        {place.issue && wide(760) && (
          <a
            data-testid="session-issue"
            href={place.issue.url}
            target="_blank"
            rel="noreferrer"
            title={place.issue.title}
            className="inline-flex h-6 min-w-0 items-center gap-1 rounded-md border border-border px-1.5 text-xs text-text [&>svg]:text-subtle shrink-0 hover:bg-surface-2"
          >
            <CircleDot aria-hidden className="size-3.5 shrink-0" />
            <span className="sr-only">Issue </span>#{place.issue.number}
          </a>
        )}
        {note && (
          <span
            data-testid="scope-note"
            title={note.title}
            className="shrink-0 text-xs text-subtle"
          >
            {note.label}
          </span>
        )}
      </div>
      {task && !narrow && (
        <Link
          to={`/tasks/${encodeURIComponent(task.id)}`}
          className={buttonClasses("ghost", "sm")}
          title={`Open linked task: ${task.title}`}
        >
          <SquareKanban aria-hidden className="size-4" />
          Task
        </Link>
      )}
      {surface && (
        <SegmentedControl<Surface>
          label="Session surface"
          value={surface.value}
          onChange={surface.onChange}
          options={[
            { value: "chat", label: "Chat" },
            { value: "terminal", label: "Terminal" },
          ]}
        />
      )}
      {onOpenTree && (
        <IconButton
          label="Conversation tree"
          icon={<ListTree className="size-4" />}
          onClick={onOpenTree}
        />
      )}
      <Menu
        label="Session menu"
        items={menuItems}
        trigger={(p) => (
          <IconButton {...p} label="Session menu" icon={<EllipsisVertical className="size-4" />} />
        )}
      />
    </header>
  );
}
