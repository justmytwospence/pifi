import { z } from "zod";
import { AGENT_FRAME_MAX_BYTES, AgentRequestFrame, AgentResultFrame } from "./agent-wire.js";
import {
  CheckResult,
  ControlMode,
  DEFAULT_WORKTREE_DIR,
  GitState,
  Interaction,
  NativeHandle,
  PiKeybindings,
  Platform,
  Profile,
  ProviderUsage,
  RuntimeCapabilities,
  RuntimeState,
  ThinkingLevel,
  TranscriptItem,
} from "./entities.js";
import { ErrorBody } from "./errors.js";
import { HostEvent, StreamDelta } from "./events.js";
import { HostGitHub } from "./github.js";
import { IssueHostPrepareBranchRequest } from "./issues.js";
import { Sha256 } from "./media.js";
import { HostPolicySampleRequest, HostToolPolicyContext } from "./policies.js";
import {
  PROJECT_SETTINGS_COPY_MAX_BYTES,
  PROJECT_SETTINGS_MAX_WATCH,
  ProjectSettingsFileName,
  ProjectSettingsManifest,
  ProjectSettingsTarget,
} from "./project-settings.js";
import { HostSessionFeed } from "./session-feed.js";
import { TermCoordinatorMsg, TermServerToViewer } from "./terminal-wire.js";
import { InteractionResponseSchema } from "./ui.js";
import { HOST_TOOL_COMMANDS } from "./workspace-tools.js";

const Origin = z.enum(["human", "automation"]);

/** Host feature: the host sends `activity` frames (system-wide input idle time). */
export const HOST_ACTIVITY_FEATURE = "hostActivity.v1";
/** Host feature, negotiated in `welcome`: the host sends `piKeymap` frames with its Pi keybindings.json. */
export const PI_KEYMAP_FEATURE = "piKeymap.v1";
/** Host feature: the host answers `workspace.log` and `workspace.diff` with `rev`. */
export const GIT_LOG_FEATURE = "gitLog.v1";
/** Host feature: the host answers `workspace.graph`, and `workspace.diff` with `rev` for any commit on a branch or tag. */
export const GIT_GRAPH_FEATURE = "gitGraph.v1";
/** Host feature: the host answers `workspace.paths`, and `workspace.graph` with `file`. */
export const FILE_INDEX_FEATURE = "fileIndex.v1";
export const GraphScope = z.enum(["branch", "all"]);
export type GraphScope = z.infer<typeof GraphScope>;
/** Host feature: safe checkout preview, confirmed clone, and targeted checkout location. */
export const CHECKOUT_PROVISION_FEATURE = "checkout.provision.v1";
/** Host feature: the host answers `workspace.conflicts` (git merge-tree). */
export const GIT_CONFLICTS_FEATURE = "gitConflicts.v1";
/** Host feature: the host answers `session.fork` and reports `settled.deliveryIds`. */
export const SESSION_SPAWN_FEATURE = "sessionSpawn.v1";
/** Host feature: the host answers `media.read` with a cached transcript image. */
export const MEDIA_FEATURE = "media.v1";
/** Host feature: the host answers `workspace.push` (push a worktree branch, never forced). */
export const WORKSPACE_PUSH_FEATURE = "workspace.push.v1";
/**
 * Host feature: `workspace.status` answers `landed` and `inUse`, and `workspace.remove` answers
 * `checkInUse` and `expectHead`.
 */
export const WORKSPACE_LANDED_FEATURE = "workspace.landed.v1";
/**
 * Host feature: the host answers `workspace.rebase` and `workspace.restore`, and `workspace.push`
 * with a `lease`.
 */
export const WORKSPACE_REBASE_FEATURE = "workspace.rebase.v1";
/**
 * Host feature: `workspace.create` and `dispatch.start`'s `createFrom` honor `requireNew`, and
 * refuse (`branch_exists`) a branch that exists locally, on origin or as a worktree. A host
 * without it would check the branch out, so the coordinator never sends the option to one.
 */
