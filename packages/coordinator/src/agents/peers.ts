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
const MAX_FILES = 200;
const MAX_OBJECTIVE = 500;

/** The other non-archived sessions of the caller's project, newest activity first. */
export function peersFor(store: Store, caller: Session): AgentPeers {
  if (!caller.projectId) {
    throw new PiFiError("invalid_request", "Start this session in a project to see its peers.");
  }
  const peers = store.sessions
    .list("project_id = ? AND archived_at IS NULL AND id <> ?", [caller.projectId, caller.id])
    .filter((s) => s.provenance !== "subagent")
    .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
    .slice(0, MAX_PEERS)
    .map((s): AgentPeer => {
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
        relation:
          s.startedBy?.kind === "session" && s.startedBy.sessionId === caller.id
            ? "child"
            : caller.startedBy?.kind === "session" && caller.startedBy.sessionId === s.id
              ? "parent"
              : null,
      };
    });
  return { projectId: caller.projectId, peers };
}
