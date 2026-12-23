import type { Session } from "@pifi/protocol";
import { MousePointerClick, SearchX } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { BACK_STATE } from "../../app/useBackTo";
import { useBreakpoint, useCoarsePointer, useShortViewport } from "../../app/useBreakpoint";
import { Drawer } from "../../components/ui/Overlay";
import { Splitter } from "../../components/ui/Splitter";
import { EmptyState, PageLoading } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { postNative, shell } from "../../native/native";
import { PANE_LIMITS, usePrefs } from "../../prefs";
import { useProjects } from "../../sync/store";
import type { IssueLocator } from "../discovery/model";
import { useProvideCommands } from "../keymap/commands";
import { useContributePalette } from "../palette/registry";
import { useWorkspaceDiff } from "./Changes";
import { CodeContext, type CodeViewContext, type InspectorTab } from "./context";
import { DocumentTabs, DocumentView } from "./DocumentView";
import {
  type DocRef,
  useDocuments,
  useMaximized,
  useSessionDocuments,
  workspaceRelative,
} from "./documents";
import { type SessionContext, useElementWidth, useSessionContext } from "./hooks";
import { Inspector } from "./Inspector";
import { InspectorRail } from "./InspectorRail";
import { useImageRoute } from "./imageRoute";
import { useInspectorTabs } from "./inspectorTabs";
import { mediaDocRef } from "./media";
import { COMPACT_NAVIGATOR_MAX, CONVERSATION_MIN, fitPanes } from "./model";
import { Navigator } from "./Navigator";
import { NewSessionFlow } from "./NewSession";
import { useSessionActions } from "./SessionActions";
import { Conversation, MobileSession } from "./SessionView";
import { usePullRequest } from "./usePullRequest";
import { useWorkspace, useWorkspaceStore } from "./useWorkspace";
import { HostSlot, useDetachedHost, WorkspaceArea } from "./WorkspaceArea";
import { WorkspaceBoundary } from "./WorkspaceBoundary";
import { besideWidth, INITIAL_WORKSPACE, inspectorTabOf, projectWorkspace } from "./workspace";

function useLauncherRequest() {
  const navigate = useNavigate();
  const location = useLocation();
  const [request, setRequest] = useState<NewSessionRequest | null>(null);
  useEffect(() => {
    const incoming = location.state as
      | (Partial<NewSessionRequest> & { newSession?: boolean })
      | null;
    if (!incoming?.newSession) return;
    setRequest({
      projectId: incoming.projectId ?? null,
      mode: incoming.mode,
      issue: incoming.issue,
      browseRepository: incoming.browseRepository,
    });
    navigate(location.pathname, { replace: true, state: null });
  }, [location.state, location.pathname, navigate]);
  return [request, setRequest] as const;
}

function NoSession({ missing, error }: { missing: boolean; error?: string | null }) {
  if (error) {
    return (
      <EmptyState
        icon={<SearchX className="size-8" />}
        title="Could not load session"
        description={error}
        action={{ label: "Back to sessions", to: "/code" }}
      />
    );
  }
  return missing ? (
    <EmptyState
      icon={<SearchX className="size-8" />}
      title="Session not found"
      description="This link may point to another coordinator."
      action={{ label: "Back to sessions", to: "/code" }}
    />
  ) : (
    <EmptyState
      icon={<MousePointerClick className="size-8" />}
      title="Select a session"
      description="Pick a session in the navigator, or start a new one."
    />
  );
}

/** `?tab=` in the URL: the inspector tab to open, keyed by navigation. */
export interface TabRequest {
  tab: InspectorTab;
  key: string;
}

interface NewSessionRequest {
  projectId: string | null;
  mode?: "prompt" | "issue";
  issue?: IssueLocator;
  browseRepository?: boolean;
}

interface LayoutProps {
  session: Session | undefined;
  sessionId: string | null;
  hydrated: boolean;
  loadError: string | null;
  focusInteractionId: string | null;
  tabRequest: TabRequest | null;
}