export const WORKSPACE_NEW_BRANCH_FEATURE = "workspace.newBranch.v1";
/**
 * Host feature: the host answers `session.sleep`, which stops an idle session only after checking
 * on the host that nothing would be lost (draft, dialog, queue, background work, terminal viewer).
 * The coordinator never sleeps sessions on a host without it.
 */
export const SESSION_SLEEP_FEATURE = "session.sleep.v1";
/** A narrower diff: only uncommitted work, or one commit (full SHA) against its first parent. */
export const DiffRev = z.string().regex(/^(uncommitted|[0-9a-f]{40})$/);
export type DiffRev = z.infer<typeof DiffRev>;

export const HostCommand = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.start"),
    sessionId: z.string(),
    title: z.string(),
    workspacePath: z.string(),
    projectId: z.string().nullable(),
    profile: Profile,
    nativeHandle: NativeHandle.nullable(),
    initialPrompt: z.string().nullable(),
    dispatchKey: z.string().nullable(),
    controlRevision: z.number().int(),
    controlMode: ControlMode,
    origin: Origin,
    readOnly: z.boolean().default(false),
    policyRequired: z.boolean().optional(),
    /** `overseer.v1`: run as the Desk (host-owned folder, PiFi tools only). */
    role: z.enum(["overseer"]).optional(),
    /** With `role: "overseer"`: Pi's system prompt (who Ask PiFi is and Spencer's standing instructions). */
    systemPrompt: z.string().max(16000).optional(),
  }),
  z.object({
    type: z.literal("session.deliverMessage"),
    sessionId: z.string(),
    messageId: z.string(),
    payload: z.object({
      deliveryId: z.string(),
      kind: z.enum(["message", "completion"]),
      text: z.string(),
    }),
    mode: z.enum(["steer", "queue"]),
    holdUntil: z.string(),
  }),
  HostPolicySampleRequest.extend({ type: z.literal("session.classifyPolicySample") }),
  z.object({
    type: z.literal("session.messageStatus"),
    sessionId: z.string(),
    messageIds: z.array(z.string().min(1)).min(1).max(100),
  }),
  z.object({
    type: z.literal("session.prompt"),
    sessionId: z.string(),
    text: z.string(),
    images: z.array(z.object({ mimeType: z.string(), data: z.string() })).default([]),
    mode: z.enum(["prompt", "steer", "followUp"]),
    origin: Origin,
    controlRevision: z.number().int(),
  }),
  z.object({ type: z.literal("session.abort"), sessionId: z.string(), clearQueue: z.boolean() }),
  /** `queueClear.v1`: empty Pi's queue without aborting; the receipt's result has the messages. */
  z.object({ type: z.literal("session.clearQueue"), sessionId: z.string() }),
  z.object({
    type: z.literal("session.stop"),
    sessionId: z.string(),
    /** Delete the record of how a terminal-started session was launched (archive). */
    forgetLaunch: z.boolean().optional(),
  }),
  /** `session.sleep.v1`: stop an idle session if nothing would be lost; see `SessionSleepResult`. */
  z.object({ type: z.literal("session.sleep"), sessionId: z.string() }),
  z.object({
    type: z.literal("session.answer"),
    sessionId: z.string(),
    interactionId: z.string(),
    revision: z.number().int(),
    response: InteractionResponseSchema,
    deviceId: z.string(),
  }),
  /** `devicePrompt.v1`: read a pending device sign-in's `DevicePrompt`, or null. */
  z.object({
    type: z.literal("session.devicePrompt"),
    sessionId: z.string(),
    interactionId: z.string(),
    revision: z.number().int(),
  }),
  z.object({
    type: z.literal("session.adapterAction"),
    sessionId: z.string(),
    generation: z.string().uuid().optional(),
    adapterId: z.string(),
    actionId: z.string(),
    payload: z.unknown(),
  }),
  z.object({
    type: z.literal("session.adapterLog"),
    sessionId: z.string(),
    adapterId: z.string(),
    path: z.string().min(1).max(4096),
  }),
  z.object({
    type: z.literal("session.setControl"),
    sessionId: z.string(),
    controlRevision: z.number().int(),
    mode: ControlMode,
  }),
  z.object({ type: z.literal("session.rename"), sessionId: z.string(), title: z.string() }),
  z.object({ type: z.literal("session.importable") }),
  z.object({ type: z.literal("session.readNative"), sessionFile: z.string() }),
  z.object({ type: z.literal("session.snapshot"), sessionId: z.string() }),
  z.object({ type: z.literal("session.models"), sessionId: z.string() }),
  z.object({ type: z.literal("session.commands"), sessionId: z.string() }),
  z.object({
    type: z.literal("session.complete"),
    sessionId: z.string(),
    text: z.string().max(500),
  }),
  z.object({ type: z.literal("session.tree"), sessionId: z.string() }),
  /** `mcp.v1`: the built-in MCP servers' tool lists. */
  z.object({ type: z.literal("session.mcp"), sessionId: z.string() }),
  /** `mcp.v1`: run Pi's `/mcp reconnect|login <server>`. */
  z.object({
    type: z.literal("session.mcpAction"),
    sessionId: z.string(),
    server: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    verb: z.enum(["reconnect", "login"]),
  }),
  /** `mcpSignIn.v1`: Pi's `/mcp login` in a helper Pi, driven step by step. */
  z.object({
    type: z.literal("session.mcpSignIn"),
    sessionId: z.string(),
    server: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    op: z.enum(["start", "status", "complete", "cancel"]),
    flowId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional(),
    redirectUrl: z.string().max(4096).optional(),
  }),
  /** `hostQueueActivity.v1`: live, read-only host queue snapshot, without arguments. */
  z.strictObject({ type: z.literal("host.activity") }),
  /** `providerSignIn.v1`: Pi's model providers and their sign-in status on this host. */
  z.object({ type: z.literal("host.providers") }),
  /** `providerSignIn.v1`: Pi's provider login in a helper process, driven step by step. */
  z.object({
    type: z.literal("host.providerSignIn"),
    op: z.enum(["start", "status", "answer", "cancel"]),
    providerId: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,64}$/)
      .optional(),
    method: z.enum(["oauth", "api_key"]).optional(),
    flowId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional(),
    promptId: z
      .string()
      .regex(/^p[0-9]{1,6}$/)
      .optional(),
    value: z.string().max(8192).optional(),
  }),
  z.object({
    type: z.literal("session.branch"),
    sessionId: z.string(),
    entryId: z.string().nullable(),
    fork: z.boolean(),
  }),
  /** `sessionSpawn.v1`: copy a session's conversation into a Pi session for `cwd`; returns a NativeHandle. */
  z.object({
    type: z.literal("session.fork"),
    sessionId: z.string(),
    cwd: z.string(),
    /** End the copy at the message that made this tool call (else at the leaf). Older hosts ignore it. */
    toolCallId: z.string().optional(),
  }),
  z.object({
    type: z.literal("session.navigate"),
    sessionId: z.string(),
    entryId: z.string(),
    summarize: z.boolean(),
    instructions: z.string().max(2000).nullable(),
  }),
  z.object({ type: z.literal("session.reload"), sessionId: z.string() }),
  z.object({ type: z.literal("session.adapters"), sessionId: z.string() }),
  z.object({ type: z.literal("session.reloadAdapters"), sessionId: z.string() }),
  z.object({ type: z.literal("session.export"), sessionId: z.string() }),
  z.object({
    type: z.literal("session.setModel"),
    sessionId: z.string(),
    provider: z.string().min(1),
    modelId: z.string().min(1),
  }),
  z.object({ type: z.literal("session.setThinking"), sessionId: z.string(), level: ThinkingLevel }),
  z.object({
    type: z.literal("session.compact"),
    sessionId: z.string(),
    instructions: z.string().nullable(),
  }),
  z.object({
    type: z.literal("checkout.inspect"),
    path: z.string(),
    /** Ask origin for its current default branch first (a bounded network query); older hosts ignore it. */
    refreshDefault: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal("checkout.preview"),
    root: z.string().min(1).max(4096),
    folderName: z.string().min(1).max(128),
  }),
  z.strictObject({
    type: z.literal("checkout.provision"),
    root: z.string().min(1).max(4096),
    folderName: z.string().min(1).max(128),
    expectedPath: z.string().min(1).max(4096),
    cloneUrl: z.string().min(1).max(4096),
    /** Only carried by a confirmed live command. Never persist or replay this payload. */
    grant: z.strictObject({
      token: z
        .string()
        .min(1)
        .max(4096)
        .refine((token) => !/[^!-~]/.test(token)),
      expiresAt: z.iso.datetime({ offset: true }),
    }),
  }),
  z.strictObject({ type: z.literal("checkout.locate"), cwd: z.string().min(1).max(4096) }),
  z.object({
    type: z.literal("workspace.discover"),
    checkoutPath: z.string(),
    worktreeDir: z.string().default(DEFAULT_WORKTREE_DIR),
  }),
  z.object({
    type: z.literal("workspace.create"),
    checkoutPath: z.string(),
    branch: z.string(),
    base: z.string(),
    setupCommand: z.string().nullable(),
    worktreeDir: z.string().default(DEFAULT_WORKTREE_DIR),
    /** `workspace.newBranch.v1`: refuse a branch that already exists instead of checking it out. */
    requireNew: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("workspace.status"),
    path: z.string(),
    base: z.string().nullable(),
    /** `workspace.landed.v1`: also report `git.landed` (may fetch the base). */
    landed: z.boolean().optional(),
    /**
     * `workspace.landed.v1`: also answer `inUse`, who other than an idle shell works in the
     * worktree (null: nobody; a description when unknown).
     */
    inUse: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("workspace.push"),
    path: z.string(),
    branch: z.string().min(1).max(255),
    /**
     * `workspace.rebase.v1`: the remote head this push may replace (force-with-lease). Absent: a
     * plain push, which fails unless it fast-forwards.
     */
    lease: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .optional(),
    /**
     * `workspace.rebase.v1`: the first publish of a new branch. The push is refused when the
     * remote already has a branch of that name (a lease that expects no ref), so an existing
     * branch is never extended. Not combined with `lease`.
     */
    absent: z.boolean().optional(),
  }),
  /**
   * `workspace.rebase.v1`: bring a clean worktree's branch up to date with its base `onto`:
   * fetch, fast-forward to the remote branch when it only moved ahead, then rebase onto the base
   * as the host resolves it (the remote one, or the local branch when the work was built on
   * that). `upstream` is the base commit the branch was last built on, for a base that was itself
   * rewritten. A conflict aborts and leaves the branch as it was.
   */
  z.object({
    type: z.literal("workspace.rebase"),
    path: z.string(),
    branch: z.string().min(1).max(255),
    onto: z.string().min(1).max(255),
    upstream: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .optional(),
  }),
  /** `workspace.rebase.v1`: put a clean worktree's branch back on a commit it was on before. */
  z.object({
    type: z.literal("workspace.restore"),
    path: z.string(),
    branch: z.string().min(1).max(255),
    to: z.string().regex(/^[0-9a-f]{40}$/),
  }),
  z.object({
    type: z.literal("workspace.remove"),
    path: z.string(),
    checkoutPath: z.string(),
    base: z.string().nullable(),
    force: z.object({ dirty: z.boolean(), unmerged: z.boolean() }),
    /** Also delete the worktree's local branch (hosts before GitHub issue sync ignore it). */
    deleteBranch: z.boolean().optional(),
    /** Refuse when a program other than an idle shell has the worktree as its working directory. */
    checkInUse: z.boolean().optional(),
    /**
     * `workspace.landed.v1`: the HEAD the caller checked; refuse when the worktree's HEAD moved,
     * and delete the branch only while it still points there.
     */
    expectHead: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .optional(),
  }),
  z.object({
    type: z.literal("workspace.diff"),
    path: z.string(),
    base: z.string().nullable(),
    file: z.string().nullable(),
    /** Hosts without gitLog.v1 never receive it. */
    rev: DiffRev.optional(),
  }),
  z.object({
    type: z.literal("workspace.log"),
    path: z.string(),
    base: z.string().nullable(),
    limit: z.number().int().min(1).max(200),
  }),
  z.object({
    type: z.literal("workspace.graph"),
    path: z.string(),
    base: z.string().nullable(),
    scope: GraphScope,
    limit: z.number().int().min(1).max(1000),
    /** Only commits that touch this file (workspace-relative); hosts without fileIndex.v1 never receive it. */
    file: z.string().min(1).max(4096).optional(),
  }),
  z.object({ type: z.literal("workspace.paths"), path: z.string() }),
  /** `gitConflicts.v1`: predict, for each pair of commits, the files a merge would conflict in. */
  z.object({
    type: z.literal("workspace.conflicts"),
    checkoutPath: z.string(),
    pairs: z
      .array(
        z.object({
          ours: z.string().regex(/^[0-9a-f]{40}$/),
          theirs: z.string().regex(/^[0-9a-f]{40}$/),
        }),
      )
      .max(50),
  }),
  z.object({ type: z.literal("workspace.files"), path: z.string(), dir: z.string() }),
  z.object({ type: z.literal("workspace.readFile"), path: z.string(), file: z.string() }),
  IssueHostPrepareBranchRequest.extend({ type: z.literal("tracker.prepareBranch") }),
  z.object({
    type: z.literal("dispatch.start"),
    dispatchKey: z.string(),
    runId: z.string(),
    taskId: z.string(),
    sessionId: z.string(),
    projectId: z.string(),
    title: z.string(),
    workspace: z.union([
      z.object({ path: z.string() }),
      z.object({
        createFrom: z.object({
          checkoutPath: z.string(),
          branch: z.string(),
          base: z.string(),
          setupCommand: z.string().nullable(),
          worktreeDir: z.string().default(DEFAULT_WORKTREE_DIR),
          /** `workspace.newBranch.v1`: refuse a branch that already exists instead of checking it out. */
          requireNew: z.boolean().optional(),
        }),
      }),
    ]),
    nativeHandle: NativeHandle.nullable(),
    profile: Profile,
    prompt: z.string(),
    /** The launch's own revision; a takeover always carries a newer one. */
    controlRevision: z.number().int(),
    controlMode: ControlMode.default("automation"),
    policyRequired: z.boolean().optional(),
  }),
  z.object({ type: z.literal("dispatch.reconcile"), dispatchKey: z.string() }),
  z.object({ type: z.literal("media.read"), sha256: Sha256 }),
  /** Report these checkouts' project settings now (the result) and on every change (frames). */
  z.strictObject({
    type: z.literal("projectSettings.watch"),
    checkouts: z.array(ProjectSettingsTarget).max(PROJECT_SETTINGS_MAX_WATCH),
  }),
  z.strictObject({
    type: z.literal("projectSettings.read"),
    checkout: ProjectSettingsTarget,
    file: ProjectSettingsFileName,
  }),
  /** Replace one file, only when the host's current copy still has `expectedSha256` (null: absent). */
  z.strictObject({
    type: z.literal("projectSettings.write"),
    checkout: ProjectSettingsTarget,
    file: ProjectSettingsFileName,
    contentBase64: z
      .string()
      .max(Math.ceil(PROJECT_SETTINGS_COPY_MAX_BYTES / 3) * 4)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
    sha256: Sha256,
    expectedSha256: Sha256.nullable(),
  }),
  z.object({
    type: z.literal("checks.run"),
    sessionId: z.string(),
    path: z.string(),
    commands: z.array(z.string()),
  }),
  ...HOST_TOOL_COMMANDS,
]);
export type HostCommand = z.infer<typeof HostCommand>;
export type HostCommandType = HostCommand["type"];
export type HostCommandOf<T extends HostCommandType> = Extract<HostCommand, { type: T }>;

