import type { Session } from "@pifi/protocol";
import { MousePointerClick, SearchX } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { BACK_STATE } from "../../app/useBackTo";
import { useCoarsePointer, useShortViewport } from "../../app/useBreakpoint";
import { Drawer } from "../../components/ui/Overlay";
import { Splitter } from "../../components/ui/Splitter";
import { EmptyState, PageLoading } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { postNative, shell } from "../../native/native";
import { PANE_LIMITS, usePrefs } from "../../prefs";
import type { IssueLocator } from "../discovery/model";
import { useProvideCommands } from "../keymap/commands";
import { useWorkspaceDiff } from "./Changes";
import { CodeContext, type CodeViewContext, type InspectorTab } from "./context";
import { type DocRef, useDocuments, useSessionDocuments, workspaceRelative } from "./documents";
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
  // A file or diff is open in the viewer and has been maximized: only it and the header remain.
  const maximized = useDocuments(
    (s) =>
      s.maximized && !!props.sessionId && (s.sessions[props.sessionId]?.active ?? null) !== null,
  );

  const showInspector = !compact && !collapsed && !!ctx;
  const framed = !compact && !short;
  const split = framed && showInspector && !maximized;
  const navMax = compact ? COMPACT_NAVIGATOR_MAX : PANE_LIMITS.navigator.max;
  const fit = fitPanes(
    // The right margin and the conversation border sit outside its content width.
    framed ? width - 10 : width,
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
    <div ref={ref} className="absolute inset-0 flex min-w-0 overflow-hidden">
      <Navigator
        variant="pane"
        selectedId={props.sessionId}
        onNewSession={(pid) => setNewFor({ projectId: pid ?? null })}
        onBrowseRepository={(pid) =>
          setNewFor({ projectId: pid, mode: "issue", browseRepository: true })
        }
        className={cn(
          "shrink-0",
          framed && "pifi-canvas my-2 overflow-hidden rounded-xl border border-border shadow-xs",
          maximized && "hidden",
        )}
        style={{ width: fit.nav }}
      />
      <Splitter
        label="Resize navigator"
        quiet
        value={fit.nav}
        min={PANE_LIMITS.navigator.min}
        max={navMax}
        onChange={(px) => setPaneSize("navigator", px)}
        onReset={() => setPaneSize("navigator", PANE_LIMITS.navigator.default)}
        className={cn(!framed && "-ml-1.5", maximized && "hidden")}
      />
      <div
        className={cn(
          "relative my-2 mr-2 min-h-0 min-w-0 flex-1 overflow-hidden short:mt-1.5 short:mb-[max(0.375rem,calc(var(--safe-bottom)-0.375rem))]",
          !split && "pifi-canvas rounded-xl border border-border shadow-xs",
        )}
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
            split={split}
            inspectorWidth={fit.insp}
            setInspectorWidth={(px) => setPaneSize("inspector", px)}
            setCollapsed={(c) => setPref("inspectorCollapsed", c)}
            drawerOpen={drawerOpen}
            setDrawerOpen={setDrawerOpen}
            focusInteractionId={props.focusInteractionId}
            tabRequest={props.tabRequest}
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
  split,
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
  split: boolean;
  inspectorWidth: number | null;
  setInspectorWidth: (px: number) => void;
  setCollapsed: (c: boolean) => void;
  drawerOpen: boolean;
  setDrawerOpen: (o: boolean) => void;
  focusInteractionId: string | null;
  tabRequest: TabRequest | null;
}) {
  const actions = useSessionActions(ctx);
  const [tab, setTab] = useState<InspectorTab>(tabRequest?.tab ?? "changes");
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the selected session changes
  useEffect(() => setTab("changes"), [ctx.session.id]);
  const inspectorVisible = compact ? drawerOpen : showInspector;
  const github = usePullRequest(ctx, inspectorVisible && tab === "pr");
  const [reveal, setReveal] = useState<{ dir: string; nonce: number } | null>(null);
  // The workspace's changes, fetched once for the inspector and the viewer.
  const docs = useSessionDocuments(ctx.session.id);
  const diff = useWorkspaceDiff(ctx, "all", inspectorVisible || docs.docs.length > 0);

  const openInspector = useCallback(
    (t: InspectorTab) => {
      setTab(t);
      if (compact) setDrawerOpen(true);
      else setCollapsed(false);
    },
    [compact, setDrawerOpen, setCollapsed],
  );
  const setMaximized = useDocuments((s) => s.setMaximized);
  useProvideCommands("panes", {
    "inspector.toggle": () => {
      if (maximized) {
        setMaximized(false);
        setCollapsed(false);
      } else if (compact) setDrawerOpen(!drawerOpen);
      else setCollapsed(showInspector);
    },
    "inspector.tab": (t) => openInspector(t as InspectorTab),
  });
  const sessionId = ctx.session.id;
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
    };
  }, [openInspector, sessionId, wsPath, compact, setDrawerOpen, coarse]);

  // `?tab=changes` (Board "Review changes", attention links) opens that inspector tab.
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

  // With the inspector closed (collapsed, or the drawer on compact), its tabs stay as icons.
  const { tabs: inspectorTabs } = useInspectorTabs(ctx, github);
  const showRail = !maximized && !showInspector;

  return (
    <CodeContext.Provider value={codeCtx}>
      <div className="absolute inset-0 flex min-w-0">
        <div
          className={cn(
            "min-h-0 min-w-0 flex-1",
            split && "pifi-canvas overflow-hidden rounded-xl border border-border shadow-xs",
          )}
        >
          <Conversation
            ctx={ctx}
            actions={actions}
            focusInteractionId={focusInteractionId}
            diff={diff}
          />
        </div>
        {showInspector && inspectorWidth !== null && (
          <>
            <Splitter
              label="Resize inspector"
              pane="after"
              quiet={split}
              value={inspectorWidth}
              min={PANE_LIMITS.inspector.min}
              max={PANE_LIMITS.inspector.max}
              onChange={setInspectorWidth}
              onReset={() => setInspectorWidth(PANE_LIMITS.inspector.default)}
              className={cn(!split && "-mr-1.5", maximized && "hidden")}
            />
            <div
              className={cn(
                "min-h-0 shrink-0 border-border",
                split ? "pifi-canvas overflow-hidden rounded-xl border shadow-xs" : "border-l",
                maximized && "hidden",
              )}
              style={{ width: inspectorWidth }}
            >
              <Inspector
                ctx={ctx}
                github={github}
                visible={inspectorVisible}
                actions={actions}
                tab={tab}
                onTab={setTab}
                diff={diff}
                reveal={reveal}
                onCollapse={() => setCollapsed(true)}
                className="h-full"
              />
            </div>
          </>
        )}
        {showRail && (
          <InspectorRail tabs={inspectorTabs} onOpen={openInspector} onExpand={expandInspector} />
        )}
      </div>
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
