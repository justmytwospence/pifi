import type { Session } from "@pifi/protocol";
import { MousePointerClick, SearchX } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { BACK_STATE } from "../../app/useBackTo";
import { useBreakpoint, useShortViewport } from "../../app/useBreakpoint";
import { Splitter } from "../../components/ui/Splitter";
import { EmptyState, PageLoading } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { postNative, shell } from "../../native/native";
import { PANE_LIMITS, usePrefs } from "../../prefs";
import { useProjects, useSyncStore } from "../../sync/store";
import type { IssueLocator } from "../discovery/model";
import { type LaunchRequest, launchFromSearch } from "../projects/model";
import { useMaximized } from "./documents";
import { type SessionContext, useElementWidth, useSessionContext } from "./hooks";
import { COMPACT_NAVIGATOR_MAX, CONVERSATION_MIN, fitPanes } from "./model";
import { Navigator } from "./Navigator";
import { NewSessionFlow } from "./NewSession";
import { useSessionActions } from "./SessionActions";
import { SessionWorkspace, type TabRequest } from "./SessionView";

/** What a new session was asked to start with; an explicit location is never moved. */
export interface NewSessionRequest extends Omit<Partial<LaunchRequest>, "projectId"> {
  projectId: string | null;
  mode?: "prompt" | "issue";
  issue?: IssueLocator;
  browseRepository?: boolean;
}

/** The request a navigation carries, in its state (links in the app) or its address (`?launch=new`). */
export function launchRequest(location: {
  search: string;
  state: unknown;
}): NewSessionRequest | null {
  const state = location.state as
    | (Partial<NewSessionRequest> & { newSession?: boolean })
    | null
    | undefined;
  const asked = state?.newSession ? state : null;
  const linked = launchFromSearch(location.search);
  if (!asked && !linked) return null;
  const { hostId, checkoutId, workspaceId, projectId } = { ...linked, ...asked };
  return {
    projectId: projectId ?? null,
    ...(hostId ? { hostId } : {}),
    ...(checkoutId ? { checkoutId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(asked?.mode ? { mode: asked.mode } : {}),
    ...(asked?.issue ? { issue: asked.issue } : {}),
    ...(asked?.browseRepository ? { browseRepository: true } : {}),
  };
}

/** Takes a navigation's request off its entry, so going back to it does not ask again. */
function useLauncherRequest(enabled: boolean) {
  const navigate = useNavigate();
  const location = useLocation();
  const [request, setRequest] = useState<NewSessionRequest | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const incoming = launchRequest(location);
    if (!incoming) return;
    setRequest(incoming);
    navigate(location.pathname, { replace: true, state: null });
  }, [enabled, location, navigate]);
  return [request, setRequest] as const;
}

export interface LayoutProps {
  session: Session | undefined;
  sessionId: string | null;
  hydrated: boolean;
  loadError: string | null;
  focusInteractionId: string | null;
  tabRequest: TabRequest | null;
}

/** The width stored by the previous navigator even when it was never resized. */
const PREVIOUS_LIST_WIDTH = 264;

/**
 * Sessions at every width: the list and the open session side by side, or on a phone one of them
 * at a time (its stack keeps the list underneath). Only the session's address decides which.
 */
