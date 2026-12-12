/**
 * View models: joins across sessions, projects, workspaces, hosts, scopes, tasks and attention,
 * plus the filters and groupings the commands show. No Raycast imports.
 */
import { truncate } from "./format.ts";
import { isLiveRuntime, issueBranchSet, sessionScopeReason, type IssueBranchSet } from "./scopes.ts";
import type {
  AttentionItem,
  Host,
  NowResponse,
  Project,
  Scope,
  Session,
  Task,
  TaskState,
  TrackedIssue,
  Workspace,
} from "./types.ts";

/** Attention reasons that mean a question is waiting for an answer. */
export const INPUT_REASONS: readonly AttentionItem["reason"][] = ["needs_input", "unsupported_interaction"];

const SEVERITY_RANK: Record<AttentionItem["severity"], number> = { critical: 0, warning: 1, info: 2 };

function byName<T extends { name: string }>(a: T, b: T): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}

export const sortProjects = (projects: readonly Project[]): Project[] => [...projects].sort(byName);
export const sortHostsByName = (hosts: readonly Host[]): Host[] => [...hosts].sort(byName);

// ---- sessions ---------------------------------------------------------------------------------

export interface SessionContext {
  projects: readonly Project[];
  workspaces: readonly Workspace[];
  hosts: readonly Host[];
  scopes: readonly Scope[];
  attention: readonly AttentionItem[];
  issues: readonly TrackedIssue[];
}

export interface SessionRow {
  session: Session;
  projectName: string | null;
  branch: string | null;
  hostName: string | null;
  workspace: Workspace | null;
  scopeIds: string[];
  scopeNames: string[];
  attention: AttentionItem[];
  needsInput: boolean;
}

export type SessionFilter = "active" | "needs-input" | "all" | "archived" | `scope:${string}`;

export const SESSION_FILTER_LABEL: Record<"active" | "needs-input" | "all" | "archived", string> = {
  active: "Active",
  "needs-input": "Needs Input",
  all: "All",
  archived: "Archived",
};

export function scopeFilterId(filter: SessionFilter): string | null {
  return filter.startsWith("scope:") ? filter.slice("scope:".length) : null;
}

/** Open attention items by session id. */
export function attentionBySession(items: readonly AttentionItem[]): Map<string, AttentionItem[]> {
  const map = new Map<string, AttentionItem[]>();
  for (const item of items) {
    if (item.resolvedAt || !item.sessionId) continue;
    const list = map.get(item.sessionId);
    if (list) list.push(item);
    else map.set(item.sessionId, [item]);
  }
  return map;
}

export function buildSessionRows(sessions: readonly Session[], ctx: SessionContext): SessionRow[] {
  const projects = new Map(ctx.projects.map((p) => [p.id, p]));
  const hosts = new Map(ctx.hosts.map((h) => [h.id, h]));
  const workspaces = new Map(ctx.workspaces.map((w) => [w.id, w]));
  const attention = attentionBySession(ctx.attention);
  const issueSets = new Map<string, IssueBranchSet | null>(
    ctx.scopes.map((scope) => [scope.id, issueBranchSet(scope, ctx.issues)]),
  );

  const rows = sessions.map((session): SessionRow => {
    const workspace = session.workspaceId ? (workspaces.get(session.workspaceId) ?? null) : null;
    const projectId = session.projectId ?? workspace?.projectId ?? null;
    const scopes = ctx.scopes.filter(
      (scope) => sessionScopeReason(scope, session, workspaces, issueSets.get(scope.id)) !== null,
    );
    const items = attention.get(session.id) ?? [];
    return {
      session,
      projectName: projectId ? (projects.get(projectId)?.name ?? null) : null,
      branch: workspace?.branch ?? null,
      hostName: hosts.get(session.hostId)?.name ?? null,
      workspace,
      scopeIds: scopes.map((s) => s.id),
      scopeNames: scopes.map((s) => s.name),
      attention: items,
      needsInput: session.archivedAt === null && (isWaiting(session) || items.length > 0),
    };
  });
  return rows.sort((a, b) => b.session.lastActivityAt.localeCompare(a.session.lastActivityAt));
}

