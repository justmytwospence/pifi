import { liveTerminal, type Scope } from "@pifi/protocol";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  BellOff,
  Bot,
  CircleDot,
  CornerLeftUp,
  EllipsisVertical,
  FileDiff,
  Hand,
  Info,
  LayoutGrid,
  Link2,
  MessageSquare,
  MessagesSquare,
  Pencil,
  Plus,
  Share2,
  Square,
  SquareArrowOutUpRight,
  SquareKanban,
  Unlink2,
} from "lucide-react";
import { useMemo } from "react";
import { Link, useNavigate } from "react-router";
import { ASK_LABEL } from "../../app/ask";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { Menu, type MenuItem } from "../../components/ui/Menu";
import { StatusChip, type StatusInfo, sessionRuntimeStatus } from "../../components/ui/StatusChip";
import { StatusDot } from "../../components/ui/StatusGlyph";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { shareLink } from "../../lib/share";
import { useSyncStore } from "../../sync/store";
import { ATTENTION_ACTION_HELP } from "../attention/logic";
import { openInClient } from "../clients/OpenInClient";
import { startedByDesk, startedBySession } from "../desk/provenance";
import { familyPills } from "../families/attentionFamily";
import { useFamilies } from "../families/useFamilies";
import { canStep, useNavState } from "../keymap/navState";
import { runAction } from "../keymap/runAction";
import { usePalette } from "../palette/registry";
import type { InspectorTab } from "./context";
import type { SessionContext } from "./hooks";
import { AUTOMATION_LABEL, workspaceLabel } from "./model";
import { useSessionPlace } from "./place";
import type { SessionActions } from "./SessionActions";

