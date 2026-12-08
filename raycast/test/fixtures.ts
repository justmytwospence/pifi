import type { AttentionItem, Host, Project, Scope, Session, Task, TrackedIssue, Workspace } from "../src/lib/types.ts";

export const NOW = Date.parse("2026-01-10T12:00:00.000Z");
export const ago = (ms: number) => new Date(NOW - ms).toISOString();
export const MIN = 60_000;
export const HOUR = 60 * MIN;

export function session(over: Partial<Session> & { id: string }): Session {
  return {
    title: over.id,
    subtitle: null,
    hostId: "host_nuc",
    workspaceId: null,
    projectId: null,
    cwd: "/work",
    runtime: "idle",
    runtimeDetail: null,
    connectivity: "connected",
    taskId: null,
    lastActivityAt: ago(MIN),
    archivedAt: null,
    queue: { steering: [], followUp: [] },
    lastAssistantText: null,
    createdAt: ago(HOUR),
    ...over,
  };
}

export const hosts: Host[] = [
  {
    id: "host_nuc",
    name: "NUC",
    platform: "linux",
    agentVersion: "0.30.0",
    piVersion: "1.0.0",
    piCompatible: true,
    connectivity: "connected",
    lastSeenAt: ago(MIN),
    revokedAt: null,
    createdAt: ago(HOUR),
  },
  {
    id: "host_mbp",
    name: "MacBook-Pro",
    platform: "darwin",
    agentVersion: "0.30.0",
    piVersion: "1.0.0",
    piCompatible: true,
    connectivity: "unreachable",
    lastSeenAt: ago(HOUR),
    revokedAt: null,
    createdAt: ago(HOUR),
  },
  {
    id: "host_old",
    name: "Old",
    platform: "linux",
    agentVersion: "0.1.0",
    piVersion: null,
    piCompatible: false,
    connectivity: "connected",
    lastSeenAt: null,
    revokedAt: ago(HOUR),
    createdAt: ago(HOUR),
  },
];

export const projects: Project[] = [
  { id: "prj_zeta", name: "zeta", defaultProfileId: null, defaultHostId: null },
  { id: "prj_alpha", name: "Alpha", defaultProfileId: null, defaultHostId: "host_nuc" },
  { id: "prj_beta", name: "beta", defaultProfileId: null, defaultHostId: null },
];

export function workspace(over: Partial<Workspace> & { id: string; projectId: string }): Workspace {
  return {
    hostId: "host_nuc",
    path: "/work/" + over.id,
    branch: "main",
    baseBranch: null,
    archivedAt: null,
    git: { dirty: false, changedFiles: 0, ahead: 0, behind: 0, unmerged: false },
    ...over,
  };
}

export const workspaces: Workspace[] = [
  workspace({ id: "ws_a_login", projectId: "prj_alpha", branch: "login-retry" }),
  workspace({ id: "ws_a_main", projectId: "prj_alpha", branch: "main" }),
  workspace({ id: "ws_a_old", projectId: "prj_alpha", branch: "old", archivedAt: ago(HOUR) }),
  workspace({ id: "ws_b_x", projectId: "prj_beta", branch: "x" }),
  workspace({ id: "ws_b_detached", projectId: "prj_beta", branch: null }),
];

export function scope(over: Partial<Scope> & { id: string }): Scope {
  return { name: over.id, mode: "all", projectIds: null, hostIds: null, sessionIds: [], source: null, ...over };
}

export function attention(over: Partial<AttentionItem> & { id: string }): AttentionItem {
  return {
    sessionId: null,
    taskId: null,
    projectId: null,
    reason: "needs_input",
    severity: "warning",
    summary: "Needs you",
    interactionId: null,
    deepLink: "/attention",
    acknowledgedAt: null,
    resolvedAt: null,
    createdAt: ago(MIN),
    ...over,
  };
}

export function task(over: Partial<Task> & { id: string }): Task {
  return {
    projectId: "prj_alpha",
    title: over.id,
    objective: "",
    acceptanceCriteria: [],
    priority: 2,
    position: 0,
    state: "backlog",
    blocked: null,
    policy: { hostId: null, profileId: null },
    currentRunId: null,
    sessionId: null,
    lastActivityAt: ago(MIN),
    createdAt: ago(HOUR),
    updatedAt: ago(MIN),
    ...over,
  };
}

export function issue(over: Partial<TrackedIssue> & { id: string }): TrackedIssue {
  return {
    scopeId: "scp_gh",
    projectId: "prj_alpha",
    repository: "me/alpha",
    number: 1,
    title: "An issue",
    url: "https://github.com/me/alpha/issues/1",
    assignees: [],
    branches: [],
    branch: null,
    workspaceId: null,
    pullRequest: null,
    board: null,
    updatedAt: ago(MIN),
    ...over,
  };
}