export function filterSessionRows(rows: readonly SessionRow[], filter: SessionFilter): SessionRow[] {
  const scopeId = scopeFilterId(filter);
  if (scopeId) return rows.filter((r) => r.session.archivedAt === null && r.scopeIds.includes(scopeId));
  switch (filter) {
    case "active":
      return rows.filter((r) => r.session.archivedAt === null && r.session.runtime !== "stopped");
    case "needs-input":
      return rows.filter((r) => r.needsInput);
    case "archived":
      return rows.filter((r) => r.session.archivedAt !== null);
    default:
      return rows.filter((r) => r.session.archivedAt === null);
  }
}

export interface RowGroup<T> {
  title: string;
  rows: T[];
}

/** Needs Input first, then live sessions, then the rest; each newest activity first. */
export function groupSessionRows(rows: readonly SessionRow[], filter: SessionFilter): RowGroup<SessionRow>[] {
  if (filter === "archived") return rows.length ? [{ title: "Archived", rows: [...rows] }] : [];
  const needs = rows.filter((r) => r.needsInput);
  const rest = rows.filter((r) => !r.needsInput);
  const live = rest.filter((r) => isLiveRuntime(r.session.runtime));
  const other = rest.filter((r) => !isLiveRuntime(r.session.runtime));
  return [
    { title: "Needs Input", rows: needs },
    { title: "Live", rows: live },
    { title: "Inactive", rows: other },
  ].filter((g) => g.rows.length > 0);
}

export function sessionSearchKeywords(row: SessionRow): string[] {
  return [
    row.session.id,
    row.session.subtitle,
    row.projectName,
    row.branch,
    row.hostName,
    row.session.runtime,
    ...row.scopeNames,
  ].filter((k): k is string => !!k);
}

export function queueCounts(session: Pick<Session, "queue">): { steering: number; followUp: number } {
  return { steering: session.queue?.steering?.length ?? 0, followUp: session.queue?.followUp?.length ?? 0 };
}

/** The markdown body of the detail pane. */
export function sessionDetailMarkdown(row: SessionRow, maxChars = 1800): string {
  const { session } = row;
  const lines = [`# ${session.title || "Untitled session"}`];
  if (session.subtitle) lines.push(`_${session.subtitle}_`);
  if (row.attention.length > 0) {
    lines.push("", ...row.attention.map((a) => `> **${a.reason.replace(/_/g, " ")}:** ${a.summary}`));
  }
  if (session.runtimeDetail) lines.push("", `**Status:** ${session.runtimeDetail}`);
  lines.push("", "## Last reply", "");
  lines.push(session.lastAssistantText?.trim() ? truncate(session.lastAssistantText, maxChars) : "_No reply yet._");
  return lines.join("\n");
}

export function sessionTitle(row: SessionRow): string {
  return row.session.title || row.branch || row.session.id;
}

// ---- attention --------------------------------------------------------------------------------

export interface AttentionRow {
  /** The coordinator's item, or null for a session that waits for input without one. */
  item: AttentionItem | null;
  session: Session | null;
  task: Task | null;
  projectName: string | null;
  branch: string | null;
  title: string;
  summary: string;
  severity: AttentionItem["severity"];
  reason: AttentionItem["reason"];
  createdAt: string;
}

export interface AttentionContext {
  sessions: readonly Session[];
  tasks: readonly Task[];
  projects: readonly Project[];
  workspaces: readonly Workspace[];
}

/**
 * Open attention items joined with their session and task, plus live sessions that wait for input
 * without an item. Critical first, unacknowledged before acknowledged, newest first.
 */
