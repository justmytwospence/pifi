import { z } from "zod";
import {
  AUTOMATION_WORK_DEFAULTS,
  AutomationDeliver,
  AutomationGates,
  AutomationLimits,
  AutomationReactions,
  AutomationRecipe,
  AutomationSources,
  AutomationTarget,
  PreviewItem,
  ProjectDeliveryPatch,
} from "./automation-work.js";
import {
  Automation,
  Client,
  ClientMirror,
  CompletionPolicy,
  ContinuationPolicy,
  Device,
  DeviceKind,
  ExtraArg,
  FormFactor,
  Passkey,
  Platform,
  Priority,
  Scope,
  Session,
  SessionModel,
  SlashCommand,
  Task,
  TaskState,
  TaskTemplate,
  ThinkingLevel,
  TranscriptItem,
  Trigger,
  WorktreeDir,
} from "./entities.js";
import { GitHubIssueUrl, githubIssueFromUrl } from "./github.js";
import { GitHubSourceInput, GitHubSourcePatch } from "./issues.js";
import { InteractionResponseSchema, UINodeSchema } from "./ui.js";

declare const URL: { new (input: string): { username: string; password: string } };

/** REST request bodies. Responses return entities from `entities.ts` unless noted. */

export const EnrollRequest = z.object({
  token: z.string().min(1),
  name: z.string().min(1).max(80),
  kind: DeviceKind,
});
export const EnrollResponse = z.object({ deviceId: z.string(), credential: z.string() });

export const CreateEnrollmentRequest = z.object({ kind: z.enum(["device", "host"]) });
export const CreateEnrollmentResponse = z.object({
  token: z.string(),
  url: z.string(),
  expiresAt: z.string(),
  qrSvg: z.string(),
  command: z.string().nullable(),
});
export type CreateEnrollmentResponse = z.infer<typeof CreateEnrollmentResponse>;

export const HostEnrollRequest = z.union([
  z.object({
    token: z.string().min(1),
    name: z.string().min(1).max(80),
    platform: Platform,
  }),
  z.object({
    secret: z.string().min(1),
    name: z.string().min(1).max(80),
    platform: Platform,
  }),
]);
export const HostEnrollResponse = z.object({ hostId: z.string(), credential: z.string() });

export const CreateProjectRequest = z.object({
  name: z.string().min(1),
  hostId: z.string(),
  path: z.string().min(1),
  defaultProfileId: z.string().nullable().optional(),
  setupCommand: z.string().nullable().optional(),
  checks: z.array(z.string()).optional(),
  maxConcurrentRuns: z.number().int().min(1).max(32).optional(),
  worktreeDir: WorktreeDir.optional(),
});
export const UpdateProjectRequest = z.object({
  name: z.string().min(1).optional(),
  defaultProfileId: z.string().nullable().optional(),
  defaultHostId: z.string().nullable().optional(),
  maxConcurrentRuns: z.number().int().min(1).max(32).optional(),
  automationEnabled: z.boolean().optional(),
  setupCommand: z.string().nullable().optional(),
  checks: z.array(z.string()).optional(),
  workspaceSharing: z.enum(["single_writer", "shared"]).optional(),
  worktreeDir: WorktreeDir.optional(),
  ensureSessions: z.boolean().optional(),
  removeLanded: z.boolean().optional(),
  keepLanded: z.boolean().optional(),
  delivery: ProjectDeliveryPatch.optional(),
});
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequest>;
export const AddCheckoutRequest = z.object({ hostId: z.string(), path: z.string().min(1) });

/** A host project folder: absolute, or relative to the host user's home with `~`. */
export function isProjectFolderPath(s: string): boolean {
  if (s.includes("\0")) return false;
  return s === "~" || s.startsWith("~/") || s.startsWith("/");
}
export const ProjectFolder = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine(isProjectFolderPath, "must be an absolute path or start with ~/");
export const UpdateHostRequest = z.object({
  checkoutRoot: ProjectFolder.nullable().optional(),
});

export const ProfileInput = z.object({
  name: z.string().min(1),
  provider: z.string().nullable().default(null),
  model: z.string().nullable().default(null),
  thinking: ThinkingLevel.nullable().default(null),
  projectTrust: z.enum(["ask", "approve", "ignore"]).default("ask"),
  extraArgs: z.array(ExtraArg).default([]),
  resources: z.enum(["all", "vanilla"]).default("all"),
});

