import {
  isLiveRuntime,
  PiFiError,
  type Session,
  type SpawnAgentSession,
  titleFrom,
} from "@pifi/protocol";
import { startSessionOnBranch } from "../branches.js";
import type { CoordinatorContext } from "../context.js";

/** Live sessions one session may have started at once. */
export const MAX_LIVE_CHILDREN = 6;

export interface SpawnResult {
  session: { id: string; title: string; branch: string; worktreePath: string; runtime: string };
  subscriptionId: string;
}

function preamble(caller: Session, args: SpawnAgentSession): string {
  const parts = [
    `[PiFi] You are a session started by another session, "${caller.title}" (${caller.id}), to work on branch ${args.branch} in its own worktree.`,
  ];
  if (args.context === "fork") {
    parts.push(
      "Everything above this message is that session's conversation, carried over. You are now the session in the worktree, not the one that called pifi_start_session; do not start another session.",
    );
  }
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
 * `pifi_start_session`: start a session on a branch of the caller's project, on the caller's host,
 * fresh or carrying the caller's conversation, and return its reply to the caller. Runs inside the
 * agent receipt transaction: the host is contacted only after it commits.
 */
export function spawnSession(
  ctx: CoordinatorContext,
  caller: Session,
  args: SpawnAgentSession,
  causal: { chainId: string | null; depth: number },
): SpawnResult {
  const { store } = ctx;
  if (!caller.projectId) {
    throw new PiFiError(
      "invalid_request",
      "Start this session in a project before starting another session.",
    );
  }
  if (caller.startedBy?.kind === "session") {
    throw new PiFiError(
      "forbidden",
      "A session started by another session cannot start sessions. Ask the session that started you, or the user.",
    );
  }
  const live = store.sessions
    .list("project_id = ? AND archived_at IS NULL", [caller.projectId])
    .filter(
      (s) =>
        s.startedBy?.kind === "session" &&
        s.startedBy.sessionId === caller.id &&
        isLiveRuntime(s.runtime),
    );
  if (live.length >= MAX_LIVE_CHILDREN) {
    throw new PiFiError(
      "rate_limited",
      `This session already has ${MAX_LIVE_CHILDREN} live sessions it started. Stop or archive one first.`,
    );
  }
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
    prompt: `${preamble(caller, args)}\n\nTask:\n${args.prompt}`,
    profileId: store.profiles.get(caller.profileSnapshot.id) ? caller.profileSnapshot.id : null,
    title: args.title ?? titleFrom(args.prompt),
    startedBy: { kind: "session", sessionId: caller.id },
    ...(args.context === "fork" ? { forkFrom: { sessionId: caller.id } } : {}),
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