/** Result payloads for commands that return data. */
export const ImportableSession = z.object({
  sessionFile: z.string(),
  sessionId: z.string(),
  cwd: z.string(),
  name: z.string().nullable(),
  mtime: z.string(),
  inactive: z.boolean(),
});
export type ImportableSession = z.infer<typeof ImportableSession>;

export const DiscoveredWorktree = z.object({
  path: z.string(),
  head: z.string().nullable(),
  branch: z.string().nullable(),
  bare: z.boolean(),
  detached: z.boolean(),
  locked: z.boolean(),
  prunable: z.boolean(),
  provenance: z.enum(["managed", "discovered", "main"]),
  git: GitState.nullable(),
});
export type DiscoveredWorktree = z.infer<typeof DiscoveredWorktree>;

export const CheckoutInfo = z.object({
  root: z.string(),
  commonDir: z.string(),
  repoIdentity: z.string(),
  defaultBranch: z.string(),
});
export type CheckoutInfo = z.infer<typeof CheckoutInfo>;

export const CheckoutPreviewResult = z.object({
  path: z.string(),
  root: z.string(),
  state: z.enum(["missing", "existing", "collision"]),
  checkout: CheckoutInfo.optional(),
});
export type CheckoutPreviewResult = z.infer<typeof CheckoutPreviewResult>;

