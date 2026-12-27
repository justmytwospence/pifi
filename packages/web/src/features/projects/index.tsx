import type { Project, Session, TrackedIssue } from "@pifi/protocol";
import { FolderGit2, SearchX } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { BACK_STATE, useBackTo } from "../../app/useBackTo";
import { Button } from "../../components/ui/Button";
import { Screen } from "../../components/ui/Screen";
import { Select } from "../../components/ui/Select";
import { EmptyState, LoadingState } from "../../components/ui/states";
import { TextInput } from "../../components/ui/TextArea";
import { TextLink } from "../../components/ui/TextLink";
import { repoLabel } from "../../lib/repo";
import { formatRelative } from "../../lib/time";
import { emptyEntities } from "../../sync/reduce";
import { isActiveProject, useSyncStore } from "../../sync/store";
import { codeApi } from "../code/api";
import { CheckoutPrepare } from "../settings/CheckoutPrepare";
import { gitSummary } from "../settings/WorkspacesCard";
import {
  type LaunchRequest,
  type LocationRow,
  launchPath,
  type ProjectRow,
  projectActivity,
  projectIndex,
  type WorktreeRow,
  worktreeActivity,
  worktreeDetail,
} from "./model";

const projectPath = (id: string) => `/projects/${encodeURIComponent(id)}`;
const worktreeRoute = (projectId: string, workspaceId: string) =>
  `${projectPath(projectId)}/worktrees/${encodeURIComponent(workspaceId)}`;
const sessionPath = (id: string) => `/code/${encodeURIComponent(id)}`;
const manageLink = (id: string) => `/settings/projects/${encodeURIComponent(id)}`;

/** The synced catalog, without re-rendering on transcript streaming. */
function useCatalog() {
  const hosts = useSyncStore((s) => s.hosts);
  const projects = useSyncStore((s) => s.projects);
  const checkouts = useSyncStore((s) => s.checkouts);
  const workspaces = useSyncStore((s) => s.workspaces);
  const sessions = useSyncStore((s) => s.sessions);
  const issues = useSyncStore((s) => s.issues);
  return useMemo(
    () => ({ ...emptyEntities(), hosts, projects, checkouts, workspaces, sessions, issues }),
    [hosts, projects, checkouts, workspaces, sessions, issues],
  );
}

function useLaunch() {
  const navigate = useNavigate();
  return (request: LaunchRequest) =>
    navigate(launchPath(request), { state: { newSession: true, ...request } });
}

/** `/projects`, `/projects/:projectId` and `/projects/:projectId/worktrees/:workspaceId`. */
export default function ProjectsView() {
  const { projectId, workspaceId } = useParams();
  if (projectId && workspaceId)
    return <WorktreeView projectId={projectId} workspaceId={workspaceId} />;
  if (projectId) return <ProjectView projectId={projectId} />;
  return <ProjectList />;
}

export { ProjectsView };

function ProjectList() {
  const state = useCatalog();
  const hydrated = useSyncStore((s) => s.hydrated);
  const [query, setQuery] = useState("");
  const [host, setHost] = useState("");
  const hosts = Object.values(state.hosts)
    .filter((h) => !h.revokedAt)
    .sort((a, b) => a.name.localeCompare(b.name));
  const hostId = hosts.some((h) => h.id === host) ? host : null;
  const rows = useMemo(() => projectIndex(state, hostId, query), [state, hostId, query]);

  return (
    <Screen title="Projects" largeTitle>
      <div className="space-y-3 px-screen py-3">
        <div className="flex min-w-0 flex-wrap gap-2">
          <TextInput
            aria-label="Search repositories"
            placeholder="Search repositories, branches and sessions"
            className="min-w-0 flex-1"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Select aria-label="Host" value={hostId ?? ""} onChange={(e) => setHost(e.target.value)}>
            <option value="">All hosts</option>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </Select>
        </div>
        {!hydrated && rows.length === 0 ? (
          <LoadingState label="Loading projects…" />
        ) : rows.length === 0 ? (
          query || hostId ? (
            <EmptyState
              title="No results"
              action={{
                label: "Reset filters",
                onClick: () => {
                  setQuery("");
                  setHost("");
                },
              }}
            />
          ) : (
            <EmptyState
              icon={<FolderGit2 className="size-8" />}
              title="No projects"
              action={{ label: "Connect repositories", to: "/settings/projects" }}
            />
          )
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((row) => (
              <ProjectItem key={row.project.id} row={row} />
            ))}
          </ul>
        )}
      </div>
    </Screen>
  );
}