export function buildAttentionRows(items: readonly AttentionItem[], ctx: AttentionContext): AttentionRow[] {
  const sessions = new Map(ctx.sessions.map((s) => [s.id, s]));
  const tasks = new Map(ctx.tasks.map((t) => [t.id, t]));
  const projects = new Map(ctx.projects.map((p) => [p.id, p]));
  const workspaces = new Map(ctx.workspaces.map((w) => [w.id, w]));
  const open = items.filter((i) => !i.resolvedAt);

  const place = (session: Session | null, task: Task | null, projectId: string | null) => {
    const ws = session?.workspaceId ? workspaces.get(session.workspaceId) : undefined;
    const pid = projectId ?? session?.projectId ?? ws?.projectId ?? task?.projectId ?? null;
    return { projectName: pid ? (projects.get(pid)?.name ?? null) : null, branch: ws?.branch ?? null };
  };

  const rows: AttentionRow[] = open.map((item) => {
    const session = item.sessionId ? (sessions.get(item.sessionId) ?? null) : null;
    const task = item.taskId ? (tasks.get(item.taskId) ?? null) : null;
    return {
      item,
      session,
      task,
      ...place(session, task, item.projectId),
      title: session?.title || task?.title || item.summary,
      summary: item.summary,
      severity: item.severity,
      reason: item.reason,
      createdAt: item.createdAt,
    };
  });

  const covered = new Set(open.map((i) => i.sessionId).filter((id): id is string => !!id));
  for (const s of ctx.sessions) {
    if (!isWaiting(s) || s.archivedAt || covered.has(s.id)) continue;
    rows.push({
      item: null,
      session: s,
      task: null,
      ...place(s, null, null),
      title: s.title || s.id,
      summary:
        s.runtime === "waiting_input"
          ? s.runtimeDetail || "Waiting for your input"
          : s.terminalWait?.message || "Waiting in the terminal",
      severity: "warning",
      reason: "needs_input",
      createdAt: s.lastActivityAt,
    });
  }

  return rows.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      Number(!!a.item?.acknowledgedAt) - Number(!!b.item?.acknowledgedAt) ||
      b.createdAt.localeCompare(a.createdAt),
  );
}

/** Waiting on you: a question PiFi shows as a card, or a wait in Pi's terminal that has none. */
export function isWaiting(s: Pick<Session, "runtime" | "terminalWait">): boolean {
  return s.runtime === "waiting_input" || (isLiveRuntime(s.runtime) && !!s.terminalWait);
}

/**
 * The menu bar's number: open attention items plus waiting sessions that have none,
 * so a question is not counted twice.
 */
export function attentionCount(
  items: readonly AttentionItem[],
  sessions: readonly Pick<Session, "id" | "runtime" | "archivedAt" | "terminalWait">[],
): number {
  const open = items.filter((i) => !i.resolvedAt);
  const covered = new Set(open.map((i) => i.sessionId).filter((id): id is string => !!id));
  const waiting = sessions.filter((s) => isWaiting(s) && !s.archivedAt && !covered.has(s.id)).length;
  return open.length + waiting;
}

// ---- tasks ------------------------------------------------------------------------------------

export const BOARD_STATES: readonly TaskState[] = ["in_progress", "review", "ready", "backlog"];

export type TaskFilter = "open" | "now" | "done" | "canceled";

export const TASK_FILTER_LABEL: Record<TaskFilter, string> = {
  open: "Board",
  now: "Now",
  done: "Done",
  canceled: "Canceled",
};

export interface TaskRow {
  task: Task;
  projectName: string | null;
  running: boolean;
  /** The reason a queued task is not running yet. */
  waiting: string | null;
  sessionId: string | null;
}

export function buildTaskRows(
  tasks: readonly Task[],
  projects: readonly Project[],
  now: NowResponse | null,
): TaskRow[] {
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const running = new Map((now?.running ?? []).map((r) => [r.taskId, r]));
  const queued = new Map((now?.queued ?? []).map((q) => [q.taskId, q]));
  return tasks.map((task) => {
    const run = running.get(task.id);
    const q = queued.get(task.id);
    return {
      task,
      projectName: names.get(task.projectId) ?? null,
      running: !!run,
      waiting: q ? (q.eligibility.eligible ? "Starting soon" : q.eligibility.message) : null,
      sessionId: run?.sessionId ?? task.sessionId ?? null,
    };
  });
}

/** The moves the board offers from a state; the coordinator still validates each one. */
export function taskMoves(state: TaskState): TaskState[] {
  if (state === "backlog") return ["ready"];
  if (state === "ready") return ["backlog"];
  return [];
}

/** Run Now only works from Ready. */
export const canRunNow = (state: TaskState): boolean => state === "ready";

