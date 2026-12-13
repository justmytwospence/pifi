/**
 * The slice of PiFi's REST protocol (packages/protocol) this extension reads and writes.
 * Fields the extension never touches are left out; unknown fields are ignored at runtime.
 */

export type Connectivity = "connected" | "reconnecting" | "unreachable";

export type RuntimeState = "starting" | "idle" | "running" | "waiting_input" | "interrupted" | "failed" | "stopped";

export type TaskState = "backlog" | "ready" | "in_progress" | "review" | "done" | "canceled";

export type Priority = 0 | 1 | 2 | 3;

export type AttentionReason =
  "needs_input" | "failed" | "ready_for_review" | "unsupported_interaction" | "host_unreachable" | "cache_expiring";

export type AttentionSeverity = "info" | "warning" | "critical";

export type PromptMode = "prompt" | "steer" | "followUp";

export interface SessionModel {
  provider: string;
  id: string;
  name: string | null;
}

export interface Session {
  id: string;
  title: string;
  subtitle: string | null;
  hostId: string;
  workspaceId: string | null;
  projectId: string | null;
  cwd: string;
  runtime: RuntimeState;
  runtimeDetail: string | null;
  connectivity: Connectivity;
  taskId: string | null;
  provenance?: "created" | "imported" | "subagent";
  lastActivityAt: string;
  archivedAt: string | null;
  queue: { steering: string[]; followUp: string[] };
  model?: SessionModel | null;
  thinking?: string | null;
  lastAssistantText: string | null;
  createdAt: string;
  terminal?: boolean;
  connectorUpdatePending?: boolean;
  treeNavigation?: boolean;
  primary?: boolean;
  unreadSince?: string | null;
  /** Pi waits in its terminal on something PiFi shows no card for (newer hosts). */
  terminalWait?: { kind: "permission" | "question" | "auth"; message: string | null } | null;
  /** Why the last run ended with an error, until the next run (newer hosts). */
  runError?: string | null;
}

export interface Host {
  id: string;
  name: string;
  platform: "darwin" | "linux";
  agentVersion: string;
  piVersion: string | null;
  piCompatible: boolean;
  connectivity: Connectivity;
  lastSeenAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  checkoutRoot?: string | null;
  usage?: ProviderUsage[];
}

export interface ProviderUsage {
  provider: string;
  status: "available" | "expired" | "rejected" | "error";
  message: string | null;
  windows: { id: "five_hour" | "weekly"; usedPct: number; resetsAt: string | null }[];
  fetchedAt: string;
}

export interface Project {
  id: string;
  name: string;
  defaultProfileId: string | null;
  defaultHostId: string | null;
  catalog?: { fullName?: string; state?: string };
}

export interface Workspace {
  id: string;
  projectId: string;
  hostId: string;
  path: string;
  branch: string | null;
  baseBranch: string | null;
  archivedAt: string | null;
  git: { dirty: boolean; changedFiles: number; ahead: number; behind: number; unmerged: boolean };
}

export interface Profile {
  id: string;
  name: string;
  provider: string | null;
  model: string | null;
}

export interface Scope {
  id: string;
  name: string;
  mode: "all" | "pinned";
  projectIds: string[] | null;
  hostIds: string[] | null;
  sessionIds: string[];
  source: unknown | null;
}

export interface AttentionItem {
  id: string;
  sessionId: string | null;
  taskId: string | null;
  projectId: string | null;
  reason: AttentionReason;
  severity: AttentionSeverity;
  summary: string;
  interactionId: string | null;
  deepLink: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  objective: string;
  acceptanceCriteria: string[];
  priority: Priority;
  position: number;
  state: TaskState;
  blocked: { reason: string } | null;
  policy: { hostId: string | null; profileId: string | null };
  githubIssue?: { repository: string; number: number; url: string };
  currentRunId: string | null;
  sessionId: string | null;
  lastActivityAt: string;
  createdAt: string;
  updatedAt: string;
}

export type Eligibility =
  { eligible: true; hostId: string; hostName: string } | { eligible: false; wait: string; message: string };

export interface NowResponse {
  running: { taskId: string; runId: string; sessionId: string | null }[];
  queued: { taskId: string; eligibility: Eligibility }[];
  dispatchPaused: boolean;
}

export interface TrackedIssue {
  id: string;
  scopeId: string;
  projectId: string;
  repository: string;
  number: number;
  title: string;
  url: string;
  assignees: string[];
  branches: string[];
  branch: string | null;
  workspaceId: string | null;
  pullRequest: { number: number; state: "OPEN" | "CLOSED" | "MERGED"; url: string } | null;
  board: { status: string | null } | null;
  updatedAt: string;
}

export interface Device {
  id: string;
  name: string;
  kind: string;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

export interface MeResponse {
  device: Device;
  admin: boolean;
  publicUrl: string;
}

export interface OpenBranchResult {
  session: Session;
  created: boolean;
}

export interface TerminalLoginStart {
  userCode: string;
  pollToken: string;
  verifyUrl: string;
  expiresAt: string;
  intervalMs: number;
}

export type TerminalLoginClaim =
  { status: "pending" } | { status: "denied" } | { status: "done"; deviceId: string; credential: string };
