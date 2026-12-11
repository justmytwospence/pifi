import {
  type Checkout,
  type OpenBranchRequest,
  PiFiError,
  primarySession,
  type Session,
  type StartedBy,
  type ThinkingLevel,
} from "@pifi/protocol";
import { type SessionSubscriptionInput, subscribeToSession } from "./agents/session-outcomes.js";
import type { CoordinatorContext } from "./context.js";
import { createSession, pinIfOutsideScope } from "./sessions/service.js";
import { requireWorkProject } from "./work-projects.js";
import { predictedWorktreePath, refreshCheckoutWorkspaces } from "./workspaces.js";

export interface OpenBranchInput {
  projectId: string;
  branch: string;
  hostId?: string | undefined;
  base?: string | null | undefined;
  prompt?: string | undefined;
  profileId?: string | null | undefined;
  title?: string | undefined;
  scopeId?: string | undefined;
  /** COMPAT(scopes-rename): remove after 2027-03-01. The old name of scopeId. */
  viewId?: string | undefined;
  another?: boolean | undefined;
  /**
   * The branch must not exist yet: a branch that exists as a local branch, on the remote or as a
   * worktree is refused (`branch_exists`) instead of being checked out. A branch PiFi already
   * has a worktree for is refused at once; the host refuses the others when it creates the
   * worktree, so that session ends as failed with the reason. A host that cannot check it
   * (without `workspace.newBranch.v1`) is refused too, never trusted to be unsure.
   */
  requireNew?: boolean | undefined;
  /** Issue work requires a known remote branch; preparation failure must not create another. */
  requireRemoteBranch?: boolean | undefined;
  /** Who starts it (coordinator-owned provenance). */
  startedBy?: StartedBy | undefined;
  /** Continue this session's conversation in the new session. */
  forkFrom?: { sessionId: string; toolCallId?: string | undefined } | undefined;
  /** Run on this model and effort instead of the profile's. */
  model?: { provider: string | null; id: string } | undefined;
  thinking?: ThinkingLevel | undefined;
  /** Return the new session's reply to this subscriber (recorded with the session). */
  subscribe?: Omit<SessionSubscriptionInput, "sessionId"> | undefined;
}

const branchExists = (branch: string) =>
  new PiFiError("branch_exists", `Branch ${branch} already exists; it must be a new branch`, {
    branch,
  });

const topSessions = (ctx: CoordinatorContext, workspaceId: string) =>
  ctx.store.sessions
    .list("workspace_id = ? AND archived_at IS NULL", [workspaceId])
    .filter((s) => s.provenance !== "subagent");

interface IssueBranchOpen {
  strictRemote?: boolean;
  prepareRemote: boolean;
  freshAllocation: boolean;
  beforeProvision(checkout: Checkout): void;
  recordSession(session: Session): void;
}

/** Existing branch placements first, then the project's configured default. */
export function branchPlacement(
  ctx: CoordinatorContext,
  input: Pick<OpenBranchInput, "projectId" | "branch" | "hostId">,
) {
  const { store } = ctx;
  const project = requireWorkProject(ctx, input.projectId);
  const checkouts = store.checkouts.list("project_id = ?", [project.id]);
  const matches = store.workspaces
    .list("project_id = ? AND archived_at IS NULL", [project.id])
    .filter((w) => w.branch === input.branch);
  let busiest: { hostId: string; at: string } | null = null;
  for (const w of matches) {
    const p = primarySession(topSessions(ctx, w.id));
    if (p && (!busiest || p.lastActivityAt > busiest.at))
      busiest = { hostId: w.hostId, at: p.lastActivityAt };
  }
  const defaultHost =
    project.defaultHostId && checkouts.some((c) => c.hostId === project.defaultHostId)
      ? project.defaultHostId
      : undefined;
  const hostId =
    input.hostId ?? busiest?.hostId ?? matches[0]?.hostId ?? defaultHost ?? checkouts[0]?.hostId;
  if (!hostId) throw new PiFiError("conflict", "Prepare a checkout before opening a branch");
  const workspace = matches.find((w) => w.hostId === hostId);
  const checkout =
    checkouts.find((c) => c.hostId === hostId && c.id === workspace?.checkoutId) ??
    checkouts.find((c) => c.hostId === hostId);
  if (!checkout) {
    throw new PiFiError("conflict", "Prepare a checkout on this host", { hostId });
  }
  return { project, checkout, workspace };
}

/**
 * Open a project's branch: return its primary session when it has one, else start a session in
 * its worktree, creating the worktree first when the branch has none on the chosen host.
 */
