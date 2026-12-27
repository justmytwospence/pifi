import { z } from "zod";
import {
  AutomationDeliver,
  AutomationGates,
  AutomationLimits,
  AutomationReactions,
  AutomationRecipe,
  AutomationSources,
  AutomationTarget,
  ProjectDelivery,
} from "./automation-work.js";
import { ContributionDescriptor } from "./contributions.js";
import { GitHubIssue, HostGitHub, WorkspaceGitHub } from "./github.js";
import { GitHubSource } from "./issues.js";
import { MediaRefList } from "./media.js";
import { CompletedUsageWatermark, PolicyPermission, PolicyPhase } from "./policies.js";
import { BLOCKED_KINDS } from "./program-status.js";
import { ProjectSettingsManifest } from "./project-settings.js";
import { TerminalViewer } from "./terminal-wire.js";
import { ToolViewData } from "./tool-view.js";
import { UINodeSchema } from "./ui.js";

const Iso = z.string();
const Id = z.string();

/**
 * A session id PiFi will put in a command line or a file name: letters, digits, `_` and `-`
 * (PiFi's own ids are `ses_` and a ULID; older rows may differ). The host chooses session ids, so
 * the coordinator refuses new ones that do not match, and the CLI never uses one that does not.
 */
export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const Connectivity = z.enum(["connected", "reconnecting", "unreachable"]);
export type Connectivity = z.infer<typeof Connectivity>;

export const ControlMode = z.enum(["automation", "human"]);
export type ControlMode = z.infer<typeof ControlMode>;
export const Platform = z.enum(["darwin", "linux"]);
export type Platform = z.infer<typeof Platform>;
export const DeviceKind = z.enum(["browser", "pwa", "terminal", "cli"]);
export type DeviceKind = z.infer<typeof DeviceKind>;

export const FormFactor = z.enum(["mobile", "desktop"]);
export type FormFactor = z.infer<typeof FormFactor>;
export const DiagnosticLevel = z.enum(["info", "warning", "error"]);
export type DiagnosticLevel = z.infer<typeof DiagnosticLevel>;
/** Default managed worktree folder, relative to the checkout root. */
export const DEFAULT_WORKTREE_DIR = ".worktrees";

/** The capabilities every runtime reports, in display order. */
const CoreCapabilities = z.object({
  prompt: z.boolean(),
  steer: z.boolean(),
  followUp: z.boolean(),
  abort: z.boolean(),
  resume: z.boolean(),
  rename: z.boolean(),
  importInactive: z.boolean(),
  extensionDialogs: z.boolean(),
  customUi: z.boolean(),
  widgetsText: z.boolean(),
  widgetsComponent: z.boolean(),
  tokenAccounting: z.boolean(),
  costAccounting: z.boolean(),
});
export const CAPABILITY_KEYS = CoreCapabilities.keyof().options;
export type CapabilityKey = keyof z.infer<typeof CoreCapabilities>;

export const RuntimeCapabilities = CoreCapabilities.extend({
  /** The host runs sessions as interactive Pi in a terminal that clients can attach to. */
  terminal: z.boolean().optional(),
  /** The host answers session.models, session.commands, session.setModel, session.setThinking and session.compact. */
  sessionControls: z.boolean().optional(),
  /** The host answers session.navigate for terminal sessions. */
  treeNavigation: z.boolean().optional(),
  agentRequests: z.boolean().optional(),
  messageDelivery: z.boolean().optional(),
  policies: z.boolean().optional(),
  /** Session-scoped adapter inspection and safe reload. */
  adapterDevelopment: z.boolean().optional(),
  /** The host answers session.clearQueue (Edit queue). */
  queueEdit: z.boolean().optional(),
  unsupported: z.array(z.object({ capability: z.string(), reason: z.string() })),
});
export type RuntimeCapabilities = z.infer<typeof RuntimeCapabilities>;

export const ProjectScan = z.object({
  state: z.enum(["running", "done", "failed"]),
  startedAt: Iso,
  finishedAt: Iso.nullable(),
  /** Repositories found across all folders. */
  repositories: z.number().int(),
  /** New projects created by this scan. */
  projectsCreated: z.number().int(),
  /** New checkouts (including the ones of new projects). */
  checkoutsAdded: z.number().int(),
  /** "<folder>: <message>" per folder that failed; for state "failed", the reason last. */
  errors: z.array(z.string()),
});
export type ProjectScan = z.infer<typeof ProjectScan>;

export const UsageWindow = z.object({
  id: z.enum(["five_hour", "weekly"]),
  usedPct: z.number(),
  resetsAt: Iso.nullable(),
});
export type UsageWindow = z.infer<typeof UsageWindow>;

/** Subscription limits of one provider, read on the host from Pi's sign-in. */
export const ProviderUsage = z.object({
  provider: z.enum(["anthropic", "openai-codex"]),
  status: z.enum(["available", "expired", "rejected", "error"]),
  message: z.string().nullable(),
  windows: z.array(UsageWindow),
  fetchedAt: Iso,
});
export type ProviderUsage = z.infer<typeof ProviderUsage>;

