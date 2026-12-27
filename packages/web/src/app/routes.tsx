import { Suspense, useEffect } from "react";
import { type Location, Navigate, Route, Routes, useLocation } from "react-router";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { EmptyState, PageLoading } from "../components/ui/states";
import { shell } from "../native/native";
import { AppShell } from "./AppShell";
import { AuthGate } from "./AuthGate";
import { lazyWithReload, preloadWhenIdle } from "./lazyWithReload";
import { useBreakpoint } from "./useBreakpoint";

const CodeView = lazyWithReload(() => import("../features/code"));
const FeedDetailView = lazyWithReload(() => import("../features/feeds/FeedDetail"));
const ProjectsView = lazyWithReload(() => import("../features/projects"));
const BoardView = lazyWithReload(() => import("../features/board"));
const WorkBoardView = lazyWithReload(() => import("../features/workboard"));
const AttentionView = lazyWithReload(() => import("../features/attention"));
const QueueView = lazyWithReload(() => import("../features/queue"));
const DeskView = lazyWithReload(() => import("../features/desk"));
const AutomationsView = lazyWithReload(() => import("../features/automations"));
const AutomationView = lazyWithReload(() => import("../features/automations/AutomationView"));
const ActivityView = lazyWithReload(() =>
  import("../features/automations/Activity").then((m) => ({ default: m.ActivityView })),
);
const BatchesView = lazyWithReload(() =>
  import("../features/automations/Batches").then((m) => ({ default: m.BatchesView })),
);
const BatchView = lazyWithReload(() =>
  import("../features/automations/Batches").then((m) => ({ default: m.BatchView })),
);
const TimeView = lazyWithReload(() => import("../features/time"));
const SettingsView = lazyWithReload(() => import("../features/settings"));
const MoreView = lazyWithReload(() => import("../features/more"));
const BridgePage = lazyWithReload(() => import("../native/BridgePage"));
const EnrollView = lazyWithReload(() => import("../features/enroll"));
const TerminalLoginView = lazyWithReload(() => import("../features/terminal-login"));

/** Route paths (spec 10 canonical routes plus /sign-in, /settings/*, /more). */
export const ROUTES = {
  code: "/code",
  session: (id: string) => `/code/${encodeURIComponent(id)}`,
  interaction: (sessionId: string, interactionId: string) =>
    `/code/${encodeURIComponent(sessionId)}?interaction=${encodeURIComponent(interactionId)}`,
  projects: "/projects",
  project: (id: string) => `/projects/${encodeURIComponent(id)}`,
  worktree: (projectId: string, workspaceId: string) =>
    `/projects/${encodeURIComponent(projectId)}/worktrees/${encodeURIComponent(workspaceId)}`,
  board: "/board",
  tasks: "/tasks",
  task: (id: string) => `/tasks/${encodeURIComponent(id)}`,
  attention: "/attention",
  ask: "/ask",
  queue: "/queue",
  automations: "/automations",
  automationActivity: "/automations/activity",
  batches: "/automations/batches",
  batch: (seedId: string) => `/automations/batches/${encodeURIComponent(seedId)}`,
  time: "/time",
  automation: (id: string) => `/automations/${encodeURIComponent(id)}`,
  settings: (section?: string) => (section ? `/settings/${section}` : "/settings"),
  more: "/more",
  signIn: "/sign-in",
  terminalLogin: "/terminal-login",
} as const;

/** Top-level path segments that share one view (and one error boundary) with another. */
const SECTION_ALIASES: Record<string, string> = {};

/** The views behind the bar, the only ones warmed ahead of a visit. */
const MAIN_VIEWS = [CodeView, ProjectsView];
let warmed = false;