/** Desktop (three panes) and compact (navigator + conversation, inspector drawer). */
export function CodeDesktop({ compact, ...props }: LayoutProps & { compact: boolean }) {
  const navigate = useNavigate();
  const short = useShortViewport();
  const paneSizes = usePrefs((s) => s.paneSizes);
  const setPaneSize = usePrefs((s) => s.setPaneSize);
  const collapsed = usePrefs((s) => s.inspectorCollapsed);
  const setPref = usePrefs((s) => s.set);
  const [newFor, setNewFor] = useLauncherRequest();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const ctx = useSessionContext(props.session);
  // With no session to show, work starts here: the start screen fills the conversation's place
  // (never over a missing or failed link, and Cancel leaves the plain empty state).
  const projects = useProjects();
  const [startDismissed, setStartDismissed] = useState(false);
  const showStart =
    props.hydrated &&
    !props.sessionId &&
    !props.loadError &&
    !ctx &&
    !newFor &&
    !startDismissed &&
    projects.length > 0;
  // A file or diff is open in the viewer and has been maximized: only it and the header remain.
  const maximized = useMaximized(props.sessionId);

  const showInspector = !compact && !collapsed && !!ctx;
  const navMax = compact ? COMPACT_NAVIGATOR_MAX : PANE_LIMITS.navigator.max;
  const fit = fitPanes(
    width,
    Math.min(paneSizes.navigator, navMax),
    showInspector ? paneSizes.inspector : null,
  );

  const onCreated = useCallback(
    (id: string) => {
      setNewFor(null);
      navigate(`/code/${encodeURIComponent(id)}`);
    },
    [navigate, setNewFor],
  );

  return (
    // One canvas: the navigator, the conversation and the inspector are regions of it, set apart
    // by hairline rules (the splitters), never by cards.
    <div
      ref={ref}
      className="pifi-canvas absolute inset-0 flex min-w-0 overflow-hidden border-l border-[var(--workspace-rule)]"
    >
      <Navigator
        variant="pane"
        selectedId={props.sessionId}
        onNewSession={(pid) => setNewFor({ projectId: pid ?? null })}
        onBrowseRepository={(pid) =>
          setNewFor({ projectId: pid, mode: "issue", browseRepository: true })
        }
        className={cn("shrink-0 overflow-hidden", maximized && "hidden")}
        style={{ width: fit.nav }}
      />
      <Splitter
        label="Resize navigator"
        value={fit.nav}
        min={PANE_LIMITS.navigator.min}
        max={navMax}
        onChange={(px) => setPaneSize("navigator", px)}
        onReset={() => setPaneSize("navigator", PANE_LIMITS.navigator.default)}
        className={cn(maximized && "hidden")}
      />
      <div
        className="relative min-h-0 min-w-0 flex-1 overflow-hidden short:mb-[max(0px,calc(var(--safe-bottom)-0.375rem))]"
        style={{
          minWidth:
            compact && short
              ? Math.max(0, Math.min(CONVERSATION_MIN, width - fit.nav - 8))
              : CONVERSATION_MIN,
        }}
      >
        {!props.hydrated && props.sessionId ? (
          <PageLoading label="Loading session…" />
        ) : ctx ? (
          <SessionPanes
            key={ctx.session.id}
            ctx={ctx}
            compact={compact}
            maximized={maximized}
            showInspector={showInspector}
            inspectorWidth={fit.insp}
            setInspectorWidth={(px) => setPaneSize("inspector", px)}
            setCollapsed={(c) => setPref("inspectorCollapsed", c)}
            drawerOpen={drawerOpen}
            setDrawerOpen={setDrawerOpen}
            focusInteractionId={props.focusInteractionId}
            tabRequest={props.tabRequest}
          />
        ) : showStart ? (
          <NewSessionFlow
            open
            pane
            quiet
            projectId={null}
            onClose={() => setStartDismissed(true)}
            onCreated={onCreated}
            mobile={false}
          />
        ) : (
          <NoSession missing={!!props.sessionId} error={props.loadError} />
        )}
        {newFor && (
          <NewSessionFlow
            key={JSON.stringify(newFor)}
            open
            pane
            projectId={newFor.projectId}
            initialMode={newFor.mode}
            initialIssue={newFor.issue}
            browseRepository={newFor.browseRepository}
            onClose={() => setNewFor(null)}
            onCreated={onCreated}
            mobile={false}
          />
        )}
      </div>
    </div>
  );
}