/** A Pi keybindings.json: action id to keys. */
export const PiKeybindings = z
  .record(z.string().regex(/^[a-zA-Z][\w.]{0,79}$/), z.array(z.string().min(1).max(40)).max(8))
  .refine((o) => Object.keys(o).length <= 300, "at most 300 actions");
export type PiKeybindings = z.infer<typeof PiKeybindings>;

export const Host = z.object({
  id: Id,
  name: z.string(),
  platform: Platform,
  agentVersion: z.string(),
  piVersion: z.string().nullable(),
  piCompatible: z.boolean(),
  capabilities: RuntimeCapabilities.nullable(),
  connectivity: Connectivity,
  lastSeenAt: Iso.nullable(),
  revokedAt: Iso.nullable(),
  createdAt: Iso,
  /** Folders on the host whose git repositories become projects (absolute or ~/...). */
  projectFolders: z.array(z.string()).optional(),
  projectScan: ProjectScan.nullable().optional(),
  checkoutRoot: z.string().nullable().optional(),
  checkoutProvision: z.boolean().optional(),
  /** Subscription limits (host-reported, refreshed every few minutes). */
  usage: z.array(ProviderUsage).optional(),
  github: HostGitHub.optional(),
  /** The host's Pi keybindings.json (action id -> keys); null when it has none. Absent: not reported. */
  piKeybindings: PiKeybindings.nullable().optional(),
  /** Coordinator-owned: the host runs on the coordinator's own machine (same boot ID). */
  coordinatorMachine: z.boolean().optional(),
});
export type Host = z.infer<typeof Host>;

/** Managed worktree folder, relative to the checkout root (repo-local by design). */
export const WorktreeDir = z
  .string()
  .min(1)
  .refine((d) => !d.startsWith("/") && !d.includes("\\"), "must be a relative path")
  .refine((d) => !d.split("/").includes(".."), "must stay inside the repository")
  .refine(
    (d) => d.split("/").every((s) => s.length > 0 && s !== "."),
    "must be a plain relative path",
  );

export const Project = z.object({
  id: Id,
  name: z.string().min(1),
  repoIdentity: z.string(),
  catalog: z
    .object({
      state: z.enum(["listed", "delisted", "legacy"]),
      authority: z.string().optional(),
      externalId: z.string().optional(),
      fullName: z.string().optional(),
    })
    .optional(),
  defaultProfileId: Id.nullable(),
  defaultHostId: Id.nullable(),
  maxConcurrentRuns: z.number().int().min(1).max(32),
  automationEnabled: z.boolean(),
  setupCommand: z.string().nullable(),
  checks: z.array(z.string()),
  workspaceSharing: z.enum(["single_writer", "shared"]),
  worktreeDir: WorktreeDir.default(DEFAULT_WORKTREE_DIR),
  /** Start one session in every non-main worktree the first time it appears without one. */
  ensureSessions: z.boolean().default(false),
  /** Archive sessions and remove a worktree (and its local branch) once its PR has merged. */
  removeLanded: z.boolean().default(false),
  /** Never remove this project's landed worktrees, whatever the setting for every project says. */
  keepLanded: z.boolean().default(false),
  /** How far unattended work (automations) may go here, and how it is delivered. */
  delivery: ProjectDelivery.optional(),
  createdAt: Iso,
  updatedAt: Iso,
});
export type Project = z.infer<typeof Project>;

export const Checkout = z.object({
  id: Id,
  projectId: Id,
  hostId: Id,
  path: z.string(),
  commonDir: z.string(),
  defaultBranch: z.string(),
  createdAt: Iso,
  /** The host's per-project Pi settings directory for this checkout. Absent: not reported. */
  piSettings: ProjectSettingsManifest.optional(),
});
export type Checkout = z.infer<typeof Checkout>;

export const GitState = z.object({
  dirty: z.boolean(),
  changedFiles: z.number().int(),
  ahead: z.number().int(),
  behind: z.number().int(),
  unmerged: z.boolean(),
  /** HEAD commit; absent from older hosts. */
  head: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  /**
   * Where HEAD left its base: the merge base of HEAD and the base it was measured against.
   * Absent without a base, when they share no history, and from older hosts.
   */
  mergeBase: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  /**
   * HEAD is contained in the base branch on origin and the branch has commits of its own.
   * Absent when not asked for and from older hosts.
   */
  landed: z.boolean().optional(),
});
export type GitState = z.infer<typeof GitState>;

export const Workspace = z.object({
  id: Id,
  checkoutId: Id,
  projectId: Id,
  hostId: Id,
  path: z.string(),
  branch: z.string().nullable(),
  baseBranch: z.string().nullable(),
  /**
   * Coordinator-owned: `baseBranch` was chosen when the worktree was created, so it is kept even
   * when it equals the checkout's default branch or the default moves. Absent on older records.
   */
  baseExplicit: z.boolean().optional(),
  provenance: z.enum(["managed", "discovered", "main"]),
  git: GitState,
  setup: z.object({
    state: z.enum(["none", "running", "succeeded", "failed"]),
    log: z.string(),
  }),
  archivedAt: Iso.nullable(),
  updatedAt: Iso,
  github: WorkspaceGitHub.optional(),
  /**
   * Coordinator-owned: why a landed worktree is kept (`Landed; kept: <reason>`); null or absent
   * when it is not landed or nothing keeps it.
   */
  landedNote: z.string().max(200).nullable().optional(),
});
export type Workspace = z.infer<typeof Workspace>;

