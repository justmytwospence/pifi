/**
 * Typed wrappers over the coordinator's documented REST API (packages/protocol, routes/*).
 * Everything here goes through the coordinator; nothing talks to a host, spawns pi or runs git.
 */
import type { PifiClient } from "./client.ts";
import type {
  AttentionItem,
  Host,
  MeResponse,
  NowResponse,
  OpenBranchResult,
  Priority,
  Profile,
  Project,
  PromptMode,
  Scope,
  Session,
  Task,
  TaskState,
  TerminalLoginClaim,
  TerminalLoginStart,
  TrackedIssue,
  Workspace,
} from "./types.ts";

// ---- unauthenticated ---------------------------------------------------------------------------

export async function getHealth(client: PifiClient, signal?: AbortSignal): Promise<boolean> {
  const body = await client.request<string>("GET", "/healthz", { parse: "text", signal });
  try {
    return (JSON.parse(body) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

export function startTerminalLogin(client: PifiClient, name: string, signal?: AbortSignal) {
  return client.post<TerminalLoginStart>("/api/auth/terminal/start", { name }, signal);
}

export function claimTerminalLogin(client: PifiClient, userCode: string, pollToken: string, signal?: AbortSignal) {
  return client.post<TerminalLoginClaim>("/api/auth/terminal/claim", { userCode, pollToken }, signal);
}

// ---- reads ------------------------------------------------------------------------------------

export const getMe = (client: PifiClient, signal?: AbortSignal) => client.get<MeResponse>("/api/me", undefined, signal);

export interface ListSessionsOptions {
  /** `only`: just archived sessions. Default: unarchived sessions. */
  archived?: "only";
  projectId?: string;
  hostId?: string;
  q?: string;
  limit?: number;
}

export function listSessions(client: PifiClient, opts: ListSessionsOptions = {}, signal?: AbortSignal) {
  return client.get<Session[]>(
    "/api/sessions",
    {
      // The coordinator only accepts the literal string "true" here.
      topLevel: "true",
      archived: opts.archived,
      projectId: opts.projectId,
      hostId: opts.hostId,
      q: opts.q,
      limit: opts.limit ?? 500,
    },
    signal,
  );
}

export const getSession = (client: PifiClient, id: string, signal?: AbortSignal) =>
  client.get<Session>(`/api/sessions/${encodeURIComponent(id)}`, undefined, signal);

export const listAttention = (client: PifiClient, signal?: AbortSignal) =>
  client.get<AttentionItem[]>("/api/attention", undefined, signal);

export function listTasks(
  client: PifiClient,
  opts: { states?: readonly TaskState[]; projectId?: string } = {},
  signal?: AbortSignal,
) {
  return client.get<Task[]>(
    "/api/tasks",
    { state: opts.states ? [...opts.states] : undefined, projectId: opts.projectId },
    signal,
  );
}

export const getNow = (client: PifiClient, signal?: AbortSignal) =>
  client.get<NowResponse>("/api/now", undefined, signal);
export const listHosts = (client: PifiClient, signal?: AbortSignal) =>
  client.get<Host[]>("/api/hosts", undefined, signal);
export const listProjects = (client: PifiClient, signal?: AbortSignal) =>
  client.get<Project[]>("/api/projects", undefined, signal);
export const listProfiles = (client: PifiClient, signal?: AbortSignal) =>
  client.get<Profile[]>("/api/profiles", undefined, signal);
export const listScopes = (client: PifiClient, signal?: AbortSignal) =>
  client.get<Scope[]>("/api/scopes", undefined, signal);
export const listIssues = (client: PifiClient, signal?: AbortSignal) =>
  client.get<TrackedIssue[]>("/api/issues", undefined, signal);

export function listWorkspaces(client: PifiClient, opts: { projectId?: string } = {}, signal?: AbortSignal) {
  return client.get<Workspace[]>("/api/workspaces", { projectId: opts.projectId }, signal);
}

// ---- session actions --------------------------------------------------------------------------

const sessionPath = (id: string, action: string) => `/api/sessions/${encodeURIComponent(id)}/${action}`;

export const resumeSession = (client: PifiClient, id: string) => client.post<Session>(sessionPath(id, "resume"));
export const stopSession = (client: PifiClient, id: string) => client.post<Session>(sessionPath(id, "stop"));
export const archiveSession = (client: PifiClient, id: string) => client.post<Session>(sessionPath(id, "archive"));
export const unarchiveSession = (client: PifiClient, id: string) => client.post<Session>(sessionPath(id, "unarchive"));

/** Interrupt the current turn; the session stays alive. */
export const abortSession = (client: PifiClient, id: string, clearQueue = false) =>
  client.post<{ ok: boolean }>(sessionPath(id, "abort"), { clearQueue });

export async function promptSession(client: PifiClient, id: string, text: string, mode: PromptMode = "prompt") {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("A prompt cannot be empty.");
  return client.post<unknown>(sessionPath(id, "prompt"), { text: trimmed, mode });
}

// ---- attention --------------------------------------------------------------------------------

export const acknowledgeAttention = (client: PifiClient, id: string) =>
  client.post<AttentionItem>(`/api/attention/${encodeURIComponent(id)}/acknowledge`);
export const dismissAttention = (client: PifiClient, id: string) =>
  client.post<AttentionItem>(`/api/attention/${encodeURIComponent(id)}/dismiss`);

// ---- tasks ------------------------------------------------------------------------------------

export const moveTask = (client: PifiClient, id: string, to: TaskState) =>
  client.post<Task>(`/api/tasks/${encodeURIComponent(id)}/move`, { to });
export const runTaskNow = (client: PifiClient, id: string) =>
  client.post<{ task: Task }>(`/api/tasks/${encodeURIComponent(id)}/run-now`);
/** `onRunning` says what happens to a live run: leave its session to you (`pause`) or stop it (`stop`). */
export const cancelTask = (client: PifiClient, id: string, onRunning?: "pause" | "stop") =>
  client.post<Task>(`/api/tasks/${encodeURIComponent(id)}/cancel`, onRunning ? { onRunning } : {});
/** Only Backlog or Canceled tasks can be deleted. */
export const deleteTask = (client: PifiClient, id: string) =>
  client.delete<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(id)}`);

export const PRIORITY_LABELS = ["Urgent", "High", "Normal", "Low"] as const;

export interface CreateTaskInput {
  projectId: string;
  title?: string;
  githubIssueUrl?: string;
  objective?: string;
  /** One criterion per line, or an already split list. */
  acceptanceCriteria?: string | readonly string[];
  priority?: Priority;
  state?: "backlog" | "ready";
  hostId?: string;
  profileId?: string;
}

export type CreateTaskErrors = Partial<
  Record<"projectId" | "title" | "githubIssueUrl" | "objective" | "acceptanceCriteria", string>
>;

const ISSUE_URL = /^https:\/\/([^/:?#\s]+)\/([^/\s]+)\/([^/\s]+)\/issues\/([1-9][0-9]*)$/i;

/** Normalizes a pasted GitHub issue URL the way the coordinator expects it, or returns null. */
export function normalizeGithubIssueUrl(raw: string): string | null {
  const stripped = raw
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
  const m = ISSUE_URL.exec(stripped);
  if (!m) return null;
  const host = m[1]!.toLowerCase();
  if (host === "www.github.com") return null;
  return `https://${host}/${m[2]}/${m[3]}/issues/${Number(m[4])}`;
}

export function parseCriteria(value: string | readonly string[] | undefined): string[] {
  const lines = typeof value === "string" ? value.split(/\r?\n/) : [...(value ?? [])];
  return lines.map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "").trim()).filter(Boolean);
}