export const CheckoutLocateResult = z
  .object({ checkout: CheckoutInfo, worktreePath: z.string() })
  .nullable();
export type CheckoutLocateResult = z.infer<typeof CheckoutLocateResult>;

export const GitCommit = z.object({
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  subject: z.string().max(300),
  author: z.string().max(200),
  authoredAt: z.string(),
  pushed: z.boolean(),
});
export type GitCommit = z.infer<typeof GitCommit>;

export const LogResult = z.object({
  /** The base branch the commits are counted from. */
  base: z.string(),
  /** `branch`: commits since the merge base; `recent`: HEAD's latest commits (no commits of its own). */
  scope: z.enum(["branch", "recent"]),
  commits: z.array(GitCommit).max(200),
  truncated: z.boolean(),
  /** Changed and untracked files not committed yet. */
  uncommitted: z.number().int().min(0),
});
export type LogResult = z.infer<typeof LogResult>;

const GraphSha = z.string().regex(/^[0-9a-f]{40}$/);
export const GraphCommit = z.object({
  sha: GraphSha,
  parents: z.array(GraphSha).max(64),
  subject: z.string().max(300),
  /** Message body after the subject, trimmed, at most 1000 characters. */
  body: z.string().max(1000),
  author: z.string().max(200),
  authoredAt: z.string(),
});
export type GraphCommit = z.infer<typeof GraphCommit>;
export const GraphRef = z.object({
  /** Short name: `dev`, `origin/dev`, `v1.2.0`. */
  name: z.string().max(255),
  kind: z.enum(["branch", "remote", "tag"]),
  sha: GraphSha,
});
export type GraphRef = z.infer<typeof GraphRef>;
export const GraphResult = z.object({
  base: z.string(),
  /** Where HEAD left `base`; null when unknown. */
  mergeBase: GraphSha.nullable(),
  head: z.object({ sha: GraphSha.nullable(), branch: z.string().nullable() }),
  upstream: z
    .object({
      name: z.string(),
      sha: GraphSha,
      ahead: z.number().int().min(0),
      behind: z.number().int().min(0),
    })
    .nullable(),
  /** Refs pointing at listed commits only. */
  refs: z.array(GraphRef).max(1000),
  /** Topological order, newest first. */
  commits: z.array(GraphCommit).max(1000),
  truncated: z.boolean(),
  uncommitted: z.number().int().min(0),
});
export type GraphResult = z.infer<typeof GraphResult>;