export const ThinkingLevel = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export type ThinkingLevel = z.infer<typeof ThinkingLevel>;

/** A Pi model as PiFi shows it (Pi's Model trimmed to what clients need). */
export const SessionModel = z.object({
  provider: z.string(),
  id: z.string(),
  name: z.string().nullable(),
  contextWindow: z.number().nullable(),
  reasoning: z.boolean(),
  /** In Pi's scoped (favorite) model list; set only when Pi has one. */
  scoped: z.boolean().optional(),
  /** Effort levels this model accepts, in Pi's order; ["off"] without reasoning. */
  thinkingLevels: z.array(ThinkingLevel),
  /** Prompt-cache lifetimes in seconds from Pi's model metadata. */
  promptCache: z
    .object({ short: z.number().optional(), long: z.number().optional() })
    .nullable()
    .optional(),
});
export type SessionModel = z.infer<typeof SessionModel>;

export const SlashCommand = z.object({
  name: z.string().min(1),
  description: z.string().nullable(),
  source: z.enum(["extension", "prompt", "skill"]),
  argumentHint: z.string().nullable().optional(),
});
export type SlashCommand = z.infer<typeof SlashCommand>;

export const ContextUsage = z.object({
  /** Estimated tokens in context; null right after compaction until the next reply. */
  tokens: z.number().nullable(),
  window: z.number(),
  percent: z.number().nullable(),
});
export type ContextUsage = z.infer<typeof ContextUsage>;

const FORBIDDEN_EXTRA_ARGS = ["--mode", "--fork", "--no-session", "-e", "--extension"];
export const ExtraArg = z
  .string()
  .refine((a) => a.startsWith("--") || !a.startsWith("-"), "extra args must be long flags")
  .refine(
    (a) => !FORBIDDEN_EXTRA_ARGS.includes(a.split("=")[0]!) && !a.startsWith("--session"),
    "this flag is managed by PiFi",
  );

export const Profile = z.object({
  id: Id,
  name: z.string().min(1),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  thinking: ThinkingLevel.nullable(),
  projectTrust: z.enum(["ask", "approve", "ignore"]),
  extraArgs: z.array(ExtraArg),
  /** "vanilla": --no-extensions --no-skills --no-prompt-templates. Undefined means "all". */
  resources: z.enum(["all", "vanilla"]).optional(),
});
export type Profile = z.infer<typeof Profile>;

/**
 * A named part of your work: a set of projects you choose plus pins, or the issues of a GitHub
 * source. Clients can mirror one, and Sessions and the Board can show one. Not a permission.
 * See docs/scopes.md.
 */
export const Scope = z.object({
  id: Id,
  name: z.string().min(1).max(60),
  mode: z.enum(["all", "pinned"]),
  projectIds: z.array(z.string()).nullable(),
  hostIds: z.array(z.string()).nullable(),
  sessionIds: z.array(z.string()),
  /** What feeds this scope its issues; null for a scope of projects you choose. */
  source: GitHubSource.nullable(),
  createdAt: Iso,
  updatedAt: Iso,
});
export type Scope = z.infer<typeof Scope>;
/** A scope fed by GitHub. */
export type GitHubScope = Scope & { source: GitHubSource };
export const hasSource = (s: Scope): s is GitHubScope => s.source !== null;

/** A client module's kind: "herdr", "tmux", or another module's own name. */
export const ClientKind = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
export type ClientKind = z.infer<typeof ClientKind>;

/** What a client mirrors: nothing, every session, or one scope (`scopeId`). */
export const ClientMirror = z.enum(["none", "all", "scope"]);
export type ClientMirror = z.infer<typeof ClientMirror>;

/**
 * A client: a herdr or tmux session (or another client module's) PiFi knows about,
 * reported by the signed-in device whose daemon runs in it, optionally on a host. Which sessions
 * it mirrors (`mirror`, `scopeId`) is recorded by the coordinator from the CLI or the web app,
 * never inferred from names; `shows` and `lastSeenAt` are the daemon's report. See docs/clients.md.
 */
export const Client = z.object({
  /** `${kind}:${name}@${machine}` */
  id: z.string().min(1).max(200),
  kind: ClientKind,
  name: z.string().min(1),
  machine: z.string().min(1),
  deviceId: Id,
  hostId: Id.nullable(),
  /** What it mirrors (coordinator-owned). */
  mirror: ClientMirror,
  /** The scope it mirrors when `mirror` is "scope" (coordinator-owned). */
  scopeId: Id.nullable(),
  /** When the binding was recorded; null when it never was (a daemon may seed it once). */
  bindingSetAt: Iso.nullable().optional(),
  /** Sessions it shows in mirror tabs or windows now (daemon-owned). */
  shows: z.array(Id).max(1000).optional(),
  lastSeenAt: Iso,
  createdAt: Iso,
});
export type Client = z.infer<typeof Client>;

/** `<kind>:<name>@<machine>` split into its parts, or null. */
export function parseClientId(id: string): { kind: string; name: string; machine: string } | null {
  const m = /^([a-z][a-z0-9-]{0,31}):(.+)@([^@]+)$/.exec(id);
  return m ? { kind: m[1]!, name: m[2]!, machine: m[3]! } : null;
}

