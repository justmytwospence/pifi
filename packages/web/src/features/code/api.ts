import type {
  ActionOutcome,
  CommandView,
  DevicePrompt,
  DiffResult,
  FileEntry,
  GitHubLogs,
  GitHubMergeResult,
  GitHubViewResponse,
  GraphResult,
  GraphScope,
  ImportableSession,
  LogResult,
  McpSignIn,
  ModelStateResult,
  NavigateResult,
  OpenBranchRequest,
  PathsResult,
  Run,
  Session,
  SessionAdaptersResult,
  SessionCompleteResult,
  SessionMcpDetail,
  SessionModel,
  SlashCommand,
  Task,
  ThinkingLevel,
  TreeRow,
  WorkspaceActionRun,
  WorkspaceActionStartBody,
  WorkspaceActionStarted,
  WorkspaceActionsResult,
  WorkspaceSearchResult,
  WorkspaceTools,
  WorkspaceWriteBody,
  WorkspaceWriteResult,
} from "@pifi/protocol";
import { apiDelete, apiGet, apiPost, apiPut } from "../../sync/api";

/** REST calls used by the Code feature (paths match packages/coordinator/src/routes). */

const s = (id: string) => `/api/sessions/${encodeURIComponent(id)}`;
const w = (id: string) => `/api/workspaces/${encodeURIComponent(id)}`;
const t = (id: string) => `/api/tasks/${encodeURIComponent(id)}`;

export type CreateSessionBody = {
  requestId?: string;
  projectId: string;
  workspace:
    | { existingId: string }
    | { checkoutId: string; newBranch: string; base?: string | null };
  profileId?: string | null;
  prompt: string;
  title?: string;
  viewId?: string;
};

export type PromptMode = "prompt" | "steer" | "followUp";

export interface PromptResult {
  ok: boolean;
  clientMessageId: string | null;
  automationActive: boolean;
  result: { disposition: string; view?: CommandView | null } | null;
}

export interface AdapterLogTail {
  text: string;
  size: number;
  truncated: boolean;
  missing: boolean;
}

/** The coordinator's answer to an adapter action: the adapter host's result, if any. */
export interface AdapterActionResult {
  ok: boolean;
  result: { ok: true; outcome?: ActionOutcome } | null;
}

