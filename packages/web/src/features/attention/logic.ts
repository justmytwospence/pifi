import type {
  AttentionItem,
  AttentionReason,
  DecisionRequest,
  Project,
  Session,
  SessionFamilies,
  Task,
} from "@pifi/protocol";
import { isSnoozed } from "../decisions/useDecisions";
import { starterOf } from "../families/model";

export const ATTENTION_GROUPS: AttentionReason[] = [
  "needs_input",
  "failed",
  "ready_for_review",
  "unsupported_interaction",
  "host_unreachable",
  "cache_expiring",
];

/** An attention item with the session that started its session, and whether that one waits on it. */
export interface FamilyAttentionItem extends AttentionItem {
  starter: { id: string; title: string | null } | null;
  /** The starter currently waits on this session's reply: an agent is blocked on the item. */
  awaited: boolean;
}

/**
 * Tie each item to the session that started its session. `title` is null when that session is
 * not in the store. Keeps the input order.
 */
export function annotateAttention(
  items: AttentionItem[],
  sessions: Record<string, Session>,
  families: SessionFamilies,
): FamilyAttentionItem[] {
  return items.map((a) => {
    const session = a.sessionId ? sessions[a.sessionId] : undefined;
    const starterId = session ? starterOf(session) : null;
    if (!session || !starterId) return { ...a, starter: null, awaited: false };
    return {
      ...a,
      starter: { id: starterId, title: sessions[starterId]?.title ?? null },
      awaited: families.waits.some(
        (w) => w.sessionId === session.id && w.subscriberSessionId === starterId,
      ),
    };
  });
}

/**
 * Put each decision request with the item of the session it concerns: a session that already
 * asks for you carries its decision instead of listing it a second time. Of a session's items the
 * one in the earliest group takes it. `loose` are the requests no item on the page stands for.
 */
export function attachDecisions<T extends AttentionItem>(
  items: T[],
  decisions: DecisionRequest[],
): { items: (T & { decisions: DecisionRequest[] })[]; loose: DecisionRequest[] } {
  const rank = (a: AttentionItem) => ATTENTION_GROUPS.indexOf(a.reason);
  const host = new Map<string, T>();
  for (const a of items) {
    if (!a.sessionId) continue;
    const cur = host.get(a.sessionId);
    if (!cur || rank(a) < rank(cur)) host.set(a.sessionId, a);
  }
  const taken = new Map<string, DecisionRequest[]>();
  const loose: DecisionRequest[] = [];
  for (const d of decisions) {
    const item = d.sessionId ? host.get(d.sessionId) : undefined;
    if (!item) loose.push(d);
    else taken.set(item.id, [...(taken.get(item.id) ?? []), d]);
  }
  return { items: items.map((a) => ({ ...a, decisions: taken.get(a.id) ?? [] })), loose };
}

/**
 * What needs you now, as the nav badge and the Attention page's Open tab both count it: open,
 * unacknowledged items, plus the decisions that are not snoozed and sit with none of them.
 */
export function openAttentionCount(
  attention: AttentionItem[],
  decisions: DecisionRequest[],
  now = Date.now(),
): number {
  const open = visibleAttention(attention, "open");
  const { loose } = attachDecisions(
    open,
    decisions.filter((d) => !isSnoozed(d, now)),
  );
  return open.length + loose.length;
}

/**
 * Group open attention by reason. One rule orders a group: what blocks something else comes
 * first (an item another session waits on, or one that carries a decision request), then the
 * rest; the input order is kept within each.
 */
export function groupAttention<
  T extends AttentionItem & { awaited?: boolean; decisions?: readonly unknown[] },
>(items: T[]): Record<AttentionReason, T[]> {
  const out = Object.fromEntries(ATTENTION_GROUPS.map((r) => [r, [] as T[]])) as Record<
    AttentionReason,
    T[]
  >;
  for (const a of items) out[a.reason]?.push(a);
  for (const r of ATTENTION_GROUPS) {
    const blocks = (a: T) => !!a.awaited || (a.decisions?.length ?? 0) > 0;
    out[r] = [...out[r].filter(blocks), ...out[r].filter((a) => !blocks(a))];
  }
  return out;
}

/** Tooltips and accessible descriptions of the attention actions: what each does and leaves. */
export const ATTENTION_ACTION_HELP = {
  dismiss:
    "Marks it as seen and moves it to Dismissed; it stays open, and a question keeps flagging its session.",
  clear: "Resolves it now: the session loses this flag and the item moves to History.",
  clearNeedsInput:
    "Removes this session's Needs input flag and moves it to History; a question Pi is still waiting on stays.",
} as const;

export type AttentionShow = "open" | "dismissed" | "history";

/** Stored prefs from before History: "all" (open + dismissed) and unknown values read as "open". */
export function normalizeShow(v: unknown): AttentionShow {
  return v === "dismissed" || v === "history" ? v : "open";
}

/** Unacknowledged items for "open", acknowledged for "dismissed"; [] for "history". */
export function visibleAttention(all: AttentionItem[], show: AttentionShow): AttentionItem[] {
  if (show === "history") return [];
  return all.filter((a) => (show === "open" ? !a.acknowledgedAt : !!a.acknowledgedAt));
}

/** "project · task · session" (session only when its title differs from the task's), else "PiFi". */
export function attentionMeta(project?: Project, task?: Task, session?: Session): string {
  return (
    [project?.name, task?.title, session && session.title !== task?.title ? session.title : null]
      .filter(Boolean)
      .join(" · ") || "PiFi"
  );
}