export const RuntimeState = z.enum([
  "starting",
  "idle",
  "running",
  "waiting_input",
  "interrupted",
  "failed",
  "stopped",
]);
export type RuntimeState = z.infer<typeof RuntimeState>;

export const NativeHandle = z.object({ sessionId: z.string(), sessionFile: z.string() });
export type NativeHandle = z.infer<typeof NativeHandle>;

export const SessionStats = z.object({
  tokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  /** Completed usage, refreshed for this exact settlement; absent on older hosts or failure. */
  watermark: CompletedUsageWatermark.optional(),
  context: ContextUsage.nullable().optional(),
});
export type SessionStats = z.infer<typeof SessionStats>;

/** Cache usage of the last assistant message (host-reported). */
export const PromptCacheInfo = z.object({
  at: Iso,
  provider: z.string(),
  model: z.string(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  cacheWrite1h: z.number(),
});
export type PromptCacheInfo = z.infer<typeof PromptCacheInfo>;

/** How a session's Pi last ended (host-reported): see docs/operations.md#ended-sessions. */
export const SessionEnd = z.enum([
  "quit",
  "replaced",
  "reload",
  "signal",
  "stopped",
  "crashed",
  "lost",
  /** PiFi stopped an idle session to free its process (`session.sleep`); a message or a view wakes it. */
  "slept",
]);
export type SessionEnd = z.infer<typeof SessionEnd>;
/** Ends that mean the user let the session go. */
export const LET_GO_ENDS: readonly SessionEnd[] = ["quit", "replaced"];
export function endedByLettingGo(end: SessionEnd | null | undefined): boolean {
  return !!end && LET_GO_ENDS.includes(end);
}

/** One built-in MCP server as the host last saw it (`Session.mcp`). */
export const SessionMcpServer = z.object({
  name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  state: z.enum(["connected", "connecting", "not_connected", "disabled"]),
  tools: z.number().int().min(0).max(10000),
  exposure: z.string().max(40),
  oauth: z.boolean(),
  /** Pi's last word on why the server is down ("Needs sign-in", "Failed: ..."). */
  note: z.string().max(300).nullable().optional(),
});
export type SessionMcpServer = z.infer<typeof SessionMcpServer>;
/** Pi's built-in MCP servers (host-owned, live only). `signIn`: Sign in works here (RPC sessions). */
export const SessionMcp = z.object({
  servers: z.array(SessionMcpServer).max(64),
  signIn: z.boolean(),
  /** The host runs Sign in itself (mcpSignIn.v1), in every session. */
  signInFlow: z.boolean().optional(),
});
export type SessionMcp = z.infer<typeof SessionMcp>;

/** Who started a session. Add kinds here; consumers must ignore kinds they do not handle. */
export const StartedBy = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("overseer"), sessionId: Id }),
  z.object({ kind: z.literal("session"), sessionId: Id }),
]);
export type StartedBy = z.infer<typeof StartedBy>;

