import {
  type Checkout,
  type HostCommandOf,
  issueBranchSet,
  NativeHandle,
  newId,
  PiFiError,
  type Profile,
  type Project,
  type Session,
  type StartedBy,
  sessionInScope,
  type ThinkingLevel,
  type TranscriptItem,
  titleFrom,
  type Workspace,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";
import {
  assertPolicyLaunchHost,
  currentPolicyLaunchRequirement,
  policyFamily,
} from "../policies/launch.js";
import { getService } from "../services.js";
import { requireWorkProject } from "../work-projects.js";
import {
  predictedWorktreePath,
  recordCreatedWorkspace,
  refreshCheckoutWorkspaces,
  worktreeDirOf,
} from "../workspaces.js";

/** A worktree create may wait behind others on its checkout (each fetch is bounded at 12 s). */
const WORKSPACE_CREATE_TIMEOUTS = 4;

export const LIVE_RUNTIMES: Session["runtime"][] = ["starting", "idle", "running", "waiting_input"];

/** Throws `host_unreachable` / `pi_incompatible` unless the host can start sessions. */
export function requireUsableHost(ctx: CoordinatorContext, hostId: string): void {
  const host = ctx.store.hosts.require(hostId);
  if (host.revokedAt) throw new PiFiError("forbidden", `Host ${host.name} was revoked`);
  if (!ctx.hostHub.isConnected(hostId)) {
    throw new PiFiError("host_unreachable", `Host ${host.name} is offline`, { hostId });
  }
  if (!host.piCompatible) {
    throw new PiFiError(
      "pi_incompatible",
      `Pi ${host.piVersion ?? "(not found)"} on ${host.name} is outside the tested range`,
      { hostId },
    );
  }
}

/** Requires a connected host (any Pi version), for non-session commands. */
export function requireConnected(ctx: CoordinatorContext, hostId: string): void {
  const host = ctx.store.hosts.require(hostId);
  if (!ctx.hostHub.isConnected(hostId)) {
    throw new PiFiError("host_unreachable", `Host ${host.name} is offline`, { hostId });
  }
}

/** Profile by id, else the project default, else the first (seeded "Default"). */
export function resolveProfile(
  ctx: CoordinatorContext,
  profileId: string | null | undefined,
  project?: Project | null,
): Profile {
  const id = profileId ?? project?.defaultProfileId ?? null;
  if (id) return ctx.store.profiles.require(id);
  const first = ctx.store.profiles.list(undefined, [], "created_at, rowid")[0];
  if (!first) throw new PiFiError("invalid_request", "No Pi profile configured");
  return first;
}

/** Append a coordinator-authored notice to a session transcript. */
export function appendNotice(
  ctx: CoordinatorContext,
  session: Session,
  level: "info" | "warning" | "error",
  text: string,
): TranscriptItem {
  return ctx.store.tx(() => {
    const item: TranscriptItem = {
      id: newId("itm"),
      sessionId: session.id,
      order: ctx.store.maxItemOrder(session.id) + 1,
      at: ctx.store.nowIso(),
      kind: "notice",
      data: { level, text },
    };
    ctx.store.upsertItem(item);
    ctx.store.appendEvent(
      "transcript.item",
      { sessionId: session.id, hostId: session.hostId, projectId: session.projectId ?? undefined },
      item,
    );
    return item;
  });
}

/**
 * Replace a session's transcript after a rewind: bumps the epoch so clients drop cached copies.
 * Returns the new epoch.
 */
export function resetTranscript(
  ctx: CoordinatorContext,
  sessionId: string,
  items: TranscriptItem[],
): number {
  return ctx.store.tx(() => {
    ctx.store.replaceItems(sessionId, items);
    const cur = ctx.store.sessions.require(sessionId);
    const epoch = (cur.transcriptEpoch ?? 0) + 1;
    ctx.store.putSession({ ...cur, transcriptEpoch: epoch });
    ctx.store.appendEvent(
      "transcript.reset",
      { sessionId, hostId: cur.hostId, projectId: cur.projectId ?? undefined },
      { sessionId, epoch },
    );
    return epoch;
  });
}

/** Mark a session failed with an error notice (no optimistic success). */
export function failSession(ctx: CoordinatorContext, sessionId: string, message: string): void {
  ctx.store.tx(() => {
    const s = ctx.store.sessions.get(sessionId);
    if (!s) return;
    ctx.store.putSession({
      ...s,
      runtime: "failed",
      runtimeDetail: message,
      lastActivityAt: ctx.store.nowIso(),
    });
    appendNotice(ctx, s, "error", message);
  });
}

export interface StartOptions {
  initialPrompt: string | null;
  nativeHandle: NativeHandle | null;
  controlRevision?: number;
  controlMode?: "automation" | "human";
  origin?: "human" | "automation";
  dispatchKey?: string | null;
  /** Launch protected whatever the rules say (the Desk always is). */
  requirePolicies?: boolean;
}

/** Send `session.start` for a stored session and apply the receipt. */
export async function startOnHost(
  ctx: CoordinatorContext,
  session: Session,
  opts: StartOptions,
): Promise<Session> {
  // Resume/clone/new process all use stored identity/profile and the associated run's limits.
  session = ctx.store.sessions.require(session.id);
  const checkProject = () => {
    if (session.projectId) requireWorkProject(ctx, session.projectId);
  };
  checkProject();
  const run = ctx.store.runForSession(session);
  const computed = currentPolicyLaunchRequirement(ctx, {
    sessionId: session.id,
    ...policyFamily(session, (id) => ctx.store.sessions.get(id)),
    profileId: session.profileSnapshot.id,
    continuation: run?.limits ?? { enabled: false },
  });
  const requirement =
    opts.requirePolicies || session.role === "overseer"
      ? { ...computed, required: true }
      : computed;
  assertPolicyLaunchHost(ctx, session.hostId, requirement);
  const cmd: HostCommandOf<"session.start"> = {
    type: "session.start",
    sessionId: session.id,
    title: session.title,
    workspacePath: session.cwd,
    projectId: session.projectId,
    profile: session.profileSnapshot,
    nativeHandle: opts.nativeHandle,
    initialPrompt: opts.initialPrompt,
    dispatchKey: opts.dispatchKey ?? null,
    controlRevision: opts.controlRevision ?? 1,
    controlMode: opts.controlMode ?? "human",
    origin: opts.origin ?? "human",
    readOnly: session.readOnly,
    ...(session.role === "overseer"
      ? {
          role: session.role,
          // Who it is goes in Pi's system prompt, never into the conversation.
          systemPrompt: getService(ctx, "overseer")?.systemPrompt(),
        }
      : {}),
    ...(ctx.hostHub.negotiatedFeatures(session.hostId).has("policies.v1")
      ? { policyRequired: requirement.required }
      : {}),
  };
  type StartReceipt = { nativeHandle?: NativeHandle | null; promptError?: string | null };
  let result: StartReceipt | undefined;
  try {
    result = await ctx.hostHub.request<StartReceipt | undefined>(session.hostId, cmd, {
      timeoutMs: ctx.config.sessionStartTimeoutMs,
      beforeSend: checkProject,
    });
  } catch (err) {
    if (err instanceof PiFiError && err.code === "timeout") {
      ctx.store.tx(() => {
        const current = ctx.store.sessions.get(session.id);
        if (current?.runtime === "starting") {
          ctx.store.putSession({
            ...current,
            runtimeDetail:
              "The host has not confirmed startup yet. Pi may still be starting; check the terminal before retrying.",
          });
        }
      });
    }
    throw err;
  }
  if (typeof result?.promptError === "string" && result.promptError) {
    // Pi is up but never got its first prompt: a session waiting on its reply must not wait.
    getService(ctx, "sessionOutcomes")?.failLaunch(
      session.id,
      `Its task was not delivered: ${result.promptError}`,
    );
  }
  return ctx.store.tx(() => {
    const s = ctx.store.sessions.require(session.id);
    const handle = result?.nativeHandle ?? null;
    if (handle && JSON.stringify(handle) !== JSON.stringify(s.nativeHandle)) {
      return ctx.store.putSession({ ...s, nativeHandle: handle });
    }
    return s;
  });
}

export type WorkspaceChoice =
  | { existingId: string }
  | {
      checkoutId: string;
      newBranch: string;
      base?: string | null;
      /** The host refuses the branch when it already exists (needs `workspace.newBranch.v1`). */
      requireNew?: boolean | undefined;
    };

/** Pin a session to a scope when the scope would not show it otherwise. */
export function pinIfOutsideScope(
  ctx: CoordinatorContext,
  scopeId: string,
  sessionId: string,
): void {
  const { store } = ctx;
  store.tx(() => {
    const cur = store.scopes.get(scopeId);
    const fresh = store.sessions.get(sessionId);
    if (!cur || !fresh || cur.sessionIds.includes(fresh.id)) return;
    const workspaces = Object.fromEntries(store.workspaces.list().map((w) => [w.id, w]));
    const issueSet = issueBranchSet(cur, store.issues.list());
    if (cur.mode === "pinned" || !sessionInScope(cur, fresh, workspaces, issueSet)) {
      store.putScope({
        ...cur,
        sessionIds: [...cur.sessionIds, fresh.id],
        updatedAt: store.nowIso(),
      });
    }
  });
}

/** Create a workspace through the host and record it. */
export async function createWorkspace(
  ctx: CoordinatorContext,
  checkout: Checkout,
  branch: string,
  base: string | null | undefined,
  opts: { requireNew?: boolean | undefined } = {},
): Promise<Workspace> {
  const project = requireWorkProject(ctx, checkout.projectId);
  requireConnected(ctx, checkout.hostId);
  const chosen = base ?? null;
  const baseBranch = chosen ?? checkout.defaultBranch;
  const predicted = predictedWorktreePath(checkout, project, branch);
  let result: Record<string, unknown> | undefined;
  try {
    result = await ctx.hostHub.request<Record<string, unknown> | undefined>(
      checkout.hostId,
      {
        type: "workspace.create",
        checkoutPath: checkout.path,
        branch,
        base: baseBranch,
        setupCommand: project.setupCommand,
        worktreeDir: worktreeDirOf(project),
        ...(opts.requireNew ? { requireNew: true } : {}),
      },
      {
        // Creates on one checkout run one at a time on the host, each with a bounded fetch:
        // several started together must not time out while they wait their turn.
        timeoutMs: ctx.config.commandTimeoutMs * WORKSPACE_CREATE_TIMEOUTS,
        beforeSend: () => {
          requireWorkProject(ctx, project.id);
        },
      },
    );
  } catch (err) {
    // An earlier attempt the coordinator gave up on may have created it after all: adopt the
    // managed worktree of this branch, unless a session already works in it.
    if (!opts.requireNew && err instanceof PiFiError && err.code === "path_collision") {
      const found = (await refreshCheckoutWorkspaces(ctx, checkout)).find(
        (w) => w.path === predicted && w.branch === branch,
      );
      const busy =
        found &&
        ctx.store.sessions
          .list("workspace_id = ? AND archived_at IS NULL", [found.id])
          .some((s) => LIVE_RUNTIMES.includes(s.runtime));
      if (found && !busy) return found;
    }
    throw err;
  }
  return recordCreatedWorkspace(ctx, project, checkout, {
    path: typeof result?.path === "string" ? result.path : predicted,
    branch: typeof result?.branch === "string" ? result.branch : branch,
    // Only a chosen base is stored; without one the worktree follows the default branch.
    baseBranch: chosen,
    git: result?.git,
    setup: result?.setup,
  });
}

/**
 * `POST /api/sessions`: validate, record the session as `starting`, return it, then create the
 * workspace if needed and start Pi in the background. Failures mark the session `failed`.
 */
export function createSession(
  ctx: CoordinatorContext,
  input: {
    projectId: string;
    workspace: WorkspaceChoice;
    profileId?: string | null;
    prompt: string;
    title?: string;
    /** Who started it (coordinator-owned provenance). */
    startedBy?: StartedBy | undefined;
    /**
     * Continue this session's conversation (same project and host) instead of a new one, as it
     * was at this tool call (an agent's pifi_start_session), not as it is once the worktree exists.
     */
    forkFrom?: { sessionId: string; toolCallId?: string | undefined } | undefined;
    /** Run on this model and effort instead of the profile's (kept in the session's profile snapshot). */
    model?: { provider: string | null; id: string } | undefined;
    thinking?: ThinkingLevel | undefined;
  },
  recordAssociation?: (session: Session) => void,
): { session: Session; started: Promise<void> } {
  const project = requireWorkProject(ctx, input.projectId);
  const profile: Profile = {
    ...resolveProfile(ctx, input.profileId, project),
    ...(input.model ? { provider: input.model.provider, model: input.model.id } : {}),
    ...(input.thinking ? { thinking: input.thinking } : {}),
  };
  let hostId: string;
  let workspace: Workspace | null = null;
  let checkout: Checkout | null = null;
  if ("existingId" in input.workspace) {
    workspace = ctx.store.workspaces.require(input.workspace.existingId);
    if (workspace.projectId !== project.id) {
      throw new PiFiError("invalid_request", "Workspace belongs to another project");
    }
    if (workspace.archivedAt) throw new PiFiError("conflict", "Workspace is archived");
    hostId = workspace.hostId;
  } else {
    checkout = ctx.store.checkouts.require(input.workspace.checkoutId);
    if (checkout.projectId !== project.id) {
      throw new PiFiError("invalid_request", "Checkout belongs to another project");
    }
    hostId = checkout.hostId;
  }
  const forkFrom = input.forkFrom;
  if (forkFrom) {
    const source = ctx.store.sessions.require(forkFrom.sessionId);
    if (source.projectId !== project.id) {
      throw new PiFiError("invalid_request", "A fork continues a session of the same project");
    }
    if (source.hostId !== hostId) {
      throw new PiFiError(
        "invalid_request",
        "A fork starts on the host of the session it continues",
      );
    }
    if (!source.nativeHandle?.sessionFile) {
      throw new PiFiError(
        "invalid_request",
        "This session is not saved yet, so it cannot be forked",
      );
    }
    if (!ctx.hostHub.supportsSessionSpawn(hostId)) {
      throw new PiFiError(
        "unsupported_capability",
        "This host cannot fork a session into another worktree yet; update its PiFi",
      );
    }
  }
  const sessionId = newId("ses");
  assertPolicyLaunchHost(
    ctx,
    hostId,
    currentPolicyLaunchRequirement(ctx, {
      sessionId,
      ...(input.startedBy
        ? policyFamily({ startedBy: input.startedBy }, (id) => ctx.store.sessions.get(id))
        : { starterSessionId: null }),
      profileId: profile.id,
      continuation: { enabled: false },
    }),
  );
  const now = ctx.store.nowIso();
  const host = ctx.store.hosts.require(hostId);
  const session: Session = {
    id: sessionId,
    title: input.title?.trim() || titleFrom(input.prompt),
    subtitle: null,
    hostId,
    workspaceId: workspace?.id ?? null,
    projectId: project.id,
    cwd:
      workspace?.path ??
      predictedWorktreePath(
        checkout!,
        project,
        (input.workspace as { newBranch: string }).newBranch,
      ),
    nativeHandle: null,
    profileSnapshot: profile,
    runtime: "starting",
    runtimeDetail: workspace ? "Starting Pi…" : "Creating worktree…",
    connectivity: host.connectivity,
    runId: null,
    taskId: null,
    provenance: "created",
    readOnly: false,
    lastActivityAt: now,
    archivedAt: null,
    queue: { steering: [], followUp: [] },
    stats: null,
    lastAssistantText: null,
    createdAt: now,
    ...(input.startedBy ? { startedBy: input.startedBy } : {}),
  };
  const record = (s: Session) =>
    ctx.store.tx(() => {
      const saved = ctx.store.putSession(s);
      recordAssociation?.(saved);
      return saved;
    });
  record(session);
  const choice = input.workspace;
  // Closed (archived) while it was still being created: it must not start and run its task.
  const closed = () => {
    const cur = ctx.store.sessions.get(session.id);
    if (!cur?.archivedAt) return false;
    ctx.store.tx(() => {
      const now = ctx.store.sessions.require(session.id);
      if (now.runtime === "starting")
        ctx.store.putSession({
          ...now,
          runtime: "stopped",
          runtimeDetail: "Closed before it started",
        });
    });
    return true;
  };
  const run = async () => {
    const t0 = Date.now();
    let startAttempted = false;
    try {
      let s = session;
      if (!("existingId" in choice)) {
        const ws = await createWorkspace(ctx, checkout!, choice.newBranch, choice.base, {
          requireNew: choice.requireNew,
        });
        ctx.log.info(
          { sessionId: session.id, ms: Date.now() - t0 },
          "session start: worktree ready",
        );
        const cur = ctx.store.sessions.require(session.id);
        s = record({ ...cur, workspaceId: ws.id, cwd: ws.path, runtimeDetail: "Starting Pi…" });
      }
      if (closed()) return;
      let nativeHandle: NativeHandle | null = null;
      if (forkFrom) {
        nativeHandle = NativeHandle.parse(
          await ctx.hostHub.request(
            hostId,
            {
              type: "session.fork",
              sessionId: forkFrom.sessionId,
              cwd: s.cwd,
              ...(forkFrom.toolCallId ? { toolCallId: forkFrom.toolCallId } : {}),
            },
            { timeoutMs: 30_000 },
          ),
        );
        s = record({ ...ctx.store.sessions.require(session.id), nativeHandle });
      }
      if (closed()) return;
      startAttempted = true;
      await startOnHost(ctx, s, {
        initialPrompt: input.prompt.trim() ? input.prompt : null,
        nativeHandle,
        // A session another session or automation started gets its task from an agent, not a
        // person: it is not human input (which resets the reply chain and counts as the user's).
        ...(input.startedBy ? { origin: "automation" as const } : {}),
      });
      ctx.log.info(
        { sessionId: session.id, ms: Date.now() - t0 },
        "session start: started on host",
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (startAttempted && err instanceof PiFiError && err.code === "timeout") {
        ctx.log.warn({ err, sessionId: session.id }, "session start acknowledgement timed out");
        return;
      }
      ctx.log.warn({ err, sessionId: session.id }, "session start failed");
      ctx.store.tx(() => {
        if (ctx.store.sessions.get(session.id)?.runtime === "starting") {
          failSession(ctx, session.id, `Could not start the session: ${message}`);
        }
      });
    }
  };
  // Inside a caller's transaction (an agent tool's receipt), the host hears of it only after commit.
  let done!: () => void;
  const started = new Promise<void>((resolve) => {
    done = resolve;
  });
  ctx.store.afterCommit(() => {
    void run().finally(done);
  });
  return { session, started };
}