export const CreateWorkspaceRequest = z.object({
  checkoutId: z.string(),
  branch: z.string().min(1),
  base: z.string().nullable().optional(),
});
export const RemoveWorkspaceRequest = z.object({
  force: z
    .object({ dirty: z.boolean(), unmerged: z.boolean() })
    .default({ dirty: false, unmerged: false }),
});

export const CreateSessionRequest = z.object({
  /** Stable across retries of one launcher submission, scoped to the signed-in device. */
  requestId: z
    .string()
    .regex(/^ses_[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
  projectId: z.string(),
  workspace: z.union([
    z.object({ existingId: z.string() }),
    z.object({
      checkoutId: z.string(),
      newBranch: z.string().min(1),
      base: z.string().nullable().optional(),
    }),
  ]),
  profileId: z.string().nullable().optional(),
  prompt: z.string().default(""),
  title: z.string().optional(),
  scopeId: z.string().optional(),
  /** COMPAT(scopes-rename): remove after 2027-03-01. The old name of scopeId. */
  viewId: z.string().optional(),
});

/** Open a project's branch: its primary session, else a new session (and worktree if needed). */
export const OpenBranchRequest = z.object({
  projectId: z.string(),
  branch: z.string().min(1),
  hostId: z.string().optional(),
  base: z.string().nullable().optional(),
  prompt: z.string().default(""),
  profileId: z.string().nullable().optional(),
  title: z.string().optional(),
  scopeId: z.string().optional(),
  /** COMPAT(scopes-rename): remove after 2027-03-01. The old name of scopeId. */
  viewId: z.string().optional(),
  /** Start another session even when the branch has one. */
  another: z.boolean().default(false),
});
export type OpenBranchRequest = z.input<typeof OpenBranchRequest>;
export const OpenBranchResult = z.object({ session: Session, created: z.boolean() });
export type OpenBranchResult = z.infer<typeof OpenBranchResult>;
export const SetPrimaryRequest = z.object({ primary: z.boolean() });

export const PromptRequest = z.object({
  text: z.string().min(1),
  mode: z.enum(["prompt", "steer", "followUp"]).default("prompt"),
  images: z.array(z.object({ mimeType: z.string(), data: z.string() })).default([]),
  clientMessageId: z.string().optional(),
});
export const CacheAlertRequest = z.object({
  enabled: z.boolean(),
  ttlSec: z.number().int().min(60).max(86400).nullable().default(null),
});
export const RenameRequest = z.object({ title: z.string().min(1).max(200) });
export const SetModelRequest = z.object({
  provider: z.string().min(1),
  modelId: z.string().min(1),
});
export const SetThinkingRequest = z.object({ level: ThinkingLevel });
export const CompactRequest = z.object({ instructions: z.string().max(4000).optional() });
export const SessionModelsResult = z.object({ models: z.array(SessionModel) });
export const SessionCommandsResult = z.object({ commands: z.array(SlashCommand) });
export const CompleteRequest = z.object({ text: z.string().min(1).max(500) });
export const CompletionItem = z.object({
  value: z.string(),
  label: z.string(),
  description: z.string().nullable(),
});
export type CompletionItem = z.infer<typeof CompletionItem>;
export const SessionCompleteResult = z.object({
  items: z.array(CompletionItem).max(50),
  prefix: z.string(),
});
export type SessionCompleteResult = z.infer<typeof SessionCompleteResult>;
export const TreeRow = z.object({
  entryId: z.string(),
  parentId: z.string().nullable(),
  depth: z.number().int(),
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  activeBranch: z.boolean(),
  leaf: z.boolean(),
  label: z.string().nullable(),
  at: z.string().nullable(),
});
export type TreeRow = z.infer<typeof TreeRow>;
/** `GET /api/sessions/:id/mcp`: what each server offers, for the MCP chip and tab. */
export const SessionMcpDetail = z.object({
  servers: z
    .array(
      z.object({
        name: z.string(),
        description: z.string().nullable(),
        tools: z.array(z.object({ name: z.string(), description: z.string() })).max(200),
      }),
    )
    .max(64),
});
export type SessionMcpDetail = z.infer<typeof SessionMcpDetail>;
const McpServerName = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const McpActionRequest = z.object({
  server: McpServerName,
  verb: z.enum(["reconnect", "login"]),
});
export const McpSignInStartRequest = z.object({ server: McpServerName });
export const McpSignInFinishRequest = z.object({ redirectUrl: z.string().min(1).max(4096) });
export const McpSignInState = z.enum(["starting", "waiting", "signed_in", "failed", "cancelled"]);
/** One MCP sign-in the host runs in a helper Pi (`mcpSignIn.v1`). */
export const McpSignIn = z.object({
  flowId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  server: McpServerName,
  state: McpSignInState,
  url: z.string().max(8192).nullable(),
  message: z.string().max(500).nullable(),
});
export type McpSignIn = z.infer<typeof McpSignIn>;

/**
 * The private part of a pending device sign-in (`devicePrompt.v1`): read while its control is on
 * screen, never stored, cached or logged.
 */
export const DevicePrompt = z.strictObject({
  verificationUri: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .refine((s) => {
      try {
        const u = new URL(s);
        return !u.username && !u.password;
      } catch {
        return false;
      }
    }, "must not carry credentials"),
  userCode: z.string().min(1).max(128),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type DevicePrompt = z.infer<typeof DevicePrompt>;

const ProviderId = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/);
const ProviderFlowId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const ProviderAuthMethod = z.enum(["oauth", "api_key"]);
export type ProviderAuthMethod = z.infer<typeof ProviderAuthMethod>;
/** A model provider on a host, as Pi knows it (`providerSignIn.v1`). */
export const ProviderInfo = z.object({
  id: ProviderId,
  name: z.string().max(200),
  /** Account sign-in (OAuth) is available. */
  oauth: z.boolean(),
  /** API key entry is available. */
  apiKey: z.boolean(),
  configured: z.boolean(),
  /** Where the credential comes from: stored, environment, ... (Pi's AuthStatus.source). */
  source: z.string().max(64).nullable(),
});
export type ProviderInfo = z.infer<typeof ProviderInfo>;
export const ProviderList = z.object({ providers: z.array(ProviderInfo).max(200) });
export type ProviderList = z.infer<typeof ProviderList>;
export const ProviderSignInStep = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("auth_url"),
    url: z.string().max(8192),
    instructions: z.string().max(1000).nullable(),
  }),
  z.object({
    kind: z.literal("device_code"),
    userCode: z.string().max(64),
    verificationUri: z.string().max(2048),
  }),
  z.object({
    kind: z.literal("info"),
    message: z.string().max(1000),
    links: z
      .array(z.object({ url: z.string().max(2048), label: z.string().max(200).nullable() }))
      .max(10),
  }),
  z.object({ kind: z.literal("progress"), message: z.string().max(1000) }),
]);
export type ProviderSignInStep = z.infer<typeof ProviderSignInStep>;
export const ProviderSignInPrompt = z.object({
  id: z.string().regex(/^p[0-9]{1,6}$/),
  type: z.enum(["text", "secret", "select", "manual_code"]),
  message: z.string().max(1000),
  placeholder: z.string().max(200).nullable(),
  options: z
    .array(
      z.object({
        id: z.string().max(200),
        label: z.string().max(200),
        description: z.string().max(500).nullable(),
      }),
    )
    .max(50)
    .nullable(),
});
export type ProviderSignInPrompt = z.infer<typeof ProviderSignInPrompt>;
export const ProviderSignInState = z.enum([
  "starting",
  "waiting",
  "signed_in",
  "failed",
  "cancelled",
]);
export type ProviderSignInState = z.infer<typeof ProviderSignInState>;
/** One provider sign-in the host runs in a helper process (`providerSignIn.v1`). */
export const ProviderSignIn = z.object({
  flowId: ProviderFlowId,
  providerId: ProviderId,
  providerName: z.string().max(200),
  method: ProviderAuthMethod,
  state: ProviderSignInState,
  /** Newest last, at most 20. */
  steps: z.array(ProviderSignInStep).max(20),
  prompt: ProviderSignInPrompt.nullable(),
  message: z.string().max(1000).nullable(),
});
export type ProviderSignIn = z.infer<typeof ProviderSignIn>;
export const ProviderSignInStartRequest = z.object({
  providerId: ProviderId,
  method: ProviderAuthMethod,
});
export const ProviderSignInAnswerRequest = z.object({
  promptId: ProviderSignInPrompt.shape.id,
  value: z.string().max(8192),
});
export const SessionTreeResult = z.object({ rows: z.array(TreeRow) });
export const BranchRequest = z.object({
  entryId: z.string().nullable(),
  fork: z.boolean().default(false),
});
export const HostBranchResult = z.object({
  sessionFile: z.string().nullable(),
  prefill: z.string().nullable(),
});
export const TranscriptPage = z.object({
  items: z.array(TranscriptItem),
  hasMore: z.boolean(),
  epoch: z.number().int().optional(),
  rev: z.number().int().optional(),
  delta: z.boolean().optional(),
  reset: z.boolean().optional(),
});
export type TranscriptPage = z.infer<typeof TranscriptPage>;
export const NavigateRequest = z.object({
  entryId: z.string().min(1),
  summarize: z.boolean().default(false),
  instructions: z.string().max(2000).nullable().default(null),
});
export const HostNavigateResult = z.object({
  items: z.array(TranscriptItem),
  prefill: z.string().nullable(),
});
export const NavigateResult = z.object({
  prefill: z.string().nullable(),
  epoch: z.number().int(),
});
export type NavigateResult = z.infer<typeof NavigateResult>;
export const BranchResult = z.object({
  session: Session.nullable(),
  prefill: z.string().nullable(),
});
export const SessionExportResult = z.object({ fileName: z.string(), content: z.string() });
export const CommandViewAction = z.object({
  label: z.string().min(1).max(80),
  command: z.string().startsWith("/").max(500),
  tone: z.enum(["default", "primary", "danger"]).optional(),
});
export const CommandView = z.object({
  title: z.string().min(1).max(200),
  body: UINodeSchema,
  actions: z.array(CommandViewAction).max(30).default([]),
});
export type CommandView = z.infer<typeof CommandView>;
export const ModelStateResult = z.object({
  model: SessionModel.nullable(),
  thinking: ThinkingLevel.nullable(),
});
export type ModelStateResult = z.infer<typeof ModelStateResult>;
export const ImportSessionRequest = z.object({
  hostId: z.string(),
  sessionFile: z.string(),
  projectId: z.string().nullable().optional(),
});

