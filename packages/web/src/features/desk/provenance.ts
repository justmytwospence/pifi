import type { Session, Task } from "@pifi/protocol";

/** The Desk session that started this session (by opening an issue, or through its task), if any. */
export function startedByDesk(
  session: Session,
  sessions: Record<string, Session>,
  tasks: Record<string, Task>,
): string | null {
  if (session.startedBy?.kind === "overseer") return session.startedBy.sessionId;
  const task = session.taskId ? tasks[session.taskId] : undefined;
  return task ? createdByDesk(task, sessions) : null;
}

/** The Desk session that created this task, if any. */
export function createdByDesk(task: Task, sessions: Record<string, Session>): string | null {
  const id = task.agentOrigin?.sessionId;
  return id && sessions[id]?.role === "overseer" ? id : null;
}

/** The session that started this session (with `pifi_start_session`), if any. */
export function startedBySession(session: Session): string | null {
  return session.startedBy?.kind === "session" ? session.startedBy.sessionId : null;
}