/**
 * The coordinator's rules for CreateTaskRequest: a title (at most 300 characters) or a GitHub issue URL;
 * an issue import reads its objective and acceptance from the issue, so those stay empty.
 */
export function validateCreateTask(input: CreateTaskInput): CreateTaskErrors {
  const errors: CreateTaskErrors = {};
  if (!input.projectId) errors.projectId = "Choose a project.";
  const title = (input.title ?? "").trim();
  const issueRaw = (input.githubIssueUrl ?? "").trim();
  if (issueRaw) {
    if (!normalizeGithubIssueUrl(issueRaw)) {
      errors.githubIssueUrl = "Use a link like https://github.com/owner/repo/issues/123.";
    }
    if ((input.objective ?? "").trim()) {
      errors.objective = "Issue imports use the issue as the objective. Leave this empty.";
    }
    if (parseCriteria(input.acceptanceCriteria).length > 0) {
      errors.acceptanceCriteria = "Issue imports read acceptance from the issue. Leave this empty.";
    }
  } else if (!title) {
    errors.title = "Enter a title, or paste a GitHub issue URL.";
  }
  if (title.length > 300) errors.title = "Titles are limited to 300 characters.";
  return errors;
}

export class TaskValidationError extends Error {
  readonly errors: CreateTaskErrors;
  constructor(errors: CreateTaskErrors) {
    super(Object.values(errors)[0] ?? "Invalid task");
    this.name = "TaskValidationError";
    this.errors = errors;
  }
}