export const AnswerRequest = z.object({
  revision: z.number().int(),
  response: InteractionResponseSchema,
});

export const AdapterActionRequest = z.object({
  generation: z.string().uuid().optional(),
  adapterId: z.string(),
  actionId: z.string(),
  payload: z.unknown().optional(),
});

/** A task policy update: every nested field is optional, so a patch can change one field. */
export const TaskPolicyPatch = z.object({
  hostId: z.string().nullable().optional(),
  profileId: z.string().nullable().optional(),
  workspace: z
    .object({
      mode: z.enum(["new_worktree", "existing"]).optional(),
      branch: z.string().nullable().optional(),
      base: z.string().nullable().optional(),
      requireNew: z.boolean().optional(),
      workspaceId: z.string().optional(),
    })
    .optional(),
  continuation: z
    .object({
      enabled: z.boolean().optional(),
      objective: z.string().min(1).optional(),
      maxContinuations: z.number().int().min(1).max(50).optional(),
      maxElapsedMinutes: z.number().int().min(1).max(1440).optional(),
      maxTokens: z.number().int().positive().nullable().optional(),
      maxCostUsd: z.number().positive().nullable().optional(),
    })
    .optional(),
  completion: CompletionPolicy.partial().optional(),
});
export type TaskPolicyPatch = z.infer<typeof TaskPolicyPatch>;

