import { Ellipsis, FileDiff, LayoutGrid } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router";
import { useSwipeBack } from "../../app/chrome";
import { useBreakpoint, useCoarsePointer, useShortViewport } from "../../app/useBreakpoint";
import { useTypingInComposer } from "../../app/useComposing";
import { Drawer } from "../../components/ui/Overlay";
import { Screen, type ScreenAction } from "../../components/ui/Screen";
import { Splitter } from "../../components/ui/Splitter";
import { StatusDot } from "../../components/ui/StatusGlyph";
import { cn } from "../../lib/cn";
import { PANE_LIMITS, usePrefs } from "../../prefs";
import { usePendingInteractions } from "../../sync/store";
import { useProvideCommands } from "../keymap/commands";
import { CLOSE_DOCUMENT_EVENT } from "../keymap/events";
import { useContributePalette } from "../palette/registry";
import { useWorkspaceDiff } from "./Changes";
import { ConversationBody, useConversationControls } from "./Conversation";
import { ConversationHeader, changesLabel, useSessionHeader } from "./ConversationHeader";
import { CodeContext, type CodeViewContext, type InspectorTab } from "./context";
import { DocumentTabs } from "./DocumentView";
import {
  type DocRef,
  docId,
  useDocuments,
  useMaximized,
  useSessionDocuments,
  workspaceRelative,
} from "./documents";
import { type SessionContext, useElementWidth } from "./hooks";
import { Inspector } from "./Inspector";
import { useImageRoute } from "./imageRoute";
import { useInspectorTabs } from "./inspectorTabs";
import { MobileFamilyPills } from "./MobileFamilyPills";
import { mediaDocRef } from "./media";
import type { SessionActions } from "./SessionActions";
import { StableSlot, useStableHost } from "./SessionHost";
import { SessionReader } from "./SessionReader";
import {
  arrived,
  arriving,
  focusTitle,
  isOverlayEntry,
  navigationKey,
  readerFrame,
} from "./sessionLayout";
import { usePullRequest } from "./usePullRequest";
import { useReaderEntry } from "./useReaderEntry";
import {
  canStepWithin,
  leaveFocus,
  showConversation,
  useWorkspace,
  useWorkspaceStore,
  type WorkspaceRequest,
} from "./useWorkspace";
import { WorkspaceHistory } from "./WorkspaceHistory";
import { besideWidth, inspectorTabOf, PRIMARY, type WorkspaceFocus } from "./workspace";

export { Conversation } from "./Conversation";

/** `?tab=` in the URL: the view to open, keyed by navigation. */
export type TabRequest = WorkspaceRequest;

const COLUMN = "flex min-h-0 min-w-0 flex-1 flex-col";
/** On a phone the strip over a file leads back to the list, not to the conversation. */
const FILE_LIST: WorkspaceFocus = { kind: "inspector", tab: "files" };
/** Views that are always there to return to, listed in Tools or not. */
const STANDING: readonly InspectorTab[] = ["pr", "extensions", "tools", "model", "jobs"];

/**
 * One session at every width: its bar, its conversation and at most one thing read beside or over
 * it. The conversation and the reader are each mounted once and only change places, so a change
 * of width, a drawer or a page costs neither what was typed nor what was being read.
 */