export function CodeLayout(props: LayoutProps) {
  const { sessionId } = props;
  const navigate = useNavigate();
  const location = useLocation();
  const breakpoint = useBreakpoint();
  const phone = breakpoint === "mobile";
  const compact = breakpoint === "compact";
  const short = useShortViewport();
  const stored = usePrefs((s) => s.paneSizes.navigator);
  const setPaneSize = usePrefs((s) => s.setPaneSize);
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const ctx = useSessionContext(props.session);
  // The native app opens New session as a screen of its own (`/code?launch=new`).
  const launched = shell() === "native" && !sessionId ? launchRequest(location) : null;
  const [request, setRequest] = useLauncherRequest(launched === null);
  // A document that fills the window leaves only the session's bar and itself.
  const maximized = useMaximized(sessionId) && !phone;

  const navMax = compact ? COMPACT_NAVIGATOR_MAX : PANE_LIMITS.navigator.max;
  const preferred = stored === PREVIOUS_LIST_WIDTH ? PANE_LIMITS.navigator.default : stored;
  const { nav } = fitPanes(width, Math.min(preferred, navMax), null);

  const onCreated = useCallback(
    (id: string) => {
      setRequest(null);
      navigate(`/code/${encodeURIComponent(id)}`, phone ? { state: BACK_STATE } : undefined);
    },
    [navigate, setRequest, phone],
  );
  const flow = (asked: NewSessionRequest, over: { page?: boolean; onClose: () => void }) => (
    <NewSessionFlow
      key={JSON.stringify(asked)}
      open
      page={over.page}
      pane={!phone && !over.page}
      projectId={asked.projectId}
      hostId={asked.hostId}
      checkoutId={asked.checkoutId}
      workspaceId={asked.workspaceId}
      initialMode={asked.mode}
      initialIssue={asked.issue}
      browseRepository={asked.browseRepository}
      onClose={over.onClose}
      onCreated={onCreated}
      mobile={phone}
    />
  );
  if (launched)
    return flow(launched, { page: true, onClose: () => void postNative({ type: "pop" }) });

  const list = !phone || !sessionId;
  return (
    // One canvas: the list and the conversation are regions of it, set apart by a hairline.
    <div
      ref={ref}
      className={cn(
        "absolute inset-0 flex min-w-0",
        phone ? "flex-col" : "pifi-canvas overflow-hidden border-l border-[var(--workspace-rule)]",
      )}
    >
      {list && (
        <Navigator
          key="list"
          variant={phone ? "screen" : "pane"}
          selectedId={sessionId}
          onNewSession={(pid) => setRequest({ projectId: pid ?? null })}
          onBrowseRepository={(pid) =>
            setRequest({ projectId: pid, mode: "issue", browseRepository: true })
          }
          className={cn(
            phone ? "min-h-0 flex-1" : "shrink-0 overflow-hidden",
            maximized && "hidden",
          )}
          style={phone ? undefined : { width: nav }}
        />
      )}
      {!phone && (
        <Splitter
          key="split"
          label="Resize navigator"
          value={nav}
          min={PANE_LIMITS.navigator.min}
          max={navMax}
          onChange={(px) => setPaneSize("navigator", px)}
          onReset={() => setPaneSize("navigator", PANE_LIMITS.navigator.default)}
          className={cn(maximized && "hidden")}
        />
      )}
      {(!phone || sessionId) && (
        <div
          key="session"
          className={cn(
            "relative min-h-0 min-w-0 flex-1",
            !phone && "overflow-hidden short:mb-[max(0px,calc(var(--safe-bottom)-0.375rem))]",
          )}
          style={
            phone
              ? undefined
              : {
                  minWidth:
                    compact && short
                      ? Math.max(0, Math.min(CONVERSATION_MIN, width - nav - 8))
                      : CONVERSATION_MIN,
                }
          }
        >
          {sessionId && !props.hydrated ? (
            <PageLoading label="Loading session…" />
          ) : ctx ? (
            <OpenSession
              key={ctx.session.id}
              ctx={ctx}
              focusInteractionId={props.focusInteractionId}
              tabRequest={props.tabRequest}
            />
          ) : sessionId || props.loadError ? (
            <NoSession error={props.loadError} />
          ) : (
            props.hydrated && (
              <Start
                covered={request !== null}
                onNew={() => setRequest({ projectId: null })}
                onCreated={onCreated}
              />
            )
          )}
          {!phone && request && flow(request, { onClose: () => setRequest(null) })}
        </div>
      )}
      {phone && request && flow(request, { onClose: () => setRequest(null) })}
    </div>
  );
}

function OpenSession({
  ctx,
  focusInteractionId,
  tabRequest,
}: {
  ctx: SessionContext;
  focusInteractionId: string | null;
  tabRequest: TabRequest | null;
}) {
  const actions = useSessionActions(ctx);
  return (
    <SessionWorkspace
      ctx={ctx}
      actions={actions}
      focusInteractionId={focusInteractionId}
      tabRequest={tabRequest}
    />
  );
}

function NoSession({ error }: { error: string | null }) {
  return (
    <EmptyState
      icon={<SearchX className="size-8" />}
      title={error ? "Could not load session" : "Session not found"}
      description={error ?? "This link may point to another coordinator."}
      action={{ label: "Back to sessions", to: "/code" }}
    />
  );
}

/**
 * Beside the list with no session open. Nothing is opened for the person: that would mark it read.
 * Where there is no session to pick yet, the start screen is here instead.
 */
function Start({
  covered,
  onNew,
  onCreated,
}: {
  covered: boolean;
  onNew: () => void;
  onCreated: (id: string) => void;
}) {
  const projects = useProjects();
  const some = useSyncStore((s) =>
    Object.values(s.sessions).some((x) => x.archivedAt === null && x.role !== "overseer"),
  );
  const [dismissed, setDismissed] = useState(false);
  if (!some && !dismissed && !covered && projects.length > 0) {
    return (
      <NewSessionFlow
        open
        pane
        quiet
        projectId={null}
        onClose={() => setDismissed(true)}
        onCreated={onCreated}
        mobile={false}
      />
    );
  }
  return (
    <EmptyState
      icon={<MousePointerClick className="size-8" />}
      title="Select a session"
      description="Pick a session from the list, or start a new one."
      action={projects.length > 0 ? { label: "New session", onClick: onNew } : undefined}
    />
  );
}
