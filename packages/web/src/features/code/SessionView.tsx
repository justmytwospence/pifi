import type { Session } from "@pifi/protocol";
import {
  ArrowLeft,
  EllipsisVertical,
  FileDiff,
  ListTree,
  Square,
  SquareKanban,
  SquareTerminal,
} from "lucide-react";
import { type ReactNode, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useHideBottomNav, useSwipeBack } from "../../app/chrome";
import { backLinkClick, useBackTo } from "../../app/useBackTo";
import { useShortViewport } from "../../app/useBreakpoint";
import { useTypingInComposer } from "../../app/useComposing";
import { CountBadge } from "../../components/ui/Badge";
import { buttonClasses } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { Menu, type MenuItem } from "../../components/ui/Menu";
import { Sheet } from "../../components/ui/Overlay";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { sessionRuntimeStatus } from "../../components/ui/StatusChip";
import { StatusDot } from "../../components/ui/StatusGlyph";
import { toast } from "../../components/ui/Toast";
import { appendQuote, useDraft, useReplyNotes } from "../../drafts";
import { cn } from "../../lib/cn";
import { useSwipeTabs } from "../../lib/useSwipeTabs";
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
import { ConversationHeader, sessionMenuItems } from "./ConversationHeader";
import { CodeContext, type CodeViewContext, type InspectorTab } from "./context";
import { MobileDetails, SessionFacts } from "./Details";
import { DocumentTabs, DocumentView } from "./DocumentView";
import { useRequestDock } from "./dockState";
import { useDocuments, useSessionDocuments } from "./documents";
import { type SessionContext, useElementHeight } from "./hooks";
import { useImageRoute } from "./imageRoute";
import { MobileFamilyPills } from "./MobileFamilyPills";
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
}: {
  ctx: SessionContext;
  actions: SessionActions;
  focusInteractionId: string | null;
  /** The workspace's changes, shared with the inspector. */
  diff: WorkspaceDiff;
  /** Replaces the session header (the Ask PiFi page has its own). */
  header?: ReactNode;
}) {
  const d = useComposerDraft(ctx.session.id);
  const [expandedOutput, outputItem, beforeOutputToggle] = useOutputMenu();
  const docs = useSessionDocuments(ctx.session.id);
  const viewing = docs.active !== null;
  const closeDoc = useDocuments((s) => s.close);
  const closeAllDocs = useDocuments((s) => s.closeAll);
  const activateDoc = useDocuments((s) => s.activate);
  const maximized = useDocuments((s) => s.maximized);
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
    ...(viewing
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
            run: () => setMaximized(!maximized),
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
      className="flex h-full min-h-0 min-w-0 flex-col bg-bg"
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
      {docs.docs.length > 0 && <DocumentTabs ctx={ctx} chat={surface} />}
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
      {docs.docs.length > 0 && <DocumentView ctx={ctx} diff={diff} hidden={!viewing} />}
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

type MobileTab = "chat" | "changes" | "details" | "terminal" | "pr" | "sessions";

/** Mobile surface for a requested inspector tab (`?tab=`): PR, Changes, Sessions, else Details. */
function mobileTabFor(tab: InspectorTab | null | undefined): MobileTab {
  if (!tab) return "chat";
  return tab === "pr" || tab === "changes" || tab === "sessions" ? tab : "details";
}

const MOBILE_TABS: readonly string[] = ["changes", "details", "terminal", "pr", "sessions"];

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
    navigate(location.pathname, {
      replace: tab !== "chat",
      state: { ...rest, syPanel: next, syPanelPushed: tab === "chat" || syPanelPushed === true },
    });
  };
  const github = usePullRequest(ctx, tab === "pr");
  const [visited, setVisited] = useState<Set<MobileTab>>(() => new Set([tab]));
  const [infoOpen, setInfoOpen] = useState(false);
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
  const [headerRef, headerHeight] = useElementHeight<HTMLDivElement>();
  const d = useComposerDraft(session.id);
  const [expandedOutput, outputItem, beforeOutputToggle] = useOutputMenu();
  const tree = useTreeControls(ctx);
  useSubagentRefresh(session);
  useHideBottomNav(true); // Back replaces the bottom navigation here.
  const { image, openImage, closeImage } = useImageRoute();
  const latestImage = useRef(openImage);
  latestImage.current = openImage;
  useSwipeBack(image ? closeImage : tab === "chat" ? back : () => setTab("chat"));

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
  const menuItems: MenuItem[] = [
    {
      id: "changes",
      label: `Changes and details${changed > 0 ? ` (${changed})` : ""}`,
      icon: <FileDiff className="size-4" />,
      onSelect: () => setTab("changes"),
    },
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
    ...(github.snapshot?.pullRequest
      ? [{ id: "pr", label: "Pull request", onSelect: () => setTab("pr") }]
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
    ...sessionMenuItems(ctx, actions, Object.values(scopes)),
  ];

  return (
    <CodeContext.Provider value={codeCtx}>
      <div className="absolute inset-0 flex min-w-0 flex-col overflow-x-clip bg-bg">
        <div
          ref={headerRef}
          data-testid="mobile-header-shell"
          className="pifi-session-header sticky top-0 z-20 shrink-0 border-b border-border bg-bg safe-pt"
        >
          {tab === "chat" ? (
            <>
              <header className="flex min-h-11 min-w-0 items-center gap-0.5 px-1.5">
                <Link
                  to="/code"
                  onClick={backLinkClick(back)}
                  aria-label="Back to sessions"
                  title="Back to sessions"
                  className={buttonClasses("ghost", "md", "size-10 shrink-0 px-0")}
                >
                  <ArrowLeft aria-hidden className="size-5" />
                </Link>
                <StatusDot status={sessionRuntimeStatus(session)} className="mx-1" />
                <h1 className="min-w-0 flex-1 text-base leading-6 font-semibold">
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => setInfoOpen(true)}
                    className="tap block w-full truncate text-left leading-5"
                  >
                    {name.header}
                  </button>
                </h1>
                <Menu
                  label="Session actions"
                  items={menuItems}
                  trigger={(p) => (
                    <IconButton
                      {...p}
                      label="More actions"
                      className="shrink-0"
                      icon={<EllipsisVertical className="size-5" />}
                    />
                  )}
                />
              </header>
              <MobileFamilyPills session={session} />
            </>
          ) : (
            <header className="flex min-w-0 items-center gap-1 px-1.5 py-1">
              <button
                type="button"
                aria-label={
                  pending.length > 0
                    ? `Back to chat, ${pending.length} pending ${pending.length === 1 ? "question" : "questions"}`
                    : "Back to chat"
                }
                title="Back to chat"
                onClick={() => setTab("chat")}
                className={buttonClasses("ghost", "md", "relative size-11 shrink-0 px-0")}
              >
                <ArrowLeft aria-hidden className="size-5" />
                {pending.length > 0 && (
                  <span
                    aria-hidden
                    className="absolute top-2 right-2 size-2 rounded-full bg-warning"
                  />
                )}
              </button>
              {tab === "terminal" ? (
                <h1 className="min-w-0 flex-1 truncate text-base leading-6 font-semibold">
                  Terminal
                </h1>
              ) : (
                <div className="min-w-0 flex-1 pr-1.5" data-testid="session-panel-tabs">
                  <SegmentedControl<MobileTab>
                    label="Session panel"
                    progress={swipe.progress}
                    block
                    value={tab}
                    onChange={setTab}
                    options={[
                      {
                        value: "changes",
                        label: "Changes",
                        badge:
                          changed > 0 ? (
                            <CountBadge count={changed} label="changed files" tone="neutral" />
                          ) : undefined,
                      },
                      ...(github.snapshot?.pullRequest || tab === "pr"
                        ? [{ value: "pr" as const, label: "PR" }]
                        : []),
                      { value: "details", label: "Details" },
                      ...(family ? [{ value: "sessions" as const, label: "Sessions" }] : []),
                    ]}
                  />
                </div>
              )}
            </header>
          )}
        </div>
        <div
          aria-hidden="true"
          className="pifi-session-header-spacer"
          style={{ height: headerHeight }}
        />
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
              {mounted("details") && <MobileDetails ctx={ctx} actions={actions} github={github} />}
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
        <Sheet open={infoOpen} onClose={() => setInfoOpen(false)} title="Session details">
          <p className="mb-3 text-sm font-medium break-words">{session.title}</p>
          <SessionFacts ctx={ctx} />
        </Sheet>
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
    </CodeContext.Provider>
  );
}