/**
 * JSON merge patch (RFC 7396) except that null is a value: plain objects merge key by key,
 * any other value (null, arrays, scalars) replaces, absent/undefined keeps the base.
 */
export function mergePatch(base: unknown, patch: unknown): unknown {
  const obj = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  if (patch === undefined) return base;
  if (!obj(base) || !obj(patch)) return patch;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) out[k] = mergePatch(base[k], v);
  return out;
}

export const CreateTaskRequest = z
  .object({
    projectId: z.string(),
    title: z.string().max(300).optional(),
    githubIssueUrl: GitHubIssueUrl.optional(),
    githubIssue: z.never().optional(),
    launchPrompt: z.never().optional(),
    objective: z.string().default(""),
    acceptanceCriteria: z.array(z.string()).default([]),
    dependencies: z.array(z.string()).default([]),
    parentTaskId: z.string().nullable().optional(),
    priority: Priority.default(2),
    state: z.enum(["backlog", "ready"]).default("backlog"),
    notBefore: z.string().nullable().optional(),
    policy: TaskPolicyPatch.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.githubIssueUrl === undefined) {
      if (v.title === undefined || v.title.length === 0)
        ctx.addIssue({ code: "custom", path: ["title"], message: "Title is required." });
      return;
    }
    if (v.objective.trim())
      ctx.addIssue({
        code: "custom",
        path: ["objective"],
        message: "Issue imports use the issue as their initial objective; leave Objective empty.",
      });
    if (v.acceptanceCriteria.length)
      ctx.addIssue({
        code: "custom",
        path: ["acceptanceCriteria"],
        message:
          "Issue imports read acceptance from the issue; leave acceptance criteria empty at creation.",
      });
    if (v.policy?.continuation?.enabled === true)
      ctx.addIssue({
        code: "custom",
        path: ["policy", "continuation", "enabled"],
        message: "Issue imports start with continuation disabled.",
      });
    if (v.policy?.completion?.requireHumanReview === false)
      ctx.addIssue({
        code: "custom",
        path: ["policy", "completion", "requireHumanReview"],
        message: "Issue imports require human review when created.",
      });
  })
  .transform((v) => {
    if (v.githubIssueUrl === undefined) return { ...v, title: v.title! };
    const issue = githubIssueFromUrl(v.githubIssueUrl);
    return { ...v, title: v.title?.trim() || `${issue.repository} #${issue.number}` };
  });