export const Session = z.object({
  id: Id,
  title: z.string(),
  subtitle: z.string().nullable(),
  hostId: Id,
  workspaceId: Id.nullable(),
  projectId: Id.nullable(),
  cwd: z.string(),
  nativeHandle: NativeHandle.nullable(),
  profileSnapshot: Profile,
  runtime: RuntimeState,
  runtimeDetail: z.string().nullable(),
  connectivity: Connectivity,
  runId: Id.nullable(),
  taskId: Id.nullable(),
  provenance: z.enum(["created", "imported", "subagent"]),
  readOnly: z.boolean(),
  lastActivityAt: Iso,
  archivedAt: Iso.nullable(),
  queue: z.object({ steering: z.array(z.string()), followUp: z.array(z.string()) }),
  stats: SessionStats.nullable(),
  /** The live model (host-owned; last known when stopped). */
  model: SessionModel.nullable().optional(),
  /** The live effort (Pi's thinking level). */
  thinking: ThinkingLevel.nullable().optional(),
  /** Pi is compacting the context. */
  compacting: z.boolean().optional(),
  lastAssistantText: z.string().nullable(),
  createdAt: Iso,
  /** A live terminal session: `pifi tui` can attach to its Pi terminal. */
  terminal: z.boolean().optional(),
  /**
   * Live host evidence that an enrolled Pi could navigate its conversation tree. Always absent
   * since PiFi dropped enrolment: a held session navigates through `terminal`. Kept for parsing.
   */
  treeNavigation: z.boolean().optional(),
  /**
   * Always absent: a Pi started by hand and enrolled, which PiFi no longer has (a Pi started
   * without `pifi run` is not a PiFi session). Kept optional so older hosts and rows still parse.
   */
  external: z
    .object({ client: z.string().min(1).max(200).nullable() })
    .nullable()
    .optional(),
  /**
   * Always absent: where an enrolled Pi last ran by hand, which PiFi no longer has; where a
   * session is open now is `viewers`. Kept optional so older hosts and rows still parse.
   */
  place: z
    .object({
      terminalId: z.string().min(1).max(200),
      pane: z.string().min(1).max(200).nullable(),
    })
    .nullable()
    .optional(),
  /** Who has the terminal open right now (host-owned, memory only). Older hosts omit it. */
  viewers: z
    .array(TerminalViewer.extend({ id: z.string(), leader: z.boolean(), passive: z.boolean() }))
    .max(50)
    .optional(),
  /** Background or waiting work a plugin holds (host-owned). */
  background: z.number().int().min(0).optional(),
  /** Started from a terminal with `pifi run` (host-owned); null otherwise. */
  launch: z.enum(["terminal"]).nullable().optional(),
  /** The session this subagent was started by (coordinator-owned). */
  parentSessionId: Id.nullable().optional(),
  /** Chosen as its branch's primary session (coordinator-owned); without one the primary is derived. */
  primary: z.boolean().optional(),
  /** Set when the session finished or failed with nobody viewing it; cleared when viewed (coordinator-owned). */
  unreadSince: Iso.nullable().optional(),
  /** How its Pi last ended (host-owned); null while live or unknown. Older hosts omit it. */
  endedBy: SessionEnd.nullable().optional().catch(null),
  /** A client closed the place showing it, for example its pane or tab (coordinator-owned). Cleared when it is live again. */
  releasedAt: Iso.nullable().optional(),
  /** Identity of the adapter presentation currently installed on the host. */
  adapterGeneration: z.string().uuid().optional(),
  /** Bumped when the transcript is rebuilt (rewind); clients drop cached copies (coordinator-owned). */
  transcriptEpoch: z.number().int().min(0).optional(),
  bridge: z
    .object({
      version: z.literal(1),
      runtimeId: Id,
      nativeSessionId: Id,
      /** Host-generated local-controller identity, not Pi's private binding credential. */
      controllerEpoch: Id.optional(),
      agentTools: z.boolean(),
      messageDelivery: z.boolean(),
      policyState: z.enum(["initializing", "active", "unsupported", "lost"]),
      policyPhases: z.array(PolicyPhase),
    })
    .optional(),
  /** Last assistant message's cache usage (host-owned). */
  promptCache: PromptCacheInfo.nullable().optional(),
  /** Pi's built-in MCP (host-owned); null when it has none or Pi is not live. Older hosts omit it. */
  mcp: SessionMcp.nullable().optional(),
  /**
   * A terminal Pi runs an older PiFi extension than its host's build, loaded when it started:
   * restarting Pi picks up PiFi updates (host-owned). Older hosts omit it.
   */
  connectorStale: z.boolean().optional(),
  /** A safe connector update is scheduled or in flight (host-owned). Older hosts omit it. */
  connectorUpdatePending: z.boolean().optional(),
  /**
   * How the host can bring this live Pi up to date (host-owned): reload its extensions, restart
   * it (quit and resume), or only by hand (a Pi the user started). Null when not live. Older hosts omit it.
   */
  piRefresh: z.enum(["reload", "restart", "manual"]).nullable().optional().catch(null),
  /**
   * Host-owned: Pi waits in its terminal on something PiFi shows no card for (OSC 7501
   * `blocked`), such as a trust prompt or a sign-in. Older hosts omit it.
   */
  terminalWait: z
    .object({ kind: z.enum(BLOCKED_KINDS), message: z.string().max(300).nullable() })
    .nullable()
    .optional()
    .catch(null),
  /** Host-owned: why the last run ended with an error, until the next run. Older hosts omit it. */
  runError: z.string().max(300).nullable().optional().catch(null),
  /** Warn before the prompt cache expires; non-null means on (coordinator-owned). */
  cacheAlert: z
    .object({ ttlSec: z.number().int().min(60).max(86400).nullable(), warnedFor: Iso.nullable() })
    .nullable()
    .optional(),
  /** Coordinator-owned. "overseer": the Desk session (no project, PiFi actions only). Absent = an ordinary session. */
  role: z.enum(["overseer"]).optional(),
  /** Coordinator-owned: who started this session. An unknown kind parses as absent. */
  startedBy: StartedBy.optional().catch(undefined),
});
export type Session = z.infer<typeof Session>;

/**
 * Whether a session keeps local tool permissions: a Pi the user started with `pifi run`
 * (`launch: "terminal"`). PiFi checks its agent requests but installs no tool policy hooks, so the
 * coordinator being unreachable never blocks its tools.
 */
export function localPermissions(s: { launch?: string | null }): boolean {
  return s.launch === "terminal";
}
export type PiRefresh = NonNullable<Session["piRefresh"]>;

export const ContinuationPolicy = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    objective: z.string().min(1),
    maxContinuations: z.number().int().min(1).max(50),
    maxElapsedMinutes: z.number().int().min(1).max(1440),
    maxTokens: z.number().int().positive().nullable(),
    maxCostUsd: z.number().positive().nullable(),
  }),
]);
export type ContinuationPolicy = z.infer<typeof ContinuationPolicy>;

export const CompletionPolicy = z.object({
  checks: z.array(z.string()).nullable(),
  requireHumanReview: z.boolean(),
});
export type CompletionPolicy = z.infer<typeof CompletionPolicy>;