/** The POST /api/tasks body for a form submission. */
export function buildCreateTaskBody(input: CreateTaskInput): Record<string, unknown> {
  const errors = validateCreateTask(input);
  if (Object.keys(errors).length > 0) throw new TaskValidationError(errors);
  const title = (input.title ?? "").trim();
  const issue = (input.githubIssueUrl ?? "").trim() ? normalizeGithubIssueUrl(input.githubIssueUrl!) : null;
  const body: Record<string, unknown> = {
    projectId: input.projectId,
    priority: input.priority ?? 2,
    state: input.state ?? "backlog",
  };
  if (issue) {
    body.githubIssueUrl = issue;
    if (title) body.title = title;
  } else {
    body.title = title;
    const objective = (input.objective ?? "").trim();
    if (objective) body.objective = objective;
    const criteria = parseCriteria(input.acceptanceCriteria);
    if (criteria.length > 0) body.acceptanceCriteria = criteria;
  }
  const policy: Record<string, string> = {};
  if (input.hostId) policy.hostId = input.hostId;
  if (input.profileId) policy.profileId = input.profileId;
  if (Object.keys(policy).length > 0) body.policy = policy;
  return body;
}

export async function createTask(client: PifiClient, input: CreateTaskInput): Promise<Task> {
  return client.post<Task>("/api/tasks", buildCreateTaskBody(input));
}

// ---- branches and issues ----------------------------------------------------------------------

export interface OpenBranchInput {
  projectId: string;
  branch: string;
  hostId?: string;
  base?: string;
  profileId?: string;
  scopeId?: string;
  prompt?: string;
  title?: string;
}

export interface OpenedSession extends OpenBranchResult {
  /** 202 when a new session was started, 200 when the branch's existing primary session was returned. */
  status: number;
}

export function buildOpenBranchBody(input: OpenBranchInput): Record<string, unknown> {
  const branch = input.branch.trim();
  if (!branch) throw new Error("A branch name is required.");
  const body: Record<string, unknown> = { projectId: input.projectId, branch };
  const optional: [string, string | undefined][] = [
    ["hostId", input.hostId],
    ["base", input.base?.trim()],
    ["profileId", input.profileId],
    ["scopeId", input.scopeId],
    ["prompt", input.prompt?.trim()],
    ["title", input.title?.trim()],
  ];
  for (const [key, value] of optional) if (value) body[key] = value;
  return body;
}

/** One action: find or create the branch's worktree and primary session. The coordinator picks the host when none is given. */
export async function openBranch(client: PifiClient, input: OpenBranchInput): Promise<OpenedSession> {
  const result = await client.post<OpenBranchResult>("/api/branches/open", buildOpenBranchBody(input));
  return { ...result, status: result.created ? 202 : 200 };
}

export async function openIssue(
  client: PifiClient,
  issueId: string,
  opts: { hostId?: string; scopeId?: string; prompt?: string; profileId?: string } = {},
): Promise<OpenedSession> {
  const body: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts)) if (v) body[k] = v;
  const result = await client.post<OpenBranchResult>(`/api/issues/${encodeURIComponent(issueId)}/open`, body);
  return { ...result, status: result.created ? 202 : 200 };
}

/**
 * Poll until a (new) session reports `terminal: true`, so `pifi tui` has something to attach to.
 * Returns false when it fails or the deadline passes.
 */
export async function waitForTerminal(
  client: PifiClient,
  sessionId: string,
  opts: { timeoutMs?: number; intervalMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<boolean> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const deadline = now() + (opts.timeoutMs ?? 20_000);
  for (;;) {
    const session = await getSession(client, sessionId);
    if (session.terminal === true) return true;
    if (session.runtime === "failed" || session.runtime === "stopped") return false;
    if (now() >= deadline) return false;
    await sleep(opts.intervalMs ?? 1000);
  }
}
