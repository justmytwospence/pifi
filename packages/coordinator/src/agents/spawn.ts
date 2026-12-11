import { randomUUID } from "node:crypto";
import {
  isLiveRuntime,
  PiFiError,
  type Session,
  type SpawnAgentSession,
  type StopAgentSession,
  titleFrom,
} from "@pifi/protocol";
import { branchPlacement, startSessionOnBranch } from "../branches.js";
import type { CoordinatorContext } from "../context.js";
import { familyStarterIds } from "../policies/launch.js";
import { requireService } from "../services.js";
import { archiveSession, stopSession } from "../sessions/control.js";
import type { Store } from "../store.js";
import { predictedWorktreePath } from "../workspaces.js";
import { familyBudget, familyDescendants, noteForkBaseline } from "./family.js";
import { messageSenderTitle } from "./messages.js";

/**
 * Open sessions one session may have started at once: live, or stopped or interrupted with a
 * conversation that can be resumed (a host restart stops them all, and resuming them is one
 * message away). Only closing one (archiving it) or a start that failed outright frees a place.
 */
export const MAX_LIVE_CHILDREN = 6;
/**
 * Levels of started sessions below a session the user started: a started session may start
 * sessions once more, and those cannot.
 */
export const MAX_FAMILY_DEPTH = 2;
/** Open started sessions in one family, at every level, counted against its root. */
export const MAX_FAMILY_SESSIONS = 12;

/** Open: live, or stopped or interrupted with a conversation that can be resumed. */
const isOpen = (s: Session) => isLiveRuntime(s.runtime) || !!s.nativeHandle;

export interface SpawnResult {
  session: { id: string; title: string; branch: string; worktreePath: string; runtime: string };
  subscriptionId: string;
}

function preamble(
  caller: Session,
  args: SpawnAgentSession,
  depth: number,
  worktree: string,
): string {
  const parts = [
    `[PiFi] You are a session started by another session, "${caller.title}" (${caller.id}), to work on branch ${args.branch} in its own worktree, ${worktree}.`,
  ];
  if (args.context === "fork") {
    parts.push(
      `Everything above this message is that session's conversation, carried over. You are now the session in the worktree, not the one that called pifi_start_session; do not start a session for this same task again. Paths above are that session's (its working directory is ${caller.cwd}): work in ${worktree}, not there.`,
    );
  }
  parts.push(
    depth < MAX_FAMILY_DEPTH
      ? "You may start sessions of your own for parts of this task with pifi_start_session; they cannot start further sessions."
      : "You cannot start sessions yourself.",
  );
  parts.push(
    "Your final reply to this task is returned to that session on its own, with what PiFi observes about your branch (commits, uncommitted changes, pull request), so do not message it to report progress.",
  );
  if (args.context === "fresh") {
    parts.push(
      `You do not have its conversation: if the task leaves something out, look it up with pifi_read_session (sessionId ${caller.id}, optionally a query) before asking.`,
    );
  }
  return parts.join(" ");
}

/**
 * The child's model: the one asked for, else a fork keeps the caller's (the copied conversation
 * stays in its prompt cache); a fresh session gets its profile's.
 */
function modelFor(
  caller: Session,
  args: SpawnAgentSession,
): { provider: string | null; id: string } | undefined {
  if (args.model) {
    const slash = args.model.indexOf("/");
    return slash > 0
      ? { provider: args.model.slice(0, slash), id: args.model.slice(slash + 1) }
      : { provider: null, id: args.model };
  }
  if (args.context === "fork" && caller.model) {
    return { provider: caller.model.provider, id: caller.model.id };
  }
  return undefined;
}

/**
 * The family limits on starting work below `caller`, whether a session (`pifi_start_session`) or
 * a task an agent creates (`pifi_create_task`, whose sessions count as started by the caller):
 * depth, the caller's six open children, the family's twelve, and a spent run budget. Returns
 * the caller's depth.
 */
export function assertMayStart(store: Store, caller: Session, what: string): number {
  const lookup = (id: string) => store.sessions.get(id);
  // The sessions above the caller, nearest first; the last is the family's root.
  const above = familyStarterIds(caller, lookup);
  const callerDepth = above.length;
  if (callerDepth >= MAX_FAMILY_DEPTH) {
    throw new PiFiError(
      "forbidden",
      `Started sessions may ${what} only ${MAX_FAMILY_DEPTH - 1} level further. Ask the session that started you, or the user.`,
    );
  }
  const rootId = above.at(-1) ?? caller.id;
  const started = store.sessions
    .list("archived_at IS NULL")
    .filter((s) => s.startedBy?.kind === "session" && isOpen(s));
  const open = started.filter(
    (s) => s.startedBy?.kind === "session" && s.startedBy.sessionId === caller.id,
  );
  if (open.length >= MAX_LIVE_CHILDREN) {
    throw new PiFiError(
      "rate_limited",
      `This session already has ${MAX_LIVE_CHILDREN} open sessions it started. Close one first (pifi_stop_session with action close).`,
    );
  }
  const budget = familyBudget(store, caller);
  if (budget?.spent) {
    throw new PiFiError(
      "forbidden",
      "The run's token or cost budget is spent, counting the sessions it started, so no more work can be started. Finish with what you have, or ask the user to raise the budget.",
    );
  }
  const family = started.filter((s) => familyStarterIds(s, lookup).at(-1) === rootId);
  if (family.length >= MAX_FAMILY_SESSIONS) {
    throw new PiFiError(
      "rate_limited",
      `This family of sessions already has ${MAX_FAMILY_SESSIONS} open started sessions. Close some first (pifi_stop_session with action close), or ask the session that started you.`,
    );
  }
  return callerDepth;
}

