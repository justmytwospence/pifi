import type {
  AttentionItem,
  AttentionReason,
  AutomationBatchSummary,
  AutomationItem,
  DecisionRequest,
  Interaction,
  Project,
  Session,
  SessionFamilies,
  Task,
} from "@pifi/protocol";
import { ATTENTION_STATUS, type StatusInfo } from "../../components/ui/StatusChip";
import { formatRelative } from "../../lib/time";
import { apiPost } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { batchTitle } from "../automations/BatchOverview";
import { isSnoozed } from "../decisions/useDecisions";
import { starterOf } from "../families/model";
import type { AssessmentContext } from "./AssessmentDetail";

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
 * What needs you now, as the nav badge and the Attention page's Open tab both count it: one per
 * inbox row (an item, a batch, or a decision that sits with neither). `tasks` and `batches` let
 * the requests of one coordinated batch count as its one row; without them every open item counts.
 */
export function openAttentionCount(
  attention: AttentionItem[],
  decisions: DecisionRequest[],
  now = Date.now(),
  tasks: Record<string, Task> = {},
  batches: AutomationBatchSummary[] = [],
): number {
  return inboxRows(attention, decisions, tasks, batches, "open", now).count;
}

/**
 * What the Sessions list has no row for: items and decisions that belong to no listed session
 * (automations, tasks, hosts), counted as the inbox counts them.
 */
export function activityCount(
  attention: AttentionItem[],
  decisions: DecisionRequest[],
  sessions: Record<string, Session>,
  now = Date.now(),
  tasks: Record<string, Task> = {},
  batches: AutomationBatchSummary[] = [],
): number {
  const listed = (id: string | null) => {
    const s = id ? sessions[id] : undefined;
    return !!s && s.archivedAt === null && s.role !== "overseer";
  };
  return openAttentionCount(
    attention.filter((a) => !listed(a.sessionId)),
    decisions,
    now,
    tasks,
    batches,
  );
}

/** One request of a batch: an attention item or a due decision that no item stands for. */
export type BatchChild<T> =
  | { kind: "item"; key: string; item: T & { decisions: DecisionRequest[] } }
  | { kind: "decision"; key: string; decision: DecisionRequest };

/** One row of the inbox: a single item, one coordinated batch's requests, or a loose decision. */
export type InboxRow<T> =
  | {
      kind: "item";
      key: string;
      group: AttentionDisplayGroup;
      item: T & { decisions: DecisionRequest[] };
    }
  | {
      kind: "batch";
      key: string;
      group: AttentionDisplayGroup;
      seedId: string;
      batch: AutomationBatchSummary;
      /** Outstanding requests, the most urgent first. */
      children: BatchChild<T>[];
    }
  | { kind: "decision"; key: string; decision: DecisionRequest };

/** The inbox rows a row of the page lists: items and batches (decisions have their own group). */
export type ListedRow<T> = Exclude<InboxRow<T>, { kind: "decision" }>;

export interface Inbox<T> {
  /** Every visible item, with the decisions attached to it, batched or not. */
  items: (T & { decisions: DecisionRequest[] })[];
  /** Listed rows by display group, each group in display order. */
  groups: Record<AttentionDisplayGroup, ListedRow<T>[]>;
  /** Listed rows in the one order of the page, for the list, keyboard and phone navigation. */
  ordered: ListedRow<T>[];
  /** Decisions that belong to no batch: the ones to answer now, then the snoozed ones. */
  loose: DecisionRequest[];
  /** Rows to answer now: items, batches and due loose decisions; the nav badge and tab count. */
  count: number;
}

/** The IDs that tie a request to a batch, each to the seeds that list it. */
function indexBatches(batches: AutomationBatchSummary[]) {
  const byTask = new Map<string, Set<string>>();
  const bySession = new Map<string, Set<string>>();
  const byDecision = new Map<string, Set<string>>();
  const byMember = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, id: string, seed: string) => {
    const cur = m.get(id) ?? new Set<string>();
    cur.add(seed);
    m.set(id, cur);
  };
  for (const b of batches) {
    // A discarded plan has no live work: nothing can belong to it.
    if (b.phase === "discarded") continue;
    for (const id of b.taskIds) add(byTask, id, b.id);
    for (const id of b.sessionIds) add(bySession, id, b.id);
    for (const id of b.decisionIds) add(byDecision, id, b.id);
    for (const id of b.memberIds) add(byMember, id, b.id);
  }
  return { byTask, bySession, byDecision, byMember };
}