export async function openBranch(
  ctx: CoordinatorContext,
  input: OpenBranchInput | OpenBranchRequest,
  issue?: IssueBranchOpen,
): Promise<{ session: Session; created: boolean }> {
  const { store } = ctx;
  const scopeId = input.scopeId ?? input.viewId;
  if (scopeId) store.scopes.require(scopeId);
  const { project, checkout, workspace } = branchPlacement(ctx, input);
  const { hostId } = checkout;
  const requireNew = "requireNew" in input && input.requireNew === true;
  if (requireNew && workspace) throw branchExists(input.branch);
  let ws = workspace;
  if (!ws && !issue?.freshAllocation) {
    try {
      await refreshCheckoutWorkspaces(ctx, checkout);
    } catch (err) {
      ctx.log.debug({ err, checkoutId: checkout.id }, "open branch: discovery failed");
    }
    ws = store.workspaces
      .list("checkout_id = ? AND archived_at IS NULL", [checkout.id])
      .find((w) => w.branch === input.branch);
    if (requireNew && ws) throw branchExists(input.branch);
  }
  if (ws && issue?.freshAllocation) {
    throw new PiFiError(
      "conflict",
      "A worktree appeared on the proposed issue branch; refresh before opening it",
    );
  }
  const needsPreparation = issue?.prepareRemote ?? !ws;
  const existing = () => (ws && !input.another ? primarySession(topSessions(ctx, ws.id)) : null);
  const primary = needsPreparation ? null : existing();
  if (primary) return { session: primary, created: false };
  const common = {
    projectId: project.id,
    profileId: input.profileId ?? null,
    prompt: input.prompt ?? "",
    ...(input.title ? { title: input.title } : {}),
  };
  const beforeProvision = () => {
    requireWorkProject(ctx, project.id);
    issue?.beforeProvision(checkout);
  };
  beforeProvision();
  if (needsPreparation) {
    try {
      const preparation = await ctx.hostHub.request<{ ok?: boolean }>(
        hostId,
        {
          type: "tracker.prepareBranch",
          checkoutPath: checkout.path,
          branch: input.branch,
          ...(issue?.strictRemote ? { strict: true } : {}),
        },
        { timeoutMs: 60_000, beforeSend: beforeProvision },
      );
      if ("requireRemoteBranch" in input && input.requireRemoteBranch && preparation?.ok !== true) {
        throw new PiFiError(
          "conflict",
          "The host did not confirm preparation of the linked remote branch",
        );
      }
    } catch (err) {
      if ("requireRemoteBranch" in input && input.requireRemoteBranch) throw err;
      ctx.log.debug({ err, branch: input.branch }, "open branch: prepareBranch failed");
    }
    beforeProvision();
    const preparedPrimary = existing();
    if (preparedPrimary) return { session: preparedPrimary, created: false };
  }
  const subscribeOnce = subscriber(ctx, input);
  const { session } = createSession(
    ctx,
    {
      ...common,
      workspace: ws
        ? { existingId: ws.id }
        : {
            checkoutId: checkout.id,
            newBranch: input.branch,
            base: input.base ?? null,
            ...(requireNew ? { requireNew: true } : {}),
          },
      ...starter(input),
    },
    (s) => {
      issue?.recordSession(s);
      subscribeOnce(s);
    },
  );
  if (scopeId) pinIfOutsideScope(ctx, scopeId, session.id);
  return { session, created: true };
}

/** Subscribes on the session's first save only (createSession saves it again as it starts). */
function subscriber(
  ctx: CoordinatorContext,
  input: OpenBranchInput | OpenBranchRequest,
): (session: Session) => void {
  let done = false;
  return (session) => {
    if (done || !("subscribe" in input) || !input.subscribe) return;
    done = true;
    subscribeToSession(ctx.store, { ...input.subscribe, sessionId: session.id });
  };
}

/** The coordinator-only start fields, absent from an `OpenBranchRequest`. */
function starter(input: OpenBranchInput | OpenBranchRequest) {
  return {
    startedBy: "startedBy" in input ? input.startedBy : undefined,
    forkFrom: "forkFrom" in input ? input.forkFrom : undefined,
    model: "model" in input ? input.model : undefined,
    thinking: "thinking" in input ? input.thinking : undefined,
  };
}

/**
 * Start a session on a branch from inside a transaction (an agent tool, the Desk, a scheduler):
 * no discovery and no remote preparation, and the host hears of it only after commit. A branch
 * that already has a session is refused: one writer per worktree. A session whose start failed
 * is no writer and cannot be messaged, so it does not hold the branch.
 */
export function startSessionOnBranch(ctx: CoordinatorContext, input: OpenBranchInput): Session {
  const { project, checkout, workspace } = branchPlacement(ctx, input);
  if (input.requireNew && workspace) throw branchExists(input.branch);
  const primary = workspace
    ? primarySession(topSessions(ctx, workspace.id).filter((s) => s.runtime !== "failed"))
    : null;
  // A session still creating this branch's worktree has no workspace yet: it holds the branch.
  const creating = workspace
    ? undefined
    : ctx.store.sessions
        .list("archived_at IS NULL AND workspace_id IS NULL AND host_id = ?", [checkout.hostId])
        .find(
          (s) =>
            s.runtime === "starting" &&
            s.cwd === predictedWorktreePath(checkout, project, input.branch),
        );
  const holder = primary ?? creating;
  if (holder) {
    throw new PiFiError(
      "conflict",
      `Branch ${input.branch} already has a session (${holder.id}). Message it with pifi_send instead.`,
      { sessionId: holder.id },
    );
  }
  const { session } = createSession(
    ctx,
    {
      projectId: project.id,
      profileId: input.profileId ?? null,
      prompt: input.prompt ?? "",
      ...(input.title ? { title: input.title } : {}),
      workspace: workspace
        ? { existingId: workspace.id }
        : {
            checkoutId: checkout.id,
            newBranch: input.branch,
            base: input.base ?? null,
            ...(input.requireNew ? { requireNew: true } : {}),
          },
      ...starter(input),
    },
    subscriber(ctx, input),
  );
  return session;
}
