import type { Session, SessionFamilies, SessionOutcomeSnapshot, SessionWait } from "@pifi/protocol";

/** Nothing loaded yet, or a coordinator without session families. */
export const NO_FAMILIES: SessionFamilies = { waits: [], outcomes: [] };

/** The session that started this one with `pifi_start_session`, if any. */
export function starterOf(session: Session): string | null {
  return session.startedBy?.kind === "session" ? session.startedBy.sessionId : null;
}

/** Live (not archived) sessions by the session that started them, oldest first. */
export function childrenByStarter(sessions: Record<string, Session>): Map<string, Session[]> {
  const out = new Map<string, Session[]>();
  for (const s of Object.values(sessions)) {
    const starter = starterOf(s);
    if (!starter || s.archivedAt) continue;
    const list = out.get(starter);
    if (list) list.push(s);
    else out.set(starter, [s]);
  }
  for (const list of out.values()) list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return out;
}

export interface FamilyChild {
  session: Session;
  /** The starter is waiting on this session's reply (to its task, or to a message). */
  awaited: SessionWait[];
  /** What it last told its starter, with what PiFi observed then. */
  lastReply: SessionOutcomeSnapshot | null;
}

export interface Family {
  /** The session that started this one; null for a session nobody started, or a starter not synced. */
  starter: Session | null;
  children: FamilyChild[];
  /** Replies this session is waiting on, from any session. */
  waitingOn: SessionWait[];
}

/** A session with the session that started it, the ones it started, and what it waits on. */
export function familyOf(
  session: Session,
  sessions: Record<string, Session>,
  families: SessionFamilies,
): Family {
  const starterId = starterOf(session);
  const children = childrenByStarter(sessions).get(session.id) ?? [];
  return {
    starter: starterId ? (sessions[starterId] ?? null) : null,
    children: children.map((child) => ({
      session: child,
      awaited: families.waits.filter(
        (w) => w.sessionId === child.id && w.subscriberSessionId === session.id,
      ),
      lastReply:
        families.outcomes.find(
          (o) => o.snapshot.sessionId === child.id && o.subscriberSessionId === session.id,
        )?.snapshot ?? null,
    })),
    waitingOn: families.waits.filter((w) => w.subscriberSessionId === session.id),
  };
}

/** How many replies each session is waiting on. */
export function waitingCounts(families: SessionFamilies): Map<string, number> {
  const out = new Map<string, number>();
  for (const w of families.waits) {
    out.set(w.subscriberSessionId, (out.get(w.subscriberSessionId) ?? 0) + 1);
  }
  return out;
}

/** The `out_…` id in a returned-reply notice, or null for any other text. */
export function returnedReplyId(text: string): string | null {
  return /^\[PiFi session reply (out_[0-9a-f-]+)\]/.exec(text)?.[1] ?? null;
}