export const WorkspacePolicy = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("new_worktree"),
    branch: z.string().nullable(),
    base: z.string().nullable(),
    /** The branch must not exist yet (locally, on origin or as a worktree): launch refuses it. */
    requireNew: z.boolean().optional(),
  }),
  z.object({ mode: z.literal("existing"), workspaceId: Id }),
]);
export type WorkspacePolicy = z.infer<typeof WorkspacePolicy>;

export const TaskPolicy = z.object({
  hostId: Id.nullable(),
  profileId: Id.nullable(),
  workspace: WorkspacePolicy,
  continuation: ContinuationPolicy,
  completion: CompletionPolicy,
});
export type TaskPolicy = z.infer<typeof TaskPolicy>;

export const DEFAULT_TASK_POLICY: TaskPolicy = {
  hostId: null,
  profileId: null,
  workspace: { mode: "new_worktree", branch: null, base: null },
  continuation: { enabled: false },
  completion: { checks: null, requireHumanReview: true },
};

export const TaskState = z.enum(["backlog", "ready", "in_progress", "review", "done", "canceled"]);
export type TaskState = z.infer<typeof TaskState>;

export const Priority = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
export type Priority = z.infer<typeof Priority>;
export const PRIORITY_LABELS = ["Urgent", "High", "Normal", "Low"] as const;

export const TaskOrigin = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("manual") }),
  z.object({
    kind: z.literal("automation"),
    automationId: Id,
    occurrenceId: Id,
    routine: z.boolean(),
    /** The automation item this task works on. */
    itemId: Id.optional(),
  }),
]);
export type TaskOrigin = z.infer<typeof TaskOrigin>;

export const Task = z.object({
  id: Id,
  projectId: Id,
  title: z.string().min(1),
  objective: z.string(),
  acceptanceCriteria: z.array(z.string()),
  dependencies: z.array(Id),
  priority: Priority,
  position: z.number(),
  state: TaskState,
  blocked: z.object({ reason: z.string() }).nullable(),
  notBefore: Iso.nullable(),
  policy: TaskPolicy,
  origin: TaskOrigin,
  groupingKey: z.string().nullable(),
  parentTaskId: Id.nullable().optional(),
  agentOrigin: z.object({ sessionId: Id, toolCallId: Id }).optional(),
  githubIssue: GitHubIssue.optional(),
  currentRunId: Id.nullable(),
  sessionId: Id.nullable(),
  review: z.object({ feedback: z.array(z.string()), changesRequested: z.boolean() }),
  hiddenFromBoard: z.boolean(),
  lastActivityAt: Iso,
  createdAt: Iso,
  updatedAt: Iso,
});
export type Task = z.infer<typeof Task>;

export const RunState = z.enum([
  "queued",
  "dispatching",
  "uncertain",
  "running",
  "waiting_input",
  "checking",
  "succeeded",
  "failed",
  "interrupted",
  "canceled",
]);
export type RunState = z.infer<typeof RunState>;

export const CheckResult = z.object({
  command: z.string(),
  exitCode: z.number().int().nullable(),
  outputTail: z.string(),
});
export type CheckResult = z.infer<typeof CheckResult>;

export const Run = z.object({
  id: Id,
  taskId: Id,
  sessionId: Id.nullable(),
  hostId: Id.nullable(),
  dispatchKey: z.string(),
  attempt: z.number().int().min(1),
  state: RunState,
  controlMode: ControlMode,
  controlRevision: z.number().int().min(1),
  continuationsUsed: z.number().int().min(0),
  infraRetries: z.number().int().min(0),
  nextAttemptAt: Iso.nullable(),
  startedAt: Iso.nullable(),
  endedAt: Iso.nullable(),
  outcome: z
    .object({
      kind: z.enum(["review", "failed", "blocked", "no_change", "canceled"]),
      summary: z.string(),
    })
    .nullable(),
  limits: ContinuationPolicy,
  usage: z.object({
    tokens: z.number().nullable(),
    costUsd: z.number().nullable(),
    accounting: z.enum(["available", "unavailable"]),
    note: z.string().nullable(),
  }),
  checks: z.array(CheckResult),
  createdAt: Iso,
  updatedAt: Iso,
});
export type Run = z.infer<typeof Run>;

export const Trigger = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("manual") }),
  z.object({ kind: z.literal("once"), at: Iso }),
  z.object({ kind: z.literal("cron"), expr: z.string().min(1), timezone: z.string().min(1) }),
  z.object({ kind: z.literal("webhook") }),
  z.object({ kind: z.literal("dependency"), taskId: Id }),
]);
export type Trigger = z.infer<typeof Trigger>;

export const TaskTemplate = z.object({
  title: z.string().min(1),
  objective: z.string(),
  acceptanceCriteria: z.array(z.string()),
  priority: Priority,
});
export type TaskTemplate = z.infer<typeof TaskTemplate>;