export const UpdateTaskRequest = z.object({
  githubIssueUrl: z.never().optional(),
  githubIssue: z.never().optional(),
  launchPrompt: z.never().optional(),
  title: z.string().min(1).max(300).optional(),
  objective: z.string().optional(),
  acceptanceCriteria: z.array(z.string()).optional(),
  dependencies: z.array(z.string()).optional(),
  parentTaskId: z.string().nullable().optional(),
  priority: Priority.optional(),
  position: z.number().optional(),
  notBefore: z.string().nullable().optional(),
  policy: TaskPolicyPatch.optional(),
});
export const MoveTaskRequest = z.object({
  to: TaskState,
  confirm: z.boolean().optional(),
  onRunning: z.enum(["pause", "stop"]).optional(),
  position: z.number().optional(),
});
/** POST /api/tasks/:id/move (and accept, reopen, cancel) returns the updated task. */
export const MoveTaskResult = Task;
export type MoveTaskResult = Task;
export const RequestChangesRequest = z.object({ feedback: z.array(z.string().min(1)).min(1) });

export const Eligibility = z.union([
  z.object({ eligible: z.literal(true), hostId: z.string(), hostName: z.string() }),
  z.object({
    eligible: z.literal(false),
    wait: z.enum([
      "dependency",
      "host_offline",
      "project_limit",
      "workspace_occupied",
      "scheduled_time",
      "invalid_configuration",
      "dispatch_paused",
      "project_automation_disabled",
      "not_ready",
      "already_dispatched",
      "retry_backoff",
    ]),
    message: z.string(),
  }),
]);
export type Eligibility = z.infer<typeof Eligibility>;

export const NowResponse = z.object({
  running: z.array(
    z.object({ taskId: z.string(), runId: z.string(), sessionId: z.string().nullable() }),
  ),
  queued: z.array(z.object({ taskId: z.string(), eligibility: Eligibility })),
  dispatchPaused: z.boolean(),
});
export type NowResponse = z.infer<typeof NowResponse>;