export const codeApi = {
  adapterLog: (id: string, adapterId: string, path: string) =>
    apiGet<AdapterLogTail>(`${s(id)}/adapter-log`, { adapterId, path }),
  get: (id: string, signal?: AbortSignal) => apiGet<Session>(s(id), undefined, signal),
  /** A page of archived top-level sessions, newest first. */
  listArchived: (q: { query?: string; before?: string; limit: number }, signal?: AbortSignal) =>
    apiGet<Session[]>(
      "/api/sessions",
      {
        archived: "only",
        topLevel: "true",
        limit: q.limit,
        q: q.query || undefined,
        before: q.before,
      },
      signal,
    ),
  createSession: (body: CreateSessionBody) => apiPost<Session>("/api/sessions", body),
  /** A project's branch: its primary session, or a new one (and its worktree when needed). */
  openBranch: (body: OpenBranchRequest) =>
    apiPost<{ session: Session; created: boolean }>("/api/branches/open", body),
  setPrimary: (id: string, primary: boolean) => apiPost<Session>(`${s(id)}/primary`, { primary }),
  prompt: (
    id: string,
    body: {
      text: string;
      mode: PromptMode;
      images?: { mimeType: string; data: string }[];
      clientMessageId?: string;
    },
  ) => apiPost<PromptResult>(`${s(id)}/prompt`, body),
  models: (id: string, signal?: AbortSignal) =>
    apiGet<{ models: SessionModel[] }>(`${s(id)}/models`, undefined, signal),
  commands: (id: string, signal?: AbortSignal) =>
    apiGet<{ commands: SlashCommand[] }>(`${s(id)}/commands`, undefined, signal),
  mcp: (id: string) => apiGet<SessionMcpDetail>(`${s(id)}/mcp`),
  mcpAction: (id: string, server: string, verb: "reconnect" | "login") =>
    apiPost<AdapterActionResult>(`${s(id)}/mcp/action`, { server, verb }),
  mcpSignIn: (id: string, server: string) => apiPost<McpSignIn>(`${s(id)}/mcp/signin`, { server }),
  mcpSignInStatus: (id: string, server: string, flowId: string) =>
    apiGet<McpSignIn>(`${s(id)}/mcp/signin/${flowId}`, { server }),
  mcpSignInFinish: (id: string, server: string, flowId: string, redirectUrl: string) =>
    apiPost<McpSignIn>(`${s(id)}/mcp/signin/${flowId}?server=${encodeURIComponent(server)}`, {
      redirectUrl,
    }),
  mcpSignInCancel: (id: string, server: string, flowId: string) =>
    apiDelete<McpSignIn>(`${s(id)}/mcp/signin/${flowId}?server=${encodeURIComponent(server)}`),
  /** The private code of a pending device sign-in: hold it on screen only. */
  devicePrompt: (id: string, interactionId: string, revision: number, signal?: AbortSignal) =>
    apiGet<DevicePrompt | null>(
      `${s(id)}/interactions/${encodeURIComponent(interactionId)}/device-prompt`,
      { revision },
      signal,
    ),
  tree: (id: string) => apiGet<{ rows: TreeRow[] }>(`${s(id)}/tree`),
  branch: (id: string, entryId: string | null, fork: boolean) =>
    apiPost<{ session: Session | null; prefill: string | null }>(`${s(id)}/branch`, {
      entryId,
      fork,
    }),
  cacheAlert: (id: string, enabled: boolean) =>
    apiPost<Session>(`${s(id)}/cache-alert`, { enabled }),
  navigate: (
    id: string,
    body: { entryId: string; summarize: boolean; instructions: string | null },
  ) => apiPost<NavigateResult>(`${s(id)}/navigate`, body),
  reload: (id: string) => apiPost<{ ok: true }>(`${s(id)}/reload`),
  adapters: (id: string, signal?: AbortSignal) =>
    apiGet<SessionAdaptersResult>(`${s(id)}/adapters`, undefined, signal),
  reloadAdapters: (id: string) =>
    apiPost<{ ok: true; generation: string }>(`${s(id)}/adapters/reload`),
  exportFile: (id: string) => apiGet<{ fileName: string; content: string }>(`${s(id)}/export`),
  importable: (hostId: string) =>
    apiGet<(ImportableSession & { importedSessionId: string | null })[]>(
      "/api/sessions/importable",
      { hostId },
    ),
  importSession: (hostId: string, sessionFile: string, projectId: string | null) =>
    apiPost<Session>("/api/sessions/import", { hostId, sessionFile, projectId }),
  complete: (id: string, text: string, signal?: AbortSignal) =>
    apiPost<SessionCompleteResult>(`${s(id)}/complete`, { text }, signal),
  setModel: (id: string, provider: string, modelId: string) =>
    apiPost<ModelStateResult>(`${s(id)}/model`, { provider, modelId }),
  setThinking: (id: string, level: ThinkingLevel) =>
    apiPost<ModelStateResult>(`${s(id)}/thinking`, { level }),
  compact: (id: string, instructions?: string | null) =>
    apiPost<{ ok: true }>(`${s(id)}/compact`, instructions ? { instructions } : {}),
  /** Edit queue: take every queued message back out of Pi's queue. */
  clearQueue: (id: string) =>
    apiPost<{ steering: string[]; followUp: string[] }>(`${s(id)}/queue/clear`),
  abort: (id: string, clearQueue = false) => apiPost(`${s(id)}/abort`, { clearQueue }),
  stop: (id: string) => apiPost<Session>(`${s(id)}/stop`),
  resume: (id: string) => apiPost<Session>(`${s(id)}/resume`),
  restart: (id: string) => apiPost<Session>(`${s(id)}/restart`),
  takeover: (id: string) => apiPost<{ session: Session; run: Run }>(`${s(id)}/takeover`),
  returnToAutomation: (id: string) =>
    apiPost<{ session: Session; run: Run }>(`${s(id)}/return-to-automation`),
  rename: (id: string, title: string) => apiPost<Session>(`${s(id)}/rename`, { title }),
  archive: (id: string) => apiPost<Session>(`${s(id)}/archive`),
  unarchive: (id: string) => apiPost<Session>(`${s(id)}/unarchive`),
  adapterAction: (
    id: string,
    adapterId: string,
    actionId: string,
    payload?: unknown,
    generation?: string,
  ) =>
    apiPost<AdapterActionResult>(`${s(id)}/adapter-action`, {
      adapterId,
      actionId,
      payload,
      ...(generation !== undefined ? { generation } : {}),
    }),

  diff: (workspaceId: string, file?: string, signal?: AbortSignal, rev?: string) =>
    apiGet<DiffResult>(
      `${w(workspaceId)}/diff`,
      file || rev ? { ...(file ? { file } : {}), ...(rev ? { rev } : {}) } : undefined,
      signal,
    ),
  commits: (workspaceId: string, signal?: AbortSignal) =>
    apiGet<LogResult>(`${w(workspaceId)}/commits`, undefined, signal),
  graph: (
    workspaceId: string,
    q: { scope: GraphScope; limit: number; file?: string },
    signal?: AbortSignal,
  ) =>
    apiGet<GraphResult>(
      `${w(workspaceId)}/graph`,
      { scope: q.scope, limit: q.limit, ...(q.file ? { file: q.file } : {}) },
      signal,
    ),
  paths: (workspaceId: string, signal?: AbortSignal) =>
    apiGet<PathsResult>(`${w(workspaceId)}/paths`, undefined, signal),
  files: async (workspaceId: string, dir: string, signal?: AbortSignal) =>
    normalizeEntries(await apiGet<unknown>(`${w(workspaceId)}/files`, { dir }, signal)),
  file: async (workspaceId: string, path: string, signal?: AbortSignal) =>
    normalizeFile(await apiGet<unknown>(`${w(workspaceId)}/file`, { path }, signal)),
  /** What the workspace's host can do for it now; an older coordinator has no such route. */
  tools: (workspaceId: string, signal?: AbortSignal) =>
    apiGet<WorkspaceTools>(`${w(workspaceId)}/tools`, undefined, signal),
  search: (
    workspaceId: string,
    body: { query: string; caseSensitive: boolean },
    signal?: AbortSignal,
  ) => apiPost<WorkspaceSearchResult>(`${w(workspaceId)}/search`, body, signal),
  writeFile: (workspaceId: string, body: WorkspaceWriteBody) =>
    apiPut<WorkspaceWriteResult>(`${w(workspaceId)}/file`, body),
  actions: (workspaceId: string, signal?: AbortSignal) =>
    apiGet<WorkspaceActionsResult>(`${w(workspaceId)}/actions`, undefined, signal),
  startAction: (workspaceId: string, body: WorkspaceActionStartBody) =>
    apiPost<WorkspaceActionStarted>(`${w(workspaceId)}/actions/start`, body),
  actionStatus: (workspaceId: string, runId: string, signal?: AbortSignal) =>
    apiGet<WorkspaceActionRun>(`${w(workspaceId)}/actions/status`, { runId }, signal),
  cancelAction: (workspaceId: string, runId: string) =>
    apiPost<WorkspaceActionRun>(`${w(workspaceId)}/actions/cancel`, { runId }),
  refreshWorkspace: (workspaceId: string) => apiPost(`${w(workspaceId)}/refresh`),
  pr: (workspaceId: string, signal?: AbortSignal) =>
    apiGet<GitHubViewResponse>(`${w(workspaceId)}/pr`, undefined, signal),
  refreshPr: (workspaceId: string, signal?: AbortSignal) =>
    apiPost<GitHubViewResponse>(`${w(workspaceId)}/pr/refresh`, {}, signal),
  prFailedLogs: (workspaceId: string, expectedHeadOid: string) =>
    apiPost<GitHubLogs>(`${w(workspaceId)}/pr/failed-logs`, { expectedHeadOid }),
  prMerge: (workspaceId: string, expectedHeadOid: string) =>
    apiPost<GitHubMergeResult>(`${w(workspaceId)}/pr/merge`, { expectedHeadOid }),

  requestChanges: (taskId: string, feedback: string[]) =>
    apiPost<Task>(`${t(taskId)}/request-changes`, { feedback }),
  accept: (taskId: string, confirm?: boolean) =>
    apiPost<Task>(`${t(taskId)}/accept`, confirm ? { confirm: true } : {}),
};