export function SessionWorkspace({
  ctx,
  actions,
  focusInteractionId,
  tabRequest,
}: {
  ctx: SessionContext;
  actions: SessionActions;
  /** `?interaction=`: the exact request a link is for. */
  focusInteractionId: string | null;
  tabRequest?: TabRequest | null;
}) {
  const sessionId = ctx.session.id;
  const location = useLocation();
  const breakpoint = useBreakpoint();
  const phone = breakpoint === "mobile";
  const short = useShortViewport();
  const coarse = useCoarsePointer();
  const typing = useTypingInComposer();
  const paneSizes = usePrefs((s) => s.paneSizes);
  const setPaneSize = usePrefs((s) => s.setPaneSize);
  const [area, width] = useElementWidth<HTMLDivElement>();
  const controls = useConversationControls(ctx);
  const { surface, setSurface, terminal, output, tree } = controls;
  const body = useStableHost(`${COLUMN} relative`);
  const reader = useStableHost(COLUMN);

  // The pull request is polled only while its view is the one shown.
  const readingPr = useWorkspaceStore((s) => {
    const f = s.sessions[sessionId]?.focus;
    return f?.kind === "inspector" && f.tab === "pr";
  });
  const github = usePullRequest(ctx, readingPr);
  const available = useInspectorTabs(ctx, github);
  const { tabs } = available;
  const listed = useMemo(
    () => [...new Set<InspectorTab>([...tabs.map((t) => t.id), ...STANDING])],
    [tabs],
  );

  // A link is followed once: its request, and on a phone the conversation, come before whatever
  // was being read here. Put away before the paint, and never drawn: nothing remembered shows.
  const navigation = navigationKey(sessionId, location);
  const clearing = arriving(sessionId, navigation) && (phone || focusInteractionId !== null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per navigation
  useLayoutEffect(() => {
    arrived(sessionId, navigation);
    if (!clearing) return;
    if (surface === "terminal") setSurface("chat");
    showConversation(sessionId);
  }, [sessionId, navigation]);
  const workspace = useWorkspace(
    sessionId,
    listed,
    focusInteractionId ? null : (tabRequest ?? null),
    phone ? FILE_LIST : PRIMARY,
  );
  const { focus } = workspace.state;

  const docs = useSessionDocuments(sessionId);
  const maximized = useMaximized(sessionId);
  const inMain = useDocuments((s) => !!s.inMain[sessionId]);
  const setMaximized = useDocuments((s) => s.setMaximized);
  const geometry = { width, breakpoint, maximized, short, inMain };
  const frame = clearing ? "closed" : readerFrame(workspace.state, geometry);
  const open = frame !== "closed";
  const covered = frame === "page" || frame === "place";
  // Where a document would go now: without room beside the chat, its tabs stay over the chat.
  const documentsInPlace =
    !phone &&
    docs.docs.length > 0 &&
    readerFrame(
      { focus: { kind: "document", id: docs.docs[0]!.id }, recent: [], forward: [] },
      geometry,
    ) === "place";

  const tab = inspectorTabOf(workspace.state);
  const title = focusTitle(focus, tabs);
  // Read once for every view and document that shows it, and only while one does.
  const diff = useWorkspaceDiff(
    ctx,
    "all",
    open &&
      (focus.kind === "document" ||
        (focus.kind === "inspector" && (focus.tab === "changes" || focus.tab === "files"))),
  );
  const [reveal, setReveal] = useState<{ dir: string; nonce: number } | null>(null);
  const [stepsTarget, setStepsTarget] = useState<HTMLElement | null>(null);
  const stepsKey = focus.kind === "steps" ? focus.key : null;

  const openTab = useCallback(
    (t: InspectorTab) => workspace.open({ kind: "inspector", tab: t }),
    [workspace.open],
  );
  const close = useCallback(() => showConversation(sessionId), [sessionId]);
  const closeSteps = useCallback(() => {
    const f = useWorkspaceStore.getState().sessions[sessionId]?.focus;
    if (f?.kind === "steps") leaveFocus(sessionId, f);
  }, [sessionId]);
  const history = {
    canBack: workspace.canBack,
    canForward: workspace.canForward,
    onBack: () => void workspace.back(),
    onForward: () => void workspace.forward(),
  };

  /** One step from what is read back to the conversation; true while something still covers it. */
  const stepBack = (): boolean => {
    if (focus.kind !== "primary") {
      if (canStepWithin(sessionId)) {
        workspace.back();
        return true;
      }
      close();
      return surface === "terminal";
    }
    if (surface === "terminal") setSurface("chat");
    return false;
  };
  const onTerminal = surface === "terminal" && !open;
  const goBack = useReaderEntry({
    phone,
    open: open || (surface === "terminal" && !clearing),
    stepBack,
    reopen: () => workspace.canBack && workspace.back().kind !== "primary",
  });

  const imageRoute = useImageRoute();
  // An open image is on top of everything here: Back closes it first.
  useSwipeBack(phone && imageRoute.image ? imageRoute.closeImage : null);
  const openImageRoute = useRef(imageRoute.openImage);
  openImageRoute.current = imageRoute.openImage;
  const wsPath = ctx.workspace?.path ?? null;
  const codeCtx = useMemo<CodeViewContext>(() => {
    const openDocument = (ref: DocRef, opts?: { pin?: boolean }) => {
      useDocuments.getState().open(sessionId, ref, opts?.pin ?? false);
      workspace.open({ kind: "document", id: docId(ref) });
    };
    return {
      mobile: phone,
      openInspector: openTab,
      openDocument,
      openFile: (path) => openDocument({ kind: "file", path: workspaceRelative(path, wsPath) }),
      // Touch screens open images full screen, in the route (it survives a turn to landscape).
      openImage:
        coarse || phone
          ? (m) => openImageRoute.current(m)
          : (m) => openDocument(mediaDocRef(m), { pin: true }),
      revealInFiles: (dir) => {
        setReveal({ dir, nonce: Date.now() });
        openTab("files");
      },
      // A phone reads a run's steps where they are folded.
      ...(phone ? {} : { showSteps: (key: string) => workspace.open({ kind: "steps", key }) }),
      stepsKey,
      stepsTarget: stepsKey ? stepsTarget : null,
      closeSteps,
    };
  }, [
    sessionId,
    wsPath,
    phone,
    coarse,
    workspace.open,
    openTab,
    stepsKey,
    stepsTarget,
    closeSteps,
  ]);

  useProvideCommands("panes", {
    "inspector.toggle": () => {
      if (open && !maximized) close();
      else openTab(tab);
    },
    "inspector.tab": (t) => openTab(t as InspectorTab),
  });
  // Alt+W closes the file or diff shown.
  const shownDoc = docs.active;
  useEffect(() => {
    if (shownDoc === null) return;
    const onClose = () => useDocuments.getState().close(sessionId, shownDoc);
    window.addEventListener(CLOSE_DOCUMENT_EVENT, onClose);
    return () => window.removeEventListener(CLOSE_DOCUMENT_EVENT, onClose);
  }, [shownDoc, sessionId]);
  const palette = (id: string, name: string, run: () => void) => ({
    id: `session:${id}`,
    title: name,
    group: "Actions" as const,
    run,
  });
  useContributePalette("session-reader", [
    palette("tools", "Tools", () => openTab("tools")),
    ...(ctx.workspace ? [palette("changes", "Review changes", () => openTab("changes"))] : []),
    ...(open ? [palette("back-to-chat", "Back to chat", close)] : []),
    ...(shownDoc !== null
      ? [
          {
            ...palette("close-document", "Close file tab", () =>
              useDocuments.getState().close(sessionId, shownDoc),
            ),
            shortcut: "viewer.closeTab" as const,
          },
        ]
      : []),
    ...(shownDoc !== null && !phone
      ? [
          palette("maximize-viewer", maximized ? "Restore panes" : "Maximize viewer", () =>
            setMaximized(sessionId, !maximized),
          ),
        ]
      : []),
    ...(docs.docs.length > 0
      ? [
          palette("close-all-documents", "Close all file tabs", () =>
            useDocuments.getState().closeAll(sessionId),
          ),
        ]
      : []),
    ...(workspace.canBack ? [palette("workspace-back", "Back in workspace", history.onBack)] : []),
    ...(workspace.canForward
      ? [palette("workspace-forward", "Forward in workspace", history.onForward)]
      : []),
  ]);

  const header = useSessionHeader({
    ctx,
    actions,
    outputItem: surface === "chat" && !covered ? output.item : null,
    openTab,
  });
  const pending = usePendingInteractions(sessionId).length;
  const compose = () => {
    close();
    setSurface("chat");
    requestAnimationFrame(() =>
      body?.node.querySelector<HTMLElement>("textarea[data-keyboard-composer]")?.focus(),
    );
  };

  const bodySlot = <StableSlot key="body" host={body} />;
  const readerSlot = <StableSlot key="reader" host={reader} />;

  let layout: React.ReactNode;
  if (phone) {
    const toChat =
      pending > 0
        ? `Back to chat, ${pending} pending ${pending === 1 ? "question" : "questions"}`
        : "Back to chat";
    const tools: ScreenAction = {
      id: "tools",
      label: "Tools",
      icon: <LayoutGrid className="size-5" />,
      symbol: "square.grid.2x2",
      onPress: header.onTools,
    };
    // A view covers the conversation and its bar: the next one stays one press away.
    const bar: ScreenAction[] = open
      ? focus.kind === "inspector" && focus.tab !== "tools"
        ? [tools]
        : []
      : [
          ...(header.onChanges
            ? [
                {
                  id: "changes",
                  label: changesLabel(header.changed),
                  icon: <FileDiff className="size-5" />,
                  symbol: "plus.forwardslash.minus",
                  badge: header.changed > 0,
                  onPress: header.onChanges,
                },
              ]
            : []),
          tools,
          {
            id: "more",
            label: "Session menu",
            icon: <Ellipsis className="size-5" />,
            symbol: "ellipsis",
            // Its switches are in Details, where a phone shows them as switches.
            menu: header.menu.filter((i) => !i.kind),
          },
        ];
    const state = `${header.status.label} · ${header.place}`;
    layout = (
      <Screen
        scroll="content"
        tabBar="hidden"
        className="overflow-x-clip"
        title={
          open ? (
            title
          ) : (
            <button
              type="button"
              data-testid="session-title-button"
              onClick={() => openTab("task")}
              className="block w-full truncate"
            >
              {header.title}
            </button>
          )
        }
        titleText={open ? title : header.title}
        subtitle={
          open ? undefined : (
            <>
              <StatusDot status={header.status} />
              <span data-testid="session-meta" className="truncate">
                {state}
              </span>
            </>
          )
        }
        subtitleText={open ? undefined : state}
        back={
          open || onTerminal
            ? { label: open && canStepWithin(sessionId) ? "Back" : toChat, onBack: goBack }
            : { label: "Back to sessions", to: "/code" }
        }
        actions={bar}
        subheader={open || typing ? undefined : <MobileFamilyPills session={ctx.session} />}
      >
        <section
          data-testid="conversation"
          aria-label="Conversation"
          className={cn(
            "pifi-conversation absolute inset-0 min-w-0 flex-col bg-bg",
            covered ? "hidden" : "flex",
          )}
        >
          {bodySlot}
        </section>
        {open && <div className="absolute inset-0 flex min-w-0 flex-col">{readerSlot}</div>}
      </Screen>
    );
  } else {
    const list = focus.kind === "inspector";
    const pane = list ? "inspector" : "document";
    const limits = PANE_LIMITS[pane];
    const readerWidth = besideWidth(
      width,
      paneSizes[pane] ?? limits.default,
      limits.min,
      limits.max,
    );
    layout = (
      <>
        <section
          data-testid="conversation"
          aria-label="Conversation"
          className={cn("pifi-conversation h-full bg-bg", COLUMN)}
        >
          {/* A phone on its side with the keyboard up has room for a few lines: the bar steps
              aside (it stays mounted, so its menu keeps its state). */}
          <div className={short && typing ? "hidden" : "contents"}>
            <ConversationHeader
              ctx={ctx}
              header={header}
              onChat={surface === "terminal" ? () => setSurface("chat") : null}
            />
          </div>
          {documentsInPlace && (
            <div className="flex min-w-0 shrink-0 items-center border-b border-border bg-surface">
              <WorkspaceHistory {...history} />
              <div className="min-w-0 flex-1">
                <DocumentTabs ctx={ctx} chat={surface} />
              </div>
            </div>
          )}
          <div className={covered ? "hidden" : COLUMN}>{bodySlot}</div>
          {frame === "place" && <div className={COLUMN}>{readerSlot}</div>}
        </section>
        {frame === "beside" && (
          <>
            <Splitter
              label={list ? "Resize tools" : "Resize document"}
              pane="after"
              value={readerWidth}
              min={limits.min}
              max={limits.max}
              onChange={(px) => setPaneSize(pane, px)}
              onReset={() => setPaneSize(pane, limits.default)}
            />
            <aside
              aria-label={title}
              className="flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden"
              style={{ width: readerWidth }}
            >
              {readerSlot}
            </aside>
          </>
        )}
      </>
    );
  }

  return (
    <CodeContext.Provider value={codeCtx}>
      <div ref={area} className="absolute inset-0 flex min-w-0">
        {layout}
      </div>
      {frame === "drawer" && (
        <Drawer
          open
          onClose={focus.kind === "steps" ? closeSteps : close}
          title={title}
          width={focus.kind === "steps" ? 480 : 440}
          headerActions={<WorkspaceHistory {...history} />}
          flush
          bodyClassName="flex flex-col"
        >
          {readerSlot}
        </Drawer>
      )}
      {/* After the slots, so that what is drawn here is in the document when its effects run. */}
      {body &&
        createPortal(
          <ConversationBody
            ctx={ctx}
            actions={actions}
            controls={controls}
            // A page opened over the conversation is not another visit from the link.
            focusInteractionId={isOverlayEntry(location.state) ? null : focusInteractionId}
            active={!covered}
            mobile={phone}
          />,
          body.node,
        )}
      {reader &&
        createPortal(
          <SessionReader
            ctx={ctx}
            frame={frame}
            focus={focus}
            title={title}
            surface={surface}
            diff={diff}
            history={history}
            onClose={close}
            setStepsTarget={setStepsTarget}
          >
            <Inspector
              ctx={ctx}
              github={github}
              visible={open && focus.kind === "inspector"}
              actions={actions}
              available={available}
              tab={tab}
              onTab={openTab}
              onClose={close}
              diff={diff}
              reveal={reveal}
              options={header.options}
              commands={{
                terminal: terminal
                  ? {
                      shown: surface === "terminal",
                      toggle: () => {
                        close();
                        setSurface(surface === "terminal" ? "chat" : "terminal");
                      },
                    }
                  : null,
                tree: ctx.session.nativeHandle
                  ? () => {
                      // What is picked shows in the conversation.
                      close();
                      setSurface("chat");
                      tree.setTreeOpen(true);
                    }
                  : null,
                compose,
              }}
            />
          </SessionReader>,
          reader.node,
        )}
    </CodeContext.Provider>
  );
}