/** Every tracked and untracked (not ignored) file of a workspace, relative to its root. */
export const PathsResult = z.object({
  paths: z.array(z.string()).max(50000),
  truncated: z.boolean(),
});
export type PathsResult = z.infer<typeof PathsResult>;

export const DiffFile = z.object({
  path: z.string(),
  oldPath: z.string().nullable(),
  added: z.number().int(),
  deleted: z.number().int(),
  status: z.enum(["added", "modified", "deleted", "renamed", "untracked", "binary"]),
});
export type DiffFile = z.infer<typeof DiffFile>;

/** `workspace.push` result: the pushed head. */
export const WorkspacePushResult = z.object({
  head: z.string().regex(/^[0-9a-f]{40}$/),
  branch: z.string(),
});
export type WorkspacePushResult = z.infer<typeof WorkspacePushResult>;

/**
 * `workspace.rebase` result. `before` is the head it started from. `base` is the tip of the base
 * the branch follows: the remote one, or the local branch when that is what it was built on
 * (unpushed base work, a patch stack on an upstream that moved); `remote` is the remote tip.
 */
export const WorkspaceRebaseResult = z.object({
  status: z.enum(["rebased", "current", "conflict", "diverged", "dirty"]),
  before: z.string().regex(/^[0-9a-f]{40}$/),
  head: z.string().regex(/^[0-9a-f]{40}$/),
  base: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .nullable(),
  remote: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .nullable()
    .default(null),
  /** Conflicting files (status `conflict`). */
  files: z.array(z.string()).max(200),
  /** Whether every commit of the branch is already in the base (nothing left to land). */
  landed: z.boolean(),
});
export type WorkspaceRebaseResult = z.infer<typeof WorkspaceRebaseResult>;