export const Automation = z.object({
  id: Id,
  name: z.string().min(1),
  enabled: z.boolean(),
  /**
   * COMPAT(automation-targets): the first target project, kept for web apps that read one
   * project. Remove after 2027-06-01.
   */
  projectId: Id,
  trigger: Trigger,
  filters: z.array(z.object({ path: z.string(), equals: z.string() })),
  template: TaskTemplate,
  hostId: Id.nullable(),
  profileId: Id.nullable(),
  mode: z.enum(["fresh", "continue", "watch"]),
  groupingKey: z.string().nullable(),
  overlap: z.enum(["skip", "queue_one", "append"]),
  missed: z.enum(["skip", "run_once"]),
  continuation: ContinuationPolicy,
  completion: CompletionPolicy,
  nextAt: Iso.nullable(),
  lastEvaluatedAt: Iso.nullable(),
  lastOutcome: z.string().nullable(),
  failureCount: z.number().int().min(0),
  webhookTokenSet: z.boolean(),
  /** Where it works (absent: `projectId`). See docs/automations.md. */
  target: AutomationTarget.optional(),
  /** What work it takes on (absent: its task template). */
  sources: AutomationSources.optional(),
  /** How each item runs (absent: one prompt). */
  recipe: AutomationRecipe.optional(),
  /** How far it asks to take each item (absent: local commits). */
  deliver: AutomationDeliver.optional(),
  limits: AutomationLimits.partial().optional(),
  /** Stages that wait for you before they start. */
  gates: AutomationGates.optional(),
  reactions: AutomationReactions.partial().optional(),
  createdAt: Iso,
  updatedAt: Iso,
});
export type Automation = z.infer<typeof Automation>;

export const OccurrenceState = z.enum([
  "fired",
  "skipped_overlap",
  "skipped_missed",
  "queued",
  "appended",
  "failed",
  "filtered",
]);
export type OccurrenceState = z.infer<typeof OccurrenceState>;

export const Occurrence = z.object({
  id: Id,
  automationId: Id,
  key: z.string(),
  scheduledFor: Iso.nullable(),
  state: OccurrenceState,
  taskId: Id.nullable(),
  reason: z.string().nullable(),
  outcome: z.string().nullable(),
  createdAt: Iso,
});
export type Occurrence = z.infer<typeof Occurrence>;

/** "canceled" is spelled like TaskState and RunState. Parsing also accepts the pre-0.9 "cancelled" for one release. */
export const InteractionState = z.preprocess(
  (v) => (v === "cancelled" ? "canceled" : v),
  z.enum(["pending", "resolved", "expired", "canceled", "unsupported"]),
);
export type InteractionState = z.infer<typeof InteractionState>;

export const InteractionKind = z.enum(["question", "approval", "plan"]);
export type InteractionKind = z.infer<typeof InteractionKind>;

/**
 * How much room a dialog asks for when it becomes the current one (`interaction.display.v1`):
 * `full` covers the chat pane, `dock` keeps it above the composer. Absent: the client decides.
 */
export const InteractionDisplay = z.enum(["dock", "full"]);
export type InteractionDisplay = z.infer<typeof InteractionDisplay>;

export const Interaction = z.object({
  id: Id,
  sessionId: Id,
  revision: z.number().int().min(1),
  source: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("extension_ui"),
      method: z.enum(["select", "confirm", "input", "editor"]),
      piRequestIds: z.array(z.string()),
    }),
    z.object({ kind: z.literal("unsupported_custom"), title: z.string().nullable() }),
  ]),
  adapterId: z.string().nullable(),
  permission: PolicyPermission.optional(),
  /**
   * What the dialog is, when its adapter or the host says so: a question to answer, an approval
   * of something Pi wants to do, or a plan to accept. Absent for a dialog nobody described.
   */
  kind: InteractionKind.optional(),
  /** How much room the dialog asks for, when its adapter says. */
  display: InteractionDisplay.optional(),
  /** The tool call that opened the dialog, when the host knows it. */
  toolCallId: z.string().optional(),
  /**
   * A device sign-in is pending (`devicePrompt.v1`): its private code is read on demand
   * (`DevicePrompt`) and is never part of the interaction.
   */
  devicePrompt: z.literal(true).optional(),
  title: z.string(),
  presentation: UINodeSchema,
  state: InteractionState,
  resolution: z.object({ by: z.string(), summary: z.string(), at: Iso }).nullable(),
  createdAt: Iso,
});
export type Interaction = z.infer<typeof Interaction>;

export const AttentionReason = z.enum([
  "needs_input",
  "failed",
  "ready_for_review",
  "unsupported_interaction",
  "host_unreachable",
  "cache_expiring",
]);
export type AttentionReason = z.infer<typeof AttentionReason>;

/**
 * Reasons that mean "Needs input": a question waiting in a live session. They are resolved when
 * the session's Pi stops; the other reasons keep their own labels.
 */
export const INPUT_ATTENTION_REASONS: readonly AttentionReason[] = [
  "needs_input",
  "unsupported_interaction",
];
export const isInputAttentionReason = (r: AttentionReason) => INPUT_ATTENTION_REASONS.includes(r);

export const AttentionItem = z.object({
  id: Id,
  sessionId: Id.nullable(),
  taskId: Id.nullable(),
  projectId: Id.nullable(),
  reason: AttentionReason,
  severity: z.enum(["info", "warning", "critical"]),
  summary: z.string(),
  interactionId: Id.nullable(),
  deepLink: z.string(),
  acknowledgedAt: Iso.nullable(),
  resolvedAt: Iso.nullable(),
  createdAt: Iso,
});
export type AttentionItem = z.infer<typeof AttentionItem>;