/** Backlog, Ready, In Progress and Review tasks can be canceled. */
export const canCancel = (state: TaskState): boolean => state !== "done" && state !== "canceled";

/** Urgent first (priority 0), then board position, then newest. */
function compareTasks(a: Task, b: Task): number {
  return a.priority - b.priority || a.position - b.position || b.updatedAt.localeCompare(a.updatedAt);
}

export function taskSections(rows: readonly TaskRow[], filter: TaskFilter): RowGroup<TaskRow>[] {
  if (filter === "now") {
    const active = rows.filter((r) => r.running || r.waiting !== null);
    return [
      { title: "Running", rows: active.filter((r) => r.running) },
      { title: "Queued", rows: active.filter((r) => !r.running) },
    ]
      .map((g) => ({ ...g, rows: g.rows.sort((a, b) => compareTasks(a.task, b.task)) }))
      .filter((g) => g.rows.length > 0);
  }
  const states: readonly TaskState[] = filter === "open" ? BOARD_STATES : [filter];
  return states
    .map((state) => ({
      title: stateTitle(state),
      rows: rows.filter((r) => r.task.state === state).sort((a, b) => compareTasks(a.task, b.task)),
    }))
    .filter((g) => g.rows.length > 0);
}

function stateTitle(state: TaskState): string {
  return {
    in_progress: "In Progress",
    review: "Review",
    ready: "Ready",
    backlog: "Backlog",
    done: "Done",
    canceled: "Canceled",
  }[state];
}

// ---- issues -----------------------------------------------------------------------------------

export interface IssueRow {
  issue: TrackedIssue;
  scopeName: string | null;
  projectName: string | null;
  /** The primary session on the issue's worktree, when one exists. */
  sessionId: string | null;
}

export function buildIssueRows(
  issues: readonly TrackedIssue[],
  ctx: { scopes: readonly Scope[]; projects: readonly Project[]; sessions: readonly Session[] },
): IssueRow[] {
  const scopes = new Map(ctx.scopes.map((s) => [s.id, s.name]));
  const projects = new Map(ctx.projects.map((p) => [p.id, p.name]));
  const byWorkspace = new Map<string, Session>();
  for (const s of ctx.sessions) {
    if (!s.workspaceId || s.archivedAt) continue;
    const cur = byWorkspace.get(s.workspaceId);
    if (
      !cur ||
      (s.primary && !cur.primary) ||
      (!!s.primary === !!cur.primary && s.lastActivityAt > cur.lastActivityAt)
    ) {
      byWorkspace.set(s.workspaceId, s);
    }
  }
  return issues
    .map((issue) => ({
      issue,
      scopeName: scopes.get(issue.scopeId) ?? null,
      projectName: projects.get(issue.projectId) ?? null,
      sessionId: issue.workspaceId ? (byWorkspace.get(issue.workspaceId)?.id ?? null) : null,
    }))
    .sort(
      (a, b) =>
        (a.scopeName ?? "").localeCompare(b.scopeName ?? "") ||
        (a.projectName ?? "").localeCompare(b.projectName ?? "") ||
        a.issue.number - b.issue.number,
    );
}

export function issueLabel(issue: Pick<TrackedIssue, "repository" | "number">): string {
  return `${issue.repository}#${issue.number}`;
}

// ---- hosts and forms --------------------------------------------------------------------------

export function sortHosts(hosts: readonly Host[]): Host[] {
  const rank = { connected: 0, reconnecting: 1, unreachable: 2 } as const;
  return [...hosts]
    .filter((h) => !h.revokedAt)
    .sort((a, b) => rank[a.connectivity] - rank[b.connectivity] || a.name.localeCompare(b.name));
}

/** Branch names of a project's checked-out worktrees, for the Start Session suggestions. */
export function branchSuggestions(workspaces: readonly Workspace[], projectId: string | undefined): string[] {
  if (!projectId) return [];
  const names = new Set<string>();
  for (const w of workspaces) if (w.projectId === projectId && !w.archivedAt && w.branch) names.add(w.branch);
  return [...names].sort((a, b) => a.localeCompare(b));
}