/** `workspace.files` result: an entry array, or `{entries}` / `{files}`. */
export function normalizeEntries(raw: unknown): FileEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : ((raw as { entries?: unknown; files?: unknown } | null)?.entries ??
      (raw as { files?: unknown } | null)?.files ??
      []);
  if (!Array.isArray(list)) return [];
  return (list as FileEntry[])
    .filter((e) => e && typeof e.name === "string")
    .sort((a, b) => {
      const da = a.kind === "dir" ? 0 : 1;
      const db = b.kind === "dir" ? 0 : 1;
      return da - db || a.name.localeCompare(b.name);
    });
}

export interface FileContent {
  text: string | null;
  binary: boolean;
  truncated: boolean;
  size: number | null;
  /** Base64 content of a binary file. */
  base64: string | null;
  /** Hash of the file's bytes; null from an older host. */
  sha256: string | null;
  /** The host would accept a save of this file. */
  editable: boolean;
}

/** `workspace.readFile` result: a string, or `{content|text, binary?, truncated?, size?}`. */
export function normalizeFile(raw: unknown): FileContent {
  if (typeof raw === "string")
    return {
      text: raw,
      binary: false,
      truncated: false,
      size: null,
      base64: null,
      sha256: null,
      editable: false,
    };
  const o = (raw ?? {}) as Record<string, unknown>;
  const text =
    typeof o.content === "string" ? o.content : typeof o.text === "string" ? o.text : null;
  return {
    text,
    binary: o.binary === true || (text === null && o.encoding === "base64"),
    truncated: o.truncated === true,
    size: typeof o.size === "number" ? o.size : null,
    base64: o.encoding === "base64" && typeof o.content === "string" ? o.content : null,
    sha256: typeof o.sha256 === "string" ? o.sha256 : null,
    editable: o.editable === true,
  };
}