function SessionPanes({
  ctx,
  compact,
  maximized,
  showInspector,
  inspectorWidth,
  setInspectorWidth,
  setCollapsed,
  drawerOpen,
  setDrawerOpen,
  focusInteractionId,
  tabRequest,
}: {
  ctx: SessionContext;
  compact: boolean;
  maximized: boolean;
  showInspector: boolean;
  inspectorWidth: number | null;
  setInspectorWidth: (px: number) => void;
  setCollapsed: (c: boolean) => void;
  drawerOpen: boolean;
  setDrawerOpen: (o: boolean) => void;
  focusInteractionId: string | null;
  tabRequest: TabRequest | null;
}) {
  const actions = useSessionActions(ctx);
  const sessionId = ctx.session.id;
  const breakpoint = useBreakpoint();
  const short = useShortViewport();
  const [areaRef, areaWidth] = useElementWidth<HTMLDivElement>();
  const paneSizes = usePrefs((s) => s.paneSizes);
  const setPaneSize = usePrefs((s) => s.setPaneSize);
  // The PR is read only while its tab shows; the tab is the workspace's, read before it reconciles.
  const storedTab = useWorkspaceStore((s) =>
    inspectorTabOf(s.sessions[sessionId] ?? INITIAL_WORKSPACE),
  );
  const inspectorVisible = compact ? drawerOpen : showInspector;
  const github = usePullRequest(ctx, inspectorVisible && storedTab === "pr");
  const { tabs: inspectorTabs } = useInspectorTabs(ctx, github);
  // The PR tab is listed once its pull request loads; a remembered focus on it waits for that.
  const available = useMemo(
    () => [...new Set<InspectorTab>([...inspectorTabs.map((t) => t.id), "pr", "extensions"])],
    [inspectorTabs],
  );
  const workspace = useWorkspace(sessionId, available, tabRequest);
  const tab = inspectorTabOf(workspace.state);
  const setTab = useCallback(
    (t: InspectorTab) => workspace.open({ kind: "inspector", tab: t }),
    [workspace.open],
  );
  const [reveal, setReveal] = useState<{ dir: string; nonce: number } | null>(null);
  // The workspace's changes, fetched once for the inspector and the viewer.
  const docs = useSessionDocuments(sessionId);
  const diff = useWorkspaceDiff(ctx, "all", inspectorVisible || docs.docs.length > 0);
  const inMain = useDocuments((s) => !!s.inMain[sessionId]);
  const [focusDocument, setFocusDocument] = useState(false);

  // Where an open document shows: beside the conversation when both fit, else in its place.
  const placement =
    docs.active === null
      ? "primary"
      : inMain
        ? maximized
          ? "focused"
          : "overlay"
        : projectWorkspace(
            { ...INITIAL_WORKSPACE, focus: { kind: "document", id: docs.active } },
            {
              width: areaWidth,
              breakpoint,
              maximized,
              collapsed: !showInspector,
              short,
              hasContext: true,
            },
          );
  const beside = placement === "beside";
  // The steps of a run, when one is being read: beside the conversation with room, else a drawer.
  const stepsKey = workspace.state.focus.kind === "steps" ? workspace.state.focus.key : null;
  const stepsBeside =
    stepsKey !== null &&
    projectWorkspace(workspace.state, {
      width: areaWidth,
      breakpoint,
      maximized: false,
      collapsed: !showInspector,
      short,
      hasContext: true,
    }) === "beside";
  const [stepsTarget, setStepsTarget] = useState<HTMLElement | null>(null);
  const closeSteps = useCallback(() => {
    const st = useWorkspaceStore.getState().sessions[sessionId];
    if (st?.focus.kind === "steps") workspace.close();
  }, [sessionId, workspace.close]);

  const openInspector = useCallback(
    (t: InspectorTab) => {
      setTab(t);
      if (compact) setDrawerOpen(true);
      else setCollapsed(false);
    },
    [compact, setDrawerOpen, setCollapsed, setTab],
  );
  // A step shows what it lands on: the inspector for a tab, and not over a document on compact.
  const step = (dir: "back" | "forward") => {
    const focus = workspace[dir]();
    if (focus.kind === "inspector") {
      if (compact) setDrawerOpen(true);
      else setCollapsed(false);
    } else if (compact) setDrawerOpen(false);
  };
  const history = {
    canBack: workspace.canBack,
    canForward: workspace.canForward,
    onBack: () => step("back"),
    onForward: () => step("forward"),
  };
  // Also in the palette: the buttons are the inspector's, which may be hidden.
  useContributePalette("workspace-history", [
    ...(workspace.canBack
      ? [
          {
            id: "session:workspace-back",
            title: "Back in workspace",
            group: "Actions" as const,
            run: history.onBack,
          },
        ]
      : []),
    ...(workspace.canForward
      ? [
          {
            id: "session:workspace-forward",
            title: "Forward in workspace",
            group: "Actions" as const,
            run: history.onForward,
          },
        ]
      : []),
  ]);
  const setMaximized = useDocuments((s) => s.setMaximized);
  useProvideCommands("panes", {
    "inspector.toggle": () => {
      if (maximized) {
        setMaximized(sessionId, false);
        setCollapsed(false);
      } else if (compact) setDrawerOpen(!drawerOpen);
      else setCollapsed(showInspector);
    },
    "inspector.tab": (t) => openInspector(t as InspectorTab),
  });
  const wsPath = ctx.workspace?.path ?? null;
  // Touch screens open images full screen, in the route (it survives a turn to landscape).
  const coarse = useCoarsePointer();
  const imageRoute = useImageRoute();
  const openImageRoute = useRef(imageRoute.openImage);
  openImageRoute.current = imageRoute.openImage;
  const codeCtx = useMemo<CodeViewContext>(() => {
    const openDocument = (ref: DocRef, opts?: { pin?: boolean }) => {
      useDocuments.getState().open(sessionId, ref, opts?.pin ?? false);
      if (compact) setDrawerOpen(false);
    };
    return {
      mobile: false,
      openInspector,
      openDocument,
      openFile: (path) => openDocument({ kind: "file", path: workspaceRelative(path, wsPath) }),
      openImage: coarse
        ? (m) => openImageRoute.current(m)
        : (m) => openDocument(mediaDocRef(m), { pin: true }),
      revealInFiles: (dir) => {
        setReveal({ dir, nonce: Date.now() });
        openInspector("files");
      },
      showSteps: (key) => workspace.open({ kind: "steps", key }),
      stepsKey,
      stepsTarget: stepsKey ? stepsTarget : null,
      closeSteps,
    };
  }, [
    openInspector,
    sessionId,
    wsPath,
    compact,
    setDrawerOpen,
    coarse,
    workspace.open,
    stepsKey,
    stepsTarget,
    closeSteps,
  ]);

  // `?tab=changes` (Board "Review changes", attention links) shows that tab: the workspace records
  // it, and here the inspector opens (uncollapsed, or the drawer on compact), once per navigation.
  const tabKey = tabRequest ? `${tabRequest.tab}:${tabRequest.key}` : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: apply once per navigation
  useEffect(() => {
    if (tabRequest) openInspector(tabRequest.tab);
  }, [tabKey]);

  // Leaving compact closes the drawer.
  useEffect(() => {
    if (!compact) setDrawerOpen(false);
  }, [compact, setDrawerOpen]);

  // The rail opens the inspector (the drawer on compact); the inspector's own button hides it.
  const expandInspector = () => {
    if (compact) setDrawerOpen(true);
    else setCollapsed(false);
  };

  // One viewer per session: it keeps its tabs' state when it moves between the conversation's
  // place and the region beside it.
  const host = useDetachedHost("flex min-h-0 min-w-0 flex-1 flex-col");
  const viewer =
    docs.docs.length > 0 && host
      ? createPortal(
          <WorkspaceBoundary
            identity={`${sessionId}:viewer`}
            onClose={() => useDocuments.getState().closeAll(sessionId)}
          >
            <DocumentView ctx={ctx} diff={diff} hidden={docs.active === null} />
          </WorkspaceBoundary>,
          host,
        )
      : null;
  const wide = beside || stepsBeside;
  const secondaryShown = wide || (showInspector && inspectorWidth !== null);
  const secondaryWidth = wide
    ? besideWidth(
        areaWidth,
        paneSizes.document ?? PANE_LIMITS.document.default,
        PANE_LIMITS.document.min,
        PANE_LIMITS.document.max,
      )
    : inspectorWidth;
  const showRail = !maximized && !showInspector && !wide;
  const inspector = (
    <WorkspaceBoundary identity={`${sessionId}:inspector:${tab}`} onClose={() => setTab("changes")}>
      <Inspector
        ctx={ctx}
        github={github}
        visible={inspectorVisible}
        actions={actions}
        tab={tab}
        onTab={setTab}
        diff={diff}
        reveal={reveal}
        history={history}
        onCollapse={beside ? undefined : () => setCollapsed(true)}
        className="h-full"
      />
    </WorkspaceBoundary>
  );

  return (
    <CodeContext.Provider value={codeCtx}>
      {viewer}
      <div ref={areaRef} className="absolute inset-0 flex min-w-0">
        <div className="min-h-0 min-w-0 flex-1">
          <Conversation
            ctx={ctx}
            actions={actions}
            focusInteractionId={focusInteractionId}
            diff={diff}
            placement={beside ? "beside" : "embedded"}
            documentSlot={<HostSlot host={beside ? null : host} hidden={docs.active === null} />}
          />
        </div>
        {secondaryShown && secondaryWidth !== null && (
          <>
            <Splitter
              label={wide ? "Resize document" : "Resize inspector"}
              pane="after"
              value={secondaryWidth}
              min={wide ? PANE_LIMITS.document.min : PANE_LIMITS.inspector.min}
              max={wide ? PANE_LIMITS.document.max : PANE_LIMITS.inspector.max}
              onChange={(px) => (wide ? setPaneSize("document", px) : setInspectorWidth(px))}
              onReset={() =>
                wide
                  ? setPaneSize("document", PANE_LIMITS.document.default)
                  : setInspectorWidth(PANE_LIMITS.inspector.default)
              }
              className={cn(maximized && "hidden")}
            />
            <WorkspaceArea
              className={cn("shrink-0 overflow-hidden", maximized && "hidden")}
              style={{ width: secondaryWidth }}
              focusTop={focusDocument || !showInspector}
              top={
                stepsBeside ? (
                  <div
                    ref={setStepsTarget}
                    data-testid="steps-target"
                    className="flex min-h-0 min-w-0 flex-1 flex-col"
                  />
                ) : beside ? (
                  <>
                    <DocumentTabs
                      ctx={ctx}
                      chat="chat"
                      placement="beside"
                      focusDocument={focusDocument || !showInspector}
                      onFocusDocument={showInspector ? setFocusDocument : undefined}
                    />
                    <HostSlot host={host} />
                  </>
                ) : null
              }
              bottom={inspector}
            />
          </>
        )}
        {showRail && (
          <InspectorRail tabs={inspectorTabs} onOpen={openInspector} onExpand={expandInspector} />
        )}
      </div>
      {stepsKey !== null && !stepsBeside && (
        <Drawer open onClose={closeSteps} title="Steps" width={480} flush>
          <div
            ref={setStepsTarget}
            data-testid="steps-target"
            className="flex h-full min-h-0 min-w-0 flex-col"
          />
        </Drawer>
      )}
      {compact && (
        <Drawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          title="Inspector"
          width={440}
          flush
        >
          <Inspector
            ctx={ctx}
            github={github}
            visible={drawerOpen}
            actions={actions}
            tab={tab}
            onTab={setTab}
            diff={diff}
            reveal={reveal}
            history={history}
            hideTitle
          />
        </Drawer>
      )}
    </CodeContext.Provider>
  );
}

