import {
  type Automation,
  type AutomationHoldCode,
  type AutomationItem,
  automationWork,
  type BatchSelection,
  type IssueRef,
  type Project,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../../context.js";
import { isTerminal, keysOf, retryKey } from "./core.js";
import { cooldownUntil, mayRetry } from "./pure.js";

/** The most issues a selection lists as included, and the most exclusions it lists. */
const MAX_INCLUDED = 20;
const MAX_EXCLUDED = 50;

/** Why eligible queued work was left out of the planning page, as the engine found it. */
export type ScopeReason = "snapshot" | "approved" | "page";

const nodeOf = (key: string) => (key.startsWith("issue:") ? key.slice("issue:".length) : null);

/**
 * What one read of an issues source saw, in memory only: the issues it matched and why, work
 * already there for them, holds and declared branches. It is filled while the source is read (no
 * extra provider calls) and summed up by `captureSelection` once the planning page is final.
 */
export class SelectionTrace {
  /** False when the scan stopped before every matching issue was read. */
  complete = true;
  /** Distinct open issues the source matched, by node ID. */
  readonly matched = new Map<string, { nodeId: string; number: number; reasons: string[] }>();
  /** Work already exists for these (a branch, worktree, session or open pull request). */
  readonly exists = new Set<string>();
  /** Matched and not claimed, but its description was left for a later read. */
  readonly deferredRead = new Set<string>();
  /** A hold the source or baseline put on it. */
  readonly holds = new Map<string, { code: AutomationHoldCode; message: string }>();
  /** The branch or base an issue's description declares. */
  readonly branches = new Map<string, { declared: string | null; base: string | null }>();
  /** Eligible queued work left out of the planning page, and why. */
  readonly scope = new Map<string, ScopeReason>();

  match(issue: { itemId: string; number: number }, reasons: string[]): void {
    if (!this.matched.has(issue.itemId)) {
      this.matched.set(issue.itemId, { nodeId: issue.itemId, number: issue.number, reasons });
    }
  }

  hold(key: string, hold: { code: AutomationHoldCode; message: string }): void {
    const id = nodeOf(key);
    if (id && this.matched.has(id) && !this.holds.has(id)) this.holds.set(id, hold);
  }
}

/** What the engine found out about the run that is being admitted. */
function triggerOf(
  ctx: CoordinatorContext,
  seed: AutomationItem,
  now: Date,
  prior?: BatchSelection,
): Pick<BatchSelection, "trigger" | "occurrenceId" | "requestedAt"> {
  // A refresh of the same planning pass keeps what started it.
  if (prior) {
    return {
      trigger: prior.trigger,
      ...(prior.occurrenceId ? { occurrenceId: prior.occurrenceId } : {}),
      ...(prior.requestedAt ? { requestedAt: prior.requestedAt } : {}),
    };
  }
  // Only the seed's own valid batch start counts: a later click on its followers is not this run's.
  const start = seed.manualStart;
  const occurrence =
    start && Date.parse(start.until) > now.getTime()
      ? ctx.store.occurrences.get(start.occurrenceId)
      : undefined;
  return occurrence
    ? { trigger: "manual", occurrenceId: occurrence.id, requestedAt: occurrence.createdAt }
    : { trigger: "watch" };
}

/**
 * The selection record for a planning pass being admitted: the source's rules now, the issues it
 * matched (once each, by node ID), the issues that went in with the reasons they matched, and for
 * each other matched issue the first reason evidenced for leaving it out. Final offered issues win;
 * a queued member of the plan is never an exclusion. Holds no issue bodies or prompts.
 */
export function captureSelection(
  ctx: CoordinatorContext,
  a: Automation,
  project: Project,
  seed: AutomationItem,
  trace: SelectionTrace,
  offered: IssueRef[],
  now: Date,
  prior?: BatchSelection,
): BatchSelection {
  const { store } = ctx;
  const work = automationWork(a);
  const source = work.sources.find((s) => s.kind === "issues");
  const items = store.automationItems.list("automation_id = ? AND project_id = ?", [
    a.id,
    project.id,
  ]);
  const inPlan = new Set(offered.map((r) => r.nodeId));
  const included = offered.slice(0, MAX_INCLUDED).map((r) => ({
    nodeId: r.nodeId,
    number: r.number,
    matchedBy: trace.matched.get(r.nodeId)?.reasons.slice(0, 10) ?? [],
  }));
  const excluded: BatchSelection["excluded"] = [];
  let excludedCount = 0;
  const left = [...trace.matched.values()]
    .filter((m) => !inPlan.has(m.nodeId))
    .sort((x, y) => x.number - y.number);
  for (const m of left) {
    excludedCount++;
    if (excluded.length < MAX_EXCLUDED) {
      excluded.push({ number: m.number, ...reasonOf(ctx, a, trace, items, seed, m.nodeId, now) });
    }
  }
  return {
    at: prior?.at ?? now.toISOString(),
    ...triggerOf(ctx, seed, now, prior),
    automationName: a.name.slice(0, 200),
    projectName: project.name.slice(0, 200),
    rules:
      source?.kind === "issues"
        ? {
            assigned: source.assigned,
            statuses: source.statuses.slice(0, 10),
            labels: source.labels.slice(0, 20),
            skipLabels: source.skipLabels.slice(0, 20),
            since: source.since,
          }
        : { assigned: false, statuses: [], labels: [], skipLabels: [], since: "all" },
    matchedCount: new Set([...trace.matched.keys(), ...inPlan]).size,
    included,
    excluded,
    excludedCount,
    complete: trace.complete,
    maxAwaitingReview: work.limits.maxAwaitingReview,
    maxConcurrent: work.limits.maxConcurrent,
  };
}

/** The first evidenced reason a matched issue is not in the plan. */
function reasonOf(
  ctx: CoordinatorContext,
  a: Automation,
  trace: SelectionTrace,
  items: AutomationItem[],
  seed: AutomationItem,
  nodeId: string,
  now: Date,
): { reason: string; until?: string } {
  const key = `issue:${nodeId}`;
  const mine = items.filter((i) => keysOf(i).includes(key) && i.id !== seed.id);
  const open = mine.filter((i) => !isTerminal(i.state));
  const started = open.find((i) => i.state !== "queued" && i.state !== "held");
  const claimed = open.find(
    (i) =>
      i.coordination && i.coordination.phase !== "planning" && i.coordination.seedId !== seed.id,
  );
  // Work exists: found beside the queue, or already taken by this automation.
  if (trace.exists.has(nodeId)) return { reason: "Work on it already exists elsewhere" };
  if (started) return { reason: "Already started by this automation" };
  if (claimed) return { reason: "Already part of another planning run" };
  // An explicit hold: yours, a skip label, "not code" or from before the automation started.
  const held = open.find((i) => i.state === "held" && i.hold)?.hold;
  if (held) return { reason: held.message.slice(0, 200) };
  const hold = trace.holds.get(nodeId);
  if (hold && hold.code !== "description_unavailable")
    return { reason: hold.message.slice(0, 200) };
  // A recent attempt, with when the retry gap ends.
  if (open.length === 0 && mine.length > 0) {
    const decision = mayRetry(
      mine,
      now,
      ctx.store.getSetting<string | null>(retryKey(a.id, key), null),
    );
    if (decision === "wait") {
      const until = cooldownUntil(mine);
      return {
        reason: "Tried recently; the next attempt waits",
        ...(until ? { until } : {}),
      };
    }
    if (decision === "never") return { reason: "Finished, or needed no change, before" };
    if (decision === "blocked") return { reason: "Earlier attempts at it did not land" };
  }
  const branch = trace.branches.get(nodeId);
  if (branch && (branch.declared || branch.base))
    return { reason: "Declares its own branch or stack" };
  const scope = trace.scope.get(nodeId);
  if (scope === "snapshot") return { reason: "Outside the issues this manual start marked" };
  if (scope === "approved") return { reason: "Not in the set already offered for planning" };
  if (scope === "page") return { reason: "Beyond this planning page" };
  if (hold?.code === "description_unavailable")
    return { reason: "Its description could not be read" };
  if (trace.deferredRead.has(nodeId)) return { reason: "Its description was not read this time" };
  return { reason: "Not included in this planning pass" };
}
