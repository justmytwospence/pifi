import {
  type Automation,
  type AutomationBatch,
  type AutomationBatchGroup,
  type AutomationBatchPhase,
  type AutomationBatchSummary,
  type AutomationItem,
  type BatchPlan,
  type BatchPlanGroup,
  type IssueRef,
  PiFiError,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../../context.js";
import { getService } from "../../services.js";
import { ITEM_REQUESTER, isPublished, isTerminal } from "./core.js";
import { cooldownUntil, RETRY_GAP_MS } from "./pure.js";

/**
 * Batches: one coordinated planning pass for one project, read from its items. The seed item's ID
 * is the batch's: its planning candidates while it plans, then the items grouped from it (and the
 * plan it stored). A coordinated issue started without a partition is a batch of its own. Nothing
 * here is stored apart from the items; see docs/automations.md.
 */

export interface BatchFilter {
  automationId?: string | undefined;
  activeOnly?: boolean | undefined;
}

/** How many finished or discarded batches a list returns (every active one is returned). */
const ENDED_LIMIT = 50;
const RUNNING: AutomationItem["state"][] = ["running", "delivering", "refreshing"];

const coordinated = (a: Automation) => a.recipe?.kind === "staged" && a.recipe.coordinate === true;
const refsOf = (i: AutomationItem): IssueRef[] =>
  i.subject.kind === "issue"
    ? [i.subject, ...i.subject.also].map(({ nodeId, repository, number, title, url }) => ({
        nodeId,
        repository,
        number,
        title,
        url,
      }))
    : [];
const numberOf = (i: AutomationItem) => (i.subject.kind === "issue" ? i.subject.number : 0);
const groupedFrom = (i: AutomationItem, seed: AutomationItem) =>
  i.coordination?.phase === "grouped" &&
  i.coordination.seedId === seed.id &&
  i.automationId === seed.automationId &&
  i.projectId === seed.projectId;

/** What the assess stage produced for it: a plan, a later stage, or nothing to change. */
export function assessedItem(i: AutomationItem): boolean {
  if (i.coordination?.phase === "planning") return false;
  return (
    i.reached !== "none" ||
    i.state === "no_change" ||
    (!!i.stage && i.stage !== "assess" && i.stage !== "prompt")
  );
}

interface Shape {
  seed: AutomationItem;
  planning: boolean;
  issueCount: number;
  summary: string;
  groups: (BatchPlanGroup & { item: AutomationItem | null })[];
  /** Items whose work counts (sessions, tasks, running): the seed while planning, else the groups. */
  live: AutomationItem[];
  memberIds: string[];
}

/** The plan of a grouped batch without a stored one: its members, the seed first, then by issue. */
function reconstructed(seed: AutomationItem, members: AutomationItem[]): BatchPlanGroup[] {
  return [...members]
    .sort(
      (a, b) => Number(b.id === seed.id) - Number(a.id === seed.id) || numberOf(a) - numberOf(b),
    )
    .filter((m) => m.coordination?.phase === "grouped" && refsOf(m).length > 0)
    .map((m) => {
      const c = m.coordination as Extract<AutomationItem["coordination"], { phase: "grouped" }>;
      return { id: m.id, issues: refsOf(m), title: c.title, reason: c.reason, after: c.after };
    });
}

/** The batches among one automation's (or every automation's) items. */
function shapes(ctx: CoordinatorContext, all: AutomationItem[]): Shape[] {
  const { store } = ctx;
  const byId = new Map(all.map((i) => [i.id, i]));
  const automations = new Map<string, Automation | undefined>();
  const automationOf = (id: string) => {
    if (!automations.has(id)) automations.set(id, store.automations.get(id));
    return automations.get(id);
  };
  // The members grouped from each seed, the latest attempt of each key.
  const grouped = new Map<string, Map<string, AutomationItem>>();
  for (const i of all) {
    if (i.coordination?.phase !== "grouped") continue;
    const seed = byId.get(i.coordination.seedId);
    if (!seed || !groupedFrom(i, seed)) continue;
    const members = grouped.get(seed.id) ?? new Map<string, AutomationItem>();
    const cur = members.get(i.key);
    if (!cur || i.attempt > cur.attempt) members.set(i.key, i);
    grouped.set(seed.id, members);
  }
  const out: Shape[] = [];
  for (const i of all) {
    if (i.coordination?.phase === "planning") {
      const candidates = i.coordination.candidates
        .map((c) => byId.get(c.id))
        .filter(
          (c): c is AutomationItem =>
            !!c && c.automationId === i.automationId && c.projectId === i.projectId,
        );
      out.push({
        seed: i,
        planning: true,
        issueCount: i.coordination.candidates.length,
        summary: "",
        groups: [],
        live: [i],
        memberIds: [i.id, ...candidates.filter((c) => c.id !== i.id).map((c) => c.id)],
      });
      continue;
    }
    const members = grouped.get(i.id);
    if (members && i.coordination?.phase === "grouped" && i.coordination.seedId === i.id) {
      const list = [...members.values()];
      const plan = i.batchPlan?.groups ?? reconstructed(i, list);
      const live = new Map(list.map((m) => [m.id, m]));
      const groups = plan.map((g) => ({ ...g, item: live.get(g.id) ?? null }));
      out.push({
        seed: i,
        planning: false,
        issueCount: plan.reduce((n, g) => n + g.issues.length, 0),
        summary: i.batchPlan?.summary ?? "",
        groups,
        live: groups.flatMap((g) => (g.item ? [g.item] : [])),
        memberIds: groups.flatMap((g) => (g.item ? [g.item.id] : [])),
      });
      continue;
    }
    // A coordinated issue PiFi started on its own (no partition): a batch of one. Takeovers of
    // existing work, other automations' work and attempts that ended unstarted are not batches.
    const a = automationOf(i.automationId);
    const task = i.taskId ? store.tasks.get(i.taskId) : undefined;
    if (
      !i.coordination &&
      a &&
      coordinated(a) &&
      i.subject.kind === "issue" &&
      i.state !== "rejected" &&
      task?.origin.kind === "automation" &&
      task.origin.itemId === i.id &&
      task.policy.workspace.mode === "new_worktree"
    ) {
      const issues = refsOf(i);
      out.push({
        seed: i,
        planning: false,
        issueCount: issues.length,
        summary: "",
        groups: [
          { id: i.id, issues, title: i.title.slice(0, 120), reason: "", after: [], item: i },
        ],
        live: [i],
        memberIds: [i.id],
      });
    }
  }
  return out;
}

interface Built {
  batch: AutomationBatch;
  /** Unresolved attention or open decisions on its work. */
  attention: boolean;
}

function build(
  ctx: CoordinatorContext,
  shape: Shape,
  openDecisions: Map<string, string[]>,
  attention: { taskId: string | null; sessionId: string | null }[],
): Built | null {
  const { store } = ctx;
  const { seed } = shape;
  const a = store.automations.get(seed.automationId);
  if (!a) return null;
  const project = store.projects.get(seed.projectId);
  const taskIds: string[] = [];
  const sessionIds = new Set<string>();
  const workspaceIds = new Set<string>();
  const workspaceOf = new Map<string, string | null>();
  for (const i of shape.live) {
    let workspaceId: string | null = null;
    const task = i.taskId ? store.tasks.get(i.taskId) : undefined;
    if (task?.origin.kind === "automation" && task.origin.itemId === i.id) taskIds.push(task.id);
    const session = i.sessionId ? store.sessions.get(i.sessionId) : undefined;
    if (session) {
      sessionIds.add(session.id);
      const w = session.workspaceId ? store.workspaces.get(session.workspaceId) : undefined;
      if (w && w.provenance === "managed" && !w.archivedAt) {
        workspaceIds.add(w.id);
        workspaceId = w.id;
      }
    }
    workspaceOf.set(i.id, workspaceId);
  }
  const decisionIds = shape.memberIds.flatMap((id) => openDecisions.get(id) ?? []);
  const items = shape.groups.flatMap((g) => (g.item ? [g.item] : []));
  const live = shape.live;
  let phase: AutomationBatchPhase;
  if (seed.batchDiscardedAt) phase = "discarded";
  else if (live.every((i) => isTerminal(i.state))) phase = "finished";
  else if (shape.planning) phase = "planning";
  else if (live.some((i) => !isTerminal(i.state) && i.state !== "queued" && i.state !== "held"))
    phase = "active";
  else phase = "waiting";
  const times = [
    seed.updatedAt,
    ...live.map((i) => i.updatedAt),
    ...(seed.batchDiscardedAt ? [seed.batchDiscardedAt] : []),
  ];
  const tasks = new Set(taskIds);
  const groups: AutomationBatchGroup[] = shape.groups.map(({ item, ...g }) => ({
    ...g,
    item,
    workspaceId: item ? (workspaceOf.get(item.id) ?? null) : null,
    assessed: item ? assessedItem(item) : false,
  }));
  const batch: AutomationBatch = {
    id: seed.id,
    automationId: a.id,
    projectId: seed.projectId,
    automationName: a.name,
    projectName: project?.name ?? seed.projectId,
    startedAt: seed.startedAt ?? seed.createdAt,
    updatedAt: times.sort().at(-1)!,
    phase,
    issueCount: shape.issueCount,
    changeCount: shape.groups.length,
    assessedCount: groups.filter((g) => g.assessed).length,
    queuedCount: items.filter((i) => i.state === "queued" && !i.taskId).length,
    runningCount: live.filter((i) => RUNNING.includes(i.state)).length,
    sessionCount: sessionIds.size,
    workspaceCount: workspaceIds.size,
    memberIds: shape.memberIds,
    taskIds,
    sessionIds: [...sessionIds],
    decisionIds,
    summary: shape.summary,
    groups,
    // Immutable, from the seed: live counts above stay computed from the members.
    ...(seed.selection ? { startKind: seed.selection.trigger, selection: seed.selection } : {}),
  };
  const attended =
    decisionIds.length > 0 ||
    attention.some(
      (x) => (x.taskId && tasks.has(x.taskId)) || (x.sessionId && sessionIds.has(x.sessionId)),
    );
  return { batch, attention: attended };
}

function context(ctx: CoordinatorContext) {
  const { store } = ctx;
  const openDecisions = new Map<string, string[]>();
  for (const d of store.decisions.list("requester_kind = ? AND state = 'open'", [ITEM_REQUESTER])) {
    openDecisions.set(d.requester.id, [...(openDecisions.get(d.requester.id) ?? []), d.id]);
  }
  const attention = store.attention.list("resolved_at IS NULL");
  return { openDecisions, attention };
}

const summaryOf = (b: AutomationBatch): AutomationBatchSummary => {
  const {
    summary: _summary,
    groups: _groups,
    selection: _selection,
    priorCooldowns: _p,
    ...rest
  } = b;
  return rest;
};

/**
 * For a run without a recorded selection: this automation's earlier rejected or failed attempts in
 * the project that ended less than the retry gap before the run started, one per issue, with when
 * their gap ended. History only: it does not show they matched the source then, nor why.
 */
function priorCooldowns(
  ctx: CoordinatorContext,
  batch: AutomationBatch,
  seed: AutomationItem,
): NonNullable<AutomationBatch["priorCooldowns"]> {
  const started = Date.parse(batch.startedAt);
  if (!Number.isFinite(started)) return [];
  const included = new Set(batch.groups.flatMap((g) => g.issues.map((r) => r.number)));
  const latest = new Map<number, { endedAt: string }>();
  for (const i of ctx.store.automationItems.list("automation_id = ? AND project_id = ?", [
    seed.automationId,
    seed.projectId,
  ])) {
    if (i.id === seed.id || i.subject.kind !== "issue" || !i.endedAt) continue;
    if (i.state !== "rejected" && i.state !== "failed") continue;
    const ended = Date.parse(i.endedAt);
    if (!(ended <= started) || started - ended >= RETRY_GAP_MS) continue;
    const n = i.subject.number;
    if (included.has(n)) continue;
    const prev = latest.get(n);
    if (!prev || prev.endedAt < i.endedAt) latest.set(n, { endedAt: i.endedAt });
  }
  return [...latest.entries()]
    .sort(([x], [y]) => x - y)
    .slice(0, 50)
    .flatMap(([number, { endedAt }]) => {
      const until = cooldownUntil([{ endedAt }]);
      return until ? [{ number, until }] : [];
    });
}

/** Batches, newest first: every active one, and the most recent finished or discarded ones. */
export function listBatches(
  ctx: CoordinatorContext,
  filter: BatchFilter,
): AutomationBatchSummary[] {
  const { store } = ctx;
  const all = filter.automationId
    ? store.automationItems.list("automation_id = ?", [filter.automationId], "created_at, rowid")
    : store.automationItems.list(undefined, [], "created_at, rowid");
  const { openDecisions, attention } = context(ctx);
  const built = shapes(ctx, all)
    .map((s) => build(ctx, s, openDecisions, attention))
    .filter((b): b is Built => !!b)
    .sort(
      (x, y) =>
        y.batch.startedAt.localeCompare(x.batch.startedAt) || y.batch.id.localeCompare(x.batch.id),
    );
  const open = (b: Built) =>
    b.attention || (b.batch.phase !== "finished" && b.batch.phase !== "discarded");
  let ended = 0;
  return built
    .filter((b) => {
      if (open(b)) return true;
      if (filter.activeOnly) return false;
      return ++ended <= ENDED_LIMIT;
    })
    .map((b) => summaryOf(b.batch));
}

/** One batch with its plan and the live state of each change. */
export function getBatch(ctx: CoordinatorContext, seedId: string): AutomationBatch {
  const { store } = ctx;
  const seed = store.automationItems.get(seedId);
  const missing = () => new PiFiError("not_found", "Batch not found");
  if (!seed || !store.automations.get(seed.automationId)) throw missing();
  const all = store.automationItems.list(
    "automation_id = ? AND project_id = ?",
    [seed.automationId, seed.projectId],
    "created_at, rowid",
  );
  const shape = shapes(ctx, all).find((s) => s.seed.id === seedId);
  const { openDecisions, attention } = context(ctx);
  const built = shape ? build(ctx, shape, openDecisions, attention) : null;
  if (!built) throw missing();
  if (built.batch.selection || !shape) return built.batch;
  const prior = priorCooldowns(ctx, built.batch, shape.seed);
  return prior.length > 0 ? { ...built.batch, priorCooldowns: prior } : built.batch;
}

/**
 * The batch an item belongs to, from exact membership (never issue number, name or branch): its
 * own batch, or the one it was grouped from. Reads all of the automation's items in the project,
 * as `getBatch` does, so old finished runs outside the list's cap resolve too. Null when it is in
 * none, or in more than one.
 */
export function batchForMember(
  ctx: CoordinatorContext,
  itemId: string,
): AutomationBatchSummary | null {
  const { store } = ctx;
  const item = store.automationItems.get(itemId);
  if (!item || !store.automations.get(item.automationId)) return null;
  const all = store.automationItems.list(
    "automation_id = ? AND project_id = ?",
    [item.automationId, item.projectId],
    "created_at, rowid",
  );
  const shape = shapes(ctx, all);
  const own = shape.filter((s) => s.seed.id === item.id);
  const found = own.length > 0 ? own : shape.filter((s) => s.memberIds.includes(item.id));
  if (found.length !== 1) return null;
  const { openDecisions, attention } = context(ctx);
  const built = build(ctx, found[0]!, openDecisions, attention);
  return built ? summaryOf(built.batch) : null;
}

/**
 * Forget the unstarted changes of a plan whose automation is off: exactly `memberIds`, the queued
 * followers that never started. Its seed must have ended unpublished, and nothing of it may still
 * be at work. Checked and written in one transaction; anything else changes nothing.
 */
export function discardQueued(
  ctx: CoordinatorContext,
  seedId: string,
  memberIds: string[],
): AutomationBatch {
  const { store } = ctx;
  const conflict = (message: string) => new PiFiError("conflict", message);
  if (new Set(memberIds).size !== memberIds.length)
    throw new PiFiError("invalid_request", "Each change can be named once");
  store.tx(() => {
    const seed = store.automationItems.get(seedId);
    const a = seed ? store.automations.get(seed.automationId) : undefined;
    if (!seed || !a) throw new PiFiError("not_found", "Batch not found");
    if (seed.coordination?.phase !== "grouped" || seed.coordination.seedId !== seed.id)
      throw conflict("This is not a planned batch");
    if (a.enabled) throw conflict("Turn the automation off before discarding its plan");
    if (getService(ctx, "automationEngine")?.isPolling(a.id))
      throw conflict("The automation is checking for work. Try again in a moment.");
    if (seed.batchDiscardedAt) throw conflict("This plan was already discarded");
    if (!isTerminal(seed.state)) throw conflict("Its first change is still open");
    if (isPublished(seed) || seed.pullRequest) throw conflict("Its first change was published");
    const followers = store.automationItems
      .list("automation_id = ? AND project_id = ?", [seed.automationId, seed.projectId])
      .filter((i) => i.id !== seed.id && groupedFrom(i, seed));
    const queued = new Set<string>();
    for (const i of followers) {
      if (isTerminal(i.state)) continue;
      if (i.state !== "queued") throw conflict("A change of this plan is still open");
      const untouched =
        !i.taskId &&
        !i.sessionId &&
        !i.occurrenceId &&
        !i.hostId &&
        !i.branch &&
        !i.base &&
        !i.head &&
        !i.pullRequest &&
        !i.startedAt &&
        i.reached === "none" &&
        !i.manualStart &&
        !i.decisionId &&
        !i.gateStage &&
        !i.proposal &&
        !i.blocked &&
        i.pending.length === 0 &&
        !refsOf(i).some((r) => store.getIssueWork(i.projectId, r.nodeId));
      if (!untouched) throw conflict("A change of this plan has started");
      queued.add(i.id);
    }
    if (queued.size !== memberIds.length || memberIds.some((id) => !queued.has(id)))
      throw conflict("The plan changed since you looked. Refresh and try again.");
    const dependent = store.automationItems
      .list("project_id = ?", [seed.projectId])
      .some(
        (i) =>
          !queued.has(i.id) &&
          !isTerminal(i.state) &&
          ((i.parent?.itemId && queued.has(i.parent.itemId)) ||
            (i.coordination?.phase === "grouped" &&
              i.coordination.after.some((p) => queued.has(p)))),
      );
    if (dependent) throw conflict("Other work depends on a change of this plan");
    if (
      memberIds.some(
        (id) =>
          store.decisions.list("requester_kind = ? AND requester_id = ? AND state = 'open'", [
            ITEM_REQUESTER,
            id,
          ]).length > 0,
      )
    )
      throw conflict("A change of this plan is waiting for your answer");
    // A plan from before plans were stored keeps what it was, for its history.
    const plan: BatchPlan | undefined =
      seed.batchPlan ??
      (() => {
        const groups = reconstructed(seed, [seed, ...followers]);
        return groups.length > 0
          ? {
              plannedAt: seed.startedAt ?? seed.createdAt,
              summary: "",
              groups: groups.slice(0, 20),
            }
          : undefined;
      })();
    for (const id of memberIds) store.automationItems.delete(id);
    const now = store.nowIso();
    store.automationItems.upsert({
      ...seed,
      ...(plan ? { batchPlan: plan } : {}),
      batchDiscardedAt: now,
      updatedAt: now,
    });
  });
  return getBatch(ctx, seedId);
}
