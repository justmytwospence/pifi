import type { Session, SessionFamilies } from "@pifi/protocol";
import { waitingCounts } from "./model";

export interface Waiting {
  /** Replies the session waits on. */
  count: number;
  /** The sessions that owe them, by title, for a tooltip. */
  on: string;
}

/** What each waiting session waits on: how many replies, and from which sessions. */
export function waitingOf(
  families: SessionFamilies,
  sessions: Record<string, Session>,
): Map<string, Waiting> {
  const out = new Map<string, Waiting>();
  for (const [id, count] of waitingCounts(families)) {
    const titles = new Set(
      families.waits
        .filter((w) => w.subscriberSessionId === id)
        .map((w) => sessions[w.sessionId]?.title ?? "another session"),
    );
    out.set(id, { count, on: [...titles].join(", ") });
  }
  return out;
}
