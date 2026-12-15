import {
  type AssessmentReview,
  type Automation,
  type AutomationActivity,
  type AutomationHoldCode,
  type AutomationItem,
  type AutomationsSettings,
  AutomationsSettings as AutomationsSettingsSchema,
  type AutomationWaitCode,
  automationWork,
  type BatchPlanGroup,
  type BatchSelection,
  type CoordinationPlanning,
  type DecisionRequest,
  deliveryOf,
  effectiveLevel,
  type IssueRef,
  ITEM_GROUP,
  ITEM_LABEL,
  type ItemStage,
  issueSlug,
  itemGroup,
  PiFiError,
  type PreviewItem,
  type Project,
  type ReviseAssessment,
  type Run,
  renderWorkBranch,
  type Task,
  type UpdateAutomationsSettings,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../../context.js";
import { applyMove } from "../../routes/tasks.js";
import { getService, requireService } from "../../services.js";
import { putTaskState, shortError } from "../../tasks/common.js";
import { isLiveRun } from "../../tasks/state.js";
import { dateTimeIn, zoneOf } from "../describe.js";
import type { TemplateVars } from "../service.js";
import { automationProjects } from "../targets.js";
import {
  type CandidateSnapshot,
  eligible,
  parseGroups,
  planningSummary,
  predecessorWait,
  snapshot,
} from "./coordination.js";
import {
  ACTIVE,
  ASSESSMENT_GUIDANCE,
  AWAITING,
  DAY_MS,
  errorsKey,
  type FixInfo,
  fixKey,
  holdsSlot,
  ITEM_REQUESTER,
  ItemCore,
  isPublished,
  isTerminal,
  keysOf,
  type ProjectError,
  SETTLED,
  type Settled,
  STANDING,
  settledKey,
  sqlList,
  standingState,
  UNSTARTED,
} from "./core.js";
import { Delivery } from "./delivery.js";
import { coordinationPrompt, type IssueBody } from "./prompts.js";
import {
  assessmentText,
  classifyAssessment,
  formatBrief,
  insideHours,
  openingText,
  parseBrief,
  parseCombine,
  parseOutcome,
  takeTurns,
} from "./pure.js";
import { Reactions } from "./reactions.js";
import { RECIPES } from "./recipes.js";
import { type PollResult, Selecting } from "./selecting.js";
import { captureSelection, SelectionTrace } from "./selection-trace.js";

export type { ProjectError } from "./core.js";
export { ITEM_REQUESTER } from "./core.js";

const SETTINGS_KEY = "automations";
const DEFAULT_SETTINGS: AutomationsSettings = { maxConcurrent: 3 };
const coordinated = (a: Automation) => a.recipe?.kind === "staged" && a.recipe.coordinate === true;
const issueRefs = (i: AutomationItem): IssueRef[] =>
  i.subject.kind === "issue" ? [i.subject, ...i.subject.also] : [];
/** The title of a planning pass's task, until its grouped assessment names it. */
const planTitle = (n: number, project: Pick<Project, "name">) =>
  `Plan ${n} issues for ${project.name}`.slice(0, 300);
const GROUP_FAILURE =
  "Could not group these issues. Review the session and request changes to retry.";
/** Your guidance for a plan, accepted while every slot was taken. */
const REVISION_WAIT: { code: AutomationWaitCode; message: string } = {
  code: "concurrency",
  message: "Revision queued · waiting for a free slot",
};
/** How long a batch start (Run now) lets what it marked start outside the allowed hours. */
export const MANUAL_START_MS = 4 * 3_600_000;

/** Whether a batch start (Run now) still lets this item start outside the allowed hours. */
export function manualStartActive(item: Pick<AutomationItem, "manualStart">, now: Date): boolean {
  return !!item.manualStart && Date.parse(item.manualStart.until) > now.getTime();
}

/**
 * Automations that work through items. An item is long-lived work on a subject, in one branch and
 * workspace: sources select it (selecting.ts), stages run in its workspace (agent stages as board
 * tasks, `deliver` and `refresh` as host and provider operations), a gate asks you before a stage
 * through a decision request, and reactions answer what happens to standing work with a stage
 * (reactions.ts). See docs/automations.md.
 */
/** A reviewed plan: its automation, task, run, session and its open (or just answered) request. */
type ReviewedPlan = NonNullable<ReturnType<AutomationEngine["reviewedPlan"]>>;

export class AutomationEngine {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private stopped = false;
  private admitScheduled = false;
  /** Items whose task PiFi itself is sending back to the queue (allowed hours ended). */
  private sendingBack = new Set<string>();
  private finishingCoordination = new Set<string>();
  private admitChain: Promise<void> = Promise.resolve();
  private unsubscribe: (() => void)[] = [];
  private readonly core: ItemCore;
  private readonly selecting: Selecting;
  private readonly reactions: Reactions;
  private readonly delivery: Delivery;

  constructor(
    private readonly ctx: CoordinatorContext,
    private readonly opts: { tickMs: number },
  ) {
    this.core = new ItemCore(ctx);
    this.core.onChange = () => this.scheduleAdmit();
    this.selecting = new Selecting(this.core);
    this.reactions = new Reactions(this.core, {
      pace: (a) => this.pace(a, true)?.message ?? null,
    });
    this.delivery = new Delivery(this.core, this.reactions);
  }

  start(): void {
    const { hub } = this.ctx;
    const taskChanged = ({ id, task }: { id: string; task: Task | null }) => {
      if (task) this.onTaskChanged(task);
      else this.onTaskDeleted(id);
    };
    const runChanged = (run: Run) => this.onRunChanged(run);
    const answered = (d: DecisionRequest) => this.onDecision(d);
    hub.on("task.changed", taskChanged);
    hub.on("run.changed", runChanged);
    hub.on("decision.answered", answered);
    this.unsubscribe.push(
      () => hub.off("task.changed", taskChanged),
      () => hub.off("run.changed", runChanged),
      () => hub.off("decision.answered", answered),
    );
    if (this.opts.tickMs > 0) {
      this.timer = setInterval(() => void this.tick(), this.opts.tickMs);
      this.timer.unref();
    }
    // Mechanical stages a restart interrupted (publishing goes on, an update is put back) are
    // picked up by the first ticks, once their host is connected again: none is at start.
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const u of this.unsubscribe) u();
    this.unsubscribe = [];
  }

  /** Poll due sources, start what the limits allow, and follow standing work. */
  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      await this.selecting.pollDue();
      for (const item of this.ctx.store.automationItems.list("state = 'running'")) {
        if (item.coordination?.phase !== "planning" || !item.taskId) continue;
        const task = this.ctx.store.tasks.get(item.taskId);
        if (task?.state === "review" && task.currentRunId) {
          await this.finishCoordination(item.id, task.currentRunId);
        }
      }
      await this.admit();
      this.recoverDecisions();
      this.resumeDeliveries();
      this.pruneDaily();
      await this.reactions.recover();
      await this.reactions.reconcile();
    } catch (err) {
      this.ctx.log.warn({ err: String(err) }, "automation engine tick failed");
    } finally {
      this.ticking = false;
    }
  }

  /** Once a day: decision requests settled long ago are forgotten. */
  private pruneDaily(): void {
    const { store } = this.ctx;
    const last = store.getSetting<string | null>("automationsPrunedAt", null);
    if (last && store.now().getTime() - Date.parse(last) < DAY_MS) return;
    store.setSetting("automationsPrunedAt", store.nowIso());
    getService(this.ctx, "decisions")?.prune();
  }

  /** Publishing that was interrupted, or waited for dispatch to resume, goes on. */
  private resumeDeliveries(): void {
    const { store } = this.ctx;
    if (store.dispatchPaused) return;
    for (const item of store.automationItems.list("state = 'delivering'")) {
      void this.delivery.deliver(item.id);
    }
  }

  // ---- settings --------------------------------------------------------------------------

  settings(): AutomationsSettings {
    return {
      ...DEFAULT_SETTINGS,
      ...this.ctx.store.getSetting<Partial<AutomationsSettings>>(SETTINGS_KEY, {}),
    };
  }

  updateSettings(patch: UpdateAutomationsSettings): AutomationsSettings {
    const next = AutomationsSettingsSchema.parse({ ...this.settings(), ...patch });
    this.ctx.store.setSetting(SETTINGS_KEY, next);
    this.scheduleAdmit();
    return next;
  }

  // ---- reading ---------------------------------------------------------------------------

  items(automationId: string, limit = 200): AutomationItem[] {
    return this.ctx.store.automationItems
      .list("automation_id = ?", [automationId], "updated_at DESC")
      .slice(0, limit);
  }

  activity(q: { since: string; automationId?: string | undefined }): AutomationActivity {
    const { store } = this.ctx;
    const live = Object.entries(ITEM_GROUP)
      // Held work waits for you as long as it is held: it does not drop off after a day.
      .filter(([, g]) => g === "ready" || g === "needs_you" || g === "in_progress" || g === "held")
      .map(([s]) => s);
    const where = [`(updated_at >= ? OR state IN (${sqlList(live)}))`];
    const params: string[] = [q.since];
    if (q.automationId) {
      where.push("automation_id = ?");
      params.push(q.automationId);
    }
    const names = new Map(store.automations.list().map((a) => [a.id, a.name]));
    const projectName = (id: string) => store.projects.get(id)?.name ?? id;
    const items = store.automationItems
      .list(where.join(" AND "), params, "updated_at DESC")
      .slice(0, 500)
      .map((i) => ({
        ...i,
        automationName: names.get(i.automationId) ?? "Deleted automation",
        projectName: projectName(i.projectId),
      }));
    const errors: AutomationActivity["errors"] = [];
    for (const a of store.automations.list()) {
      if (q.automationId && a.id !== q.automationId) continue;
      for (const e of store.getSetting<ProjectError[]>(errorsKey(a.id), [])) {
        errors.push({
          ...e,
          automationId: a.id,
          automationName: a.name,
          projectName: projectName(e.projectId),
        });
      }
    }
    return { items, errors };
  }

  /** The Desk's view: the last day of automation work. */
  overviewBlock() {
    const since = new Date(this.ctx.store.now().getTime() - DAY_MS).toISOString();
    const { items } = this.activity({ since });
    const counts: Record<string, number> = {};
    for (const i of items) {
      const g = itemGroup(i);
      counts[g] = (counts[g] ?? 0) + 1;
    }
    const shown = items
      .filter((i) => ["ready", "needs_you", "failed", "held"].includes(itemGroup(i)))
      .slice(0, 30)
      .map((i) => ({
        state:
          i.blocked?.message ??
          (i.state === "held" && i.hold ? i.hold.message : ITEM_LABEL[i.state]),
        automation: i.automationName,
        project: i.projectName,
        title: i.title,
        link: i.pullRequest?.url ?? (i.sessionId ? `/code/${i.sessionId}` : null),
      }));
    return { since, counts, items: shown };
  }

  // ---- selecting (selecting.ts) ----------------------------------------------------------

  async poll(automationId: string): Promise<void> {
    await this.selecting.poll(automationId);
  }

  /** Whether a check of this automation's sources is under way. */
  isPolling(automationId: string): boolean {
    return this.selecting.isPolling(automationId);
  }

  onFired(
    automationId: string,
    occurrenceId: string,
    vars: TemplateVars,
    opts: { manualBatch?: boolean } = {},
  ): void {
    if (opts.manualBatch) {
      void this.startBatch(automationId, occurrenceId);
      return;
    }
    this.selecting.onFired(automationId, occurrenceId, vars);
  }

  /**
   * Run now on a coordinated issue watch: check the sources (after a check already under way),
   * let what is queued then start outside the allowed hours for a while, start what the other
   * limits allow, and say on the occurrence what happened.
   */
  private async startBatch(automationId: string, occurrenceId: string): Promise<void> {
    const { store } = this.ctx;
    const report = (patch: { outcome?: string; state?: "failed"; reason?: string }) => {
      const occ = store.occurrences.get(occurrenceId);
      if (occ) store.putOccurrence({ ...occ, ...patch });
    };
    try {
      const occ = store.occurrences.require(occurrenceId);
      const until = new Date(Date.parse(occ.createdAt) + MANUAL_START_MS).toISOString();
      const result = await this.selecting.poll(automationId, { occurrenceId, until });
      await this.admit();
      report({ outcome: this.batchOutcome(occ.createdAt, result) });
    } catch (err) {
      const message = shortError(err).message.slice(0, 500);
      this.ctx.log.warn({ err: message, automationId }, "automation batch start failed");
      report({ state: "failed", reason: message });
    }
  }

  /** What a batch start did: how many of its issues started, and why the rest wait. */
  private batchOutcome(firedAt: string, result: PollResult | null): string {
    const { store } = this.ctx;
    if (!result) return "The automation no longer exists";
    const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
    const failed = result.errors.length
      ? `Could not check ${plural(result.errors.length, "project")}: ${result.errors[0]!.message}`
      : "";
    if (result.marked.length === 0)
      return ["No queued issues to start", failed].filter(Boolean).join(". ").slice(0, 500);
    let starting = 0;
    let asking = 0;
    let held = 0;
    const waits = new Map<string, number>();
    for (const id of result.marked) {
      const i = store.automationItems.get(id);
      if (!i) continue;
      if (i.taskId && i.startedAt && i.startedAt >= firedAt && i.state !== "queued") starting++;
      else if (i.state === "gated") asking++;
      else if (i.state === "held") held++;
      else if (i.state === "queued") {
        const why = i.waitReason?.message ?? "Waiting to start";
        waits.set(why, (waits.get(why) ?? 0) + 1);
      }
    }
    const waiting = [...waits.values()].reduce((s, n) => s + n, 0);
    const why = [...waits.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
    const parts = [
      starting ? `${starting} starting` : "none started yet",
      waiting ? `${waiting} waiting (${why})` : "",
      asking ? `${asking} awaiting your go-ahead` : "",
      held ? `${held} held` : "",
    ].filter(Boolean);
    const head = `${plural(result.marked.length, "queued issue")}: ${parts.join(", ")}`;
    return [head, failed].filter(Boolean).join(". ").slice(0, 500);
  }

  preview(
    a: Automation,
  ): Promise<{ items: PreviewItem[]; errors: { projectName: string; message: string }[] }> {
    return this.selecting.preview(a);
  }

  retryItem(id: string): Promise<void> {
    return this.selecting.retryItem(id);
  }

  releaseItem(id: string): AutomationItem {
    const { store } = this.ctx;
    const before = store.automationItems.require(id);
    const next = this.selecting.releaseItem(id);
    if (before.hold?.code === "skipped" && before.coordination?.phase === "grouped") {
      const landed = new Set(["merged", "accepted", "no_change"]);
      const after = before.coordination.after.filter((p) => {
        const predecessor = store.automationItems.get(p);
        return predecessor && (!isTerminal(predecessor.state) || landed.has(predecessor.state));
      });
      return this.core.putItem(next, { coordination: { ...before.coordination, after } });
    }
    if (before.hold?.code !== "skipped" || before.taskId) return next;
    // Starting what you skipped is your go-ahead: it is not asked for again.
    const a = store.automations.get(next.automationId);
    const first = a && automationWork(a).recipe.kind === "staged" ? "assess" : "prompt";
    return this.core.putItem(next, { gateStage: first });
  }

  /** An automation was turned off: its sources start afresh when it is turned on again. */
  onDisabled(automationId: string): void {
    this.selecting.forgetCursor(automationId);
    // A batch start (Run now) does not outlast turning it off or on.
    for (const item of this.ctx.store.automationItems.list(
      "automation_id = ? AND state IN ('queued', 'gated', 'running')",
      [automationId],
    )) {
      if (item.manualStart) this.core.putItem(item, { manualStart: null });
    }
    // Nothing of it starts any more: its open "Start it" questions are withdrawn.
    for (const item of this.ctx.store.automationItems.list(
      "automation_id = ? AND state = 'gated'",
      [automationId],
    )) {
      if (!item.taskId)
        this.core.putItem(item, {
          state: "queued",
          gateStage: null,
          ...(item.coordination?.phase === "planning" ? { coordination: null } : {}),
        });
    }
  }

  // ---- grouping --------------------------------------------------------------------------

  /** Take another unstarted issue item's issues into this one (same automation and project). */
  async combine(intoId: string, fromId: string): Promise<AutomationItem> {
    this.absorb(intoId, fromId);
    // A plan already written did not cover the new issues: assess again.
    await this.reassess(intoId);
    return this.ctx.store.automationItems.require(intoId);
  }

  /** Move one unstarted issue item's issues into another item. Throws when it is not allowed. */
  private absorb(intoId: string, fromId: string, planningSeed?: string): void {
    const { store } = this.ctx;
    const into = store.automationItems.require(intoId);
    const from = store.automationItems.require(fromId);
    const refuse = (message: string): never => {
      throw new PiFiError("invalid_request", message);
    };
    if (into.id === from.id) refuse("Choose two different items");
    if (into.automationId !== from.automationId || into.projectId !== from.projectId) {
      refuse("Only items of the same automation and project can be combined");
    }
    const a = into.subject;
    const b = from.subject;
    if (a.kind !== "issue" || b.kind !== "issue") {
      throw new PiFiError("invalid_request", "Only issues can be combined");
    }
    if (from.taskId || !UNSTARTED.includes(from.state)) {
      refuse("Work that has started cannot be taken into another item");
    }
    const reservation = this.planningSeed(into.automationId, into.projectId);
    if (
      reservation &&
      reservation.id !== planningSeed &&
      reservation.coordination?.phase === "planning" &&
      reservation.coordination.candidates.some((c) => c.id === intoId || c.id === fromId)
    ) {
      refuse("These issues are being reviewed together");
    }
    if (!planningSeed && (into.coordination || from.coordination))
      refuse("This issue belongs to a coordinated plan");
    const planning = into.stage === null || into.stage === "assess";
    if (!planning || isTerminal(into.state) || STANDING.includes(into.state)) {
      refuse("This item is past its plan: combine before it is implemented");
    }
    // A plan being written right now would not cover the added issues, and nothing would
    // write it again: the pull request would close issues the agent never read.
    const task = into.taskId ? store.tasks.get(into.taskId) : undefined;
    const run = task?.currentRunId ? store.runs.get(task.currentRunId) : undefined;
    if (isLiveRun(run)) refuse("Its plan is being written: combine when the plan is ready");
    const { also: moved, kind: _kind, ...primary } = b;
    const also: IssueRef[] = [...a.also, primary, ...moved];
    if (also.length > 5) refuse("An item holds at most six issues");
    store.tx(() => {
      if (from.decisionId) requireService(this.ctx, "decisions").withdraw(from.decisionId);
      store.automationItems.delete(from.id);
      this.core.putItem(into, {
        subject: { ...a, also },
        aliases: [...new Set([...into.aliases, ...keysOf(from)])],
        combined: [...new Set([...(into.combined ?? []), ...keysOf(from)])],
      });
    });
  }

  private async reassess(itemId: string): Promise<void> {
    const { store } = this.ctx;
    const { core } = this;
    const item = store.automationItems.require(itemId);
    const a = store.automations.get(item.automationId);
    const project = store.projects.get(item.projectId);
    const task = item.taskId ? store.tasks.get(item.taskId) : undefined;
    const recipe = a ? RECIPES.get(automationWork(a).recipe.kind) : undefined;
    if (!a || !project || !task || !recipe) return;
    const run = task.currentRunId ? store.runs.get(task.currentRunId) : undefined;
    if (isLiveRun(run)) return;
    const bodies = await core.bodies(item, project);
    if (!bodies) return;
    const spec = recipe.start(core.recipeContext(a, project, item, bodies));
    if ("hold" in spec) return;
    store.tx(() => {
      core.putItem(store.automationItems.require(itemId), {
        state: "running",
        stage: spec.stage,
        decisionId: null,
        gateStage: null,
        proposal: null,
        note: null,
      });
      core.readyTask(task, spec);
    });
    getService(this.ctx, "dispatcher")?.schedule();
  }

  // ---- gates: your answers ---------------------------------------------------------------

  /** Answers given while PiFi was not listening. */
  private recoverDecisions(): void {
    const { store } = this.ctx;
    for (const item of store.automationItems.list("state = 'gated'")) {
      const d = item.decisionId ? store.decisions.get(item.decisionId) : undefined;
      if (d?.state === "answered") this.onDecision(d);
    }
  }

  /** Your answer to a decision request: an item of ours reacts to it. */
  private onDecision(d: DecisionRequest): void {
    if (d.requester.kind !== ITEM_REQUESTER || !d.answer) return;
    const { store } = this.ctx;
    const item = store.automationItems.get(d.requester.id);
    if (!item || item.decisionId !== d.id || item.state !== "gated") return;
    // A choice an assessment left you is guidance for another assessment, never a go-ahead: it
    // never reaches the generic gate code below.
    if ((d.data as { purpose?: unknown } | null | undefined)?.purpose === ASSESSMENT_GUIDANCE) {
      this.answerAssessmentChoice(item, d);
      return;
    }
    const stage = item.gateStage ?? "prompt";
    const { kind, choice } = d.answer;
    // While dispatch is paused nothing starts or is published; the answer is kept for later.
    if (store.dispatchPaused && kind !== "skip") {
      if (item.waitReason?.code !== "dispatch_paused") {
        this.core.putItem(item, {
          waitReason: { code: "dispatch_paused", message: "Dispatch is paused" },
        });
      }
      return;
    }
    const settle = async () => {
      if (kind === "custom" && choice === "combine") return this.acceptProposal(item.id, stage);
      if (kind === "skip") return this.skipStage(item, stage, d);
      const a = store.automations.get(item.automationId);
      if (kind === "always" && a) {
        // A standing rule, kept by the automation: it stops asking before this stage.
        const gates = { ...automationWork(a).gates, [stage]: "auto" as const };
        store.putAutomation({ ...a, gates, updatedAt: store.nowIso() });
      }
      const cleared = this.core.putItem(item, {
        decisionId: null,
        gateStage: null,
        proposal: null,
      });
      return this.proceed(cleared, stage);
    };
    settle().catch((err) => {
      const cur = store.automationItems.get(item.id);
      if (!cur || isTerminal(cur.state)) return;
      this.core.putItem(cur, {
        state: cur.resumeState ?? "needs_you",
        resumeState: null,
        decisionId: null,
        gateStage: null,
        note: shortError(err).message.slice(0, 500),
      });
    });
  }

  /**
   * Your answer to an assessment's choice: its label goes to another assessment of the same plan as
   * guidance, and nothing is approved. Anything that cannot be sent leaves the plan blocked and
   * waiting for you, with your answer in its note.
   */
  private answerAssessmentChoice(item: AutomationItem, d: DecisionRequest): void {
    const answer = d.answer!;
    const data = d.data as { runId?: unknown };
    const choice = d.choices.find((c) => c.id === answer.choice);
    const valid =
      !!choice &&
      choice.kind === "custom" &&
      answer.kind === "custom" &&
      /^option_[0-3]$/.test(choice.id);
    const fail = (reason: string) => {
      const cur = this.ctx.store.automationItems.get(item.id);
      if (!cur || cur.decisionId !== d.id || cur.state !== "gated") return;
      const kept = valid ? ` Your answer "${choice.label}" is kept.` : "";
      this.core.putItem(cur, {
        state: "needs_you",
        decisionId: null,
        gateStage: null,
        waitReason: null,
        assessmentDisposition: undefined,
        note: `${reason}${kept} Give your guidance to revise the plan.`.slice(0, 500),
      });
    };
    if (!valid) {
      fail("That was not one of the choices of this question.");
      return;
    }
    try {
      this.enqueueRevision(item.id, {
        feedback: choice.label,
        answered: d.id,
        verify: (_item, plan) => {
          if (typeof data?.runId !== "string" || data.runId !== plan.run.id) {
            throw new PiFiError("conflict", "The plan changed after this question was asked.");
          }
        },
      });
    } catch (err) {
      fail(shortError(err).message);
    }
  }

  /** You said not to do `stage`: the item stays where it is, without it. */
  private async skipStage(item: AutomationItem, stage: ItemStage, d: DecisionRequest) {
    const { store } = this.ctx;
    const clear = { decisionId: null, gateStage: null, proposal: null };
    if (stage === "assess" || stage === "prompt") {
      // Not now, not never: it waits, held, until you start it.
      this.core.putItem(item, {
        ...clear,
        state: "held",
        hold: { code: "skipped", message: "You skipped it" },
        ...(item.coordination?.phase === "planning" ? { coordination: null } : {}),
      });
    } else if (stage === "implement") {
      this.core.putItem(item, { ...clear, state: "prepared", note: "Left as a plan" });
    } else if (stage === "deliver") {
      this.core.putItem(item, {
        ...clear,
        state: "committed",
        reached: "commit",
        note: "Left unpublished",
      });
    } else if (stage === "refresh") {
      // Not for this base tip; it is asked again when the base moves on.
      const tip = (d.data as { tip?: string | null } | undefined)?.tip ?? null;
      store.setSetting(settledKey(item.id), { tip, head: item.head } satisfies Settled);
      this.core.putItem(item, {
        ...clear,
        state: item.resumeState ?? standingState(item),
        resumeState: null,
        pending: item.pending.filter((p) => p.event !== "base_moved"),
      });
    } else {
      this.core.putItem(item, clear);
      await this.reactions.fixFailed(item.id, "you chose not to fix them");
    }
  }

  /** Go on with `stage` after its gate. */
  private async proceed(item: AutomationItem, stage: ItemStage): Promise<void> {
    const { store } = this.ctx;
    const { core } = this;
    const a = store.automations.require(item.automationId);
    if (stage === "assess" || stage === "prompt") {
      // Your go-ahead is kept on the item; it starts like any queued item, within the
      // automation's pace and hours, and only while the automation is on.
      core.putItem(item, { state: "queued", gateStage: stage, waitReason: null });
      this.scheduleAdmit();
      return;
    }
    if (stage === "implement") {
      if (!a.enabled || store.dispatchPaused) {
        core.putItem(item, { state: "queued", gateStage: "implement", waitReason: null });
        return;
      }
      // Implementing takes a slot like starting does: without one it waits in the queue,
      // with your go-ahead kept.
      const stop = this.pace(a, true);
      if (stop) {
        core.putItem(item, { state: "queued", gateStage: "implement", waitReason: stop });
        return;
      }
      const project = store.projects.require(item.projectId);
      const task = store.tasks.require(item.taskId ?? "");
      const step = RECIPES.get(automationWork(a).recipe.kind)?.onReview(
        core.recipeContext(a, project, item, new Map()),
        "assess",
        "ready",
      );
      if (step?.kind !== "next") {
        core.putItem(item, { state: "prepared", reached: "plan" });
        return;
      }
      store.tx(() => {
        core.putItem(item, {
          state: "running",
          stage: step.spec.stage,
          gateStage: null,
          waitReason: null,
          note: null,
        });
        core.readyTask(task, step.spec);
      });
      getService(this.ctx, "dispatcher")?.schedule();
      return;
    }
    if (stage === "deliver") {
      core.putItem(item, { state: "delivering" });
      await this.delivery.deliver(item.id);
      return;
    }
    // Stages on standing work: it stands again, and the stage starts from there.
    // Your go-ahead is kept as the passed gate: the stage still waits for a free worktree.
    const standing = core.putItem(item, {
      state: item.resumeState ?? standingState(item),
      resumeState: null,
      gateStage: stage,
    });
    if (stage === "refresh") void this.reactions.refresh(standing.id);
    else {
      const info = store.getSetting<FixInfo | null>(fixKey(item.id), null);
      if (info) void this.reactions.startFix(standing.id, info, true);
    }
  }

  /** You confirmed the grouping the assess stage proposed. */
  private async acceptProposal(itemId: string, stage: ItemStage): Promise<void> {
    const { store } = this.ctx;
    const item = store.automationItems.require(itemId);
    const refs = item.proposal?.combine ?? [];
    this.core.putItem(item, {
      decisionId: null,
      gateStage: null,
      proposal: null,
      state: "prepared",
    });
    let combined = 0;
    for (const ref of refs) {
      const other = store.automationItems
        .list("automation_id = ? AND project_id = ?", [item.automationId, item.projectId])
        .find((i) => keysOf(i).includes(`issue:${ref.nodeId}`) && !i.taskId && i.id !== itemId);
      if (!other || !UNSTARTED.includes(other.state)) continue;
      this.absorb(itemId, other.id);
      combined++;
    }
    // Every issue is taken in first, then the plan is written once for all of them.
    if (combined > 0) await this.reassess(itemId);
    // Nothing was left to take in: the plan stands, and it goes on as if you had continued.
    else await this.proceed(store.automationItems.require(itemId), stage);
  }

  // ---- starting --------------------------------------------------------------------------

  /** Start what the limits allow, soon (coalesced). */
  scheduleAdmit(): void {
    if (this.admitScheduled || this.stopped) return;
    this.admitScheduled = true;
    setImmediate(() => {
      this.admitScheduled = false;
      if (!this.stopped) void this.admit().catch(() => {});
    });
  }

  /** Start what the limits allow (serialized: a call waits for one already running). */
  admit(): Promise<void> {
    const next = this.admitChain.catch(() => {}).then(() => this.admitOnce());
    this.admitChain = next;
    return next;
  }

  private wait(a: Automation, code: AutomationWaitCode, message: string): void {
    const { store } = this.ctx;
    const queued = store.automationItems.list("automation_id = ? AND state = 'queued'", [a.id]);
    const now = store.now();
    const hours = automationWork(a).limits.activeHours;
    const closed = hours && !insideHours(now, hours) ? `Starts ${openingText(now, hours)}` : null;
    store.tx(() => {
      for (const i of queued) {
        if (i.gateStage === "implement" && i.taskId) continue;
        // A queued revision keeps its own reason: it waits for a slot, not for the schedule.
        if (i.revisionRequested && i.taskId) continue;
        const marked = manualStartActive(i, now);
        // What a batch start marked does not wait for the hours; the rest waits for them first.
        if (code === "outside_hours" && marked) continue;
        const why: { code: AutomationWaitCode; message: string } =
          closed && !marked && code !== "dispatch_paused"
            ? { code: "outside_hours", message: closed }
            : { code, message };
        if (i.waitReason?.code === why.code && i.waitReason.message === why.message) continue;
        this.core.putItem(i, { waitReason: why });
      }
    });
  }

  /** Recheck the first launch at dispatch, not only when admitting the Ready task. */
  initialDispatchWait(task: Task): string | null {
    const item = this.itemOfTask(task);
    if (!item || (item.stage !== "assess" && item.stage !== "prompt")) return null;
    const { store } = this.ctx;
    if (task.currentRunId || store.runs.count("task_id = ?", [task.id])) return null;
    const automation = store.automations.get(item.automationId);
    if (!automation?.enabled) return "The automation is off";
    const hours = automationWork(automation).limits.activeHours;
    const now = store.now();
    if (!hours || insideHours(now, hours) || manualStartActive(item, now)) return null;
    return `Starts ${openingText(now, hours)}`;
  }

  /**
   * A revision you queued launches only once the engine admitted it (took a slot for it): not
   * from a dispatcher tick, and not from Run now.
   */
  revisionDispatchWait(task: Task): string | null {
    const item = this.itemOfTask(task);
    if (item?.state !== "queued" || !item.revisionRequested) return null;
    return item.waitReason?.message ?? REVISION_WAIT.message;
  }

  /** The first limit that stops this automation from starting another item, if any. */
  private pace(
    a: Automation,
    /** A later agent stage of work that already started: the slot and cost limits only. */
    followUp = false,
    /** The item about to start: one a batch start marked may start outside the hours. */
    item?: Pick<AutomationItem, "manualStart">,
  ): { code: AutomationWaitCode; message: string } | null {
    const { store } = this.ctx;
    const l = automationWork(a).limits;
    const now = store.now();
    if (
      !followUp &&
      l.activeHours &&
      !insideHours(now, l.activeHours) &&
      !(item && manualStartActive(item, now))
    ) {
      return {
        code: "outside_hours",
        message: `Starts ${openingText(now, l.activeHours)}`,
      };
    }
    const mine = store.automationItems.list("automation_id = ?", [a.id]);
    // A "Start it" question holds one of this automation's own slots, so it asks about as
    // many items as it could start, not about its whole queue at once.
    const asking = mine.filter((i) => i.state === "gated" && !i.taskId).length;
    const active = mine.filter(holdsSlot).length + asking;
    const everywhere = store.automationItems
      .list(`state IN (${sqlList(ACTIVE)})`)
      .filter(holdsSlot).length;
    const most = l.maxConcurrent ?? this.settings().maxConcurrent;
    if (active >= most || everywhere >= this.settings().maxConcurrent) {
      return { code: "concurrency", message: "Waiting for a free slot" };
    }
    const dayAgo = now.getTime() - DAY_MS;
    // Work that was taken over as it stood was not started by this automation.
    const today = mine.filter((i) => i.taskId && i.startedAt && Date.parse(i.startedAt) >= dayAgo);
    if (!followUp && l.maxStartsPerDay !== null && today.length >= l.maxStartsPerDay) {
      return {
        code: "daily_cap",
        message: `Today's limit of ${l.maxStartsPerDay} starts was reached`,
      };
    }
    if (!followUp && l.maxAwaitingReview !== null) {
      const waiting = mine.filter(
        (i) =>
          i.taskId &&
          store.tasks.get(i.taskId)?.state === "review" &&
          // A plan waiting for evidence is not waiting for you: it takes no review slot.
          i.assessmentDisposition !== "verification" &&
          (AWAITING.includes(i.state) ||
            (ACTIVE.includes(i.state) && !holdsSlot(i)) ||
            // An approval, or a choice an assessment left you, on a task in Review.
            (i.state === "gated" &&
              (i.gateStage === "implement" || i.assessmentDisposition === "choice"))),
      ).length;
      const reserved = coordinated(a)
        ? mine.filter((i) => i.state === "running" && i.stage === "assess").length
        : 0;
      if (waiting + reserved >= l.maxAwaitingReview) {
        return { code: "review_backlog", message: `${waiting} items already await your review` };
      }
    }
    if (l.maxCostUsdPerDay !== null) {
      // Everything that ran in the last day counts, also a fix on work started before it. (A
      // run that reports no cost counts as nothing: the limit needs cost data to mean anything.)
      const cost = mine
        .filter((i) => i.taskId && Date.parse(i.updatedAt) >= dayAgo)
        .reduce((s, i) => s + (i.costUsd ?? 0), 0);
      if (cost >= l.maxCostUsdPerDay) {
        return { code: "cost_cap", message: "Today's cost limit was reached" };
      }
    }
    return null;
  }

  private async admitOnce(): Promise<void> {
    const { store } = this.ctx;
    const automations = this.selecting.automations();
    if (store.dispatchPaused) {
      for (const a of automations) this.wait(a, "dispatch_paused", "Dispatch is paused");
      return;
    }
    for (const a of automations) {
      const now = store.now();
      this.expireManualStarts(a, now);
      const hours = automationWork(a).limits.activeHours;
      if (hours && !insideHours(now, hours)) this.sendBackOutsideHours(a);
      const queued = takeTurns(
        store.automationItems.list("automation_id = ? AND state = 'queued'", [a.id]),
      );
      // A batch start (Run now) is under way: what it marked may start outside the hours.
      const batch = queued.some((i) => manualStartActive(i, now));
      // What an open proposal would take into other work waits for your answer to it.
      const proposed = new Map<string, string>();
      for (const i of store.automationItems.list("automation_id = ? AND state = 'gated'", [a.id])) {
        for (const ref of i.proposal?.combine ?? []) proposed.set(`issue:${ref.nodeId}`, i.title);
      }
      const targets = new Set(automationProjects(this.ctx, a).map((p) => p.id));
      // Plans you let go ahead or answered first, then what a batch start marked, then the rest.
      const rank = (i: AutomationItem) =>
        i.taskId && (i.gateStage === "implement" || i.revisionRequested)
          ? 0
          : manualStartActive(i, now)
            ? 1
            : 2;
      queued.sort((x, y) => rank(x) - rank(y));
      for (const queuedItem of queued) {
        const q = store.automationItems.get(queuedItem.id);
        if (q?.state !== "queued") continue;
        if (q.revisionRequested && q.taskId) {
          // Your guidance, accepted while every slot was taken: it goes on when one is free.
          const stop = this.admitRevision(a, q);
          if (stop) {
            this.wait(a, stop.code, stop.message);
            break;
          }
          continue;
        }
        if (!targets.has(q.projectId)) {
          // Its project was taken out of the automation's target (or its scope) meanwhile.
          this.core.putItem(q, {
            state: "held",
            hold: {
              code: "out_of_target",
              message: "Its project is no longer one of this automation's",
            },
            waitReason: null,
          });
          continue;
        }
        if (q.gateStage === "implement" && q.taskId) {
          // A plan you let go ahead while every slot was taken: it goes on when one is free.
          await this.proceed(q, "implement").catch((err) =>
            this.ctx.log.warn({ err: String(err), itemId: q.id }, "automation implement failed"),
          );
          continue;
        }
        if (coordinated(a) && eligible(q)) {
          const seed = this.planningSeed(a.id, q.projectId);
          if (seed && seed.id !== q.id) {
            if (q.waitReason?.message !== "Reviewing issues together") {
              this.core.putItem(q, {
                waitReason: { code: "proposed", message: "Reviewing issues together" },
              });
            }
            continue;
          }
        }
        if (q.coordination?.phase === "grouped") {
          const message = predecessorWait(
            q,
            store.automationItems.list("automation_id = ? AND project_id = ?", [a.id, q.projectId]),
          );
          if (message) {
            const failed = message.includes("did not land");
            if (failed || message !== q.waitReason?.message)
              this.core.putItem(
                q,
                failed
                  ? { state: "held", hold: { code: "skipped", message }, waitReason: null }
                  : { waitReason: { code: "stacked", message } },
              );
            continue;
          }
        }
        const into = proposed.get(q.key);
        if (into) {
          const message = `Proposed as part of "${into.slice(0, 80)}"`;
          if (q.waitReason?.message !== message) {
            this.core.putItem(q, { waitReason: { code: "proposed", message } });
          }
          continue;
        }
        const stop = this.pace(a, false, q);
        if (stop) {
          if (stop.code === "outside_hours" && batch) {
            // Not part of the batch: it waits for the hours while the batch goes on.
            if (q.waitReason?.message !== stop.message) this.core.putItem(q, { waitReason: stop });
            continue;
          }
          this.wait(a, stop.code, stop.message);
          break;
        }
        try {
          await this.startItem(a, q.id);
        } catch (err) {
          const cur = store.automationItems.get(q.id);
          if (cur && cur.state === "queued") {
            this.core.putItem(cur, {
              state: "failed",
              note: shortError(err).message.slice(0, 500),
            });
          }
        }
      }
    }
  }

  /**
   * A revision you queued while every slot was taken goes on, on its own task and session, once
   * the slot and cost limits allow it. It is never started anew: no new worktree, no new start and
   * no allowed hours. The dispatcher still applies the project's limits and policy. Returns the
   * limit that keeps it (and what comes after it) waiting.
   */
  private admitRevision(
    a: Automation,
    q: AutomationItem,
  ): { code: AutomationWaitCode; message: string } | null {
    const { store } = this.ctx;
    const { core } = this;
    const current = store.automations.get(a.id);
    if (!current?.enabled) return null;
    const task = q.taskId ? store.tasks.get(q.taskId) : undefined;
    if (!task) {
      core.putItem(q, { state: "rejected", note: "Its task was deleted", waitReason: null });
      return null;
    }
    if (task.state === "canceled") {
      core.putItem(q, { state: "rejected", waitReason: null });
      return null;
    }
    const run = task.currentRunId ? store.runs.get(task.currentRunId) : undefined;
    if (isLiveRun(run)) {
      // It was launched some other way: it is at work, and its plan still asks again.
      core.putItem(q, { state: "running", waitReason: null });
      return null;
    }
    if (task.state !== "ready" && task.state !== "backlog") {
      core.putItem(q, {
        state: "needs_you",
        revisionRequested: undefined,
        waitReason: null,
        note: "Its task moved on before the revision started. Your guidance is kept on its task.",
      });
      return null;
    }
    const problem = !automationProjects(this.ctx, current).some((p) => p.id === q.projectId)
      ? "Its project is no longer one of this automation's."
      : this.revisionSessionProblem(q, task);
    if (problem) {
      this.returnRevision(q, task, problem);
      return null;
    }
    const stop = this.pace(current, true);
    if (stop) {
      const why =
        stop.code === "concurrency"
          ? REVISION_WAIT
          : { code: stop.code, message: `Revision queued · ${stop.message}` };
      if (q.waitReason?.code !== why.code || q.waitReason.message !== why.message) {
        core.putItem(q, { waitReason: why });
      }
      return stop;
    }
    store.tx(() => {
      core.putItem(q, { state: "running", stage: "assess", waitReason: null, note: null });
      // Released from the Backlog after you took it off the queue: it is Ready again.
      if (task.state === "backlog") putTaskState(this.ctx, task, "ready", { blocked: null });
    });
    getService(this.ctx, "dispatcher")?.schedule();
    return null;
  }

  /** Why a queued revision's own session cannot take it (null: it can). */
  private revisionSessionProblem(q: AutomationItem, task: Task): string | null {
    const { store } = this.ctx;
    const session = q.sessionId ? store.sessions.get(q.sessionId) : undefined;
    if (!session) return "Its session no longer exists.";
    if (task.sessionId !== session.id) return "Its task moved to another session.";
    if (session.archivedAt) return "Its session is archived.";
    if (session.readOnly) return "Its session is read-only.";
    const ws = session.workspaceId ? store.workspaces.get(session.workspaceId) : undefined;
    if ((!ws || ws.archivedAt) && !(session.nativeHandle && session.cwd)) {
      return "Its session can no longer be resumed.";
    }
    return null;
  }

  /**
   * A queued revision that cannot go on where it was: the plan waits for you again, blocked with
   * the reason, and your guidance stays on its task. It never moves to another workspace.
   */
  private returnRevision(q: AutomationItem, task: Task, reason: string): void {
    const { store } = this.ctx;
    store.tx(() => {
      this.core.putItem(q, {
        state: "needs_you",
        revisionRequested: undefined,
        waitReason: null,
        note: `${reason} Your guidance is kept on its task.`,
      });
      putTaskState(this.ctx, task, "review", { blocked: { reason } });
      this.ctx.attention.raise({
        reason: "ready_for_review",
        taskId: task.id,
        sessionId: task.sessionId,
        projectId: q.projectId,
        summary: `Your guidance was not sent: ${reason}`,
      });
    });
  }

  /** A batch start (Run now) lets its items start outside the hours only for a while. */
  private expireManualStarts(a: Automation, now: Date): void {
    for (const item of this.ctx.store.automationItems.list(
      "automation_id = ? AND state IN ('queued', 'gated', 'running')",
      [a.id],
    )) {
      if (item.manualStart && !manualStartActive(item, now))
        this.core.putItem(item, { manualStart: null });
    }
  }

  /** Allowed hours ended: items whose task never launched go back to the queue. */
  private sendBackOutsideHours(a: Automation): void {
    const { store } = this.ctx;
    const now = store.now();
    for (const item of store.automationItems.list("automation_id = ? AND state = 'running'", [
      a.id,
    ])) {
      const task = item.taskId ? store.tasks.get(item.taskId) : undefined;
      if (
        task?.state !== "ready" ||
        item.stage === "fix" ||
        item.stage === "implement" ||
        manualStartActive(item, now) ||
        this.sendingBack.has(item.id)
      )
        continue;
      if (store.runs.list("task_id = ?", [task.id]).length > 0) continue;
      this.sendingBack.add(item.id);
      void applyMove(this.ctx, task.id, "backlog", {})
        .then(() => {
          const cur = store.automationItems.get(item.id);
          if (cur?.state === "running") {
            this.core.putItem(cur, { state: "queued", waitReason: null });
          }
        })
        .finally(() => this.sendingBack.delete(item.id))
        .catch((err) =>
          this.ctx.log.warn({ err: String(err) }, "automation item send-back failed"),
        );
    }
  }

  private branchTaken(projectId: string, branch: string, nodeIds: string[], self = ""): boolean {
    const { store } = this.ctx;
    if (
      store.workspaces
        .list("project_id = ? AND archived_at IS NULL", [projectId])
        .some((w) => w.branch === branch)
    ) {
      return true;
    }
    if (
      store.listIssueWork(projectId).some((w) => w.branch === branch && !nodeIds.includes(w.nodeId))
    ) {
      return true;
    }
    return store.automationItems
      .list("project_id = ?", [projectId])
      .some((i) => i.id !== self && i.branch === branch && !isTerminal(i.state));
  }

  /** Why a branch cannot be used for new work as far as the remote goes, if it cannot. */
  private async onRemote(project: Project, branch: string, declared: boolean) {
    const repo = this.core.repository(project);
    if (!repo?.provider.branchHeads) return null;
    try {
      const { heads } = await repo.provider.branchHeads(repo.connectionId, {
        repository: repo.repository,
        branches: [branch],
      });
      return heads[branch] ? `Branch ${branch} already exists on the remote` : null;
    } catch (err) {
      // A name PiFi made up is almost surely free; one an issue names is not trusted unchecked.
      return declared
        ? `Branch ${branch} could not be checked on the remote: ${shortError(err).message}`
        : null;
    }
  }

  /**
   * What a queued item is stacked on, now: the open work that owns that branch once it is
   * committed (`wait` until then), nothing once that work has ended, or the bare branch.
   */
  private stackOn(item: AutomationItem): AutomationItem["parent"] | { wait: string } {
    const { store } = this.ctx;
    const parent = item.parent;
    if (!parent) return null;
    const owner = store.automationItems
      .list("project_id = ?", [item.projectId])
      .find(
        (i) =>
          i.id !== item.id &&
          !isTerminal(i.state) &&
          (i.id === parent.itemId ||
            i.branch === parent.branch ||
            i.declaredBranch === parent.branch),
      );
    if (owner) {
      const there = owner.branch && (STANDING.includes(owner.state) || isPublished(owner));
      return there ? { itemId: owner.id, branch: owner.branch! } : { wait: owner.title };
    }
    const ended = parent.itemId ? store.automationItems.get(parent.itemId) : undefined;
    return ended ? null : parent;
  }

  private planningSeed(automationId: string, projectId: string): AutomationItem | undefined {
    return this.ctx.store.automationItems
      .list("automation_id = ? AND project_id = ?", [automationId, projectId])
      .find(
        (i) => i.coordination?.phase === "planning" && !isTerminal(i.state) && i.state !== "held",
      );
  }

  private hasOtherClaim(item: AutomationItem): boolean {
    const { store } = this.ctx;
    const refs = new Set(issueRefs(item).map((r) => `issue:${r.nodeId}`));
    return store.automationItems
      .list("project_id = ?", [item.projectId])
      .some(
        (other) =>
          other.id !== item.id &&
          !isTerminal(other.state) &&
          (other.taskId || other.branch || other.pullRequest) &&
          keysOf(other).some((key) => refs.has(key)),
      );
  }

  private async validateGroup(
    a: Automation,
    project: Project,
    item: AutomationItem,
  ): Promise<boolean> {
    const { store } = this.ctx;
    const refs = issueRefs(item);
    if (!refs.length) return false;
    let selected: Awaited<ReturnType<Selecting["freshCandidates"]>>;
    try {
      selected = await this.selecting.freshCandidates(a, project, refs);
    } catch {
      return false;
    }
    const found = refs.map((ref) =>
      selected.find(
        (c) => c.key === `issue:${ref.nodeId}` || c.aliases.includes(`issue:${ref.nodeId}`),
      ),
    );
    if (found.some((c) => c?.deferred)) return false;
    if (
      !this.hasOtherClaim(item) &&
      found.every((c) => c && !c.hold && !c.existing && !c.declaredBranch && !c.parentBranch)
    )
      return true;
    // Release the aliases before reapplying the source: departed subjects cannot be swept
    // along into a new worktree just because they were part of an earlier plan.
    const current = store.automationItems.get(item.id);
    if (
      current?.state !== "queued" ||
      current.taskId ||
      JSON.stringify(current.coordination) !== JSON.stringify(item.coordination)
    )
      return false;
    this.core.putItem(current, {
      subject: { kind: "issue", ...refs[0]!, also: [] },
      aliases: [],
      combined: [],
      coordination: null,
      waitReason: null,
    });
    await this.selecting.poll(a.id);
    return false;
  }

  private async prepareCoordination(
    a: Automation,
    project: Project,
    seed: AutomationItem,
    /** A retry plans again only these candidates (the ones originally offered). */
    only?: ReadonlySet<string>,
    /** A refresh of a pass already admitted keeps what started it. */
    prior?: BatchSelection,
  ): Promise<{
    /** The grouping to plan; null when a single issue is assessed on its own. */
    plan: { snapshot: CoordinationPlanning; objective: string } | null;
    selection: BatchSelection;
  }> {
    const all = takeTurns(
      this.ctx.store.automationItems.list("automation_id = ? AND project_id = ?", [
        a.id,
        project.id,
      ]),
    );
    const approved =
      this.core.gated(a, "assess") && seed.coordination?.phase === "planning"
        ? new Set(seed.coordination.candidates.map((c) => c.id))
        : null;
    // Started by a batch start outside the allowed hours: only what that batch marked is
    // planned with it, so nothing that arrived later starts with it.
    const now = this.ctx.store.now();
    const hours = automationWork(a).limits.activeHours;
    const batchOnly = manualStartActive(seed, now) && !!hours && !insideHours(now, hours);
    const pool = [
      seed,
      ...all.filter(
        (i) =>
          i.id !== seed.id &&
          eligible(i) &&
          (!approved || approved.has(i.id)) &&
          (!only || only.has(i.id)) &&
          (!batchOnly || manualStartActive(i, now)),
      ),
    ].slice(0, 20);
    // Why eligible queued work is not in this page, for the record of what was selected.
    const trace = new SelectionTrace();
    const inPool = new Set(pool.map((i) => i.id));
    for (const i of all) {
      if (i.id === seed.id || inPool.has(i.id) || !eligible(i)) continue;
      const why =
        batchOnly && !manualStartActive(i, now)
          ? "snapshot"
          : (approved && !approved.has(i.id)) || (only && !only.has(i.id))
            ? "approved"
            : "page";
      for (const r of issueRefs(i)) trace.scope.set(r.nodeId, why);
    }
    const refs = pool.flatMap(issueRefs);
    const selected = await this.selecting.freshCandidates(
      a,
      project,
      refs,
      seed.taskId ? seed : undefined,
      trace,
    );
    const included: AutomationItem[] = [];
    const candidates: { issue: IssueRef; body: IssueBody; snap: CandidateSnapshot }[] = [];
    for (const item of pool) {
      const direct = selected.find((c) => c.key === item.key);
      if (
        !direct ||
        direct.hold ||
        direct.deferred ||
        direct.existing ||
        direct.declaredBranch ||
        direct.parentBranch ||
        this.hasOtherClaim(item)
      ) {
        if (item.id === seed.id)
          throw new PiFiError(
            "conflict",
            "The first issue is no longer eligible for coordinated planning",
          );
        if (direct && this.hasOtherClaim(item))
          for (const r of issueRefs(item)) trace.exists.add(r.nodeId);
        continue;
      }
      const ref = issueRefs(item)[0]!;
      const body = (await this.core.bodies(item, project))?.get(ref.nodeId);
      if (!body) throw new PiFiError("conflict", "An issue description could not be read");
      candidates.push({ issue: ref, body, snap: snapshot(item, body) });
      included.push(item);
    }
    // The record is of the final verified pool: what is offered, and why the rest is not.
    const selection = captureSelection(
      this.ctx,
      a,
      project,
      seed,
      trace,
      included.flatMap(issueRefs),
      now,
      prior,
    );
    if (candidates.length < 2) return { plan: null, selection };
    const context = all
      .flatMap((i) => issueRefs(i))
      .filter((i) => !candidates.some((c) => c.issue.nodeId === i.nodeId));
    return {
      plan: {
        snapshot: {
          phase: "planning",
          refreshed: false,
          candidates: candidates.map((c) => c.snap),
        },
        objective: coordinationPrompt(
          candidates,
          context,
          this.core.recipeContext(a, project, seed, new Map()).rendered.objective,
        ),
      },
      selection,
    };
  }

  private async finishCoordination(itemId: string, runId: string): Promise<void> {
    if (this.finishingCoordination.has(itemId)) return;
    const { store } = this.ctx;
    const read = () => {
      const seed = store.automationItems.get(itemId);
      const planning = seed?.coordination?.phase === "planning" ? seed.coordination : null;
      const task = seed?.taskId ? store.tasks.get(seed.taskId) : undefined;
      const a = seed ? store.automations.get(seed.automationId) : undefined;
      const project = seed ? store.projects.get(seed.projectId) : undefined;
      const run = store.runs.get(runId);
      if (
        !seed ||
        !planning ||
        planning.failedRunId === runId ||
        seed.state !== "running" ||
        !task ||
        task.state !== "review" ||
        task.currentRunId !== runId ||
        !run ||
        run.state !== "succeeded" ||
        run.controlMode !== "automation" ||
        run.outcome?.kind !== "review" ||
        !a?.enabled ||
        !coordinated(a) ||
        !project?.automationEnabled ||
        store.dispatchPaused ||
        !automationProjects(this.ctx, a).some((p) => p.id === project.id)
      )
        return null;
      return { seed, planning, task, a, project };
    };
    const initial = read();
    if (!initial) return;
    this.finishingCoordination.add(itemId);
    try {
      const { seed, planning, task, a, project } = initial;
      const session = task.sessionId ? store.sessions.get(task.sessionId) : undefined;
      const reply = session?.lastAssistantText ?? null;
      const groups = parseGroups(reply, planning.candidates);
      if (!groups || !reply) throw new Error("Planner did not return a complete partition");
      const offered = planning.candidates.map((c) => store.automationItems.get(c.id));
      const selected = await this.selecting.freshCandidates(
        a,
        project,
        offered.flatMap((i) => (i ? issueRefs(i) : [])),
        seed,
      );
      const bodies = new Map<string, IssueBody>();
      let stale = offered.length < 2;
      for (const [index, candidate] of planning.candidates.entries()) {
        const member = offered[index];
        const current = member ? selected.find((c) => c.key === member.key) : undefined;
        if (
          !member ||
          !current ||
          (member.id !== itemId && !eligible(member)) ||
          current.hold ||
          current.deferred ||
          current.existing ||
          current.declaredBranch ||
          current.parentBranch ||
          this.hasOtherClaim(member)
        ) {
          stale = true;
          break;
        }
        const body = (await this.core.bodies(member, project))?.get(candidate.nodeId);
        if (
          !body ||
          snapshot(member, body).digest !== candidate.digest ||
          current.subject.kind !== "issue" ||
          current.subject.title !== issueRefs(member)[0]?.title
        ) {
          stale = true;
          break;
        }
        bodies.set(candidate.nodeId, body);
      }
      if (stale) {
        if (planning.refreshed) throw new Error("The queue changed again while planning");
        // Only what was offered is planned again: a batch start's grant is used up by now, and
        // what arrived since waits for the next planning pass.
        const retry = await this.prepareCoordination(
          a,
          project,
          seed,
          new Set(planning.candidates.map((c) => c.id)),
          seed.selection,
        );
        const fresh = read();
        if (!fresh || JSON.stringify(fresh.planning) !== JSON.stringify(planning)) return;
        const recipe = RECIPES.get("staged")!;
        const replan = retry.plan;
        const singleBodies = replan ? null : await this.core.bodies(seed, project);
        if (!read()) return;
        const singleton =
          !replan && singleBodies
            ? recipe.start(this.core.recipeContext(a, project, seed, singleBodies))
            : null;
        if (!replan && (!singleton || "hold" in singleton))
          throw new Error("The issue could not be assessed");
        store.tx(() => {
          this.core.putItem(seed, {
            coordination: replan ? { ...replan.snapshot, refreshed: true } : null,
            // Evidence for the final verified pool only. A run without a record keeps none:
            // its trigger is not known now.
            ...(seed.selection ? { selection: retry.selection } : {}),
          });
          if (replan) {
            this.core.readyTask(
              fresh.task,
              {
                title: planTitle(replan.snapshot.candidates.length, project),
                objective: replan.objective,
                acceptanceCriteria: [],
                priority: fresh.task.priority,
                stage: "assess",
                continuation: { enabled: false },
                completion: { checks: [], requireHumanReview: true },
              },
              { updateTitle: true },
            );
          } else if (singleton && !("hold" in singleton))
            this.core.readyTask(fresh.task, singleton, { updateTitle: true });
        });
        getService(this.ctx, "dispatcher")?.schedule();
        return;
      }
      if (!seed.branch) throw new Error("The planning item has no branch");
      const branch = seed.branch;
      const byNumber = new Map(planning.candidates.map((c) => [c.number, c.id]));
      const refOf = new Map(
        offered.flatMap((i) => (i ? issueRefs(i) : [])).map((r) => [r.number, r] as const),
      );
      const summary = planningSummary(reply);
      const recipe = RECIPES.get("staged")!;
      store.tx(() => {
        const latest = read();
        if (
          !latest ||
          latest.a.updatedAt !== a.updatedAt ||
          JSON.stringify(latest.planning) !== JSON.stringify(planning)
        )
          return;
        for (const c of planning.candidates) {
          const i = store.automationItems.get(c.id);
          if (
            !i ||
            !keysOf(i).includes(`issue:${c.nodeId}`) ||
            this.hasOtherClaim(i) ||
            (i.id !== itemId && !eligible(i))
          ) {
            throw new Error("An issue changed during planning");
          }
        }
        const applied: BatchPlanGroup[] = [];
        for (const g of groups) {
          const id = byNumber.get(g.issues[0]!)!;
          for (const n of g.issues.slice(1)) this.absorb(id, byNumber.get(n)!, itemId);
          const after = g.after.map((n) => byNumber.get(n)!);
          const group = this.core.putItem(store.automationItems.require(id), {
            coordination: {
              phase: "grouped",
              seedId: itemId,
              title: g.title,
              reason: g.reason,
              after,
            },
            waitReason: null,
          });
          const byRef = new Map(issueRefs(group).map((r) => [r.number, r] as const));
          applied.push({
            id,
            issues: g.issues.map((n) => {
              const { nodeId, repository, number, title, url } = (byRef.get(n) ?? refOf.get(n))!;
              return { nodeId, repository, number, title, url };
            }),
            title: g.title,
            reason: g.reason,
            after,
          });
          if (id === itemId) {
            for (const ref of issueRefs(group).slice(1))
              requireService(this.ctx, "issueWork").linkLocal(project.id, ref, branch);
            const spec = recipe.start(
              this.core.recipeContext(latest.a, latest.project, group, bodies),
            );
            if ("hold" in spec) throw new Error("The grouped assessment cannot start");
            this.core.readyTask(latest.task, spec, { updateTitle: true });
          }
        }
        // The plan as applied, kept on the seed: the next turn replaces the reply it came from.
        this.core.putItem(store.automationItems.require(itemId), {
          batchPlan: { plannedAt: store.nowIso(), summary, groups: applied },
        });
      });
      getService(this.ctx, "dispatcher")?.schedule();
      this.scheduleAdmit();
    } catch (err) {
      const current = read();
      if (!current) return;
      this.ctx.log.warn({ itemId, err: String(err) }, "automation grouping failed");
      this.core.putItem(current.seed, {
        state: "needs_you",
        note: GROUP_FAILURE,
        coordination: { ...current.planning, failedRunId: runId },
      });
      this.ctx.attention.raise({
        reason: "ready_for_review",
        taskId: current.task.id,
        sessionId: current.task.sessionId,
        projectId: current.project.id,
        summary: GROUP_FAILURE,
      });
    } finally {
      this.finishingCoordination.delete(itemId);
    }
  }

  private async startItem(a: Automation, itemId: string): Promise<void> {
    const { store, hostHub } = this.ctx;
    const { core } = this;
    const item = store.automationItems.require(itemId);
    if (item.state !== "queued" || !a.enabled) return;
    const hold = (code: AutomationHoldCode, message: string) =>
      core.putItem(item, { state: "held", hold: { code, message }, waitReason: null });
    const project = store.projects.get(item.projectId);
    if (!project) return void hold("no_checkout", "The project no longer exists");
    if (!project.automationEnabled) {
      return void hold("auto_start_off", "Auto-start is off for this project");
    }
    const w = automationWork(a);
    const recipe = RECIPES.get(w.recipe.kind);
    if (!recipe) throw new Error(`Unknown recipe ${w.recipe.kind}`);

    // Sent back to the queue (allowed hours ended before it launched): restart the same task.
    if (item.taskId) {
      const task = store.tasks.get(item.taskId);
      if (task && (task.state === "backlog" || task.state === "ready")) {
        store.tx(() => {
          putTaskState(this.ctx, task, "ready", { blocked: null });
          core.putItem(item, { state: "running", waitReason: null });
        });
        getService(this.ctx, "dispatcher")?.schedule();
        return;
      }
    }

    if (item.coordination?.phase === "grouped" && !(await this.validateGroup(a, project, item)))
      return;
    const delivery = deliveryOf(project);
    const level = effectiveLevel(w.deliver, delivery.ceiling);
    const checkouts = store.checkouts.list("project_id = ?", [project.id]);
    const hostId = a.hostId ?? project.defaultHostId ?? checkouts[0]?.hostId ?? null;
    const checkout = checkouts.find((c) => c.hostId === hostId);
    if (!hostId || !checkout) {
      const name = hostId ? (store.hosts.get(hostId)?.name ?? hostId) : "any host";
      return void hold("no_checkout", `No checkout of this project on ${name}`);
    }
    if (!hostHub.isConnected(hostId)) {
      const name = store.hosts.get(hostId)?.name ?? hostId;
      core.putItem(item, {
        waitReason: { code: "host_offline", message: `Host ${name} is offline` },
      });
      return;
    }
    const parent = this.stackOn(item);
    if (parent && "wait" in parent) {
      const message = `Starts when "${parent.wait.slice(0, 80)}" is committed`;
      if (item.waitReason?.message !== message) {
        core.putItem(item, { waitReason: { code: "stacked", message } });
      }
      return;
    }
    const base = delivery.base ?? checkout.defaultBranch;
    const s = item.subject;
    const nodeIds = s.kind === "issue" ? [s.nodeId, ...s.also.map((x) => x.nodeId)] : [];
    let branch: string;
    if (s.kind === "issue") {
      try {
        branch = item.declaredBranch ?? renderWorkBranch(delivery.branchTemplate, s);
      } catch {
        return void hold(
          "branch_conflict",
          "The project's branch name template gives an invalid branch",
        );
      }
      if (this.branchTaken(project.id, branch, nodeIds, item.id)) {
        return void hold(
          "branch_conflict",
          `Branch ${branch} already exists or belongs to other work`,
        );
      }
    } else {
      const { date } = dateTimeIn(store.now(), zoneOf(a));
      const stem = `${issueSlug(a.name) || "automation"}-${date.slice(5, 7)}${date.slice(8, 10)}`;
      const options = [stem, ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${stem}-${n}`)];
      const free = options.find((b) => !this.branchTaken(project.id, b, []));
      if (!free) {
        return void hold(
          "branch_conflict",
          `Branch ${stem} already exists or belongs to other work`,
        );
      }
      branch = free;
    }

    // Work is done on a branch of its own: never on a base branch, and never on one that
    // already exists on the remote (an issue's `**Branch:**` line can name anything).
    if ([base, checkout.defaultBranch, parent?.branch].includes(branch)) {
      return void hold(
        "branch_conflict",
        `Branch ${branch} is a base branch: nothing is done on it`,
      );
    }
    const remote = await this.onRemote(project, branch, item.declaredBranch !== null);
    if (remote) return void hold("branch_conflict", remote);

    const first: ItemStage = w.recipe.kind === "staged" ? "assess" : "prompt";
    // A go-ahead you already gave (kept as the passed gate) is not asked for again.
    let planning: Awaited<ReturnType<AutomationEngine["prepareCoordination"]>> | null = null;
    if (
      first === "assess" &&
      coordinated(a) &&
      (eligible(item) || item.coordination?.phase === "planning")
    ) {
      try {
        planning = await this.prepareCoordination(a, project, item);
      } catch (err) {
        const cur = store.automationItems.get(item.id);
        if (cur?.state === "queued")
          core.putItem(cur, {
            waitReason: {
              code: "proposed",
              message: `Waiting to verify the issue queue: ${shortError(err).message}`.slice(
                0,
                500,
              ),
            },
          });
        return;
      }
    }
    const bodies = await core.bodies(item, project);
    if (!bodies) {
      return void hold("description_unavailable", "The issue's description could not be read");
    }
    const current = store.automations.get(a.id);
    const latest = store.automationItems.get(item.id);
    if (
      !current?.enabled ||
      current.updatedAt !== a.updatedAt ||
      store.dispatchPaused ||
      latest?.state !== "queued" ||
      JSON.stringify(latest.subject) !== JSON.stringify(item.subject) ||
      !store.projects.get(project.id)?.automationEnabled ||
      !automationProjects(this.ctx, current).some((p) => p.id === project.id) ||
      this.pace(current, false, latest)
    )
      return;
    const members =
      planning?.plan?.snapshot.candidates.map((c) => `#${c.number}`) ??
      issueRefs(item).map((r) => `#${r.number}`);
    if (item.gateStage !== first && core.gated(a, first)) {
      core.ask(item, first, {
        body: `${a.name} would start this in ${project.name}, on a new branch ${branch}.${members.length > 1 ? ` Issues: ${members.join(", ")}.` : ""}`,
        ...(planning?.plan ? { patch: { coordination: planning.plan.snapshot } } : {}),
      });
      return;
    }
    const planned = {
      ...item,
      level,
      branch,
      base,
      hostId,
      parent,
      coordination:
        planning?.plan?.snapshot ??
        (item.coordination?.phase === "grouped" ? item.coordination : null),
    };
    const spec = recipe.start(core.recipeContext(a, project, planned, bodies));
    if ("hold" in spec) return void hold(spec.hold.code, spec.hold.message);
    if (planning?.plan) {
      spec.objective = planning.plan.objective;
      spec.title = planTitle(planning.plan.snapshot.candidates.length, project);
    }

    store.tx(() => {
      const cur = store.automationItems.get(item.id);
      if (cur?.state !== "queued") return;
      if (s.kind === "issue") {
        const issueWork = requireService(this.ctx, "issueWork");
        for (const ref of [s, ...s.also]) {
          issueWork.linkLocal(
            project.id,
            { nodeId: ref.nodeId, number: ref.number, title: ref.title, url: ref.url },
            branch,
          );
        }
      }
      const { task, occurrenceId } = core.createItemTask(a, cur, spec, {
        hostId,
        // New work starts from what the remote has: commits that exist only on the local base
        // (your unpushed work) are not the item's to publish.
        workspace: {
          mode: "new_worktree",
          branch,
          base: parent?.branch ?? `origin/${base}`,
          // A branch the issue names is never taken over: one that exists only here (a local
          // branch of this host) is refused at launch, as one on the remote is refused above.
          ...(item.declaredBranch !== null ? { requireNew: true } : {}),
        },
      });
      core.putItem(cur, {
        state: "running",
        stage: spec.stage,
        coordination: planned.coordination,
        // Why these issues were selected, kept with the task that creates the run: written
        // here, before the batch start's grant is cleared, and not again once it is grouped.
        ...(planning ? { selection: planning.selection } : {}),
        level,
        hostId,
        branch,
        base,
        parent,
        taskId: task.id,
        occurrenceId,
        waitReason: null,
        hold: null,
        gateStage: null,
        startedAt: store.nowIso(),
      });
    });
    getService(this.ctx, "dispatcher")?.schedule();
  }

  // ---- reacting to tasks -----------------------------------------------------------------

  private itemOfTask(task: Task): AutomationItem | undefined {
    if (task.origin.kind !== "automation" || !task.origin.itemId) return undefined;
    const item = this.ctx.store.automationItems.get(task.origin.itemId);
    return item?.taskId === task.id ? item : undefined;
  }

  /** An item's task was deleted: unpublished work ends with it, published work stands without. */
  private onTaskDeleted(taskId: string): void {
    for (const item of this.ctx.store.automationItems.list("task_id = ?", [taskId])) {
      if (isTerminal(item.state)) continue;
      if (isPublished(item)) {
        this.core.putItem(item, {
          taskId: null,
          sessionId: null,
          ...(STANDING.includes(item.state) ? {} : { state: standingState(item) }),
        });
      } else this.core.putItem(item, { state: "rejected", note: "Its task was deleted" });
    }
  }

  /** Stage transitions run here, synchronously, before Review's attention is announced. */
  onTaskChanged(task: Task): void {
    const item = this.itemOfTask(task);
    if (!item || isTerminal(item.state)) return;
    const { store } = this.ctx;
    const { core } = this;
    // A queued revision keeps the session it answers: admitting it checks the task is still on it.
    const queuedRevision = item.state === "queued" && !!item.revisionRequested;
    if (item.sessionId !== task.sessionId && task.sessionId && !queuedRevision) {
      core.putItem(item, { sessionId: task.sessionId });
      this.onTaskChanged(task);
      return;
    }
    const fixing = item.stage === "fix" && (item.state === "running" || item.state === "waiting");
    if (task.state === "canceled") {
      // Canceling a fix gives up the fix, not the work it was fixing.
      if (fixing) void this.reactions.fixFailed(item.id, "the fix was canceled");
      else core.putItem(item, { state: "rejected" });
      return;
    }
    if (task.state === "review" && (item.state === "running" || item.state === "waiting")) {
      this.onReview(item, task);
      return;
    }
    const working = item.state === "running" || item.state === "waiting";
    const shelved = working || queuedRevision || (item.state === "needs_you" && !isPublished(item));
    if (task.state === "backlog" && shelved && !this.sendingBack.has(item.id)) {
      // You took its task off the queue: it waits (and frees its slot) until you start it.
      if (fixing) void this.reactions.fixFailed(item.id, "its task was moved to the Backlog");
      else {
        core.putItem(item, {
          state: "held",
          hold: { code: "skipped", message: "You moved its task to the Backlog" },
          waitReason: null,
        });
      }
      return;
    }
    if (task.state === "done" && !item.pullRequest) {
      // You accepted the work (or finished it by hand): without a pull request to follow,
      // that is where the item ends.
      core.putItem(item, { state: "accepted" });
      return;
    }
    const run = task.currentRunId ? store.runs.get(task.currentRunId) : undefined;
    if (task.blocked && !isLiveRun(run)) {
      if (fixing) void this.reactions.fixFailed(item.id, task.blocked.reason);
      else if (!["needs_you", "queued", "gated"].includes(item.state) && !item.blocked) {
        core.putItem(item, { state: "needs_you", note: task.blocked.reason });
      }
      return;
    }
    if (
      (task.state === "in_progress" || task.state === "ready") &&
      SETTLED.includes(item.state) &&
      !task.blocked
    ) {
      // A new attempt (Request changes, Resume, Make ready): the item is at work again.
      core.putItem(item, {
        state: "running",
        note: null,
        ...(item.stage === "fix" ? { stage: "implement" as const } : {}),
      });
    }
  }

  reviewPresentation(task: Task): { summary: string } | null {
    const item = this.itemOfTask(task);
    const run = task.currentRunId ? this.ctx.store.runs.get(task.currentRunId) : undefined;
    if (!item || run?.controlMode !== "automation") return { summary: task.title };
    if (item.coordination?.phase === "planning") return null;
    if (item.stage !== "assess") return { summary: task.title };
    const reply = task.sessionId
      ? (this.ctx.store.sessions.get(task.sessionId)?.lastAssistantText ?? null)
      : null;
    // A plan that waits for evidence asks nothing of you: it raises no request.
    if (item.assessmentDisposition === "verification") return null;
    const a = this.ctx.store.automations.get(item.automationId);
    const { brief, outcome } = classifyAssessment(reply, !!a && coordinated(a));
    return {
      summary: brief && (brief.blockers || outcome === "plan") ? formatBrief(brief) : task.title,
    };
  }

  // ---- assessments: what a plan says, and your answer to it -------------------------------

  /**
   * The assess item's task, run and session when the plan it reviewed still waits for you. A plan
   * behind a request waits only while the request is open, except for the one decision `answered`
   * names: delivering its answer is the one step that may follow it.
   */
  private reviewedPlan(item: AutomationItem, answered?: string) {
    const { store } = this.ctx;
    if (item.stage !== "assess" || !item.taskId || !item.sessionId || item.blocked) return null;
    if (item.coordination?.phase === "planning") return null;
    const waiting =
      item.state === "needs_you" ||
      (item.state === "gated" && item.gateStage === "implement" && !!item.decisionId) ||
      // A choice the plan left you: blocked, and asked for as a request.
      (item.state === "gated" &&
        item.gateStage === "assess" &&
        item.assessmentDisposition === "choice" &&
        !!item.decisionId) ||
      (item.state === "prepared" && item.reached === "plan");
    if (!waiting) return null;
    const a = store.automations.get(item.automationId);
    if (a?.recipe?.kind !== "staged") return null;
    const task = store.tasks.get(item.taskId);
    if (
      task?.state !== "review" ||
      task.origin.kind !== "automation" ||
      task.origin.itemId !== item.id ||
      task.sessionId !== item.sessionId
    ) {
      return null;
    }
    const run = task.currentRunId ? store.runs.get(task.currentRunId) : undefined;
    if (
      run?.state !== "succeeded" ||
      run.controlMode !== "automation" ||
      run.outcome?.kind !== "review" ||
      (run.sessionId && run.sessionId !== task.sessionId)
    ) {
      return null;
    }
    const session = store.sessions.get(item.sessionId);
    if (!session) return null;
    const decision = item.decisionId ? store.decisions.get(item.decisionId) : undefined;
    if (
      item.state === "gated" &&
      decision?.state !== "open" &&
      !(decision?.state === "answered" && decision.id === answered)
    ) {
      return null;
    }
    return { a, task, run, session, decision };
  }

  /** What the reviewed run said: the session's last reply, unless the session moved on since. */
  private reviewedReply(
    session: NonNullable<ReturnType<typeof this.reviewedPlan>>["session"],
    run: Run,
  ) {
    const { store } = this.ctx;
    const movedOn =
      session.runId !== run.id ||
      (!!run.endedAt && Date.parse(session.lastActivityAt) > Date.parse(run.endedAt) + 2000);
    if (!movedOn) return session.lastAssistantText;
    const from = Date.parse(run.startedAt ?? run.createdAt);
    const to = run.endedAt ? Date.parse(run.endedAt) + 2000 : store.now().getTime();
    const last = store
      .listItems(session.id, { limit: 1000 })
      .items.filter((i) => i.kind === "assistant" && !i.data.streaming)
      .filter((i) => Date.parse(i.at) >= from && Date.parse(i.at) <= to)
      .sort((x, y) => x.order - y.order)
      .at(-1);
    return last?.kind === "assistant" ? last.data.text : null;
  }

  /**
   * Why guidance cannot be sent for this plan now (`block`, null: it can), and whether it is
   * queued for a free slot (`busy`): only a full automation or project defers it.
   */
  private replyBlock(
    item: AutomationItem,
    plan: NonNullable<ReturnType<typeof this.reviewedPlan>>,
  ): { block: string | null; busy: boolean } {
    const { store } = this.ctx;
    const { a, task, session } = plan;
    const no = (block: string) => ({ block, busy: false });
    // A plan waiting for evidence is revised where the project lets it implement; where it is a
    // plan only, it stays one.
    const planOnly =
      item.state === "prepared" &&
      (item.assessmentDisposition !== "verification" || this.core.allowedLevel(item) === "plan");
    if (planOnly) {
      return no(
        "This is a plan only: the project does not allow implementing it. Open its session to continue.",
      );
    }
    if (!a.enabled) return no("This automation is off. Turn it on to revise the plan.");
    const project = store.projects.get(item.projectId);
    if (!project) return no("The project no longer exists.");
    if (!project.automationEnabled) {
      return no(`Auto-start is off for project ${project.name}. Turn it on to revise the plan.`);
    }
    if (!automationProjects(this.ctx, a).some((p) => p.id === project.id)) {
      return no("Its project is no longer one of this automation's.");
    }
    if (store.dispatchPaused) return no("Dispatch is paused. Resume it to revise the plan.");
    if (session.archivedAt) return no("Its session is archived.");
    if (session.readOnly) return no("Its session is read-only.");
    if (["starting", "running", "waiting_input"].includes(session.runtime)) {
      return no("Its session is busy. Wait for it to finish, then revise the plan.");
    }
    if (!this.ctx.hostHub.isConnected(session.hostId)) {
      return no("The host that has its session is offline.");
    }
    // Every slot taken is no reason to refuse: the revision waits for one. Any other limit is.
    const stop = this.pace(a, true);
    if (stop && stop.code !== "concurrency") {
      return no(`${stop.message}. Try again when it frees up.`);
    }
    const dispatcher = getService(this.ctx, "dispatcher");
    if (!dispatcher) return no("Starting work is not available.");
    const ev = dispatcher.eligibility({ ...task, state: "ready" });
    if (!ev.eligible && ev.wait !== "project_limit") {
      return no(ev.message.endsWith(".") ? ev.message : `${ev.message}.`);
    }
    return { block: null, busy: !!stop || !ev.eligible };
  }

  /** An assessed plan waiting for you, as the Attention page shows it. Null for anything else. */
  assessmentReview(itemId: string): AssessmentReview | null {
    const item = this.ctx.store.automationItems.get(itemId);
    const plan = item ? this.reviewedPlan(item) : null;
    if (!item || !plan) return null;
    const reply = this.reviewedReply(plan.session, plan.run);
    return {
      itemId: item.id,
      taskId: plan.task.id,
      runId: plan.run.id,
      sessionId: plan.session.id,
      decisionId: item.state === "gated" ? item.decisionId : null,
      status:
        item.state === "needs_you" || item.assessmentDisposition === "choice"
          ? "blocked"
          : item.state === "gated"
            ? "approval"
            : "prepared",
      brief: parseBrief(reply),
      plan: assessmentText(reply),
      replyUnavailable: this.replyBlock(item, plan).block,
    };
  }

  /**
   * Your guidance for another assessment: the same task and session assess again with it, and the
   * old approval (if any) is withdrawn. A revised plan that is ready always asks again. When every
   * slot is taken it is accepted all the same: it queues on the same task, and the engine admits
   * it when one is free.
   */
  reviseAssessment(id: string, body: ReviseAssessment): AutomationItem {
    return this.enqueueRevision(id, {
      feedback: body.feedback.trim(),
      verify: (item, plan) => {
        if (body.runId !== plan.run.id) {
          throw new PiFiError(
            "conflict",
            "This plan was updated since you opened it. Refresh to read the new one.",
          );
        }
        if (body.decisionId !== (item.state === "gated" ? item.decisionId : null)) {
          throw new PiFiError(
            "conflict",
            "Its approval changed since you opened it. Refresh and try again.",
          );
        }
      },
    });
  }

  /**
   * The one way guidance reaches a reviewed plan, whether typed or chosen: in one transaction it
   * checks the plan still waits for it (`verify` adds what the caller knows about what it saw),
   * that the session, host and limits allow it, and puts the same task and session to assess
   * again, queued when every slot is taken. The old approval or question is withdrawn, a stale
   * disposition is cleared, and a revised plan always asks again (`revisionRequested`).
   */
  private enqueueRevision(
    id: string,
    opts: {
      feedback: string;
      /** The decision whose answer this delivers: the only one that may already be answered. */
      answered?: string;
      verify: (item: AutomationItem, plan: ReviewedPlan) => void;
    },
  ): AutomationItem {
    const { store } = this.ctx;
    const stale = (message: string) => new PiFiError("conflict", message);
    return store.tx(() => {
      const item = store.automationItems.require(id);
      if (
        item.revisionRequested &&
        (item.state === "running" || item.state === "waiting" || item.state === "queued")
      ) {
        throw stale("Your guidance was already sent. The plan is being revised.");
      }
      const plan = this.reviewedPlan(item, opts.answered);
      if (!plan) {
        throw stale("This plan is no longer waiting for your answer. Refresh to see where it is.");
      }
      opts.verify(item, plan);
      const { block, busy } = this.replyBlock(item, plan);
      if (block) throw stale(block);
      this.core.putItem(item, {
        state: busy ? "queued" : "running",
        stage: "assess",
        decisionId: null,
        gateStage: null,
        proposal: null,
        waitReason: busy ? REVISION_WAIT : null,
        note: null,
        blocked: null,
        resumeState: null,
        revisionRequested: true,
        assessmentDisposition: undefined,
        verification: undefined,
      });
      putTaskState(this.ctx, plan.task, "ready", {
        blocked: null,
        hiddenFromBoard: false,
        review: {
          feedback: [...plan.task.review.feedback, opts.feedback],
          changesRequested: false,
        },
        policy: {
          ...plan.task.policy,
          continuation: { enabled: false },
          completion: { checks: [], requireHumanReview: true },
        },
      });
      store.afterCommit(() =>
        busy ? this.scheduleAdmit() : getService(this.ctx, "dispatcher")?.schedule(),
      );
      return store.automationItems.require(id);
    });
  }

  private onReview(item: AutomationItem, task: Task): void {
    const { store } = this.ctx;
    const { core } = this;
    const a = store.automations.get(item.automationId);
    const project = store.projects.get(item.projectId);
    const run = task.currentRunId ? store.runs.get(task.currentRunId) : undefined;
    const stage = item.stage ?? "prompt";
    const byHand = run?.controlMode !== "automation" || run.outcome?.kind !== "review";
    if (item.coordination?.phase === "planning") {
      if (byHand || !a || !project || !coordinated(a)) {
        core.putItem(item, { state: "needs_you", note: GROUP_FAILURE });
      } else if (run) {
        store.afterCommit(() => void this.finishCoordination(item.id, run.id));
      }
      return;
    }
    if (!a || !project || byHand) {
      // What you finished yourself is yours to publish; nothing of it is put back or pushed.
      store.deleteSetting(fixKey(item.id));
      core.putItem(item, {
        state: isPublished(item) ? standingState(item) : "committed",
        resumeState: null,
        restoreHead: null,
        revisionRequested: undefined,
        note: a && project ? "Finished by hand: publish it yourself" : "The automation is gone",
      });
      return;
    }
    // A revised plan is never delivered or started by default: it asks again.
    const revised = item.revisionRequested === true && stage === "assess";
    if (item.revisionRequested !== undefined) core.putItem(item, { revisionRequested: undefined });
    const session = task.sessionId ? store.sessions.get(task.sessionId) : undefined;
    const reply = session?.lastAssistantText ?? null;
    const assessed = stage === "assess" ? classifyAssessment(reply, coordinated(a)) : null;
    const brief = assessed?.brief ?? null;
    const outcome = assessed ? assessed.outcome : parseOutcome(reply);
    const summary = brief ? formatBrief(brief) : null;
    // What an earlier assessment left (a choice, a check) is replaced by what this one says.
    const verification = brief?.verification || undefined;
    if (
      stage === "assess" &&
      (item.assessmentDisposition !== undefined || item.verification !== verification)
    ) {
      core.putItem(item, { assessmentDisposition: undefined, verification });
    }
    const assessedItem = stage === "assess" ? { ...item, verification } : item;
    if (assessed?.kind === "verification" && brief) {
      // Nothing safe can start before the evidence exists: the plan holds, asking nothing of you.
      core.putItem(item, {
        state: "prepared",
        reached: "plan",
        assessmentDisposition: "verification",
        verification,
        waitReason: null,
        note: `Waiting for evidence: ${verification}`.slice(0, 500),
      });
      return;
    }
    if (assessed?.kind === "choice" && assessed.question && run) {
      const q = assessed.question;
      const decisions = getService(this.ctx, "decisions");
      // Where the project lets it implement, the choice is a real request; a plan only stays one.
      if (decisions && core.allowedLevel(item) !== "plan") {
        const labels = [
          q.choices[q.recommended]!,
          ...q.choices.filter((_, i) => i !== q.recommended),
        ];
        core.askChoice(item, {
          title: q.text,
          body: [
            `Recommended: ${labels[0]}`,
            brief?.recommendation ?? "",
            "Choosing an option asks for a revised plan that follows it. It does not approve coding.",
          ]
            .filter(Boolean)
            .join("\n\n"),
          labels,
          runId: run.id,
          patch: {
            reached: "plan",
            assessmentDisposition: "choice",
            verification,
            note: summary?.slice(0, 500) ?? null,
          },
        });
        return;
      }
    }
    if (stage === "fix") {
      // Delivery publishes the fix, or puts the branch back when it cannot.
      core.putItem(item, { state: "delivering" });
      store.afterCommit(() => void this.delivery.deliver(item.id));
      return;
    }
    const recipe = RECIPES.get(automationWork(a).recipe.kind);
    const step = recipe?.onReview(
      core.recipeContext(a, project, assessedItem, new Map()),
      stage,
      outcome,
    ) ?? { kind: "deliver" as const };
    if (step.kind === "deliver") {
      if (core.gated(a, "deliver") && !isPublished(item) && core.mayPublish(item)) {
        core.ask(item, "deliver", {
          body: "The work is committed on its branch and its checks pass. Publish it?",
        });
        return;
      }
      core.putItem(item, { state: "delivering" });
      store.afterCommit(() => void this.delivery.deliver(item.id));
      return;
    }
    if (step.kind === "finish") {
      store.tx(() => {
        core.putItem(item, {
          state: step.state,
          reached: step.reached,
          note: summary && step.state !== "no_change" ? summary : step.note,
        });
        if (step.hideTask) {
          putTaskState(this.ctx, task, "done", { blocked: null, hiddenFromBoard: true });
        }
      });
      return;
    }
    // The next agent stage, after its gate; a grouping the plan proposes is always asked.
    const proposal = stage === "assess" && !coordinated(a) ? this.proposalFrom(item, reply) : null;
    if (proposal) {
      const list = proposal.combine.map((r) => `#${r.number} ${r.title}`).join("; ");
      core.ask(item, step.spec.stage, {
        body: `${summary ? `${summary}\n\n` : ""}The plan is ready. It proposes doing these in the same change: ${list}.${proposal.reason ? ` Why: ${proposal.reason}` : ""}`,
        extra: [
          {
            id: "combine",
            kind: "custom",
            label: "Combine them",
            description: "Take those issues into this work and plan it again",
          },
        ],
        patch: { proposal, reached: "plan" },
      });
      return;
    }
    if (core.gated(a, step.spec.stage) || (revised && step.spec.stage === "implement")) {
      core.ask(item, step.spec.stage, {
        body: summary
          ? [
              summary,
              item.coordination?.phase === "grouped"
                ? `Grouped because: ${item.coordination.reason}`
                : "",
            ]
              .filter(Boolean)
              .join("\n")
          : "The plan is ready in its session. Read it, and answer there first if you want it changed.",
        patch: { reached: "plan" },
      });
      return;
    }
    if (step.spec.stage === "implement" && coordinated(a)) {
      core.putItem(item, { state: "queued", gateStage: "implement", reached: "plan", note: null });
      this.scheduleAdmit();
      return;
    }
    store.tx(() => {
      core.putItem(item, { state: "running", stage: step.spec.stage, note: null });
      core.readyTask(task, step.spec);
    });
    store.afterCommit(() => getService(this.ctx, "dispatcher")?.schedule());
  }

  /** The unstarted issues of the same automation and project a plan proposes to take in. */
  private proposalFrom(item: AutomationItem, reply: string | null): AutomationItem["proposal"] {
    const parsed = parseCombine(reply);
    const room = item.subject.kind === "issue" ? 5 - item.subject.also.length : 0;
    if (!parsed || room <= 0) return null;
    const combine: IssueRef[] = [];
    for (const other of this.ctx.store.automationItems.list(
      "automation_id = ? AND project_id = ?",
      [item.automationId, item.projectId],
    )) {
      const s = other.subject;
      if (other.id === item.id || other.taskId || s.kind !== "issue") continue;
      if (!UNSTARTED.includes(other.state) || !parsed.numbers.includes(s.number)) continue;
      if (s.also.length > 0) continue;
      const { also: _also, kind: _kind, ...ref } = s;
      combine.push(ref);
    }
    return combine.length > 0 ? { combine: combine.slice(0, room), reason: parsed.reason } : null;
  }

  private onRunChanged(run: Run): void {
    const { store } = this.ctx;
    const task = store.tasks.get(run.taskId);
    if (!task || task.currentRunId !== run.id) return;
    const item = this.itemOfTask(task);
    if (!item) return;
    // Its first launch is what a batch start (Run now) allowed: it has done its part.
    if (item.manualStart) this.core.putItem(item, { manualStart: null });
    if (item.state === "waiting" && run.state !== "waiting_input") {
      this.core.putItem(item, { state: "running" });
    }
  }
}