export const Device = z.object({
  id: Id,
  name: z.string(),
  kind: DeviceKind,
  createdAt: Iso,
  lastSeenAt: Iso.nullable(),
  revokedAt: Iso.nullable(),
  push: z.object({
    subscribed: z.boolean(),
    permission: z.enum(["granted", "denied", "default", "unknown"]),
  }),
  enrolledVia: z.enum(["enrollment", "passkey", "oidc", "admin", "approval"]).default("enrollment"),
});
export type Device = z.infer<typeof Device>;

export const ToolItemData = z.object({
  toolCallId: z.string(),
  name: z.string(),
  status: z.enum(["running", "ok", "error"]),
  args: z.unknown(),
  summary: z.string(),
  output: z.string(),
  startedAt: Iso,
  durationMs: z.number().nullable(),
  card: UINodeSchema.nullable(),
  adapterId: z.string().nullable(),
  adapterGeneration: z.string().uuid().optional(),
  /** `tool.views.v1`: what the host and an adapter say about the call (see tool-view.ts). */
  view: ToolViewData.optional(),
  /** Images in the tool's result (bytes are served by the coordinator). */
  media: MediaRefList.optional(),
});
export type ToolItemData = z.infer<typeof ToolItemData>;

export const TranscriptItem = z.discriminatedUnion("kind", [
  z.object({
    id: Id,
    sessionId: Id,
    order: z.number().int(),
    at: Iso,
    kind: z.literal("user"),
    data: z.object({
      text: z.string(),
      images: z.number().int().optional(),
      /** The images of `images` PiFi can show, in order. */
      media: MediaRefList.optional(),
      /** Pi session entry id, for rewind and fork from this message. */
      entryId: z.string().optional(),
    }),
  }),
  z.object({
    id: Id,
    sessionId: Id,
    order: z.number().int(),
    at: Iso,
    kind: z.literal("assistant"),
    data: z.object({ text: z.string(), streaming: z.boolean().optional() }),
  }),
  z.object({
    id: Id,
    sessionId: Id,
    order: z.number().int(),
    at: Iso,
    kind: z.literal("thinking"),
    data: z.object({ text: z.string() }),
  }),
  z.object({
    id: Id,
    sessionId: Id,
    order: z.number().int(),
    at: Iso,
    kind: z.literal("tool"),
    data: ToolItemData,
  }),
  z.object({
    id: Id,
    sessionId: Id,
    order: z.number().int(),
    at: Iso,
    kind: z.literal("notice"),
    data: z
      .object({
        level: DiagnosticLevel,
        text: z.string(),
        customType: z.string().min(1).max(200).optional(),
        card: UINodeSchema.optional(),
        adapterId: z.string().optional(),
        adapterGeneration: z.string().uuid().optional(),
      })
      .refine((data) => !data.card || !!data.adapterId, "Card requires adapterId"),
  }),
  z.object({
    id: Id,
    sessionId: Id,
    order: z.number().int(),
    at: Iso,
    kind: z.literal("interaction"),
    data: z.object({ interactionId: Id }),
  }),
  z.object({
    id: Id,
    sessionId: Id,
    order: z.number().int(),
    at: Iso,
    kind: z.literal("subagent"),
    data: z.object({
      runId: z.string(),
      label: z.string(),
      status: z.string(),
      sessionFile: z.string().nullable(),
      linkedSessionId: Id.nullable(),
    }),
  }),
  z.object({
    id: Id,
    sessionId: Id,
    order: z.number().int(),
    at: Iso,
    kind: z.literal("system"),
    data: z.object({ text: z.string(), suggestion: z.boolean().optional() }),
  }),
]);
export type TranscriptItem = z.infer<typeof TranscriptItem>;

export const Panel = z.object({
  sessionId: Id,
  adapterId: z.string(),
  slot: z.string(),
  title: z.string(),
  node: UINodeSchema.nullable(),
  webRenderer: z.boolean(),
  mobileFallback: z.string().nullable(),
  contribution: ContributionDescriptor.optional(),
  state: z.unknown().optional(),
  adapterGeneration: z.string().uuid().optional(),
  updatedAt: Iso,
});
export type Panel = z.infer<typeof Panel>;

export const Diagnostic = z.object({
  sessionId: Id.nullable(),
  adapterId: z.string().nullable(),
  level: DiagnosticLevel,
  message: z.string(),
  at: Iso,
});
export type Diagnostic = z.infer<typeof Diagnostic>;

export const AdapterInfo = z.object({
  id: z.string(),
  version: z.string(),
  tier: z.enum(["project", "owner", "plugin", "bundled"]),
  target: z.object({
    extension: z.string(),
    versionRange: z.string(),
    testedVersions: z.array(z.string()),
  }),
  capabilities: z.array(z.string()),
  webRenderer: z.boolean(),
  status: z.enum(["active", "disabled", "error"]),
  detail: z.string().nullable(),
});
export type AdapterInfo = z.infer<typeof AdapterInfo>;

/** Public view of a registered owner passkey (key material stays in the database). */
export const Passkey = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: Iso,
  lastUsedAt: Iso.nullable(),
  transports: z.array(z.string()),
});
export type Passkey = z.infer<typeof Passkey>;
