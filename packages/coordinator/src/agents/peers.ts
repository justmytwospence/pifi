import {
  type AgentPeer,
  type AgentPeers,
  isInputAttentionReason,
  PiFiError,
  type Session,
} from "@pifi/protocol";
import { overlapFiles } from "../overlaps.js";
import type { Store } from "../store.js";

const MAX_PEERS = 50;
const DEFAULT_PEERS = 20;
const RECENT_MS = 24 * 3_600_000;
const MAX_FILES = 200;
const MAX_OBJECTIVE = 500;

/** The other non-archived sessions of the caller's project, newest activity first. */
export function peersFor(store: Store, caller: Session, opts: { all?: boolean } = {}): AgentPeers {
  if (!caller.projectId) {
    throw new PiFiError("invalid_request", "Start this session in a project to see its peers.");
  }
  const now = store.now().getTime();
  const all = store.sessions
    .list("project_id = ? AND archived_at IS NULL AND id <> ?", [caller.projectId, caller.id])
    .filter((s) => s.provenance !== "subagent");
  const relationOf = (s: Session) =>
    s.startedBy?.kind === "session" && s.startedBy.sessionId === caller.id
      ? ("child" as const)
      : caller.startedBy?.kind === "session" && caller.startedBy.sessionId === s.id
        ? ("parent" as const)
        : null;
  const shown = (s: Session) =>
    opts.all === true ||
    relationOf(s) !== null ||
    ["starting", "running", "waiting_input"].includes(s.runtime) ||
    now - Date.parse(s.lastActivityAt) <= RECENT_MS;
  const sorted = all.filter(shown).sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
  // The caller's starter and the sessions it started are always listed, however busy the project.
  const related = sorted.filter((s) => relationOf(s) !== null).slice(0, MAX_PEERS);
  const room = Math.max(0, (opts.all === true ? MAX_PEERS : DEFAULT_PEERS) - related.length);
  const keepIds = new Set([
    ...related.map((s) => s.id),
    ...sorted
      .filter((s) => relationOf(s) === null)
      .slice(0, room)
      .map((s) => s.id),
  ]);
  const kept = sorted.filter((s) => keepIds.has(s.id));
  const peers = kept.map((s): AgentPeer => {
    const ws = s.workspaceId ? store.workspaces.get(s.workspaceId) : undefined;
    const task = s.taskId ? store.tasks.get(s.taskId) : undefined;
    const files = ws ? overlapFiles(store, ws.id) : null;
    const needsInput = store.attention
      .list("resolved_at IS NULL AND session_id = ?", [s.id], "created_at")
      .some((item) => isInputAttentionReason(item.reason));
    return {
      sessionId: s.id,
      title: s.title,
      branch: ws?.branch ?? null,
      worktreePath: ws?.path ?? null,
      runtime: s.runtime,
      needsInput,
      taskId: s.taskId,
      taskObjective: task ? task.objective.slice(0, MAX_OBJECTIVE) : null,
      lastActivityAt: s.lastActivityAt,
      changedFiles: files ? files.files.slice(0, MAX_FILES) : null,
      changedFilesAt: files?.at ?? null,
      relation: relationOf(s),
    };
  });
  return { projectId: caller.projectId, peers, hidden: all.length - kept.length };
}
