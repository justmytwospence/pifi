import type { Session, SessionFamilies } from "@pifi/protocol";

export interface Waiting {
  /** Sessions it waits on a reply from (several replies from one session count once). */
  count: number;
  /** The sessions that owe them, by title, for a tooltip. */
  on: string;
}

/** What each waiting session waits on: how many sessions owe it a reply, and which. */
export function waitingOf(
  families: SessionFamilies,
  sessions: Record<string, Session>,
): Map<string, Waiting> {
  const owing = new Map<string, Set<string>>();
  for (const w of families.waits) {
    const ids = owing.get(w.subscriberSessionId) ?? new Set<string>();
    owing.set(w.subscriberSessionId, ids.add(w.sessionId));
  }
  const out = new Map<string, Waiting>();
  for (const [id, ids] of owing) {
    const titles = new Set([...ids].map((s) => sessions[s]?.title || "another session"));
    out.set(id, { count: ids.size, on: [...titles].join(", ") });
  }
  return out;
}