/**
 * Where a request belongs: the one batch that every exact ID it carries points to. A task-backed
 * request matches by its task or the automation item its task works on, a session-only one by
 * its session, a decision by its own ID. Never by repo, title or date: a request that matches
 * two batches, or none, stays on its own.
 */
function batchSeedOf(
  ids: { taskId?: string | null; sessionId?: string | null; decisionId?: string },
  tasks: Record<string, Task>,
  index: ReturnType<typeof indexBatches>,
  byId: Map<string, AutomationBatchSummary>,
): string | null {
  const seeds = new Set<string>();
  const take = (m: Map<string, Set<string>>, id: string | null | undefined) => {
    for (const s of (id ? m.get(id) : undefined) ?? []) seeds.add(s);
  };
  if (ids.decisionId) take(index.byDecision, ids.decisionId);
  else {
    take(index.byTask, ids.taskId);
    take(index.bySession, ids.sessionId);
    const origin = ids.taskId ? tasks[ids.taskId]?.origin : undefined;
    if (origin?.kind === "automation" && origin.itemId) {
      for (const s of index.byMember.get(origin.itemId) ?? []) {
        if (byId.get(s)?.automationId === origin.automationId) seeds.add(s);
      }
    }
  }
  return seeds.size === 1 ? ([...seeds][0] ?? null) : null;
}

/**
 * The inbox of the Attention page and the nav badge: what `visibleAttention`, `attachDecisions`
 * and `displayAttention` give, with the requests of one coordinated batch (its items and the due
 * decisions that sit with no item) folded into one row at its most urgent request's place. Only
 * the current tab's requests are grouped; snoozed and unmatched decisions stay loose. Without
 * batches this is the plain list.
 */
export function inboxRows<T extends AttentionItem & { awaited?: boolean }>(
  attention: T[],
  decisions: DecisionRequest[],
  tasks: Record<string, Task>,
  batches: AutomationBatchSummary[],
  show: AttentionShow,
  now = Date.now(),
  kindOf: (a: T & { decisions: DecisionRequest[] }) => AssessmentKind | null = () => null,
): Inbox<T> {
  const visible = visibleAttention(attention, show);
  const due = show === "open" ? decisions.filter((d) => !isSnoozed(d, now)) : [];
  const snoozed = show === "open" ? decisions.filter((d) => isSnoozed(d, now)) : [];
  const split = attachDecisions(visible, due);
  const { ordered } = displayAttention(split.items, kindOf);
  const index = indexBatches(batches);
  const byId = new Map(batches.map((b) => [b.id, b]));

  const batchRows = new Map<string, Extract<InboxRow<T>, { kind: "batch" }>>();
  const rows: ListedRow<T>[] = [];
  for (const item of ordered) {
    const seed = batchSeedOf(item, tasks, index, byId);
    const batch = seed ? byId.get(seed) : undefined;
    const group = displayGroupOf(item, kindOf(item));
    if (!seed || !batch) {
      rows.push({ kind: "item", key: item.id, group, item });
      continue;
    }
    let row = batchRows.get(seed);
    if (!row) {
      row = { kind: "batch", key: `batch:${seed}`, group, seedId: seed, batch, children: [] };
      batchRows.set(seed, row);
      rows.push(row);
    }
    row.children.push({ kind: "item", key: item.id, item });
  }

  // A due decision that no item stands for joins the one batch that lists it.
  const loose: DecisionRequest[] = [];
  const looseDue: DecisionRequest[] = [];
  for (const d of split.loose) {
    const seed = batchSeedOf({ decisionId: d.id }, tasks, index, byId);
    const batch = seed ? byId.get(seed) : undefined;
    if (!seed || !batch) {
      loose.push(d);
      looseDue.push(d);
      continue;
    }
    let row = batchRows.get(seed);
    if (!row) {
      row = {
        kind: "batch",
        key: `batch:${seed}`,
        group: "needs_input",
        seedId: seed,
        batch,
        children: [],
      };
      batchRows.set(seed, row);
      rows.push(row);
    }
    row.children.push({ kind: "decision", key: d.id, decision: d });
  }
  // A request that waits on your answer leads: decisions follow the questions and precede the rest.
  for (const row of batchRows.values()) {
    const decisionsOf = row.children.filter((c) => c.kind === "decision");
    if (decisionsOf.length === 0) continue;
    const items = row.children.filter((c) => c.kind === "item");
    const asking = (c: BatchChild<T>) =>
      c.kind === "item" && displayGroupOf(c.item, kindOf(c.item)) === "needs_input";
    row.children = [...items.filter(asking), ...decisionsOf, ...items.filter((c) => !asking(c))];
    row.group = "needs_input";
  }

  const groups = Object.fromEntries(DISPLAY_GROUPS.map((g) => [g, [] as ListedRow<T>[]])) as Record<
    AttentionDisplayGroup,
    ListedRow<T>[]
  >;
  for (const r of rows) groups[r.group].push(r);
  return {
    items: split.items,
    groups,
    ordered: DISPLAY_GROUPS.flatMap((g) => groups[g]),
    loose: [...loose, ...snoozed],
    count: rows.length + looseDue.length,
  };
}