export const AutomationInput = z.object({
  name: z.string().min(1),
  enabled: z.boolean().default(true),
  projectId: z.string(),
  trigger: Trigger,
  filters: z.array(z.object({ path: z.string(), equals: z.string() })).default([]),
  template: TaskTemplate,
  hostId: z.string().nullable().default(null),
  profileId: z.string().nullable().default(null),
  mode: z.enum(["fresh", "continue", "watch"]).default("fresh"),
  groupingKey: z.string().nullable().default(null),
  overlap: z.enum(["skip", "queue_one", "append"]).default("skip"),
  missed: z.enum(["skip", "run_once"]).default("skip"),
  continuation: ContinuationPolicy.default({ enabled: false }),
  completion: CompletionPolicy.default({ checks: null, requireHumanReview: true }),
  target: AutomationTarget.default(AUTOMATION_WORK_DEFAULTS.target),
  sources: AutomationSources.default(AUTOMATION_WORK_DEFAULTS.sources),
  recipe: AutomationRecipe.default(AUTOMATION_WORK_DEFAULTS.recipe),
  deliver: AutomationDeliver.default(AUTOMATION_WORK_DEFAULTS.deliver),
  limits: AutomationLimits.partial().default({}),
  gates: AutomationGates.default({}),
  reactions: AutomationReactions.partial().default({}),
});
export type AutomationInput = z.infer<typeof AutomationInput>;

/** GET /api/automations items and the automation routes' responses: the automation plus its trigger summary. */
export const AutomationView = Automation.extend({ summary: z.string() });
export type AutomationView = z.infer<typeof AutomationView>;

export const AutomationPreview = z.object({
  summary: z.string(),
  task: TaskTemplate,
  next: z.array(z.string()),
  /** Automations that work through items: what a firing or check would take on now. */
  items: z.array(PreviewItem).max(200).optional(),
  errors: z.array(z.object({ projectName: z.string(), message: z.string() })).optional(),
});
export type AutomationPreview = z.infer<typeof AutomationPreview>;

export const WebhookTokenResponse = z.object({ token: z.string(), url: z.string() });

/** What a web app's service worker handles, reported with its push subscription. */
export const PUSH_FEATURE = {
  /** Badge = waiting count, with `badgeRev`; handles `type: "badge"` pushes. */
  badge: "badge.v2",
  /** The Badging API works here (not Android), so badge refreshes are worth a push. */
  appBadge: "app-badge",
  /** Safari Declarative Web Push (`window.pushManager`). */
  declarative: "declarative.v1",
} as const;

export const PushSubscriptionRequest = z.object({
  endpoint: z.string().url(),
  keys: z.object({ p256dh: z.string(), auth: z.string() }),
  permission: z.enum(["granted", "denied", "default", "unknown"]).default("granted"),
  formFactor: FormFactor.optional(),
  features: z.array(z.string().min(1).max(40)).max(16).optional(),
});

export const NotificationSettings = z.object({
  /** Minutes without input on any computer before phones and tablets are notified. */
  awayAfterMinutes: z.number().int().min(1).max(120),
});
export type NotificationSettings = z.infer<typeof NotificationSettings>;

export const PushPayload = z.union([
  z.object({
    type: z.literal("show"),
    title: z.string(),
    body: z.string(),
    tag: z.string(),
    url: z.string(),
    renotify: z.boolean(),
    timestamp: z.number().int().optional(),
    badge: z.number().int().nonnegative().optional(),
    badgeRev: z.number().int().nonnegative().optional(),
    /**
     * The id of the root session of the family this session belongs to (it, a session it started
     * and the sessions those started), absent for any other session. The service worker collapses
     * a family's notifications into one; `tag` and the Topic stay per session. Old workers ignore it.
     */
    group: z.string().optional(),
    /** The root session's notification title (`Project · session`), shown as the family's title. */
    groupTitle: z.string().optional(),
  }),
  z.object({
    type: z.literal("clear"),
    tag: z.string(),
    /** Why it cleared: the wait ended (default), or the session was seen on another device. */
    reason: z.enum(["resolved", "seen"]).optional(),
    badge: z.number().int().nonnegative().optional(),
    badgeRev: z.number().int().nonnegative().optional(),
    /**
     * Where a notification has to stay (no window is open to close it silently), it is quietly
     * replaced by this: the session's name and the last thing it said.
     */
    title: z.string().optional(),
    body: z.string().optional(),
    url: z.string().optional(),
  }),
  z.object({
    type: z.literal("badge"),
    /** The tag a summary notification uses when the tray has nothing to re-show. */
    tag: z.string(),
    badge: z.number().int().nonnegative(),
    badgeRev: z.number().int().nonnegative(),
    title: z.string(),
    body: z.string(),
    url: z.string(),
  }),
]);
export type PushPayload = z.infer<typeof PushPayload>;