function Page({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  // Once signed in and showing a page, fetch Sessions and Projects in idle time.
  useEffect(() => {
    if (warmed) return;
    warmed = true;
    preloadWhenIdle(MAIN_VIEWS);
  }, []);
  const segment = pathname.split("/")[1] ?? "";
  return (
    <ErrorBoundary key={SECTION_ALIASES[segment] ?? segment}>
      <Suspense fallback={<PageLoading />}>{children}</Suspense>
    </ErrorBoundary>
  );
}

/** Old pairing links pointed at /enroll. */
function LegacyEnrollRedirect() {
  const l = useLocation();
  return <Navigate to={{ pathname: "/sign-in", search: l.search, hash: l.hash }} replace />;
}

/** The Desk's old address (before it was called Ask PiFi). */
function LegacyDeskRedirect() {
  const l = useLocation();
  return <Navigate to={{ pathname: "/ask", search: l.search, hash: l.hash }} replace />;
}

/** The phone's and the app's page; the wide rail shows those destinations itself. */
function MorePage() {
  const wide = useBreakpoint() !== "mobile" && shell() !== "native";
  return wide ? <Navigate to="/settings" replace /> : <MoreView />;
}

function NotFound() {
  return (
    <EmptyState
      title="Page not found"
      description="This link does not match any PiFi view."
      action={{ label: "Go to Sessions", to: ROUTES.code }}
    />
  );
}

/**
 * Every page inside the app shell. The phone's stack navigator renders one of these per screen
 * with that screen's own location (`location`); everything else renders it once.
 */
export function ShellRoutes({ location }: { location?: Location }) {
  return (
    <Routes location={location}>
      <Route index element={<Navigate to="/code" replace />} />
      {/* The native app's warm web view waits here for its first screen (docs/native-bridge.md). */}
      <Route
        path="native/blank"
        element={
          // Page fetches Sessions' and Projects' code in idle time, so those render at once.
          <Page>{null}</Page>
        }
      />
      <Route
        path="code"
        element={
          <Page>
            <CodeView />
          </Page>
        }
      />
      <Route
        path="code/:sessionId"
        element={
          <Page>
            <CodeView />
          </Page>
        }
      />
      {/* A session another runtime owns (a session feed): read-only, never a PiFi session. */}
      <Route
        path="code/external/:hostId/:sourceId/:externalId"
        element={
          <Page>
            <FeedDetailView />
          </Page>
        }
      />
      {["projects", "projects/:projectId", "projects/:projectId/worktrees/:workspaceId"].map(
        (path) => (
          <Route
            key={path}
            path={path}
            element={
              <Page>
                <ProjectsView />
              </Page>
            }
          />
        ),
      )}
      <Route
        path="board"
        element={
          <Page>
            <WorkBoardView />
          </Page>
        }
      />
      {/* One layout for /tasks and /tasks/:taskId so the task board stays mounted under the drawer. */}
      <Route
        element={
          <Page>
            <BoardView />
          </Page>
        }
      >
        <Route path="tasks" element={null} />
        <Route path="tasks/:taskId" element={null} />
      </Route>
      <Route
        path="attention"
        element={
          <Page>
            <AttentionView />
          </Page>
        }
      />
      <Route path="desk" element={<LegacyDeskRedirect />} />
      <Route
        path="ask"
        element={
          <Page>
            <DeskView />
          </Page>
        }
      />
      <Route
        path="queue"
        element={
          <Page>
            <QueueView />
          </Page>
        }
      />
      <Route path="now" element={<Navigate to="/queue" replace />} />
      <Route
        path="automations"
        element={
          <Page>
            <AutomationsView />
          </Page>
        }
      />
      <Route
        path="automations/activity"
        element={
          <Page>
            <ActivityView />
          </Page>
        }
      />
      <Route
        path="automations/batches"
        element={
          <Page>
            <BatchesView />
          </Page>
        }
      />
      <Route
        path="automations/batches/:seedId"
        element={
          <Page>
            <BatchView />
          </Page>
        }
      />
      <Route
        path="automations/:automationId"
        element={
          <Page>
            <AutomationView />
          </Page>
        }
      />
      <Route
        path="time/*"
        element={
          <Page>
            <TimeView />
          </Page>
        }
      />
      <Route
        path="settings/*"
        element={
          <Page>
            <SettingsView />
          </Page>
        }
      />
      <Route
        path="more"
        element={
          <Page>
            <MorePage />
          </Page>
        }
      />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route
        path="/sign-in"
        element={
          <Suspense fallback={<PageLoading />}>
            <EnrollView />
          </Suspense>
        }
      />
      <Route path="/enroll" element={<LegacyEnrollRedirect />} />
      {/* The native app's hidden bridge (docs/native-bridge.md); it reports sign-out itself. */}
      <Route
        path="/native/bridge"
        element={
          <Suspense fallback={null}>
            <BridgePage />
          </Suspense>
        }
      />
      <Route element={<AuthGate />}>
        <Route
          path="terminal-login"
          element={
            <Suspense fallback={<PageLoading />}>
              <TerminalLoginView />
            </Suspense>
          }
        />
        <Route path="*" element={<AppShell />} />
      </Route>
    </Routes>
  );
}
