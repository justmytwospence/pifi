import { z } from "zod";
import { Sha256 } from "./media.js";

/**
 * The host's tools for one worktree (search, edit, named commands) and its machine's resources.
 * Each is its own host feature, negotiated in `welcome` and only over a private transport
 * (HTTPS or loopback), because the frames carry file contents, commands and their output.
 */

/** Host feature: the host answers `workspace.search` (literal content search with ripgrep). */
export const WORKSPACE_SEARCH_FEATURE = "workspaceSearch.v1";
/** Host feature: the host answers `workspace.writeFile`, and `workspace.readFile` with `sha256`. */
export const WORKSPACE_EDIT_FEATURE = "workspaceEdit.v1";
/** Host feature: the host answers `workspace.action*` from its own quick-actions.json. */
export const WORKSPACE_ACTIONS_FEATURE = "workspaceActions.v1";
/** Host feature: the host answers `host.resources` (CPU, memory, disk). */
export const HOST_RESOURCES_FEATURE = "hostResources.v1";

export const HOST_TOOL_FEATURES = [
  WORKSPACE_SEARCH_FEATURE,
  WORKSPACE_EDIT_FEATURE,
  WORKSPACE_ACTIONS_FEATURE,
  HOST_RESOURCES_FEATURE,
] as const;

/** The feature a host must have negotiated before one of these commands is sent to it. */
export const HOST_TOOL_COMMAND_FEATURE = {
  "workspace.search": WORKSPACE_SEARCH_FEATURE,
  "workspace.writeFile": WORKSPACE_EDIT_FEATURE,
  "workspace.actions": WORKSPACE_ACTIONS_FEATURE,
  "workspace.actionStart": WORKSPACE_ACTIONS_FEATURE,
  "workspace.actionStatus": WORKSPACE_ACTIONS_FEATURE,
  "workspace.actionCancel": WORKSPACE_ACTIONS_FEATURE,
  "host.resources": HOST_RESOURCES_FEATURE,
} as const;
export type HostToolCommandType = keyof typeof HOST_TOOL_COMMAND_FEATURE;

/** The feature `type` needs, or null when it is not one of these commands. */
export function hostToolFeature(type: string): string | null {
  return Object.hasOwn(HOST_TOOL_COMMAND_FEATURE, type)
    ? HOST_TOOL_COMMAND_FEATURE[type as HostToolCommandType]
    : null;
}

const RelPath = z.string().min(1).max(4096);
const Millis = z.number().int().nonnegative();

export const SEARCH_MAX_LINES = 200;
export const SEARCH_QUERY_MAX = 256;
/** Longest excerpt of a matching line, in UTF-16 units. */
export const SEARCH_EXCERPT_MAX = 300;

/** Literal text to find: one line, not blank. */
export const WorkspaceSearchQuery = z
  .string()
  .min(1)
  .max(SEARCH_QUERY_MAX)
  .refine((q) => q.trim() !== "" && !/[\0\r\n]/.test(q), "Search for one line of text");

export const WorkspaceSearchBody = z.strictObject({
  query: WorkspaceSearchQuery,
  caseSensitive: z.boolean().default(false),
});
export type WorkspaceSearchBody = z.infer<typeof WorkspaceSearchBody>;

export const WorkspaceSearchLine = z.strictObject({
  /** Workspace-relative path. */
  path: RelPath,
  /** One-based line number. */
  line: z.number().int().min(1),
  /** Part of the line around its first match. */
  text: z.string().max(SEARCH_EXCERPT_MAX),
  /** Matches inside `text`, as UTF-16 [start, end). */
  ranges: z.array(z.tuple([z.number().int().min(0), z.number().int().min(0)])).max(100),
});
export type WorkspaceSearchLine = z.infer<typeof WorkspaceSearchLine>;

export const WorkspaceSearchResult = z.strictObject({
  lines: z.array(WorkspaceSearchLine).max(SEARCH_MAX_LINES),
  /** A limit (lines, bytes or time) ended the search early. */
  truncated: z.boolean(),
});
export type WorkspaceSearchResult = z.infer<typeof WorkspaceSearchResult>;

/** Largest file PiFi shows or edits. */
export const WORKSPACE_FILE_MAX_BYTES = 1024 * 1024;

export const WorkspaceWriteBody = z.strictObject({
  file: RelPath,
  text: z.string().max(WORKSPACE_FILE_MAX_BYTES),
  /** SHA-256 of the bytes the edit started from; a different file on disk is a conflict. */
  expectedSha256: Sha256,
});
export type WorkspaceWriteBody = z.infer<typeof WorkspaceWriteBody>;

export const WorkspaceWriteResult = z.strictObject({
  sha256: Sha256,
  size: z.number().int().min(0).max(WORKSPACE_FILE_MAX_BYTES),
});
export type WorkspaceWriteResult = z.infer<typeof WorkspaceWriteResult>;

