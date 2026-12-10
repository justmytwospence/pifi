import type {
  AttentionItem,
  AttentionReason,
  Project,
  Session,
  SessionFamilies,
  Task,
} from "@pifi/protocol";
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
 * Group open attention by reason. Within a group the input order is kept, except that items an
 * agent is blocked on (`awaited`) come first.
 */
export function groupAttention<T extends AttentionItem & { awaited?: boolean }>(
  items: T[],
): Record<AttentionReason, T[]> {
  const out = Object.fromEntries(ATTENTION_GROUPS.map((r) => [r, [] as T[]])) as Record<
    AttentionReason,
    T[]
  >;
  for (const a of items) out[a.reason]?.push(a);
  for (const r of ATTENTION_GROUPS) {
    out[r] = [...out[r].filter((a) => a.awaited), ...out[r].filter((a) => !a.awaited)];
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