/**
 * Whether anything open belongs to an automation: an item of one of its tasks, or a decision an
 * automation item asked for. Only then can a batch matter, so only then are batches read.
 */
export function linkedToAutomation(
  attention: Pick<AttentionItem, "taskId">[],
  tasks: Record<string, Task>,
  decisions: Pick<DecisionRequest, "requester">[] = [],
): boolean {
  return (
    attention.some((a) => !!a.taskId && tasks[a.taskId]?.origin.kind === "automation") ||
    decisions.some((d) => d.requester.kind === "automation_item")
  );
}

/**
 * What a fresh read of the batches answers to: the open items, the decisions, and the state and
 * run of each automation task an item is about. A change in any of them can move a batch.
 */
export function batchRefreshKey(
  attention: Pick<AttentionItem, "id" | "taskId" | "acknowledgedAt">[],
  decisions: Pick<DecisionRequest, "id">[],
  tasks: Record<string, Task>,
): string {
  const runs = attention.flatMap((a) => {
    const t = a.taskId ? tasks[a.taskId] : undefined;
    return t?.origin.kind === "automation" ? [`${t.id}:${t.state}:${t.currentRunId ?? ""}`] : [];
  });
  return [
    ...attention.map((a) => `${a.id}:${a.acknowledgedAt ?? ""}`),
    ...decisions.map((d) => d.id),
    ...runs,
  ].join(",");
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

/**
 * An automation's assessed plan waiting for you: a choice between approaches (`choice`), blocked
 * on an older raw blocker (`blocked`), awaiting approval, waiting for evidence, or a plan only.
 */
export type AssessmentKind = "choice" | "blocked" | "approval" | "evidence" | "prepared";

export const ASSESSMENT_LABEL: Record<AssessmentKind, string> = {
  choice: "Choose an approach",
  blocked: "Review assessment",
  approval: "Approve plan",
  evidence: "Waiting for evidence",
  prepared: "Plan only",
};

/**
 * The kind of an assessed plan from the status the server gives it and what its item says it
 * left: a blocked review whose item holds a choice is a `choice`, a prepared plan that waits for
 * a check is `evidence`. Anything else keeps the status.
 */
export function assessmentKindOf(
  status: "blocked" | "approval" | "prepared",
  item: Pick<AutomationItem, "assessmentDisposition">,
): AssessmentKind {
  if (status === "blocked" && item.assessmentDisposition === "choice") return "choice";
  if (status === "prepared" && item.assessmentDisposition === "verification") return "evidence";
  return status;
}

/**
 * Whether a Ready for review item stands for an automation's assessed plan rather than finished
 * work: its task works on exactly this automation item, the item is at its assess stage with the
 * same task and session, and it waits on you (a choice, blocked, gated before implementing,
 * waiting for evidence, or left as a plan). Decided from the item and task, never from the
 * notification's words.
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
  if (item.coordination?.phase === "planning") return null;
  // A choice is gated before its assessment goes on: the item may still read as assessing.
  const choice =
    item.assessmentDisposition === "choice" &&
    (item.state === "needs_you" || (item.state === "gated" && item.gateStage !== "implement"));
  if (choice && (item.stage === "assess" || item.gateStage === "assess")) return "choice";
  if (item.stage !== "assess") return null;
  if (item.state === "needs_you") return "blocked";
  if (item.state === "gated" && item.gateStage === "implement") return "approval";
  if (item.state === "prepared") return assessmentKindOf("prepared", item);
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

/** Where an item shows: a blocked plan or a choice under Needs input, an approval or plan under Plans to review. */
export function displayGroupOf(
  a: Pick<AttentionItem, "reason">,
  kind: AssessmentKind | null,
): AttentionDisplayGroup {
  if (kind === "blocked" || kind === "choice") return "needs_input";
  if (kind === "approval" || kind === "prepared" || kind === "evidence") return "plans";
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
export function visibleAttention<T extends AttentionItem>(all: T[], show: AttentionShow): T[] {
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

export const GROUP_LABEL = (g: AttentionDisplayGroup) =>
  g === "plans" ? "Plans to review" : ATTENTION_STATUS[g].label;

/** The route of the session an item is about, at its interaction when it names one. */
export function sessionHrefOf(item: AttentionItem): string | null {
  return item.sessionId
    ? item.interactionId
      ? `/code/${encodeURIComponent(item.sessionId)}?interaction=${encodeURIComponent(item.interactionId)}`
      : `/code/${encodeURIComponent(item.sessionId)}`
    : null;
}

/** Dismisses an item from the badge: the item stays, flagged as acknowledged. */
export async function acknowledgeItem(item: AttentionItem): Promise<void> {
  const res = await apiPost<AttentionItem>(
    `/api/attention/${encodeURIComponent(item.id)}/acknowledge`,
  );
  const next =
    res && typeof res === "object" && "id" in res
      ? res
      : { ...item, acknowledgedAt: new Date().toISOString() };
  useSyncStore.setState((s) =>
    s.attention[item.id] ? { attention: { ...s.attention, [item.id]: next } } : {},
  );
}

/** "1 needs you", "3 need you". */
const needsYou = (n: number) => `${n} ${n === 1 ? "needs" : "need"} you`;

/** What a row of the queue says, as plain strings: drawn by the page and handed to the app. */
export interface AttentionRowView {
  title: string;
  meta: string;
  /** How long ago the row began, "2m ago". */
  time: string;
  status: StatusInfo;
  /** Where its session is, for the swipe that opens it. */
  sessionPath: string | null;
  /** It is not yet dismissed from the badge. */
  canDismiss: boolean;
  /** Clearing it is allowed: no interaction is still pending on it. */
  canClear: boolean;
}

/** Where `describeAttentionRow` finds what a row refers to. */
export interface AttentionLook {
  project(id: string | null): Project | undefined;
  task(id: string | null): Task | undefined;
  session(id: string | null): Session | undefined;
  interaction(id: string | null): Interaction | undefined;
  /** The automation's assessed plan an item stands for, with its glyph. */
  assessment?(itemId: string): { context: AssessmentContext; status: StatusInfo } | undefined;
}

/** The strings of one row of the queue: an item or a coordinated batch. */
export function describeAttentionRow(
  row: ListedRow<FamilyAttentionItem>,
  look: AttentionLook,
): AttentionRowView {
  if (row.kind === "batch") {
    const lead = row.children[0];
    const created = !lead
      ? row.batch.updatedAt
      : lead.kind === "item"
        ? lead.item.createdAt
        : lead.decision.createdAt;
    const status =
      !lead || lead.kind === "decision"
        ? ATTENTION_STATUS.needs_input
        : (look.assessment?.(lead.item.id)?.status ?? ATTENTION_STATUS[lead.item.reason]);
    return {
      title: batchTitle(row.batch),
      meta: [
        needsYou(row.children.length),
        row.batch.queuedCount > 0 ? `${row.batch.queuedCount} queued` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      time: formatRelative(created),
      status,
      sessionPath: null,
      canDismiss: false,
      canClear: false,
    };
  }
  const item = row.item;
  const project = look.project(item.projectId);
  const task = look.task(item.taskId);
  const session = look.session(item.sessionId);
  const interaction = look.interaction(item.interactionId);
  const assessment = look.assessment?.(item.id);
  const planned = assessment?.context.item;
  const title = planned
    ? `${planned.subject.kind === "issue" ? `#${planned.subject.number} ` : ""}${
        planned.coordination?.phase === "grouped" ? planned.coordination.title : planned.title
      }`
    : interaction?.title?.trim() || task?.title || session?.title || item.summary;
  const meta = [
    assessment
      ? [project?.name, ASSESSMENT_LABEL[assessment.context.kind]].filter(Boolean).join(" · ")
      : attentionMeta(project, task, session),
    item.acknowledgedAt ? `Dismissed ${formatRelative(item.acknowledgedAt)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    title,
    meta,
    time: formatRelative(item.createdAt),
    status: assessment?.status ?? ATTENTION_STATUS[item.reason],
    sessionPath: sessionHrefOf(item),
    canDismiss: !item.acknowledgedAt,
    canClear: interaction?.state !== "pending",
  };
}