export const DiffResult = z.object({
  base: z.string(),
  files: z.array(DiffFile),
  patch: z.string().nullable(),
});
export type DiffResult = z.infer<typeof DiffResult>;

export const FileEntry = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(["file", "dir", "symlink"]),
  size: z.number().int().nullable(),
});
export type FileEntry = z.infer<typeof FileEntry>;

export const ReconcileResult = z.union([
  z.object({ known: z.literal(false) }),
  z.object({
    known: z.literal(true),
    sessionId: z.string().nullable(),
    state: z.enum(["accepted", "workspace_ready", "started", "failed"]),
    runtime: RuntimeState.nullable(),
    workspacePath: z.string().nullable(),
    nativeHandle: NativeHandle.nullable(),
    error: z.string().nullable(),
    /** `{started: "unknown"}` when the host restarted after Pi may have been spawned. */
    errorDetails: z.record(z.string(), z.unknown()).nullable().default(null),
  }),
]);
export type ReconcileResult = z.infer<typeof ReconcileResult>;

export const DispatchStartResult = z.object({
  sessionId: z.string(),
  workspacePath: z.string(),
  nativeHandle: NativeHandle.nullable(),
  reused: z.boolean(),
  /** Why the launch prompt was not delivered to Pi (the session itself started), if it was not. */
  promptError: z.string().nullable().optional(),
});
export type DispatchStartResult = z.infer<typeof DispatchStartResult>;

