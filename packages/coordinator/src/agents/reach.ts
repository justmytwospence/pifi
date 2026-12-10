import type { Session, TranscriptItem } from "@pifi/protocol";
import type { Store } from "../store.js";

/** The session that started `session`, when one did with `pifi_start_session`. */
const starterOf = (session: Session): string | null =>
  session.startedBy?.kind === "session" ? session.startedBy.sessionId : null;

/**
 * Whether the user named `targetId` in the caller's own conversation: a user message of the
 * caller's transcript contains it. The first user message of a session an agent started (its
 * task, written by the starter, the Desk or an agent-created task) is not the user's.
 */
function namedByUser(store: Store, caller: Session, targetId: string): boolean {
  const rows = store.st
    .get(`SELECT ord, json FROM session_items WHERE session_id = ?
      AND json LIKE '%"kind":"user"%' AND instr(json, ?) > 0 ORDER BY ord LIMIT 50`)
    .all(caller.id, targetId) as { ord: number; json: string }[];
  if (rows.length === 0) return false;
  const task = caller.taskId ? store.tasks.get(caller.taskId) : undefined;
  const agentStarted = !!caller.startedBy || !!task?.agentOrigin;
  const first = agentStarted
    ? (
        store.st
          .get(`SELECT MIN(ord) AS ord FROM session_items WHERE session_id = ?
            AND json LIKE '%"kind":"user"%'`)
          .get(caller.id) as { ord: number | null } | undefined
      )?.ord
    : null;
  return rows.some((row) => {
    if (row.ord === first) return false;
    const item = JSON.parse(row.json) as TranscriptItem;
    return item.kind === "user" && item.data.text.includes(targetId);
  });
}

/**
 * Agent messaging and transcript reads are per project, except between a session and the one
 * that started it or one it started, and toward a session the user named by id in the caller's
 * conversation: those cross projects. Core authorization: no tool or plugin decides it.
 */
export function canReachSession(store: Store, caller: Session, target: Session): boolean {
  if (caller.projectId && target.projectId === caller.projectId) return true;
  if (starterOf(target) === caller.id || starterOf(caller) === target.id) return true;
  return namedByUser(store, caller, target.id);
}