/** Owner sign-in (see docs/auth.md). */
export const SetupState = z.object({
  passkey: z.object({
    available: z.boolean(),
    registered: z.boolean(),
    reason: z.string().nullable(),
  }),
  oidc: z.object({ label: z.string() }).nullable(),
});
export type SetupState = z.infer<typeof SetupState>;

export const PasskeyRegisterOptionsResponse = z.object({
  challengeId: z.string(),
  options: z.unknown(),
});
export const PasskeyRegisterVerifyRequest = z.object({
  challengeId: z.string(),
  name: z.string().min(1).max(80),
  response: z.unknown(),
});
export const PasskeySignInOptionsResponse = z.object({
  challengeId: z.string(),
  options: z.unknown(),
});
export const PasskeySignInVerifyRequest = z.object({
  challengeId: z.string(),
  response: z.unknown(),
  deviceName: z.string().min(1).max(80),
  kind: DeviceKind.extract(["browser", "pwa"]),
});

export const OidcBeginRequest = z.object({
  deviceName: z.string().min(1).max(80),
  kind: DeviceKind.extract(["browser", "pwa"]),
  next: z.string().default("/"),
  handoff: z.boolean().default(false),
});
export const OidcBeginResponse = z.object({
  authorizeUrl: z.string(),
  flowId: z.string().nullable(),
  pollToken: z.string().nullable(),
});
export type OidcBeginResponse = z.infer<typeof OidcBeginResponse>;
export const OidcClaimRequest = z.object({ flowId: z.string(), pollToken: z.string() });
export const OidcClaimResponse = z.union([
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("done"), deviceId: z.string() }),
]);
export type OidcClaimResponse = z.infer<typeof OidcClaimResponse>;

export const TerminalLoginStartRequest = z.object({ name: z.string().min(1).max(80) });
export const TerminalLoginStartResponse = z.object({
  userCode: z.string(),
  pollToken: z.string(),
  verifyUrl: z.string(),
  expiresAt: z.string(),
  intervalMs: z.number().int(),
});
export type TerminalLoginStartResponse = z.infer<typeof TerminalLoginStartResponse>;
export const TerminalLoginClaimRequest = z.object({
  userCode: z.string().min(1),
  pollToken: z.string().min(1),
});
export const TerminalLoginClaimResponse = z.union([
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("denied") }),
  z.object({ status: z.literal("done"), deviceId: z.string(), credential: z.string() }),
]);
export type TerminalLoginClaimResponse = z.infer<typeof TerminalLoginClaimResponse>;
export const TerminalLoginRequest = z.object({
  userCode: z.string(),
  name: z.string(),
  requestedFrom: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  status: z.enum(["pending", "approved", "denied"]),
});
export type TerminalLoginRequest = z.infer<typeof TerminalLoginRequest>;

export const AuthMethods = z.object({
  passkeys: z.array(Passkey),
  passkeyAvailability: z.object({ available: z.boolean(), reason: z.string().nullable() }),
  oidc: z
    .object({
      issuer: z.string(),
      label: z.string(),
      ownerMatch: z.string(),
      status: z.enum(["ready", "error"]),
      error: z.string().nullable(),
    })
    .nullable(),
});
export type AuthMethods = z.infer<typeof AuthMethods>;

export const MeResponse = z.object({
  device: Device,
  admin: z.boolean(),
  publicUrl: z.string(),
});
export type MeResponse = z.infer<typeof MeResponse>;

/** A client's binding as the CLI or web app records it. */
export const ClientBindingInput = z
  .object({ mirror: ClientMirror, scopeId: z.string().min(1).nullable().optional() })
  .refine((b) => (b.mirror === "scope") === !!b.scopeId, {
    message: "scopeId is required for mirror=scope and only then",
  });
export type ClientBindingInput = z.infer<typeof ClientBindingInput>;

/** A daemon's heartbeat for the client it runs in. */
export const ClientReport = Client.pick({ kind: true, name: true, machine: true }).extend({
  hostId: z.string().nullable().optional(),
  /** Sessions in its mirror tabs or windows; omitted when unchanged or unknown. */
  shows: z.array(z.string()).max(1000).optional(),
  /** The binding this client had before bindings were recorded (env file); applied only when none is recorded. */
  seed: ClientBindingInput.optional(),
});
export type ClientReport = z.infer<typeof ClientReport>;

