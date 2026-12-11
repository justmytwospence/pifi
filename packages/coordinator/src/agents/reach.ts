import type { Session, TranscriptItem } from "@pifi/protocol";
import type { Store } from "../store.js";

/** The session that started `session`, when one did with `pifi_start_session`. */
const starterOf = (session: Session): string | null =>
  session.startedBy?.kind === "session" ? session.startedBy.sessionId : null;

/** How a started session's task begins (spawn.ts preamble): the starter wrote it, not the user. */
const STARTED_TASK_MARKER = "[PiFi] You are a session started by";

/**
 * Whether the user named `targetId` in the caller's own conversation: a user message of the
 * caller's transcript contains it. What an agent or automation wrote is not the user's: for a
 * session another session or the Desk started, every user message up to and including its task
 * (a fork carries its starter's conversation before it); for a task an agent or an automation
 * created, its first message (the task).
 */
function namedByUser(store: Store, caller: Session, targetId: string): boolean {
  const rows = store.st
    .get(`SELECT ord, json FROM session_items WHERE session_id = ?
      AND json LIKE '%"kind":"user"%' AND instr(json, ?) > 0 ORDER BY ord LIMIT 50`)
    .all(caller.id, targetId) as { ord: number; json: string }[];
  if (rows.length === 0) return false;
  const task = caller.taskId ? store.tasks.get(caller.taskId) : undefined;
  const firstUser = () =>
    (
      store.st
        .get(`SELECT MIN(ord) AS ord FROM session_items WHERE session_id = ?
          AND json LIKE '%"kind":"user"%'`)
        .get(caller.id) as { ord: number | null } | undefined
    )?.ord ?? null;
  let boundary: number | null = null;
  if (caller.startedBy) {
    const started = store.st
      .get(`SELECT MAX(ord) AS ord FROM session_items WHERE session_id = ?
        AND json LIKE '%"kind":"user"%' AND instr(json, ?) > 0`)
      .get(caller.id, JSON.stringify(STARTED_TASK_MARKER).slice(1, -1)) as
      | { ord: number | null }
      | undefined;
    boundary = started?.ord ?? firstUser();
  } else if (task && (task.agentOrigin || (task.origin && task.origin.kind !== "manual"))) {
    boundary = firstUser();
  }
  return rows.some((row) => {
    if (boundary !== null && row.ord <= boundary) return false;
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
