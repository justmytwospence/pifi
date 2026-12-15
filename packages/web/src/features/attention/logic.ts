import type {
  AttentionItem,
  AttentionReason,
  AutomationItem,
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

/** An automation's assessed plan waiting for you: blocked on an answer, awaiting approval, or a plan only. */
export type AssessmentKind = "blocked" | "approval" | "prepared";

export const ASSESSMENT_LABEL: Record<AssessmentKind, string> = {
  blocked: "Needs your answer",
  approval: "Awaiting approval",
  prepared: "Plan only",
};

/**
 * Whether a Ready for review item stands for an automation's assessed plan rather than finished
 * work: its task works on exactly this automation item, the item is at its assess stage with the
 * same task and session, and it waits on you (blocked, gated before implementing, or left as a
 * plan). Decided from the item and task, never from the notification's words.
 */
export function assessmentKind(
  attention: Pick<AttentionItem, "reason" | "taskId" | "sessionId">,
  task: Pick<Task, "id" | "origin"> | undefined,
  item: AutomationItem | undefined,
): AssessmentKind | null {
  if (attention.reason !== "ready_for_review" || !task || !item) return null;
  if (task.origin.kind !== "automation" || task.origin.itemId !== item.id) return null;
  if (attention.taskId !== task.id || item.taskId !== task.id) return null;
  if (!item.sessionId || (attention.sessionId && attention.sessionId !== item.sessionId))
    return null;
  if (item.stage !== "assess" || item.coordination?.phase === "planning") return null;
  if (item.state === "needs_you") return "blocked";
  if (item.state === "gated" && item.gateStage === "implement") return "approval";
  if (item.state === "prepared") return "prepared";
  return null;
}

/**
 * The automation item a Ready for review item's task works on, when its task came from an
 * automation: only these are looked up as possible assessments.
 */
export function reviewTargetOf(
  attention: Pick<AttentionItem, "reason" | "taskId">,
  tasks: Record<string, Task>,
): { automationId: string; itemId: string; task: Task } | null {
  if (attention.reason !== "ready_for_review" || !attention.taskId) return null;
  const task = tasks[attention.taskId];
  if (task?.origin.kind !== "automation" || !task.origin.itemId) return null;
  return { automationId: task.origin.automationId, itemId: task.origin.itemId, task };
}

/** The coordinated batch an item was planned in: its groups (one change each) and how far they got. */
export interface BatchSummary {
  seedId: string;
  /** The current attempt of each group, the seed first, then by issue number. */
  members: AutomationItem[];
  issues: number;
  changes: number;
  /** Distinct sessions the batch's started groups run in. */
  sessions: number;
  queued: number;
}

/**
 * The batch of a grouped item: the issue items of the same automation and project planned from
 * the same seed. Takeovers of existing branches, older attempts and other batches are not part
 * of it; queued and rejected groups add no session. Null for ungrouped work.
 */
export function batchOf(item: AutomationItem, siblings: AutomationItem[]): BatchSummary | null {
  const c = item.coordination;
  if (c?.phase !== "grouped") return null;
  const latest = new Map<string, AutomationItem>([[item.key, item]]);
  for (const s of siblings) {
    if (s.automationId !== item.automationId || s.projectId !== item.projectId) continue;
    if (s.subject.kind !== "issue") continue;
    if (s.coordination?.phase !== "grouped" || s.coordination.seedId !== c.seedId) continue;
    const cur = latest.get(s.key);
    if (!cur || (cur.id !== item.id && s.attempt > cur.attempt)) latest.set(s.key, s);
  }
  const number = (s: AutomationItem) => (s.subject.kind === "issue" ? s.subject.number : 0);
  const members = [...latest.values()].sort(
    (a, b) => Number(b.id === c.seedId) - Number(a.id === c.seedId) || number(a) - number(b),
  );
  const sessions = new Set(
    members
      .filter((s) => s.state !== "queued" && s.state !== "rejected" && s.sessionId)
      .map((s) => s.sessionId),
  );
  return {
    seedId: c.seedId,
    members,
    issues: members.reduce(
      (n, s) => n + (s.subject.kind === "issue" ? 1 + s.subject.also.length : 0),
      0,
    ),
    changes: members.length,
    sessions: sessions.size,
    queued: members.filter((s) => s.state === "queued").length,
  };
}

/** A group of the page: an attention reason, or assessed plans awaiting approval. */
export type AttentionDisplayGroup = AttentionReason | "plans";

export const DISPLAY_GROUPS: AttentionDisplayGroup[] = [
  "needs_input",
  "failed",
  "plans",
  "ready_for_review",
  "unsupported_interaction",
  "host_unreachable",
  "cache_expiring",
];

/** Where an item shows: a blocked plan under Needs input, an approval or plan under Plans to review. */
export function displayGroupOf(
  a: Pick<AttentionItem, "reason">,
  kind: AssessmentKind | null,
): AttentionDisplayGroup {
  if (kind === "blocked") return "needs_input";
  if (kind === "approval" || kind === "prepared") return "plans";
  return a.reason;
}

/**
 * Group items for display, as `groupAttention` does, with assessed plans moved where they need
 * you. Only the display changes: each item keeps its reason, decisions and place in the count.
 * Groups come in `DISPLAY_GROUPS` order; `ordered` is the one order for the list and navigation.
 */
export function displayAttention<
  T extends AttentionItem & { awaited?: boolean; decisions?: readonly unknown[] },
>(
  items: T[],
  kindOf: (a: T) => AssessmentKind | null,
): { groups: Record<AttentionDisplayGroup, T[]>; ordered: T[] } {
  const groups = Object.fromEntries(DISPLAY_GROUPS.map((g) => [g, [] as T[]])) as Record<
    AttentionDisplayGroup,
    T[]
  >;
  for (const a of items) groups[displayGroupOf(a, kindOf(a))]?.push(a);
  const blocks = (a: T) => !!a.awaited || (a.decisions?.length ?? 0) > 0;
  for (const g of DISPLAY_GROUPS) {
    groups[g] = [...groups[g].filter(blocks), ...groups[g].filter((a) => !blocks(a))];
  }
  return { groups, ordered: DISPLAY_GROUPS.flatMap((g) => groups[g]) };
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