function ProjectItem({ row }: { row: ProjectRow }) {
  const machines = [
    ...new Set(
      row.locations.filter((l) => l.checkout || l.worktrees.length > 0).map((l) => l.host.name),
    ),
  ];
  const activity = projectActivity(row);
  return (
    <li>
      <Link to={projectPath(row.project.id)} state={BACK_STATE} className="tap block py-3">
        <span className="block truncate font-medium">{row.project.name}</span>
        <span className="block truncate text-xs text-muted">
          {repoLabel(row.project.repoIdentity)}
        </span>
        <span className="block truncate text-xs text-muted">
          {machines.length ? machines.join(", ") : "No checkout"}
          {activity ? ` · ${formatRelative(activity)}` : ""}
        </span>
      </Link>
    </li>
  );
}

function ProjectMissing() {
  return (
    <Screen title="Project" back={{ label: "Projects", to: "/projects" }}>
      <EmptyState
        icon={<SearchX className="size-8" />}
        title="Project not found"
        description="It may have been removed, or this link is from another coordinator."
        action={{ label: "Back to projects", to: "/projects" }}
      />
    </Screen>
  );
}

export function ProjectView({ projectId }: { projectId: string }) {
  const state = useCatalog();
  const hydrated = useSyncStore((s) => s.hydrated);
  const back = useBackTo("/projects");
  const launch = useLaunch();
  const navigate = useNavigate();
  const project = state.projects[projectId];
  const row = useMemo(
    () => projectIndex(state, null, "").find((r) => r.project.id === projectId),
    [state, projectId],
  );
  if (!project)
    return hydrated ? (
      <ProjectMissing />
    ) : (
      <Screen title="Project">
        <LoadingState label="Loading project…" />
      </Screen>
    );
  const active = isActiveProject(project);
  const unstarted = Object.values(state.issues)
    .filter(
      (i) =>
        i.projectId === projectId &&
        i.branch === null &&
        i.branches.length === 0 &&
        i.workspaceId === null &&
        i.pullRequest?.state !== "MERGED",
    )
    .sort((a, b) => a.number - b.number);
  return (
    <Screen
      title={project.name}
      tabBar="hidden"
      subtitle={repoLabel(project.repoIdentity)}
      back={{ label: "Projects", onBack: back }}
    >
      <div className="space-y-5 px-screen py-3">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {active && (
            <Button size="sm" variant="primary" onClick={() => launch({ projectId })}>
              New session
            </Button>
          )}
          {active && (
            <Button
              size="sm"
              onClick={() =>
                navigate("/code", {
                  state: { newSession: true, mode: "issue", projectId, browseRepository: true },
                })
              }
            >
              Browse issues
            </Button>
          )}
        </div>
        {!active && (
          <p className="text-sm text-muted">
            This previous project is not connected to the catalog. Its history is kept, but new work
            is unavailable.
          </p>
        )}
        {!row || row.locations.length === 0 ? (
          <EmptyState
            title="No checkout yet"
            action={{ label: "Prepare checkout", to: manageLink(projectId) }}
          />
        ) : (
          row.locations.map((location) => (
            <Location
              key={`${location.host.id}:${location.checkout?.id ?? ""}`}
              project={project}
              location={location}
            />
          ))
        )}
        {active && unstarted.length > 0 && <Issues issues={unstarted} />}
        <div className="flex flex-wrap gap-4 border-t border-border pt-4 text-sm">
          <TextLink to="/board">Board</TextLink>
          <TextLink to={manageLink(projectId)}>Manage project</TextLink>
        </div>
      </div>
    </Screen>
  );
}

