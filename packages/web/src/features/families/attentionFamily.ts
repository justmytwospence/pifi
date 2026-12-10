import type { AttentionItem, Session, SessionFamilies } from "@pifi/protocol";
import { isOpenAttention } from "../../sync/selectors";
import { familyOf } from "./model";

export interface WaitingOnPill {
  /** "Waiting on <title>" or "Waiting on N sessions". */
  label: string;
  /** Every awaited session's title, one per line. */
  title: string;
  /** The awaited session, when there is exactly one. */
  to: string | null;
}

export interface ChildNeedsYouPill {
  /** "<child title> needs you", plus " +N" for more. */
  label: string;
  title: string;
  to: string;
}

export interface FamilyPills {
  waitingOn: WaitingOnPill | null;
  childNeedsInput: ChildNeedsYouPill | null;
}

const UNKNOWN = "another session";

/**
 * What the session header says about the sessions around this one: whom it waits on, and which
 * of the sessions it started has an open question for you (the first by creation, then "+N").
 */
export function familyPills(
  session: Session,
  sessions: Record<string, Session>,
  families: SessionFamilies,
  attention: Record<string, AttentionItem>,
): FamilyPills {
  const family = familyOf(session, sessions, families);

  const awaitedIds = [...new Set(family.waitingOn.map((w) => w.sessionId))];
  const titles = awaitedIds.map((id) => sessions[id]?.title || UNKNOWN);
  const waitingOn: WaitingOnPill | null =
    awaitedIds.length === 0
      ? null
      : {
          label:
            awaitedIds.length === 1
              ? `Waiting on ${titles[0]}`
              : `Waiting on ${awaitedIds.length} sessions`,
          title: titles.join("\n"),
          to: awaitedIds.length === 1 ? `/code/${encodeURIComponent(awaitedIds[0]!)}` : null,
        };

  const asking = new Set<string>();
  for (const a of Object.values(attention)) {
    if (a.reason === "needs_input" && a.sessionId && isOpenAttention(a)) asking.add(a.sessionId);
  }
  // `children` is oldest first, so the first is the first by creation.
  const askers = family.children.map((c) => c.session).filter((c) => asking.has(c.id));
  const first = askers[0];
  const childNeedsInput: ChildNeedsYouPill | null = first
    ? {
        label: `${first.title} needs you${askers.length > 1 ? ` +${askers.length - 1}` : ""}`,
        title: askers.map((c) => c.title).join("\n"),
        to: `/code/${encodeURIComponent(first.id)}`,
      }
    : null;

  return { waitingOn, childNeedsInput };
}