export const ScopeInput = z.object({
  name: Scope.shape.name,
  mode: Scope.shape.mode.optional(),
  projectIds: Scope.shape.projectIds.optional(),
  hostIds: Scope.shape.hostIds.optional(),
  /** A GitHub source makes this a GitHub scope; its projects are then kept by GitHub. */
  source: GitHubSourceInput.nullable().optional(),
});
export type ScopeInput = z.input<typeof ScopeInput>;
export const ScopePatch = z.object({
  name: Scope.shape.name.optional(),
  mode: Scope.shape.mode.optional(),
  projectIds: Scope.shape.projectIds.optional(),
  hostIds: Scope.shape.hostIds.optional(),
  /** null removes the source; an object changes it, or adds one (then hostId and owner are required). */
  source: GitHubSourcePatch.nullable().optional(),
});
export type ScopePatch = z.input<typeof ScopePatch>;

export const SessionLifecycleSettings = z.object({
  /** Archive ended sessions nobody closed after this many days; 0 turns the time rule off. */
  archiveEndedAfterDays: z.number().int().min(0).max(365),
  /** Unread sessions are kept at least this many days. */
  keepUnreadDays: z.number().int().min(0).max(365),
  /** Archive a session when you quit its Pi or replace it. */
  archiveWhenClosed: z.boolean(),
  /** Remove landed worktrees in every project, not only those that opt in. */
  removeLandedWorktrees: z.boolean(),
  /**
   * Put an idle terminal session no person views and no plugin holds to sleep after this many
   * minutes (its Pi stops; it is not archived). A message, a prompt or opening it wakes it. 0
   * turns it off.
   */
  sleepIdleAfterMinutes: z.number().int().min(0).max(10080),
});
export type SessionLifecycleSettings = z.infer<typeof SessionLifecycleSettings>;
export const UpdateSessionLifecycleSettings = SessionLifecycleSettings.partial().strict();
export type UpdateSessionLifecycleSettings = z.infer<typeof UpdateSessionLifecycleSettings>;

/** Two branches of one project that change the same files (derived by the coordinator). */
export const Overlap = z.object({
  id: z.string(),
  projectId: z.string(),
  workspaceIds: z.tuple([z.string(), z.string()]),
  branches: z.tuple([z.string().nullable(), z.string().nullable()]),
  /** At most 50. */
  files: z.array(z.string()).max(50),
  /** Files a merge of the two branches would conflict in; [] merges cleanly; null or absent: not predicted. */
  conflicts: z.array(z.string()).max(50).nullable().optional(),
  detectedAt: z.string(),
});
export type Overlap = z.infer<typeof Overlap>;
export const OverlapList = z.object({ overlaps: z.array(Overlap) });
export type OverlapList = z.infer<typeof OverlapList>;

/** The Desk (overseer) settings, kept by the coordinator. */
export const OverseerSettings = z.object({
  enabled: z.boolean(),
  hostId: z.string().nullable(),
  profileId: z.string().nullable(),
  instructions: z.string().max(4000),
  /** Local time of the morning digest, "HH:MM", or null for none. */
  digestTime: z
    .string()
    .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/)
    .nullable(),
  timezone: z.string().min(1).max(64),
  needsInputMinutes: z.number().int().min(5).max(240),
  wakeOn: z.object({ failed: z.boolean(), review: z.boolean(), needsInput: z.boolean() }),
});
export type OverseerSettings = z.infer<typeof OverseerSettings>;
export const UpdateOverseerSettings = OverseerSettings.partial()
  .extend({ expectedRevision: z.number().int().min(0) })
  .strict();
export type UpdateOverseerSettings = z.infer<typeof UpdateOverseerSettings>;
export const OverseerState = z.object({
  settings: OverseerSettings,
  revision: z.number().int().min(0),
  sessionId: z.string().nullable(),
  /** The host used while none is picked: the coordinator's machine, or the only host. */
  defaultHostId: z.string().nullable().optional(),
  chapters: z.array(
    z.object({ sessionId: z.string(), startedAt: z.string(), endedAt: z.string().nullable() }),
  ),
  hostOnline: z.boolean(),
  costTodayUsd: z.number().nullable(),
  wakesToday: z.number().int().min(0),
  unavailableReason: z.string().nullable(),
});
export type OverseerState = z.infer<typeof OverseerState>;