export const AnswerResult = z.object({
  status: z.enum(["answered", "already_answered"]),
  interaction: Interaction,
});
export type AnswerResult = z.infer<typeof AnswerResult>;

export const SnapshotResult = z.object({
  partial: z.array(TranscriptItem),
  pendingInteractions: z.array(Interaction),
});
export type SnapshotResult = z.infer<typeof SnapshotResult>;

export const ChecksResult = z.object({ results: z.array(CheckResult) });
/** `session.sleep` result: whether the session was stopped, and why not. */
export const SessionSleepResult = z.object({ slept: z.boolean(), reason: z.string().optional() });
export type SessionSleepResult = z.infer<typeof SessionSleepResult>;
/** Per pair: the conflicting files ([] merges cleanly), or null when it could not be predicted. */
export const ConflictsResult = z.object({
  results: z.array(
    z.object({ ours: z.string(), theirs: z.string(), conflicts: z.array(z.string()).nullable() }),
  ),
});
export type ConflictsResult = z.infer<typeof ConflictsResult>;
export type ChecksResult = z.infer<typeof ChecksResult>;

export const Receipt = z.union([
  z.object({ commandId: z.string(), ok: z.literal(true), result: z.unknown() }),
  z.object({ commandId: z.string(), ok: z.literal(false), error: ErrorBody }),
]);
export type Receipt = z.infer<typeof Receipt>;