/** Where the child will work: the branch's worktree, or where it will be created. */
function worktreeFor(ctx: CoordinatorContext, caller: Session, branch: string): string {
  const { project, checkout, workspace } = branchPlacement(ctx, {
    projectId: caller.projectId!,
    branch,
    hostId: caller.hostId,
  });
  return workspace?.path ?? predictedWorktreePath(checkout, project, branch);
}

/**
 * `pifi_start_session`: start a session on a branch of the caller's project, on the caller's host,
 * fresh or carrying the caller's conversation, and return its reply to the caller. Runs inside the
 * agent receipt transaction: the host is contacted only after it commits.
 */
export function spawnSession(
  ctx: CoordinatorContext,
  caller: Session,
  args: SpawnAgentSession,
  causal: { chainId: string | null; depth: number },
  toolCallId?: string,
): SpawnResult {
  const { store } = ctx;
  if (!caller.projectId) {
    throw new PiFiError(
      "invalid_request",
      "Start this session in a project before starting another session.",
    );
  }
  const callerDepth = assertMayStart(store, caller, "start sessions");
  if (causal.depth + 1 > 4) {
    throw new PiFiError(
      "invalid_request",
      "Reply limit reached. Wait for human input before starting another session.",
    );
  }
  if (!ctx.hostHub.supportsSessionSpawn(caller.hostId)) {
    throw new PiFiError(
      "unsupported_capability",
      "This host's PiFi cannot start sessions for agents yet; update it.",
    );
  }
  const session = startSessionOnBranch(ctx, {
    projectId: caller.projectId,
    branch: args.branch,
    hostId: caller.hostId,
    base: args.base,
    prompt: `${preamble(caller, args, callerDepth + 1, worktreeFor(ctx, caller, args.branch))}\n\nTask:\n${args.prompt}`,
    profileId: store.profiles.get(caller.profileSnapshot.id) ? caller.profileSnapshot.id : null,
    title: args.title ?? titleFrom(args.prompt),
    startedBy: { kind: "session", sessionId: caller.id },
    // The fork is the conversation as it was at this call, not once the worktree exists.
    ...(args.context === "fork" ? { forkFrom: { sessionId: caller.id, toolCallId } } : {}),
    model: modelFor(caller, args),
    thinking: args.thinking,
    subscribe: {
      subscriber: { kind: "session", sessionId: caller.id },
      trigger: "launch",
      chainId: causal.chainId,
      depth: causal.depth + 1,
      gate: args.gate,
    },
  });
  if (args.context === "fork") noteForkBaseline(store, session.id, caller);
  const row = store.st
    .get("SELECT id FROM session_subscriptions WHERE session_id = ? ORDER BY created_at LIMIT 1")
    .get(session.id) as { id: string };
  return {
    session: {
      id: session.id,
      title: session.title,
      branch: args.branch,
      worktreePath: session.cwd,
      runtime: session.runtime,
    },
    subscriptionId: row.id,
  };
}

const busy = (s: Session | undefined) => s?.runtime === "running" || s?.runtime === "waiting_input";

/**
 * `pifi_stop_session`: end the current turn of a session the caller started (it stays and can be
 * messaged again), or close it (also archive it; its worktree and branch stay). The host is asked
 * after the receipt commits; a failure comes back as an inbox notice, and whoever waits on the
 * session's reply hears that the turn was interrupted or that it ended.
 */
export function stopStartedSession(
  ctx: CoordinatorContext,
  caller: Session,
  args: StopAgentSession,
): { ok: true; sessionId: string; action: StopAgentSession["action"]; status: "started" } {
  const { store } = ctx;
  const target = store.sessions.require(args.sessionId);
  // The sessions it started, and the ones those started: closing a child must not orphan its
  // own children, which nobody else could stop.
  if (!familyStarterIds(target, (id) => store.sessions.get(id)).includes(caller.id)) {
    throw new PiFiError(
      "forbidden",
      "You can only stop sessions you started, or sessions they started.",
    );
  }
  if (target.archivedAt) throw new PiFiError("conflict", "That session is already closed.");
  // A starting session has no turn yet: an interrupt would do nothing, and its task would run.
  if (args.action === "interrupt" && target.runtime === "starting") {
    throw new PiFiError(
      "conflict",
      "That session is still starting, so it has no turn to interrupt yet. Close it (action close) to stop it, or interrupt it once it is running.",
    );
  }
  const closeOne = async (id: string) => {
    if (busy(store.sessions.get(id))) await stopSession(ctx, id);
    // The abort settles asynchronously; an archive is refused while the turn is still ending.
    for (let i = 0; i < 60 && busy(store.sessions.get(id)); i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!store.sessions.get(id)?.archivedAt) await archiveSession(ctx, id);
  };
  const run = async () => {
    if (args.action !== "close") {
      if (busy(store.sessions.get(target.id))) await stopSession(ctx, target.id);
      return;
    }
    // Its own started sessions first (deepest first), so none is left running without a starter.
    const below = familyDescendants(store, target.id)
      .filter((s) => !s.archivedAt)
      .reverse();
    for (const s of below) await closeOne(s.id);
    await closeOne(target.id);
  };
  store.afterCommit(() => {
    run().catch((err: unknown) => {
      const messages = requireService(ctx, "messages");
      const text = `[PiFi action result] Could not ${args.action} ${messageSenderTitle(target.title)} (${target.id}): ${err instanceof Error ? err.message : String(err)}`;
      messages.captureCompletion({
        id: `act_${randomUUID().replace(/-/g, "")}`,
        senderSessionId: null,
        recipientSessionId: caller.id,
        body: { type: "session.stop", sessionId: target.id, action: args.action, ok: false },
        text,
        createdAt: store.nowIso(),
      });
      messages.wake();
    });
  });
  return { ok: true, sessionId: target.id, action: args.action, status: "started" };
}