function Issues({ issues }: { issues: TrackedIssue[] }) {
  const navigate = useNavigate();
  return (
    <section aria-label="Issues not started">
      <h2 className="text-sm font-semibold">Issues not started</h2>
      <ul className="divide-y divide-border">
        {issues.map((issue) => (
          <li key={issue.id} className="flex min-w-0 items-center gap-2 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate">
              #{issue.number} {issue.title}
            </span>
            <Button
              size="sm"
              onClick={() =>
                navigate("/code", {
                  state: {
                    newSession: true,
                    mode: "issue",
                    projectId: issue.projectId,
                    issue: { kind: "tracked", id: issue.id },
                  },
                })
              }
            >
              Start from issue
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function hostNote(host: LocationRow["host"]): string {
  if (host.revokedAt) return "removed";
  return host.connectivity === "connected" ? "" : "offline";
}

function Location({ project, location }: { project: Project; location: LocationRow }) {
  const launch = useLaunch();
  const { host, checkout, worktrees } = location;
  const note = hostNote(host);
  const active = isActiveProject(project);
  return (
    <section aria-label={`${host.name}${checkout ? ` ${checkout.path}` : ""}`}>
      <h2 className="text-sm font-semibold">
        {host.name}
        {note && <span className="font-normal text-warning"> · {note}</span>}
      </h2>
      {checkout && (
        <p className="truncate font-mono text-xs text-muted" dir="rtl" title={checkout.path}>
          <bdi dir="ltr">{checkout.path}</bdi>
        </p>
      )}
      {!checkout && active && !host.revokedAt && (
        <div className="py-2">
          <CheckoutPrepare project={project} host={host} hasCheckout={false} attachFallback />
        </div>
      )}
      {checkout && worktrees.length === 0 && (
        <div className="flex flex-wrap items-center gap-2 py-2 text-sm text-muted">
          No worktrees reported.
          {active && (
            <Button
              size="sm"
              onClick={() =>
                launch({ projectId: project.id, hostId: host.id, checkoutId: checkout.id })
              }
            >
              New session here
            </Button>
          )}
        </div>
      )}
      <ul className="divide-y divide-border">
        {worktrees.map((w) => (
          <WorktreeItem key={w.workspace.id} project={project} row={w} />
        ))}
      </ul>
    </section>
  );
}

function pullRequestText(row: WorktreeRow): string | null {
  const pr = row.branch?.pullRequest;
  const github = row.workspace.github;
  if (!pr) {
    return github && github.status !== "ready" ? "Pull request status unavailable" : null;
  }
  const failed = github?.checks.filter((c) => c.bucket === "fail" || c.bucket === "cancel").length;
  const pending = github?.checks.filter((c) => c.bucket === "pending").length;
  const checks = failed
    ? `, ${failed} failed check${failed === 1 ? "" : "s"}`
    : pending
      ? ", checks running"
      : github?.checks.length
        ? ", checks passing"
        : "";
  const stale = github && github.status !== "ready" ? " (may be out of date)" : "";
  return `PR #${pr.number} ${pr.state.toLowerCase()}${checks}${stale}`;
}

const branchName = (row: WorktreeRow) => row.workspace.branch ?? "(detached HEAD)";

function facts(row: WorktreeRow): string {
  const issue = row.branch?.issue;
  return [
    row.workspace.provenance === "main" ? "Main checkout" : null,
    gitSummary(row.workspace),
    issue ? `#${issue.number}` : null,
    pullRequestText(row),
    formatRelative(worktreeActivity(row)),
  ]
    .filter(Boolean)
    .join(" · ");
}

function WorktreeItem({ project, row }: { project: Project; row: WorktreeRow }) {
  const launch = useLaunch();
  const { workspace, primary } = row;
  return (
    <li className="min-w-0 py-2 text-sm">
      <Link
        to={worktreeRoute(project.id, workspace.id)}
        state={BACK_STATE}
        className="tap flex items-center break-all font-mono font-medium"
      >
        {branchName(row)}
      </Link>
      <p className="text-xs text-muted">{facts(row)}</p>
      {primary ? (
        <Link
          to={sessionPath(primary.id)}
          state={BACK_STATE}
          className="tap flex items-center text-accent"
        >
          {primary.title}
        </Link>
      ) : (
        isActiveProject(project) && (
          <Button
            size="sm"
            onClick={() =>
              launch({
                projectId: project.id,
                hostId: workspace.hostId,
                checkoutId: workspace.checkoutId,
                workspaceId: workspace.id,
              })
            }
          >
            New session here
          </Button>
        )
      )}
    </li>
  );
}

/** Archived sessions of a worktree: the synced ones plus a page of the archive. */
function useArchived(workspaceId: string): Session[] {
  const sessions = useSyncStore((s) => s.sessions);
  const [fetched, setFetched] = useState<Session[]>([]);
  useEffect(() => {
    setFetched([]);
    const controller = new AbortController();
    codeApi.listArchived({ limit: 100 }, controller.signal).then(
      (list) => {
        if (!controller.signal.aborted && Array.isArray(list))
          setFetched(list.filter((s) => s.workspaceId === workspaceId));
      },
      // The synced sessions still show without the archive page.
      () => {},
    );
    return () => controller.abort();
  }, [workspaceId]);
  return useMemo(() => {
    const byId = new Map(fetched.map((s) => [s.id, s]));
    for (const s of Object.values(sessions)) if (s.workspaceId === workspaceId) byId.set(s.id, s);
    return [...byId.values()].sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
  }, [fetched, sessions, workspaceId]);
}

function SessionLinks({ label, sessions }: { label: string; sessions: Session[] }) {
  if (sessions.length === 0) return null;
  return (
    <section aria-label={label}>
      <h2 className="text-sm font-semibold">{label}</h2>
      <ul>
        {sessions.map((s) => (
          <li key={s.id} className="text-sm">
            <Link to={sessionPath(s.id)} state={BACK_STATE} className="tap block text-accent">
              {s.title}
            </Link>
            <span className="text-xs text-muted">{formatRelative(s.lastActivityAt)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function WorktreeView({
  projectId,
  workspaceId,
}: {
  projectId: string;
  workspaceId: string;
}) {
  const state = useCatalog();
  const hydrated = useSyncStore((s) => s.hydrated);
  const back = useBackTo(projectPath(projectId));
  const launch = useLaunch();
  const project = state.projects[projectId];
  const row = useMemo(
    () => worktreeDetail(state, projectId, workspaceId),
    [state, projectId, workspaceId],
  );
  const all = useArchived(workspaceId);
  const archived = all.filter((s) => s.archivedAt !== null && s.projectId === projectId);
  if (!hydrated && !row)
    return (
      <Screen title="Worktree">
        <LoadingState label="Loading worktree…" />
      </Screen>
    );
  if (!project) return <ProjectMissing />;
  const screenBack = { label: project.name, onBack: back };
  if (!row)
    return (
      <Screen title={project.name} back={screenBack}>
        <div className="space-y-4 px-screen py-3">
          <EmptyState
            title="Worktree no longer available"
            description={project.name}
            action={{ label: "Back to project", to: projectPath(projectId) }}
          />
          <SessionLinks label="Archived sessions" sessions={archived} />
        </div>
      </Screen>
    );
  const { workspace, primary, others } = row;
  const host = state.hosts[workspace.hostId];
  const pr = row.branch?.pullRequest;
  const issue = row.branch?.issue;
  const launchHere = () =>
    launch({
      projectId,
      hostId: workspace.hostId,
      checkoutId: workspace.checkoutId,
      workspaceId: workspace.id,
    });
  return (
    <Screen title={branchName(row)} subtitle={project.name} back={screenBack} tabBar="hidden">
      <div className="space-y-5 px-screen py-3">
        <div className="space-y-1 text-sm">
          <p>
            {host?.name ?? "Removed host"}
            {host && hostNote(host) && <span className="text-warning"> · {hostNote(host)}</span>}
          </p>
          <p className="break-all font-mono text-xs text-muted">{workspace.path}</p>
          <p className="text-muted">{facts(row)}</p>
          {workspace.landedNote && <p className="text-muted">{workspace.landedNote}</p>}
          {workspace.setup.state === "failed" && <p className="text-danger">Setup failed</p>}
          {issue && (
            <p>
              Issue #{issue.number} {issue.title}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {isActiveProject(project) && (
            <Button size="sm" variant={primary ? "secondary" : "primary"} onClick={launchHere}>
              {primary ? "Start another" : "New session here"}
            </Button>
          )}
          {primary && (
            <>
              <TextLink to={`${sessionPath(primary.id)}?tab=changes`} state={BACK_STATE}>
                Review changes
              </TextLink>
              <TextLink to={`${sessionPath(primary.id)}?tab=files`} state={BACK_STATE}>
                Files
              </TextLink>
            </>
          )}
          {pr && (
            <a href={pr.url} target="_blank" rel="noreferrer" className="text-accent">
              Pull request #{pr.number}
            </a>
          )}
          <TextLink to={manageLink(projectId)}>Manage worktrees</TextLink>
        </div>
        <SessionLinks label="Current session" sessions={primary ? [primary] : []} />
        <SessionLinks label="Other sessions" sessions={others} />
        <SessionLinks label="Subagents" sessions={row.branch?.subagents ?? []} />
        <SessionLinks label="Archived sessions" sessions={archived} />
      </div>
    </Screen>
  );
}