declare const TextEncoder: { new (): { encode(input: string): Uint8Array } };

/** Trusted host attestation is not part of the extension's global/local request envelope. */
export const HostAgentRequestFrame = AgentRequestFrame.safeExtend({
  policyContext: HostToolPolicyContext.optional(),
})
  .strict()
  .superRefine((frame, ctx) => {
    if (
      frame.method === "policy.evaluate"
        ? frame.policyContext === undefined
        : Object.hasOwn(frame, "policyContext")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["policyContext"],
        message: "Host policy context is required only for policy.evaluate.",
      });
    }
    try {
      if (new TextEncoder().encode(JSON.stringify(frame)).length <= AGENT_FRAME_MAX_BYTES) return;
    } catch {
      // Circular/non-JSON records cannot be sent on the host wire.
    }
    ctx.addIssue({ code: "custom", message: "Host agent frame exceeds 128 KiB or is not JSON." });
  });
export type HostAgentRequestFrame = z.infer<typeof HostAgentRequestFrame>;

/** Host -> coordinator frames. */
export const HostToCoordinator = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    hostId: z.string(),
    credential: z.string(),
    name: z.string(),
    agentVersion: z.string(),
    piVersion: z.string().nullable(),
    piCompatible: z.boolean(),
    platform: Platform,
    capabilities: RuntimeCapabilities.nullable(),
    github: HostGitHub.optional(),
    protocolVersion: z.number().int(),
    features: z.array(z.string()).optional(),
    /** Hash of the machine's boot ID (host-agent machine.ts); absent from older hosts. */
    machine: z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .optional(),
  }),
  HostAgentRequestFrame,
  z.object({ type: z.literal("event"), hostSeq: z.number().int(), event: HostEvent }),
  z.object({ type: z.literal("stream"), delta: StreamDelta }),
  z.object({ type: z.literal("receipt"), receipt: Receipt }),
  z.object({ type: z.literal("pong") }),
  z.object({ type: z.literal("activity"), idleMs: z.number().int().nonnegative() }),
  z.object({ type: z.literal("usage"), usage: z.array(ProviderUsage) }),
  z.object({ type: z.literal("piKeymap"), keybindings: PiKeybindings.nullable() }),
  /** A watched checkout's project settings changed (only after `projectSettings.watch`). */
  z.object({
    type: z.literal("projectSettings"),
    commonDir: z.string(),
    settings: ProjectSettingsManifest,
  }),
  z.object({ type: z.literal("term"), streamId: z.string(), msg: TermServerToViewer }),
  /** The latest snapshot of another runtime's sessions (`sessionFeed.v1`), or null to clear it. */
  z.object({ type: z.literal("sessionFeed"), feed: HostSessionFeed.nullable() }),
]);
export type HostToCoordinator = z.infer<typeof HostToCoordinator>;

/** Coordinator -> host frames. */
export const CoordinatorToHost = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    coordinatorVersion: z.string(),
    ackedHostSeq: z.number().int(),
    features: z.array(z.string()).optional(),
  }),
  AgentResultFrame,
  z.object({ type: z.literal("ack"), hostSeq: z.number().int() }),
  z.object({ type: z.literal("command"), commandId: z.string(), command: HostCommand }),
  z.object({ type: z.literal("ping") }),
  z.object({ type: z.literal("reject"), error: ErrorBody }),
  z.object({ type: z.literal("term"), streamId: z.string(), msg: TermCoordinatorMsg }),
]);
export type CoordinatorToHost = z.infer<typeof CoordinatorToHost>;