/**
 * The header's family pills ("Waiting on", "needs you"): a long title is cut, and in a narrow
 * column they give up room with the title, so neither runs over the row's end.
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

/** The open session's way to the others: in its own menu, not in every row's. */
export function switchSessionItem(): MenuItem {
  return {
    id: "switch",
    label: "Go to session…",
    icon: <MessagesSquare className="size-4" />,
    onSelect: () => usePalette.getState().openSessions(),
  };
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

/** The steps that go somewhere, as menu items. */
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

/** What a session's bar shows and offers, the same for every width. */
export interface SessionHeaderModel {
  title: string;
  status: StatusInfo;
  /** Repository, branch and host, once. */
  place: string;
  changed: number;
  /** Null without a workspace: there is nothing to review. */
  onChanges: (() => void) | null;
  onTools: () => void;
  menu: MenuItem[];
  /** The switches among `menu`'s items, for a phone's Details. */
  options: MenuItem[];
}

/** "repo · branch · host", with the host's connection when it is not there. */
export function placeLine(ctx: SessionContext): string {
  const { session, project, workspace } = ctx;
  const branch = workspaceLabel(workspace, session.cwd);
  const host = ctx.link === "connected" ? ctx.hostName : `${ctx.hostName} (${ctx.link})`;
  return [...new Set([project?.name.trim(), branch, host])].filter(Boolean).join(" · ");
}

/**
 * The session's name, state and place, and what its overflow menu holds: the ways to other
 * sessions first, then this one's own actions. Views and tools are in Tools, not here.
 */
export function useSessionHeader({
  ctx,
  actions,
  outputItem,
  openTab,
}: {
  ctx: SessionContext;
  actions: SessionActions;
  /** Expand or collapse tool output; null while the conversation is not shown. */
  outputItem: MenuItem | null;
  openTab: (tab: InspectorTab) => void;
}): SessionHeaderModel {
  const { session, task } = ctx;
  const navigate = useNavigate();
  const steps = useSessionHistory();
  const scopes = useSyncStore((st) => st.scopes);
  const { issue } = useSessionPlace(session);
  const byDesk = useSyncStore((st) => startedByDesk(session, st.sessions, st.tasks) !== null);
  const parentId = startedBySession(session);
  const parentTitle = useSyncStore((st) =>
    parentId ? (st.sessions[parentId]?.title ?? "another session") : null,
  );
  const title = session.title.trim() || "Untitled session";
  const share = async () => {
    const out = await shareLink({
      title,
      url: `${window.location.origin}/code/${encodeURIComponent(session.id)}`,
    });
    if (out === "copied") toast.success("Link copied");
  };
  const own = sessionMenuItems(ctx, actions, Object.values(scopes));
  const menu: MenuItem[] = [
    switchSessionItem(),
    ...historyItems(steps),
    ...(parentId
      ? [
          {
            id: "starter",
            label: `Started by ${parentTitle}`,
            icon: <CornerLeftUp className="size-4" />,
            onSelect: () => navigate(`/code/${encodeURIComponent(parentId)}`),
          },
        ]
      : []),
    ...(byDesk
      ? [
          {
            id: "started-by-desk",
            label: `Started from ${ASK_LABEL}`,
            icon: <CornerLeftUp className="size-4" />,
            onSelect: () => navigate("/ask"),
          },
        ]
      : []),
    ...(task
      ? [
          {
            id: "task",
            label: "Open linked task",
            icon: <SquareKanban className="size-4" />,
            onSelect: () => navigate(`/tasks/${encodeURIComponent(task.id)}`),
          },
        ]
      : []),
    ...(issue
      ? [
          {
            id: "issue",
            label: `Open issue #${issue.number}`,
            icon: <CircleDot className="size-4" />,
            onSelect: () => window.open(issue.url, "_blank", "noreferrer"),
          },
        ]
      : []),
    {
      id: "share",
      label: "Share link",
      icon: <Share2 className="size-4" />,
      onSelect: () => void share(),
    },
    ...(outputItem ? [outputItem] : []),
    // The message box has Stop too; this one also works over the terminal.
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
    ...own,
  ];
  return {
    title,
    status: sessionRuntimeStatus(session),
    place: placeLine(ctx),
    changed: ctx.workspace?.git.changedFiles ?? 0,
    onChanges: ctx.workspace ? () => openTab("changes") : null,
    onTools: () => openTab("tools"),
    menu,
    options: own.filter((i) => i.kind === "checkbox"),
  };
}

export const changesLabel = (changed: number) =>
  changed > 0 ? `Changes, ${changed} ${changed === 1 ? "file" : "files"}` : "Changes";

/** Whom this session waits on, and which session it started needs you: only while it is so. */
function FamilyPills({ session }: { session: SessionContext["session"] }) {
  const sessions = useSyncStore((st) => st.sessions);
  const attention = useSyncStore((st) => st.attention);
  const families = useFamilies(session.lastActivityAt);
  const { waitingOn, childNeedsInput } = useMemo(
    () => familyPills(session, sessions, families, attention),
    [session, sessions, families, attention],
  );
  return (
    <>
      {waitingOn &&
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
    </>
  );
}

/**
 * The bar over a conversation on wide layouts: its title, then its state and where it runs, and
 * three actions. A phone declares the same model to its `Screen`.
 */
export function ConversationHeader({
  ctx,
  header,
  onChat,
}: {
  ctx: SessionContext;
  header: SessionHeaderModel;
  /** The terminal shows: back to the conversation. */
  onChat?: (() => void) | null;
}) {
  const { session } = ctx;
  const { title, status, place, changed, onChanges, onTools, menu } = header;
  return (
    <header className="flex min-w-0 shrink-0 items-center gap-3 border-b border-border bg-bg px-4 py-2 short:py-1">
      <div className="min-w-0 flex-1 short:flex short:items-center short:gap-3">
        <div className="flex min-w-0 items-center gap-2">
          {/* A shrink factor below 1 leaves overflow when the title is the only shrinking item. */}
          <h1 className="min-w-0 truncate text-base font-semibold" title={title}>
            {title}
          </h1>
          <FamilyPills session={session} />
        </div>
        <p
          data-testid="session-meta"
          title={place}
          className="flex min-w-0 items-center gap-1.5 text-xs text-muted"
        >
          <span aria-hidden className="contents">
            <StatusDot status={status} />
          </span>
          <span className="shrink-0">{status.label}</span>
          <span className="min-w-0 truncate">· {place}</span>
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onChat && (
          <Button size="sm" icon={<MessageSquare className="size-4" />} onClick={onChat}>
            Back to chat
          </Button>
        )}
        {onChanges && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={changesLabel(changed)}
            icon={<FileDiff className="size-4" />}
            onClick={onChanges}
          >
            <span className="short:sr-only">Changes</span>
            {changed > 0 && <span className="text-muted tabular-nums short:hidden">{changed}</span>}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          icon={<LayoutGrid className="size-4" />}
          onClick={onTools}
        >
          <span className="short:sr-only">Tools</span>
        </Button>
        <Menu
          label="Session menu"
          items={menu}
          trigger={(p) => (
            <IconButton
              {...p}
              label="Session menu"
              icon={<EllipsisVertical className="size-4" />}
            />
          )}
        />
      </div>
    </header>
  );
}
