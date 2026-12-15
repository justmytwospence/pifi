import {
  type Automation,
  type AutomationItem,
  type AutomationItemState,
  automationWork,
  type DecisionChoice,
  type DecisionEvidence,
  type DeliveryCeiling,
  DiffResult,
  deliveryOf,
  effectiveLevel,
  GATE_LABEL,
  ITEM_LABEL,
  type ItemStage,
  newId,
  type Occurrence,
  PiFiError,
  type Project,
  STAGE_LABEL,
  STANDARD_CHOICES,
  type Task,
  TERMINAL_ITEM_STATES,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../../context.js";
import { getService, requireService } from "../../services.js";
import { createWorkspace } from "../../sessions/service.js";
import { putTaskState } from "../../tasks/common.js";
import { createTask } from "../../tasks/service.js";
import { isLiveRun } from "../../tasks/state.js";
import { dateTimeIn, zoneOf } from "../describe.js";
import { renderTemplate, type TemplateVars } from "../service.js";
import { groupTitle } from "./coordination.js";
import type { IssueBody } from "./prompts.js";
import { describeHours, insideHours, matchesGlob, openingText } from "./pure.js";
import type { RecipeContext, TaskSpec } from "./recipes.js";
import { issueBody } from "./sources.js";

// Keys of one automation start with `automation<What>:<automationId>` (deleted with it); keys of
// one item are deleted when the item ends.
export const pollKey = (id: string) => `automationPoll:${id}`;
export const errorsKey = (id: string) => `automationErrors:${id}`;
export const retryKey = (id: string, key: string) => `automationRetryAfter:${id}:${key}`;
export const checkedKey = (id: string, what: string) => `automationChecked:${what}:${id}`;
/** The keys a watched source matched when it was first checked (`since: now`). */
export const baselineKey = (id: string, kind: string, projectId: string) =>
  `automationBaseline:${id}:${kind}:${projectId}`;
export const watchKey = (projectId: string) => `automationWatch:${projectId}`;
export const fixKey = (itemId: string) => `automationFix:${itemId}`;
/** The base tip and branch head an item's update is already settled for (blocked, or skipped). */
export const settledKey = (itemId: string) => `automationSettled:${itemId}`;

/** The requester kind of an item's decision requests. */
export const ITEM_REQUESTER = "automation_item";
/** What an assessment's choice request is for: its answer is guidance, never a go-ahead. */
export const ASSESSMENT_GUIDANCE = "assessment_guidance";

export const DAY_MS = 24 * 3_600_000;

export const ACTIVE: AutomationItemState[] = ["running", "delivering"];

/**
 * Work that holds a slot: running, or delivering. Delivering held for publish hours is finished
 * work waiting for its window, like work awaiting review: it holds no slot, or one closed window
 * would stop every automation's local work until it opens.
 */
export function holdsSlot(i: Pick<AutomationItem, "state" | "waitReason">): boolean {
  return ACTIVE.includes(i.state) && i.waitReason?.code !== "outside_publish_hours";
}
export const AWAITING: AutomationItemState[] = [
  "committed",
  "pushed",
  "pr_open",
  "prepared",
  "needs_you",
];
/** After the task reached Review: a new attempt (Request changes) puts the item back to work. */
export const SETTLED: AutomationItemState[] = [...AWAITING, "no_change"];
/** Work that stands: watched for events on its base and its checks. */
export const STANDING: AutomationItemState[] = ["committed", "pushed", "pr_open"];
/** Not started: it can still be regrouped, replaced or removed. */
export const UNSTARTED: AutomationItemState[] = ["queued", "held", "gated"];

export interface ProjectError {
  projectId: string;
  message: string;
  at: string;
}

/** What a fix stage in flight is fixing, and how its result is published. */
export interface FixInfo {
  /** What changed under the work, or null for red checks on the pushed commit. */
  cause: string | null;
  failures: string;
  /** After an update from the base: the base tip the branch now stands on. */
  base: string | null;
  /** After an update from the base: the remote head the rewritten branch may replace. */
  lease: string | null;
}

export interface Settled {
  tip: string | null;
  head: string | null;
}

export interface Place {
  hostId: string;
  path: string;
  workspaceId: string | null;
}

const LEVELS: DeliveryCeiling[] = ["plan", "commit", "push", "pr"];
/** Why nothing is published for an item whose project (or automation) no longer allows it. */
export const NOT_ALLOWED = "This project does not let unattended work publish now";

export const isTerminal = (s: AutomationItemState) => TERMINAL_ITEM_STATES.includes(s);
export const sqlList = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(", ");
export const keysOf = (i: { key: string; aliases: string[] }) => [i.key, ...i.aliases];
export const isPublished = (i: Pick<AutomationItem, "reached">) =>
  i.reached === "push" || i.reached === "pr";
/** The branch an item's work is built on. */
export const ontoOf = (i: Pick<AutomationItem, "parent" | "base">) => i.parent?.branch ?? i.base;
/** The standing state an item's reached level corresponds to. */
export const standingState = (i: Pick<AutomationItem, "reached" | "pullRequest">) =>
  i.pullRequest ? "pr_open" : i.reached === "push" ? "pushed" : "committed";

/** What every part of the engine shares: item writes, workspaces, gates and stage tasks. */
export class ItemCore {
  /** Called after an item left the queue or stopped working (a slot may be free). */
  onChange: () => void = () => {};

  constructor(readonly ctx: CoordinatorContext) {}

  /** Every item write: timestamps, its occurrence's outcome, and its decision request. */
  putItem(item: AutomationItem, patch: Partial<AutomationItem>): AutomationItem {
    const { store } = this.ctx;
    return store.tx(() => {
      const cur = store.automationItems.get(item.id) ?? item;
      // An item that ended stays ended: a stage that was still running when its pull request was
      // merged or closed must not bring it back.
      if (isTerminal(cur.state) && patch.state !== undefined && !isTerminal(patch.state)) {
        return cur;
      }
      const next: AutomationItem = { ...cur, ...patch, updatedAt: store.nowIso() };
      if (isTerminal(next.state)) {
        // Work that ended unpublished no longer claims its issues: they can be taken up again
        // (by another attempt, or by you) instead of counting as started elsewhere.
        if (!isTerminal(cur.state) && !isPublished(next) && next.subject.kind === "issue") {
          for (const ref of [next.subject, ...next.subject.also]) {
            const link = store.getIssueWork(next.projectId, ref.nodeId);
            if (link && link.branch === next.branch && !link.remote) {
              store.deleteIssueWork(next.projectId, ref.nodeId);
            }
          }
        }
        // What was kept for the item while it was open is not kept for ever.
        if (!isTerminal(cur.state)) {
          for (const what of ["pushedAt", "checks", "pr"]) {
            store.deleteSetting(checkedKey(next.id, what));
          }
          store.deleteSetting(fixKey(next.id));
          store.deleteSetting(settledKey(next.id));
        }
        next.endedAt ??= next.updatedAt;
        next.pending = [];
        next.blocked = null;
        next.resumeState = null;
        next.restoreHead = null;
        next.gateStage = null;
      }
      // A batch start (Run now) lets queued work start; what is held or ended is no longer in it.
      if (next.manualStart && (next.state === "held" || isTerminal(next.state))) {
        next.manualStart = null;
      }
      // A request is open only while the item waits for it.
      if (cur.decisionId && (next.state !== "gated" || next.decisionId !== cur.decisionId)) {
        requireService(this.ctx, "decisions").withdraw(cur.decisionId);
        if (next.decisionId === cur.decisionId) {
          next.decisionId = null;
          next.gateStage = null;
        }
      }
      store.automationItems.upsert(next);
      const told = patch.state !== undefined || patch.note !== undefined || "blocked" in patch;
      if (next.occurrenceId && told) {
        const occ = store.occurrences.get(next.occurrenceId);
        const label =
          next.state === "running" && next.stage ? STAGE_LABEL[next.stage] : ITEM_LABEL[next.state];
        const detail = next.blocked?.message ?? next.note;
        const outcome = detail ? `${label}: ${detail}`.slice(0, 500) : label;
        if (occ && occ.outcome !== outcome) {
          store.putOccurrence({ ...occ, outcome }, next.projectId);
        }
      }
      if (patch.state && patch.state !== "queued") store.afterCommit(() => this.onChange());
      return next;
    });
  }

  /** At most once per `everyMs` for one item and purpose. */
  due(itemId: string, what: string, everyMs: number): boolean {
    const { store } = this.ctx;
    const last = store.getSetting<string | null>(checkedKey(itemId, what), null);
    if (last && store.now().getTime() - Date.parse(last) < everyMs) return false;
    store.setSetting(checkedKey(itemId, what), store.nowIso());
    return true;
  }

  /** The project's repository connection, when it has one. */
  repository(project: Project | undefined) {
    const catalog = getService(this.ctx, "catalog");
    const resolved = project ? catalog?.resolveProjectConnection(project) : null;
    return catalog?.provider && resolved ? { provider: catalog.provider, ...resolved } : null;
  }

  /**
   * How far an item may go now: its level when it started, capped by what its automation asks
   * and its project allows today. Lowering a project's setting, or turning its Auto-start off,
   * holds back work that already started, work that was taken over, and every later push.
   */
  allowedLevel(
    item: Pick<AutomationItem, "level" | "projectId" | "automationId">,
  ): DeliveryCeiling {
    const { store } = this.ctx;
    const project = store.projects.get(item.projectId);
    if (!project?.automationEnabled) return "plan";
    const a = store.automations.get(item.automationId);
    const ceiling = deliveryOf(project).ceiling;
    const now = a ? effectiveLevel(automationWork(a).deliver, ceiling) : ceiling;
    return LEVELS.indexOf(now) < LEVELS.indexOf(item.level) ? now : item.level;
  }

  /** Whether an item's commits may be pushed now. */
  mayPublish(item: Pick<AutomationItem, "level" | "projectId" | "automationId">): boolean {
    const level = this.allowedLevel(item);
    return level === "push" || level === "pr";
  }

  /**
   * Why nothing may be published yet: the project's publish hours are closed. Anything visible on
   * the git provider (a push, a pull request, an update, a retarget) waits for them; local work
   * goes on. Null when it may publish.
   */
  publishWait(item: Pick<AutomationItem, "projectId">): string | null {
    const { store } = this.ctx;
    const project = store.projects.get(item.projectId);
    const hours = project ? deliveryOf(project).publishHours : null;
    if (!hours) return null;
    const now = store.now();
    if (insideHours(now, hours)) return null;
    return `Publishes ${openingText(now, hours)} (${describeHours(hours)})`;
  }

  /** The protected paths of a project that a worktree's changes since `base` touch. */
  async protectedHits(
    project: Project,
    hostId: string,
    path: string,
    base: string | null,
  ): Promise<string[]> {
    const globs = deliveryOf(project).protectedPaths;
    if (globs.length === 0) return [];
    const diff = DiffResult.parse(
      await this.ctx.hostHub.request(hostId, { type: "workspace.diff", path, base, file: null }),
    );
    const hits = diff.files
      .flatMap((f) => [f.path, f.oldPath])
      .filter((p): p is string => !!p && globs.some((g) => matchesGlob(p, g)));
    return [...new Set(hits)];
  }

  // ---- workspaces ------------------------------------------------------------------------

  /** Where an item's branch is checked out, if anywhere. */
  placeOf(item: AutomationItem): Place | null {
    const { store } = this.ctx;
    const task = item.taskId ? store.tasks.get(item.taskId) : undefined;
    const session = task?.sessionId ? store.sessions.get(task.sessionId) : undefined;
    const own = session?.workspaceId ? store.workspaces.get(session.workspaceId) : undefined;
    const ws =
      own && !own.archivedAt
        ? own
        : store.workspaces
            .list("project_id = ? AND archived_at IS NULL", [item.projectId])
            .filter((w) => w.branch === item.branch && w.provenance !== "main")
            .sort((x, y) => Number(y.hostId === item.hostId) - Number(x.hostId === item.hostId))[0];
    if (ws) return { hostId: ws.hostId, path: ws.path, workspaceId: ws.id };
    if (session?.cwd && !session.archivedAt) {
      return { hostId: session.hostId, path: session.cwd, workspaceId: null };
    }
    return null;
  }

  /** The workspace of an item's branch, made when it has none (work that was taken over). */
  async ensurePlace(item: AutomationItem): Promise<Place> {
    const { store } = this.ctx;
    const found = this.placeOf(item);
    if (found) return found;
    const a = store.automations.get(item.automationId);
    const project = store.projects.require(item.projectId);
    const checkouts = store.checkouts.list("project_id = ?", [project.id]);
    const hostId = item.hostId ?? a?.hostId ?? project.defaultHostId ?? checkouts[0]?.hostId;
    const checkout = checkouts.find((c) => c.hostId === hostId);
    if (!hostId || !checkout || !item.branch) {
      throw new PiFiError("conflict", "No checkout of this project to work on the branch in");
    }
    // The host checks out a branch that exists only on the remote with its commits and upstream.
    const ws = await createWorkspace(this.ctx, checkout, item.branch, ontoOf(item));
    return { hostId, path: ws.path, workspaceId: ws.id };
  }

  /**
   * One writer per workspace: why a stage cannot start in an item's workspace now, if anything.
   * (Uncommitted changes are the host's to refuse: it reads the tree.)
   */
  occupied(item: AutomationItem): string | null {
    const { store, presence } = this.ctx;
    const task = item.taskId ? store.tasks.get(item.taskId) : undefined;
    const run = task?.currentRunId ? store.runs.get(task.currentRunId) : undefined;
    if (run && isLiveRun(run)) {
      return run.controlMode === "human" ? "You have taken over its run" : "Its task is running";
    }
    const place = this.placeOf(item);
    if (!place?.workspaceId) return null;
    const sessions = store.sessions
      .list("workspace_id = ? AND archived_at IS NULL", [place.workspaceId])
      .filter((s) => s.provenance !== "subagent");
    if (sessions.some((s) => ["starting", "running", "waiting_input"].includes(s.runtime))) {
      return "A session is working in its worktree";
    }
    if (sessions.some((s) => presence.isViewed(s.id))) {
      return "You have a session in its worktree open";
    }
    return null;
  }

  // ---- gates -----------------------------------------------------------------------------

  gated(a: Automation, stage: ItemStage): boolean {
    return automationWork(a).gates[stage] === "ask";
  }

  /** Ask before `stage`: the item waits (state `gated`) on a decision request. */
  ask(
    item: AutomationItem,
    stage: ItemStage,
    opts: {
      body: string;
      extra?: DecisionChoice[];
      patch?: Partial<AutomationItem>;
      data?: Record<string, unknown>;
    },
  ): AutomationItem {
    const { store } = this.ctx;
    const a = store.automations.get(item.automationId);
    const merged = { ...item, ...opts.patch };
    const choices = [
      ...(opts.extra ?? []),
      { ...STANDARD_CHOICES.continue, label: GATE_LABEL[stage] },
      { ...STANDARD_CHOICES.snooze, label: "Ask me later" },
      {
        ...STANDARD_CHOICES.always,
        label: "Always",
        description: `Stop asking before this step in ${a?.name ?? "this automation"}`,
      },
      { ...STANDARD_CHOICES.skip, label: "Skip" },
    ];
    const evidence = this.evidenceFor(item, merged);
    return store.tx(() => {
      const d = requireService(this.ctx, "decisions").request({
        requester: { kind: ITEM_REQUESTER, id: item.id },
        projectId: item.projectId,
        sessionId: merged.sessionId ?? null,
        title: `${GATE_LABEL[stage]}: ${groupTitle(item) ?? item.title}`.slice(0, 300),
        body: opts.body.slice(0, 4000),
        evidence,
        choices,
        data: { stage, ...opts.data },
      });
      // putItem withdraws a request this one replaces.
      return this.putItem(item, {
        ...opts.patch,
        state: "gated",
        decisionId: d.id,
        gateStage: stage,
        waitReason: null,
      });
    });
  }

  /** What a decision request about an item links to. */
  private evidenceFor(item: AutomationItem, merged: AutomationItem): DecisionEvidence[] {
    const { store } = this.ctx;
    const a = store.automations.get(item.automationId);
    const project = store.projects.get(item.projectId);
    return [
      { label: "Automation", value: a?.name ?? "", url: a ? `/automations/${a.id}` : null },
      { label: "Project", value: project?.name ?? "" },
      ...(merged.branch ? [{ label: "Branch", value: merged.branch }] : []),
      ...(merged.sessionId
        ? [{ label: "Session", value: "Open its session", url: `/code/${merged.sessionId}` }]
        : []),
      ...(merged.pullRequest
        ? [
            {
              label: "Pull request",
              value: `#${merged.pullRequest.number}`,
              url: merged.pullRequest.url,
            },
          ]
        : []),
    ].map((e) => ({ url: null, ...e }));
  }

  /**
   * Ask for a choice an assessment left you: the recommended label first, `option_0` onward, each
   * of kind `custom` (no Continue, Always, Skip or snooze). The item waits, gated before `assess`
   * on its own task, with its plan reached; the answer is guidance for another assessment, never
   * a go-ahead (`data.purpose` says so to whoever handles it).
   */
  askChoice(
    item: AutomationItem,
    opts: {
      title: string;
      body: string;
      /** In display order, the recommended label first. */
      labels: string[];
      runId: string;
      patch?: Partial<AutomationItem>;
    },
  ): AutomationItem {
    const { store } = this.ctx;
    const merged = { ...item, ...opts.patch };
    return store.tx(() => {
      const d = requireService(this.ctx, "decisions").request({
        requester: { kind: ITEM_REQUESTER, id: item.id },
        projectId: item.projectId,
        sessionId: merged.sessionId ?? null,
        title: opts.title.slice(0, 300),
        body: opts.body.slice(0, 4000),
        evidence: this.evidenceFor(item, merged),
        choices: opts.labels.map((label, i) => ({
          id: `option_${i}`,
          kind: "custom" as const,
          label,
          description: null,
        })),
        data: { purpose: ASSESSMENT_GUIDANCE, runId: opts.runId },
      });
      return this.putItem(item, {
        ...opts.patch,
        state: "gated",
        decisionId: d.id,
        gateStage: "assess",
        waitReason: null,
      });
    });
  }

  // ---- stage tasks -----------------------------------------------------------------------

  /** Put an item's task to work on a stage (also a finished task: the same session goes on). */
  readyTask(task: Task, spec: TaskSpec, opts: { updateTitle?: boolean } = {}): void {
    putTaskState(this.ctx, task, "ready", {
      ...(opts.updateTitle ? { title: spec.title } : {}),
      objective: spec.objective,
      blocked: null,
      hiddenFromBoard: false,
      review: { feedback: [], changesRequested: false },
      policy: { ...task.policy, continuation: spec.continuation, completion: spec.completion },
    });
  }

  /** A board task for an item's agent stages, with its history row. Joins the caller's tx. */
  createItemTask(
    a: Automation,
    item: AutomationItem,
    spec: TaskSpec,
    where: {
      hostId: string;
      workspace:
        | { mode: "new_worktree"; branch: string; base: string; requireNew?: boolean }
        | { mode: "existing"; workspaceId: string };
    },
  ): { task: Task; occurrenceId: string } {
    const { store } = this.ctx;
    const occurrenceId = newId("occ");
    const task = createTask(
      this.ctx,
      {
        projectId: item.projectId,
        title: spec.title,
        objective: spec.objective,
        acceptanceCriteria: spec.acceptanceCriteria,
        priority: spec.priority,
        state: "ready",
        policy: {
          hostId: where.hostId,
          profileId: a.profileId,
          workspace: where.workspace,
          continuation: spec.continuation,
          completion: spec.completion,
        },
        groupingKey: null,
      },
      { kind: "automation", automationId: a.id, occurrenceId, routine: false, itemId: item.id },
    );
    const occ: Occurrence = {
      id: occurrenceId,
      automationId: a.id,
      key: `item:${item.id}:${item.attempt}${item.taskId ? `:${task.id}` : ""}`,
      scheduledFor: null,
      state: "fired",
      taskId: task.id,
      reason: item.title.slice(0, 500),
      outcome: null,
      createdAt: store.nowIso(),
    };
    store.insertOccurrence(occ);
    return { task, occurrenceId };
  }

  /** The current descriptions of an issue item's issues (null: GitHub did not return one). */
  async bodies(item: AutomationItem, project: Project): Promise<Map<string, IssueBody> | null> {
    const bodies = new Map<string, IssueBody>();
    const s = item.subject;
    if (s.kind !== "issue") return bodies;
    for (const ref of [s, ...s.also]) {
      const body = await issueBody(this.ctx, project.id, ref.number);
      if (!body) return null;
      bodies.set(ref.nodeId, body);
    }
    return bodies;
  }

  recipeContext(
    a: Automation,
    project: Project,
    item: AutomationItem,
    bodies: Map<string, IssueBody>,
  ): RecipeContext {
    const { store } = this.ctx;
    const s = item.subject;
    const { date, time } = dateTimeIn(store.now(), zoneOf(a));
    const body = s.kind === "issue" ? (bodies.get(s.nodeId)?.body ?? "") : "";
    const vars: TemplateVars = {
      date,
      time,
      occurrence: item.key,
      payload: {},
      item:
        s.kind === "issue"
          ? { title: s.title, url: s.url, number: s.number, repository: s.repository, body }
          : { title: item.title },
      project: { name: project.name, id: project.id },
    };
    const r = renderTemplate(a, vars);
    const others: { number: number; title: string }[] = [];
    for (const i of store.automationItems.list("automation_id = ? AND project_id = ?", [
      a.id,
      project.id,
    ])) {
      if (i.id === item.id || i.taskId || !UNSTARTED.includes(i.state)) continue;
      if (i.subject.kind === "issue") others.push({ number: i.subject.number, title: i.title });
    }
    return {
      automation: a,
      project,
      item,
      level: this.allowedLevel(item),
      branch: item.branch ?? "",
      base: ontoOf(item) ?? "",
      rendered: {
        title: r.title,
        objective: r.objective,
        acceptanceCriteria: r.acceptanceCriteria,
      },
      bodies,
      others: others.slice(0, 20),
    };
  }
}
