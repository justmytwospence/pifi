import type { Session } from "@pifi/protocol";
import { Ellipsis, ListTree, Share2, Square, SquareKanban, SquareTerminal } from "lucide-react";
import { type ReactNode, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useSwipeBack } from "../../app/chrome";
import { useBackTo } from "../../app/useBackTo";
import { useShortViewport } from "../../app/useBreakpoint";
import { useTypingInComposer } from "../../app/useComposing";
import type { MenuItem } from "../../components/ui/Menu";
import { Screen } from "../../components/ui/Screen";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { sessionRuntimeStatus } from "../../components/ui/StatusChip";
import { StatusDot } from "../../components/ui/StatusGlyph";
import { toast } from "../../components/ui/Toast";
import { appendQuote, useDraft, useReplyNotes } from "../../drafts";
import { cn } from "../../lib/cn";
import { shareLink } from "../../lib/share";
import { useSwipeTabs } from "../../lib/useSwipeTabs";
import { shell } from "../../native/native";
import { errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { FamilyPanel } from "../families/FamilyPanel";
import { hasFamily } from "../families/panelModel";
import { useProvideCommands } from "../keymap/commands";
import { CLOSE_DOCUMENT_EVENT, TOGGLE_TERMINAL_EVENT } from "../keymap/events";
import { useContributePalette } from "../palette/registry";
import { codeApi } from "./api";
import { applyPrefill, canNavigate, useOpenBranch } from "./branching";
import { MobileChanges, type WorkspaceDiff } from "./Changes";
import { Composer } from "./Composer";
import {
  ConversationHeader,
  historyItems,
  quickActionsItem,
  sessionMenuItems,
  switchSessionItem,
  useSessionHistory,
} from "./ConversationHeader";
import { CodeContext, type CodeViewContext, type InspectorTab } from "./context";
import { MobileDetails } from "./Details";
import { DocumentTabs, DocumentView } from "./DocumentView";
import { useRequestDock } from "./dockState";
import { useDocuments, useMaximized, useSessionDocuments } from "./documents";
import { type SessionContext, useElementHeight } from "./hooks";
import { useImageRoute } from "./imageRoute";
import { MobileFamilyPills } from "./MobileFamilyPills";
import { MobileFiles } from "./MobileFiles";
import { currentSuggestion, isSubagentView, SUBAGENT_READ_ONLY } from "./model";
import { PullRequest } from "./PullRequest";
import { useSessionName } from "./place";
import { RequestDock } from "./RequestDock";
import type { SessionActions } from "./SessionActions";
import { TreeDialog } from "./SessionCommandDialogs";
import { SessionStatusBar } from "./SessionStatusBar";
import { canUseTerminal, useSessionSurface } from "./surface";
import { TerminalView } from "./TerminalView";
import { Transcript } from "./Transcript";
import { usePullRequest } from "./usePullRequest";

function interactionReadOnly(ctx: SessionContext): string | null {
  if (ctx.session.readOnly) return `${SUBAGENT_READ_ONLY} Answer in the parent session.`;
  if (ctx.link !== "connected") {
    return `Host ${ctx.hostName} is offline; answers can be sent when it reconnects.`;
  }
  return null;
}

/** A subagent's transcript is re-read from its native file on every open to show progress. */
function useSubagentRefresh(session: Session) {
  const loadTranscript = useSyncStore((s) => s.loadTranscript);
  const subagent = isSubagentView(session);
  useEffect(() => {
    if (subagent) void loadTranscript(session.id, { force: true });
  }, [subagent, session.id, loadTranscript]);
}

function useComposerDraft(sessionId: string) {
  const [draft, setDraft, clearDraft] = useDraft(sessionId);
  const replyNotes = useReplyNotes(sessionId);
  // Read from the store without loading: the transcript component loads it.
  const items = useSyncStore((s) => s.transcripts[sessionId]?.items);
  const suggestion = useMemo(() => currentSuggestion(items ?? []), [items]);
  const onQuote = (q: string) => setDraft(appendQuote(draft, q));
  const onComment = (quote: string, comment: string) => replyNotes.add({ quote, comment });
  return { draft, setDraft, clearDraft, suggestion, replyNotes, onQuote, onComment };
}

function useTreeControls(ctx: SessionContext) {
  const [treeOpen, setTreeOpen] = useState(false);
  const [jumpToEntry, setJumpToEntry] = useState<{ entryId: string; key: number } | null>(null);
  const afterBranch = useOpenBranch(ctx.session);
  const canRewind = canNavigate(ctx.session, ctx.host);
  const onPick = async (entryId: string) => {
    setTreeOpen(false);
    try {
      if (canRewind) {
        if (ctx.session.runtime !== "idle" || ctx.session.compacting) {
          throw new Error("Wait for the reply to finish before rewinding");
        }
        const r = await codeApi.navigate(ctx.session.id, {
          entryId,
          summarize: false,
          instructions: null,
        });
        if (applyPrefill(ctx.session.id, r.prefill) === "kept")
          toast.success("Rewound. Your draft was kept.");
        else toast.success("Rewound.");
        return;
      }
      await afterBranch(await codeApi.branch(ctx.session.id, entryId, false));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const onJump = (entryId: string) => setJumpToEntry({ entryId, key: Date.now() });
  return { treeOpen, setTreeOpen, jumpToEntry, canRewind, onPick, onJump };
}

function useOutputMenu() {
  const [expanded, setExpanded] = useState(false);
  const beforeToggle = useRef<(() => void) | null>(null);
  const item: MenuItem = {
    id: "toggle-output",
    label: expanded ? "Collapse output" : "Expand output",
    onSelect: () => {
      beforeToggle.current?.();
      setExpanded((v) => !v);
    },
  };
  return [expanded, item, beforeToggle] as const;
}

/** Desktop/compact conversation pane: header, banners, transcript and composer. */
export function Conversation({
  ctx,
  actions,
  focusInteractionId,
  diff,
  header,
  placement = "embedded",
  documentSlot,
}: {
  ctx: SessionContext;
  actions: SessionActions;
  focusInteractionId: string | null;
  /** The workspace's changes, shared with the inspector. */
  diff: WorkspaceDiff;
  /** Replaces the session header (the Ask PiFi page has its own). */
  header?: ReactNode;
  /**
   * Where open documents show. `embedded` (Ask, compact, too narrow): in the conversation's
   * place, behind a Chat tab. `beside`: in the workspace's region next to it, so the chat stays.
   */
  placement?: "embedded" | "beside";
  /** The session's one viewer, owned by the workspace; without it the conversation draws its own. */
  documentSlot?: ReactNode;
}) {
  const d = useComposerDraft(ctx.session.id);
  const [expandedOutput, outputItem, beforeOutputToggle] = useOutputMenu();
  const docs = useSessionDocuments(ctx.session.id);
  const beside = placement === "beside";
  // A document beside the chat leaves it in view; in its place, the chat waits behind a tab.
  const viewing = docs.active !== null && !beside;
  const closeDoc = useDocuments((s) => s.close);
  const closeAllDocs = useDocuments((s) => s.closeAll);
  const activateDoc = useDocuments((s) => s.activate);
  const maximized = useMaximized(ctx.session.id);
  const setMaximized = useDocuments((s) => s.setMaximized);
  const dock = useRequestDock(ctx.session.id, focusInteractionId);
  const full = dock.size === "full";
  const [composerRef, composerHeight] = useElementHeight<HTMLDivElement>();
  const answering =
    interactionReadOnly(ctx) === null && dock.pending.length > 0
      ? dock.pending.map((i) => i.id).join(",")
      : null;
  const openComposer = () => {
    if (dock.size === "full") dock.setSize("half");
  };
  const tree = useTreeControls(ctx);
  // A phone on its side with the keyboard up has room for a few lines: the header steps aside
  // (it stays mounted, so its menus and dialogs keep their state).
  const keyboard = useTypingInComposer();
  const short = useShortViewport();
  useProvideCommands("conversation", {
    "session.rename": () => actions.openRename(),
    "session.stop": () => {
      if (actions.canStop) actions.requestStop();
      else toast.info("Pi is not working");
    },
  });
  useSubagentRefresh(ctx.session);
  const [stored, setSurface] = useSessionSurface(ctx.session.id);
  const terminalOk = canUseTerminal(ctx.session, ctx.host);
  const surface = terminalOk ? stored : "chat";
  useEffect(() => {
    if (!terminalOk) return;
    const toggle = () => setSurface(surface === "terminal" ? "chat" : "terminal");
    window.addEventListener(TOGGLE_TERMINAL_EVENT, toggle);
    return () => window.removeEventListener(TOGGLE_TERMINAL_EVENT, toggle);
  }, [terminalOk, surface, setSurface]);
  // Alt+W closes the file or diff shown.
  const activeDoc = docs.active;
  const sessionId = ctx.session.id;
  useEffect(() => {
    if (activeDoc === null) return;
    const onClose = () => closeDoc(sessionId, activeDoc);
    window.addEventListener(CLOSE_DOCUMENT_EVENT, onClose);
    return () => window.removeEventListener(CLOSE_DOCUMENT_EVENT, onClose);
  }, [activeDoc, sessionId, closeDoc]);
  useContributePalette("session", [
    ...(docs.active !== null
      ? [
          {
            id: "session:back-to-chat",
            title: "Back to chat",
            group: "Actions" as const,
            run: () => activateDoc(sessionId, null),
          },
          {
            id: "session:close-document",
            title: "Close file tab",
            group: "Actions" as const,
            shortcut: "viewer.closeTab" as const,
            run: () => closeDoc(sessionId, docs.active!),
          },
          {
            id: "session:maximize-viewer",
            title: maximized ? "Restore panes" : "Maximize viewer",
            group: "Actions" as const,
            run: () => setMaximized(sessionId, !maximized),
          },
        ]
      : []),
    ...(docs.docs.length > 0
      ? [
          {
            id: "session:close-all-documents",
            title: "Close all file tabs",
            group: "Actions" as const,
            run: () => closeAllDocs(sessionId),
          },
        ]
      : []),
    ...(actions.canStop
      ? [
          {
            id: "session:stop",
            title: "Stop session",
            group: "Actions" as const,
            run: actions.requestStop,
          },
        ]
      : []),
    ...(terminalOk
      ? [
          {
            id: "session:surface",
            title: surface === "terminal" ? "Switch to chat" : "Switch to terminal",
            group: "Actions" as const,
            shortcut: "view.toggleTerminal" as const,
            run: () => setSurface(surface === "terminal" ? "chat" : "terminal"),
          },
        ]
      : []),
    {
      id: "session:rename",
      title: "Rename session",
      group: "Actions" as const,
      run: actions.openRename,
    },
  ]);
  return (
    <section
      data-testid="conversation"
      aria-label="Conversation"
      className="pifi-conversation flex h-full min-h-0 min-w-0 flex-col bg-bg"
    >
      <div className={short && keyboard ? "hidden" : "contents"}>
        {header ?? (
          <ConversationHeader
            ctx={ctx}
            actions={actions}
            surface={terminalOk ? { value: surface, onChange: setSurface } : null}
            outputItem={outputItem}
            onOpenTree={ctx.session.nativeHandle ? () => tree.setTreeOpen(true) : undefined}
          />
        )}
      </div>
      {docs.docs.length > 0 && !beside && <DocumentTabs ctx={ctx} chat={surface} />}
      {surface === "terminal" ? (
        !viewing && <TerminalView session={ctx.session} />
      ) : (
        // The composer lies over the end of the transcript, so the conversation scrolls under it.
        <div
          className="relative min-h-0 min-w-0 flex-1 flex-col"
          style={{ display: viewing ? "none" : "flex" }}
        >
          <Transcript
            sessionId={ctx.session.id}
            expandedOutput={expandedOutput}
            beforeOutputToggle={beforeOutputToggle}
            onQuote={d.onQuote}
            onComment={d.onComment}
            interactionReadOnly={interactionReadOnly(ctx)}
            focusInteractionId={focusInteractionId}
            jumpToEntry={tree.jumpToEntry}
            hidden={full}
            active={!full && !viewing}
            bottomInset={composerHeight}
            footer={<SessionStatusBar ctx={ctx} actions={actions} />}
          />
          <div
            ref={composerRef}
            className={cn("absolute inset-x-0 bottom-0 z-10 flex flex-col", full && "top-0")}
          >
            <Composer
              ctx={ctx}
              draft={d.draft}
              setDraft={d.setDraft}
              clearDraft={d.clearDraft}
              replyNotes={d.replyNotes}
              mobile={false}
              suggestion={d.suggestion}
              stop={{ can: actions.canStop, busy: actions.busy.stop, request: actions.requestStop }}
              dockSize={dock.size}
              answering={answering}
              onOpenComposer={openComposer}
              dock={({ collapsed }) => (
                <RequestDock
                  dock={dock}
                  readOnlyReason={interactionReadOnly(ctx)}
                  collapsed={collapsed}
                  mobile={false}
                />
              )}
            />
          </div>
        </div>
      )}
      {beside
        ? null
        : (documentSlot ??
          (docs.docs.length > 0 && <DocumentView ctx={ctx} diff={diff} hidden={!viewing} />))}
      {actions.dialogs}
      <TreeDialog
        session={ctx.session}
        mode="tree"
        open={tree.treeOpen}
        mobile={false}
        canRewind={tree.canRewind}
        onClose={() => tree.setTreeOpen(false)}
        onJump={tree.onJump}
        onPick={(id) => void tree.onPick(id)}
      />
    </section>
  );
}

type MobileTab = "chat" | "changes" | "files" | "details" | "terminal" | "pr" | "sessions";

/** Mobile surface for a requested inspector tab (`?tab=`): PR, Changes, Files, Sessions, else Details. */
function mobileTabFor(tab: InspectorTab | null | undefined): MobileTab {
  if (!tab) return "chat";
  return tab === "pr" || tab === "changes" || tab === "files" || tab === "sessions"
    ? tab
    : "details";
}

const MOBILE_TABS: readonly string[] = [
  "changes",
  "files",
  "details",
  "terminal",
  "pr",
  "sessions",
];

/** The surface a history entry opened over the chat (`location.state.syPanel`), if any. */
function panelOf(state: unknown): MobileTab | null {
  const p = (state as { syPanel?: unknown } | null)?.syPanel;
  return typeof p === "string" && MOBILE_TABS.includes(p) ? (p as MobileTab) : null;
}

/**
 * Mobile session screen: the chat fills it. Changes, PR and Details open over it as one panel
 * with a switcher, and Terminal from the menu; each is a history entry, so Back returns to the chat.
 */
export function MobileSession({
  ctx,
  actions,
  focusInteractionId,
  tabRequest,
}: {
  ctx: SessionContext;
  actions: SessionActions;
  focusInteractionId: string | null;
  /** `?tab=` from the URL (e.g. Board "Review changes" opens Changes). */
  tabRequest?: { tab: InspectorTab; key: string } | null;
}) {
  const back = useBackTo("/code");
  const { session, task } = ctx;
  const name = useSessionName(session);
  const navigate = useNavigate();
  const location = useLocation();
  const pushed = panelOf(location.state);
  // The chat, unless this entry opened a panel or the link asks for a tab (`?tab=changes`).
  const tab: MobileTab = pushed ?? mobileTabFor(tabRequest?.tab);
  const setTab = (next: MobileTab) => {
    if (next === tab) return;
    const {
      syPanel: _panel,
      syPanelPushed,
      syImage: _image,
      syImagePushed: _imagePushed,
      ...rest
    } = (location.state ?? {}) as Record<string, unknown>;
    if (next === "chat") {
      // Opened from the chat: go back to it. Opened by a link: drop the tab from the URL.
      if (syPanelPushed) navigate(-1);
      else navigate(location.pathname, { replace: true, state: rest });
      return;
    }
    // In the app the panes are one screen: its back leaves the session, not a pane.
    const native = shell() === "native";
    navigate(location.pathname, {
      replace: native || tab !== "chat",
      state: {
        ...rest,
        syPanel: next,
        syPanelPushed: !native && (tab === "chat" || syPanelPushed === true),
      },
    });
  };
  const github = usePullRequest(ctx, tab === "pr");
  const [visited, setVisited] = useState<Set<MobileTab>>(() => new Set([tab]));
  const dock = useRequestDock(session.id, focusInteractionId);
  const pending = dock.pending;
  const full = dock.size === "full";
  const [composerRef, composerHeight] = useElementHeight<HTMLDivElement>();
  const answering =
    interactionReadOnly(ctx) === null && dock.pending.length > 0
      ? dock.pending.map((i) => i.id).join(",")
      : null;
  const openComposer = () => {
    if (dock.size === "full") dock.setSize("half");
  };
  const d = useComposerDraft(session.id);
  const [expandedOutput, outputItem, beforeOutputToggle] = useOutputMenu();
  const tree = useTreeControls(ctx);
  useSubagentRefresh(session);
  const { image, openImage, closeImage } = useImageRoute();
  const latestImage = useRef(openImage);
  latestImage.current = openImage;
  // Back from the chat is the stack's; from a pane, the Screen's own back.
  useSwipeBack(image ? closeImage : null);

  // Changes and Details mount on first visit, then stay mounted.
  useEffect(() => setVisited((v) => (v.has(tab) ? v : new Set(v).add(tab))), [tab]);

  const latest = useRef(setTab);
  latest.current = setTab;
  const codeCtx = useMemo<CodeViewContext>(
    () => ({
      mobile: true,
      openInspector: (t) => latest.current(mobileTabFor(t)),
      openImage: (m) => latestImage.current(m),
    }),
    [],
  );

  const changed = ctx.workspace?.git.changedFiles ?? 0;
  // The Sessions tab (who started this session and what it started) shows for a family only.
  const family = useSyncStore((st) => hasFamily(st.sessions, session.id));
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the family and the tab matter
  useEffect(() => {
    if (tab === "sessions" && !family) latest.current("changes");
  }, [tab, family]);
  // Swipe between the chat and the panel's tabs, in the order of the switcher.
  const swipeIds: MobileTab[] = [
    "chat",
    "changes",
    "files",
    ...(github.snapshot?.pullRequest || tab === "pr" ? (["pr"] as const) : []),
    "details",
    ...(family ? (["sessions"] as const) : []),
  ];
  const swipe = useSwipeTabs(
    swipeIds,
    tab,
    (t) => setTab(t as MobileTab),
    tab !== "terminal",
    back,
    true,
  );
  // A pane shows once visited and stays mounted; its neighbours mount too, so a swipe reveals
  // them as the finger moves.
  // Neighbours of a deferred tab: mounting one waits for an idle moment, not the swipe's frame.
  const settledTab = useDeferredValue(tab);
  const at = swipeIds.indexOf(settledTab);
  const mounted = (t: MobileTab) =>
    tab === t || visited.has(t) || Math.abs(swipeIds.indexOf(t) - at) === 1;
  const scopes = useSyncStore((st) => st.scopes);
  const allItems = sessionMenuItems(ctx, actions, Object.values(scopes));
  const shareSession = async () => {
    const out = await shareLink({
      title: name.header,
      url: `${window.location.origin}/code/${encodeURIComponent(session.id)}`,
    });
    if (out === "copied") toast.success("Link copied");
  };
  const steps = useSessionHistory();
  const menuItems: MenuItem[] = [
    switchSessionItem(),
    ...historyItems(steps),
    ...quickActionsItem(ctx, codeCtx.openInspector),
    ...(session.nativeHandle
      ? [
          {
            id: "tree",
            label: "Conversation tree",
            icon: <ListTree className="size-4" />,
            onSelect: () => tree.setTreeOpen(true),
          },
        ]
      : []),
    ...(canUseTerminal(session, ctx.host)
      ? [
          {
            id: "terminal",
            label: "Terminal",
            icon: <SquareTerminal className="size-4" />,
            onSelect: () => setTab("terminal"),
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
    {
      id: "share",
      label: "Share link",
      icon: <Share2 className="size-4" />,
      onSelect: () => void shareSession(),
    },
    outputItem,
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
    ...allItems.filter((i) => !i.kind && i.id !== "info"),
  ];
  const options = allItems.filter((i) => i.kind === "checkbox");
  const status = sessionRuntimeStatus(session);
  const typing = useTypingInComposer();
  const panelOptions = [
    { value: "chat" as const, label: "Chat" },
    {
      value: "changes" as const,
      label: "Changes",
      badge:
        changed > 0 ? (
          <span className="shrink-0 text-subtle tabular-nums">
            {changed}
            <span className="sr-only"> changed files</span>
          </span>
        ) : undefined,
    },
    { value: "files" as const, label: "Files" },
    ...(github.snapshot?.pullRequest || tab === "pr"
      ? [{ value: "pr" as const, label: "PR" }]
      : []),
    { value: "details" as const, label: "Details" },
    ...(family ? [{ value: "sessions" as const, label: "Sessions" }] : []),
  ];

  return (
    <CodeContext.Provider value={codeCtx}>
      <Screen
        scroll="content"
        tabBar="hidden"
        className="overflow-x-clip"
        title={
          tab === "terminal" ? (
            "Terminal"
          ) : (
            <button
              type="button"
              data-testid="session-title-button"
              onClick={() => setTab("details")}
              className="block w-full truncate"
            >
              {name.header}
            </button>
          )
        }
        titleText={tab === "terminal" ? "Terminal" : name.header}
        subtitle={
          tab === "terminal" ? undefined : (
            <>
              <StatusDot status={status} />
              <span className="truncate">
                {status.label}
                {ctx.project ? ` · ${ctx.project.name}` : ""}
              </span>
            </>
          )
        }
        subtitleText={`${status.label}${ctx.project ? ` · ${ctx.project.name}` : ""}`}
        back={
          tab === "chat"
            ? { label: "Back to sessions", to: "/code" }
            : {
                label:
                  pending.length > 0
                    ? `Back to chat, ${pending.length} pending ${pending.length === 1 ? "question" : "questions"}`
                    : "Back to chat",
                onBack: () => setTab("chat"),
              }
        }
        actions={[
          {
            id: "more",
            label: "More actions",
            icon: <Ellipsis className="size-5" />,
            symbol: "ellipsis",
            menu: menuItems,
          },
        ]}
        subheader={
          tab === "terminal" || typing ? undefined : (
            <>
              <MobileFamilyPills session={session} />
              <div data-testid="session-panel-tabs" className="px-screen pb-2">
                <SegmentedControl<MobileTab>
                  variant="tabs"
                  label="Session panel"
                  progress={swipe.progress}
                  block
                  value={tab}
                  onChange={setTab}
                  options={panelOptions}
                />
              </div>
            </>
          )
        }
      >
        <div className="absolute inset-0 flex min-w-0 flex-col">
          {/* Chat and the panel's tabs sit side by side, in swipe order; the track slides. */}
          <div
            {...swipe.bind}
            hidden={tab === "terminal"}
            className="relative flex min-h-0 min-w-0 flex-1 touch-pan-y overflow-clip"
          >
            <div ref={swipe.innerRef} className="pifi-pager min-h-0">
              <section
                data-testid="conversation"
                aria-label="Chat"
                {...swipe.pane("chat")}
                className="relative flex min-h-0 flex-col"
              >
                <Transcript
                  sessionId={session.id}
                  expandedOutput={expandedOutput}
                  beforeOutputToggle={beforeOutputToggle}
                  onQuote={d.onQuote}
                  onComment={d.onComment}
                  interactionReadOnly={interactionReadOnly(ctx)}
                  focusInteractionId={focusInteractionId}
                  active={tab === "chat" && !full}
                  hidden={full}
                  jumpToEntry={tree.jumpToEntry}
                  bottomInset={composerHeight}
                  footer={<SessionStatusBar ctx={ctx} actions={actions} />}
                />
                <div
                  data-no-swipe
                  ref={composerRef}
                  className={cn("absolute inset-x-0 bottom-0 z-10 flex flex-col", full && "top-0")}
                >
                  <Composer
                    ctx={ctx}
                    draft={d.draft}
                    setDraft={d.setDraft}
                    clearDraft={d.clearDraft}
                    replyNotes={d.replyNotes}
                    mobile
                    suggestion={d.suggestion}
                    stop={{
                      can: actions.canStop,
                      busy: actions.busy.stop,
                      request: actions.requestStop,
                    }}
                    dockSize={dock.size}
                    answering={answering}
                    onOpenComposer={openComposer}
                    dock={({ collapsed }) => (
                      <RequestDock
                        dock={dock}
                        readOnlyReason={interactionReadOnly(ctx)}
                        collapsed={collapsed}
                        mobile
                      />
                    )}
                  />
                </div>
              </section>
              <section
                aria-label="Changes"
                {...swipe.pane("changes")}
                className="relative min-h-0 touch-pan-y overflow-y-auto overscroll-contain"
              >
                {mounted("changes") && <MobileChanges ctx={ctx} />}
              </section>
              <section
                aria-label="Files"
                {...swipe.pane("files")}
                className="relative min-h-0 touch-pan-y overflow-hidden"
              >
                {mounted("files") && <MobileFiles ctx={ctx} active={tab === "files"} />}
              </section>
              {swipeIds.includes("pr") && (
                <section
                  aria-label="PR"
                  {...swipe.pane("pr")}
                  className="relative min-h-0 touch-pan-y overflow-y-auto overscroll-contain p-3"
                >
                  {mounted("pr") && <PullRequest ctx={ctx} state={github} active={tab === "pr"} />}
                </section>
              )}
              <section
                aria-label="Details"
                {...swipe.pane("details")}
                className="relative min-h-0 touch-pan-y overflow-y-auto overscroll-contain"
              >
                {mounted("details") && (
                  <MobileDetails
                    ctx={ctx}
                    actions={actions}
                    github={github}
                    options={options}
                    onInfo={actions.openInfo}
                  />
                )}
              </section>
              {family && (
                <section
                  aria-label="Sessions"
                  {...swipe.pane("sessions")}
                  className="relative min-h-0 touch-pan-y overflow-y-auto overscroll-contain p-3"
                >
                  {mounted("sessions") && <FamilyPanel session={session} />}
                </section>
              )}
            </div>
          </div>
          {tab === "terminal" && (
            <section aria-label="Terminal" className="relative min-h-0 min-w-0 flex-1">
              <TerminalView session={session} />
            </section>
          )}
          <TreeDialog
            session={session}
            mode="tree"
            open={tree.treeOpen}
            mobile
            canRewind={tree.canRewind}
            onClose={() => tree.setTreeOpen(false)}
            onJump={tree.onJump}
            onPick={(id) => void tree.onPick(id)}
          />
          {actions.dialogs}
        </div>
      </Screen>
    </CodeContext.Provider>
  );
}