/** A worktree as the coordinator knows it; the host checks all of it before it writes or runs. */
export const WorktreeTarget = z.strictObject({
  path: z.string().min(1).max(4096),
  checkoutPath: z.string().min(1).max(4096),
  /** The branch it must be on; null for a detached HEAD. */
  branch: z.string().min(1).max(255).nullable(),
});
export type WorktreeTarget = z.infer<typeof WorktreeTarget>;

export const WorkspaceActionTarget = WorktreeTarget.extend({
  projectId: z.string().min(1).max(200),
  workspaceId: z.string().min(1).max(4096),
});
export type WorkspaceActionTarget = z.infer<typeof WorkspaceActionTarget>;

export const WorkspaceActionId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
export const WorkspaceActionRunId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const WorkspaceAction = z.strictObject({
  id: WorkspaceActionId,
  label: z.string().min(1).max(80),
  command: z.string().min(1).max(4096),
  timeoutSeconds: z.number().int().min(1).max(1800),
  /** Confirms exactly this command in this worktree at this commit; good for one start, for 5 minutes. */
  digest: Sha256,
});
export type WorkspaceAction = z.infer<typeof WorkspaceAction>;

export const WorkspaceActionState = z.enum([
  "running",
  "succeeded",
  "failed",
  "canceled",
  "timed_out",
  /** The host agent stopped while it ran: what it did is unknown. */
  "interrupted",
]);
export type WorkspaceActionState = z.infer<typeof WorkspaceActionState>;

/** Most output kept of a run, in bytes. */
export const ACTION_TAIL_BYTES = 16 * 1024;

export const WorkspaceActionRun = z.strictObject({
  runId: WorkspaceActionRunId,
  id: WorkspaceActionId,
  state: WorkspaceActionState,
  startedAt: Millis,
  endedAt: Millis.nullable(),
  exitCode: z.number().int().nullable(),
  /** The end of its output; empty once the host forgot it. */
  tail: z.string().max(ACTION_TAIL_BYTES),
});
export type WorkspaceActionRun = z.infer<typeof WorkspaceActionRun>;

export const WorkspaceActionsResult = z.strictObject({
  actions: z.array(WorkspaceAction).max(32),
  latest: WorkspaceActionRun.nullable(),
  /** Why the host's quick-actions.json is not used, if it is not. */
  problem: z.string().max(300).nullable(),
});
export type WorkspaceActionsResult = z.infer<typeof WorkspaceActionsResult>;

export const WorkspaceActionStartBody = z.strictObject({
  id: WorkspaceActionId,
  digest: Sha256,
  /** Chosen by the web app; the same request never starts a second run. */
  requestId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
});
export type WorkspaceActionStartBody = z.infer<typeof WorkspaceActionStartBody>;

export const WorkspaceActionStarted = z.strictObject({ runId: WorkspaceActionRunId });
export type WorkspaceActionStarted = z.infer<typeof WorkspaceActionStarted>;

export const WorkspaceActionRunBody = z.strictObject({ runId: WorkspaceActionRunId });
export type WorkspaceActionRunBody = z.infer<typeof WorkspaceActionRunBody>;

/** What this workspace's host can do now (`GET /api/workspaces/:id/tools`). */
export const WorkspaceTools = z.object({
  search: z.boolean(),
  edit: z.boolean(),
  actions: z.boolean(),
});
export type WorkspaceTools = z.infer<typeof WorkspaceTools>;

const Bytes = z.number().int().nonnegative();
/** One measurement of a host's machine; null where the machine did not say. */
export const HostResources = z.strictObject({
  sampledAt: Millis,
  cpuPct: z.number().min(0).max(100).nullable(),
  cores: z.number().int().min(1).nullable(),
  totalMem: Bytes.nullable(),
  /**
   * What the system calls free: on Linux, what programs can still get; on macOS, only what holds
   * nothing at all, so file caches count as used.
   */
  freeMem: Bytes.nullable(),
  /** The volume that holds the host agent's state. */
  totalDisk: Bytes.nullable(),
  availableDisk: Bytes.nullable(),
});
export type HostResources = z.infer<typeof HostResources>;

/** The host commands for these tools (`HostCommand`). */
export const HOST_TOOL_COMMANDS = [
  z.strictObject({
    type: z.literal("workspace.search"),
    path: z.string().min(1).max(4096),
    query: WorkspaceSearchQuery,
    caseSensitive: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("workspace.writeFile"),
    target: WorktreeTarget,
    file: RelPath,
    text: z.string().max(WORKSPACE_FILE_MAX_BYTES),
    expectedSha256: Sha256,
  }),
  z.strictObject({ type: z.literal("workspace.actions"), target: WorkspaceActionTarget }),
  z.strictObject({
    type: z.literal("workspace.actionStart"),
    target: WorkspaceActionTarget,
    id: WorkspaceActionId,
    digest: Sha256,
    requestId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  }),
  z.strictObject({
    type: z.literal("workspace.actionStatus"),
    target: WorkspaceActionTarget,
    runId: WorkspaceActionRunId,
  }),
  z.strictObject({
    type: z.literal("workspace.actionCancel"),
    target: WorkspaceActionTarget,
    runId: WorkspaceActionRunId,
  }),
  z.strictObject({ type: z.literal("host.resources") }),
] as const;