/** Mobile: the session list at /code, one session screen at /code/:id. */
export function CodeMobile(props: LayoutProps) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const launch = params.get("launch");
  const [newFor, setNewFor] = useLauncherRequest();
  const ctx = useSessionContext(props.session);
  const onCreated = useCallback(
    (id: string) => {
      setNewFor(null);
      navigate(`/code/${encodeURIComponent(id)}`, { state: BACK_STATE });
    },
    [navigate, setNewFor],
  );
  if (props.sessionId) {
    if (!props.hydrated) return <PageLoading label="Loading session…" />;
    if (!ctx) return <NoSession missing error={props.loadError} />;
    return (
      <MobileSessionScreen
        key={ctx.session.id}
        ctx={ctx}
        focus={props.focusInteractionId}
        tabRequest={props.tabRequest}
      />
    );
  }
  // The native app opens New session as a screen of its own (`/code?launch=new`).
  if (shell() === "native" && launch === "new") {
    return (
      <NewSessionFlow
        open
        page
        projectId={null}
        onClose={() => void postNative({ type: "pop" })}
        onCreated={onCreated}
        mobile
      />
    );
  }
  return (
    <div className="absolute inset-0 flex min-w-0 flex-col">
      <Navigator
        variant="screen"
        selectedId={null}
        onNewSession={(pid) => setNewFor({ projectId: pid ?? null })}
        onBrowseRepository={(pid) =>
          setNewFor({ projectId: pid, mode: "issue", browseRepository: true })
        }
        className="min-h-0 flex-1"
      />
      {newFor && (
        <NewSessionFlow
          key={JSON.stringify(newFor)}
          open
          projectId={newFor.projectId}
          initialMode={newFor.mode}
          initialIssue={newFor.issue}
          browseRepository={newFor.browseRepository}
          onClose={() => setNewFor(null)}
          onCreated={onCreated}
          mobile
        />
      )}
    </div>
  );
}

function MobileSessionScreen({
  ctx,
  focus,
  tabRequest,
}: {
  ctx: SessionContext;
  focus: string | null;
  tabRequest: TabRequest | null;
}) {
  const actions = useSessionActions(ctx);
  return (
    <MobileSession ctx={ctx} actions={actions} focusInteractionId={focus} tabRequest={tabRequest} />
  );
}
