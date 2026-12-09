import {
  type Automation,
  type AutomationActivity,
  type AutomationHoldCode,
  type AutomationItem,
  type AutomationItemState,
  type AutomationsSettings,
  AutomationsSettings as AutomationsSettingsSchema,
  type AutomationWaitCode,
  automationWork,
  CommitChecks,
  CreatedPullRequest,
  DiffResult,
  deliveryOf,
  effectiveLevel,
  GitState,
  ITEM_GROUP,
  ITEM_LABEL,
  issueSlug,
  newId,
  type Occurrence,
  type Overview,
  PiFiError,
  type PreviewItem,
  type Project,
  type Run,
  renderPreviewUrl,
  renderWorkBranch,
  STAGE_LABEL,
  type Task,
  TERMINAL_ITEM_STATES,
  type UpdateAutomationsSettings,
  usesItems,
  WorkspacePushResult,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../../context.js";
import { applyMove } from "../../routes/tasks.js";
import { getService, requireService } from "../../services.js";
import { putTaskState, shortError } from "../../tasks/common.js";
import { createTask } from "../../tasks/service.js";
import { isLiveRun } from "../../tasks/state.js";
import { dateTimeIn, zoneOf } from "../describe.js";
import { renderTemplate, type TemplateVars } from "../service.js";
import { automationProjects } from "../targets.js";
import type { IssueBody } from "./prompts.js";
import {
  insideHours,
  matchesGlob,
  mayRetry,
  type Outcome,
  parseOutcome,
  parsePullRequestText,
  takeTurns,
  withClosing,
} from "./pure.js";
import { RECIPES, type RecipeContext } from "./recipes.js";
import { type Firing, issueBody, SOURCES } from "./sources.js";

const SETTINGS_KEY = "automations";
const DEFAULT_SETTINGS: AutomationsSettings = { maxConcurrent: 3 };
const pollKey = (id: string) => `automationPoll:${id}`;
const errorsKey = (id: string) => `automationErrors:${id}`;
const retryKey = (id: string, key: string) => `automationRetryAfter:${id}:${key}`;
const checkedKey = (id: string, what: string) => `automationChecked:${what}:${id}`;

const DAY_MS = 24 * 3_600_000;
const WAITING_AFTER_MS = 10 * 60_000;
const CHECKS_EVERY_MS = 2 * 60_000;
const CHECKS_FOR_MS = 60 * 60_000;
const PR_EVERY_MS = 15 * 60_000;
const RECONCILE_WINDOW_MS = 14 * DAY_MS;

const ACTIVE: AutomationItemState[] = ["running", "delivering"];
const AWAITING: AutomationItemState[] = ["committed", "pushed", "pr_open", "prepared", "needs_you"];
/** After the task reached Review: a new attempt (Request changes) puts the item back to work. */
const SETTLED: AutomationItemState[] = [...AWAITING, "no_change"];

export interface ProjectError {
  projectId: string;
  message: string;
  at: string;
}

type Hold = { code: AutomationHoldCode; message: string };

const isTerminal = (s: AutomationItemState) => TERMINAL_ITEM_STATES.includes(s);
const sqlList = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(", ");

/**
 * Automations that work through items: sources select work, items start as board tasks within
 * each automation's limits, recipes decide what happens at Review, and delivery publishes as far
 * as the automation asks and the project allows. See docs/automations.md.
 */
export class AutomationEngine {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private stopped = false;
  private admitScheduled = false;
  private polling = new Set<string>();
  private delivering = new Set<string>();
  private unsubscribe: (() => void)[] = [];

  constructor(
    private readonly ctx: CoordinatorContext,
    private readonly opts: { tickMs: number },
  ) {}

  start(): void {
    const { hub, store } = this.ctx;
    const taskChanged = ({ task }: { task: Task | null }) => {
      if (task) this.onTaskChanged(task);
    };
    const runChanged = (run: Run) => this.onRunChanged(run);
    hub.on("task.changed", taskChanged);
    hub.on("run.changed", runChanged);
    this.unsubscribe.push(
      () => hub.off("task.changed", taskChanged),
      () => hub.off("run.changed", runChanged),
    );
    if (this.opts.tickMs > 0) {
      this.timer = setInterval(() => void this.tick(), this.opts.tickMs);
      this.timer.unref();
    }
    for (const item of store.automationItems.list("state = 'delivering'")) {
      void this.deliver(item.id);
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const u of this.unsubscribe) u();
    this.unsubscribe = [];
  }

  /** Poll due sources, start what the limits allow, and follow published work. */
  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      await this.pollDue();
      await this.admit();
      await this.reconcile();
    } catch (err) {
      this.ctx.log.warn({ err: String(err) }, "automation engine tick failed");
    } finally {
      this.ticking = false;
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
      .filter(([, g]) => g === "ready" || g === "needs_you" || g === "in_progress")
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
  overviewBlock(): Overview["activity"] {
    const since = new Date(this.ctx.store.now().getTime() - DAY_MS).toISOString();
    const { items } = this.activity({ since });
    const counts: Record<string, number> = {};
    for (const i of items) {
      const g = ITEM_GROUP[i.state];
      counts[g] = (counts[g] ?? 0) + 1;
    }
    const shown = items
      .filter((i) => ["ready", "needs_you", "failed", "held"].includes(ITEM_GROUP[i.state]))
      .slice(0, 30)
      .map((i) => ({
        state: i.state === "held" && i.hold ? i.hold.message : ITEM_LABEL[i.state],
        automation: i.automationName,
        project: i.projectName,
        title: i.title,
        link: i.pullRequest?.url ?? (i.sessionId ? `/code/${i.sessionId}` : null),
      }));
    return { since, counts, items: shown };
  }

  // ---- selecting -------------------------------------------------------------------------

  private itemAutomations(): Automation[] {
    return this.ctx.store.automations
      .list("enabled = 1", [], "created_at")
      .filter((a) => usesItems(a));
  }

  private async pollDue(): Promise<void> {
    const now = this.ctx.store.now().getTime();
    for (const a of this.itemAutomations()) {
      const source = automationWork(a).source;
      if (source.kind !== "issues" || !SOURCES.get(source.kind)?.watched) continue;
      const last = this.ctx.store.getSetting<string | null>(pollKey(a.id), null);
      if (last && now - Date.parse(last) < source.pollMinutes * 60_000) continue;
      await this.poll(a.id);
    }
  }

  /** Check a watched source now (every target project). */
  async poll(automationId: string): Promise<void> {
    if (this.polling.has(automationId)) return;
    this.polling.add(automationId);
    try {
      const { store } = this.ctx;
      const a = store.automations.get(automationId);
      if (!a) return;
      store.setSetting(pollKey(a.id), store.nowIso());
      const errors: ProjectError[] = [];
      for (const project of automationProjects(this.ctx, a)) {
        try {
          await this.selectProject(a, project, null);
        } catch (err) {
          errors.push({
            projectId: project.id,
            message: shortError(err).message.slice(0, 500),
            at: store.nowIso(),
          });
        }
      }
      store.setSetting(errorsKey(a.id), errors);
    } finally {
      this.polling.delete(automationId);
    }
    this.scheduleAdmit();
  }

  /** A trigger fired an automation that works through items. */
  onFired(automationId: string, occurrenceId: string, vars: TemplateVars): void {
    const a = this.ctx.store.automations.get(automationId);
    if (!a) return;
    const kind = automationWork(a).source.kind;
    const run = SOURCES.get(kind)?.watched
      ? this.poll(automationId)
      : this.fanOut(automationId, occurrenceId, vars);
    run.catch((err) => {
      const message = shortError(err).message.slice(0, 500);
      this.ctx.log.warn({ err: message, automationId }, "automation firing failed");
      const { store } = this.ctx;
      const occ = store.occurrences.get(occurrenceId);
      if (occ) store.putOccurrence({ ...occ, state: "failed", reason: message });
    });
  }

  private async fanOut(automationId: string, occurrenceId: string, vars: TemplateVars) {
    const { store } = this.ctx;
    const a = store.automations.require(automationId);
    const occ = store.occurrences.require(occurrenceId);
    const firing: Firing = { key: occ.key, vars };
    const errors: ProjectError[] = [];
    let n = 0;
    for (const project of automationProjects(this.ctx, a)) {
      try {
        n += await this.selectProject(a, project, firing);
      } catch (err) {
        errors.push({
          projectId: project.id,
          message: shortError(err).message.slice(0, 500),
          at: store.nowIso(),
        });
      }
    }
    store.setSetting(errorsKey(a.id), errors);
    const cur = store.occurrences.get(occurrenceId);
    if (cur) {
      store.putOccurrence({
        ...cur,
        reason: `Started work in ${n} project${n === 1 ? "" : "s"}`,
      });
    }
    this.scheduleAdmit();
  }

  /** Apply a source's candidates for one project. Returns the number of new items. */
  private async selectProject(a: Automation, project: Project, firing: Firing | null) {
    const { store } = this.ctx;
    const w = automationWork(a);
    const source = SOURCES.get(w.source.kind);
    if (!source) throw new Error(`Unknown source ${w.source.kind}`);
    const mine = store.automationItems.list("automation_id = ? AND project_id = ?", [
      a.id,
      project.id,
    ]);
    const open = new Map(mine.filter((i) => !isTerminal(i.state)).map((i) => [i.key, i.state]));
    const { candidates, replace } = await source.select(
      { ctx: this.ctx, automation: a, project, now: store.now() },
      w.source as never,
      open,
      firing,
    );
    let created = 0;
    store.tx(() => {
      const now = store.nowIso();
      const latest = store.automationItems.list("automation_id = ? AND project_id = ?", [
        a.id,
        project.id,
      ]);
      const keys = new Set(candidates.map((c) => c.key));
      for (const c of candidates) {
        const attempts = latest
          .filter((i) => i.key === c.key)
          .sort((x, y) => x.attempt - y.attempt);
        const current = attempts.find((i) => !isTerminal(i.state));
        if (current) {
          if (current.state === "held" || current.state === "queued") {
            const next: AutomationItemState = c.hold ? "held" : "queued";
            if (
              next !== current.state ||
              JSON.stringify(c.hold) !== JSON.stringify(current.hold) ||
              JSON.stringify(c.subject) !== JSON.stringify(current.subject)
            ) {
              this.putItem(current, {
                state: next,
                hold: c.hold,
                waitReason: null,
                subject: c.subject,
                title: c.title,
                declaredBranch: c.declaredBranch,
              });
            }
          }
          continue;
        }
        let hold: Hold | null = c.hold;
        if (attempts.length > 0) {
          const decision = mayRetry(
            attempts,
            store.now(),
            store.getSetting<string | null>(retryKey(a.id, c.key), null),
          );
          if (decision === "never" || decision === "wait") continue;
          if (decision === "blocked") {
            hold = { code: "retry_blocked", message: "Earlier attempts at this did not land" };
          }
        }
        const level = effectiveLevel(w.deliver, deliveryOf(project).ceiling);
        const item: AutomationItem = {
          id: newId("wki"),
          automationId: a.id,
          key: c.key,
          attempt: (attempts.at(-1)?.attempt ?? 0) + 1,
          projectId: project.id,
          title: c.title,
          subject: c.subject,
          state: hold ? "held" : "queued",
          stage: null,
          level,
          reached: "none",
          declaredBranch: c.declaredBranch,
          hold,
          waitReason: null,
          note: null,
          occurrenceId: null,
          taskId: null,
          sessionId: null,
          hostId: null,
          branch: null,
          base: null,
          head: null,
          pullRequest: null,
          previewUrl: null,
          checks: null,
          costUsd: null,
          startedAt: null,
          endedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        store.automationItems.upsert(item);
        created++;
      }
      if (replace) {
        for (const i of latest) {
          if ((i.state === "queued" || i.state === "held") && !keys.has(i.key)) {
            store.automationItems.delete(i.id);
          }
        }
      }
    });
    return created;
  }

  /** Read an automation's would-be work without writing anything. */
  async preview(
    a: Automation,
  ): Promise<{ items: PreviewItem[]; errors: { projectName: string; message: string }[] }> {
    const { store } = this.ctx;
    const w = automationWork(a);
    const source = SOURCES.get(w.source.kind);
    const items: PreviewItem[] = [];
    const errors: { projectName: string; message: string }[] = [];
    if (!source) return { items, errors };
    const { date, time } = dateTimeIn(store.now(), zoneOf(a));
    const firing: Firing = {
      key: "preview",
      vars: { date, time, occurrence: "preview", payload: {} },
    };
    for (const project of automationProjects(this.ctx, a)) {
      try {
        const mine = store.automationItems.list("automation_id = ? AND project_id = ?", [
          a.id,
          project.id,
        ]);
        const open = new Map(mine.filter((i) => !isTerminal(i.state)).map((i) => [i.key, i.state]));
        const { candidates } = await source.select(
          { ctx: this.ctx, automation: a, project, now: store.now() },
          w.source as never,
          open,
          firing,
        );
        for (const c of candidates) {
          const state = open.get(c.key);
          const tracked = state && state !== "queued" && state !== "held";
          items.push({
            projectId: project.id,
            projectName: project.name,
            title: c.subject.kind === "issue" ? `#${c.subject.number} ${c.title}` : c.title,
            state: tracked ? "tracked" : c.hold ? "held" : "would_start",
            message: tracked ? null : (c.hold?.message ?? null),
          });
        }
      } catch (err) {
        errors.push({ projectName: project.name, message: shortError(err).message });
      }
    }
    return { items: items.slice(0, 200), errors };
  }

  /** Let a key blocked by earlier attempts be tried again. */
  async retryItem(id: string): Promise<void> {
    const { store } = this.ctx;
    const item = store.automationItems.require(id);
    if (item.state !== "held" || item.hold?.code !== "retry_blocked") {
      throw new PiFiError(
        "invalid_request",
        "Only an item held after earlier attempts can be retried",
      );
    }
    store.tx(() => {
      store.setSetting(retryKey(item.automationId, item.key), store.nowIso());
      store.automationItems.delete(item.id);
    });
    const a = store.automations.get(item.automationId);
    if (a && SOURCES.get(automationWork(a).source.kind)?.watched) void this.poll(a.id);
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

  private admitChain: Promise<void> = Promise.resolve();

  /** Start what the limits allow (serialized: a call waits for one already running). */
  admit(): Promise<void> {
    const next = this.admitChain.catch(() => {}).then(() => this.admitOnce());
    this.admitChain = next;
    return next;
  }

  private wait(a: Automation, code: AutomationWaitCode, message: string, from = 0): void {
    const { store } = this.ctx;
    const queued = takeTurns(
      store.automationItems.list("automation_id = ? AND state = 'queued'", [a.id]),
    );
    store.tx(() => {
      for (const i of queued.slice(from)) {
        if (i.waitReason?.code === code && i.waitReason.message === message) continue;
        this.putItem(i, { waitReason: { code, message } });
      }
    });
  }

  /** The first limit that stops this automation from starting another item, if any. */
  private gate(a: Automation): { code: AutomationWaitCode; message: string } | null {
    const { store } = this.ctx;
    const l = automationWork(a).limits;
    const now = store.now();
    if (l.activeHours && !insideHours(now, l.activeHours)) {
      return { code: "outside_hours", message: `Starts at ${l.activeHours.start}` };
    }
    const mine = store.automationItems.list("automation_id = ?", [a.id]);
    const active = mine.filter((i) => ACTIVE.includes(i.state)).length;
    const everywhere = store.automationItems.count(`state IN (${sqlList(ACTIVE)})`);
    if (
      (l.maxConcurrent !== null && active >= l.maxConcurrent) ||
      everywhere >= this.settings().maxConcurrent
    ) {
      return { code: "concurrency", message: "Waiting for a free slot" };
    }
    const dayAgo = now.getTime() - DAY_MS;
    const today = mine.filter((i) => i.startedAt && Date.parse(i.startedAt) >= dayAgo);
    if (l.maxStartsPerDay !== null && today.length >= l.maxStartsPerDay) {
      return {
        code: "daily_cap",
        message: `Today's limit of ${l.maxStartsPerDay} starts was reached`,
      };
    }
    if (l.maxAwaitingReview !== null) {
      const waiting = mine.filter(
        (i) =>
          AWAITING.includes(i.state) && i.taskId && store.tasks.get(i.taskId)?.state === "review",
      ).length;
      if (waiting >= l.maxAwaitingReview) {
        return { code: "review_backlog", message: `${waiting} items already await your review` };
      }
    }
    if (l.maxCostUsdPerDay !== null) {
      const cost = today.reduce((s, i) => s + (i.costUsd ?? 0), 0);
      if (cost >= l.maxCostUsdPerDay)
        return { code: "cost_cap", message: "Today's cost limit was reached" };
    }
    return null;
  }

  private async admitOnce(): Promise<void> {
    const { store } = this.ctx;
    const automations = this.itemAutomations();
    if (store.dispatchPaused) {
      for (const a of automations) this.wait(a, "dispatch_paused", "Dispatch is paused");
      return;
    }
    for (const a of automations) {
      const hours = automationWork(a).limits.activeHours;
      if (hours && !insideHours(store.now(), hours)) this.sendBackOutsideHours(a);
      const queued = takeTurns(
        store.automationItems.list("automation_id = ? AND state = 'queued'", [a.id]),
      );
      for (let n = 0; n < queued.length; n++) {
        const stop = this.gate(a);
        if (stop) {
          this.wait(a, stop.code, stop.message);
          break;
        }
        try {
          await this.startItem(a, queued[n]!.id);
        } catch (err) {
          const cur = store.automationItems.get(queued[n]!.id);
          if (cur && cur.state === "queued") {
            this.putItem(cur, { state: "failed", note: shortError(err).message.slice(0, 500) });
          }
        }
      }
    }
  }

  /** Allowed hours ended: items whose task never launched go back to the queue. */
  private sendBackOutsideHours(a: Automation): void {
    const { store } = this.ctx;
    for (const item of store.automationItems.list("automation_id = ? AND state = 'running'", [
      a.id,
    ])) {
      const task = item.taskId ? store.tasks.get(item.taskId) : undefined;
      if (task?.state !== "ready") continue;
      const run = task.currentRunId ? store.runs.get(task.currentRunId) : undefined;
      if (isLiveRun(run)) continue;
      void applyMove(this.ctx, task.id, "backlog", {})
        .then(() => {
          const cur = store.automationItems.get(item.id);
          if (cur?.state === "running") this.putItem(cur, { state: "queued", waitReason: null });
        })
        .catch((err) =>
          this.ctx.log.warn({ err: String(err) }, "automation item send-back failed"),
        );
    }
  }

  private recipeContext(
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
    return {
      automation: a,
      project,
      item,
      level: item.level,
      branch: item.branch ?? "",
      base: item.base ?? "",
      rendered: {
        title: r.title,
        objective: r.objective,
        acceptanceCriteria: r.acceptanceCriteria,
      },
      bodies,
    };
  }

  private branchTaken(projectId: string, branch: string, nodeIds: string[]): boolean {
    const { store } = this.ctx;
    if (
      store.workspaces
        .list("project_id = ? AND archived_at IS NULL", [projectId])
        .some((w) => w.branch === branch)
    )
      return true;
    if (
      store.listIssueWork(projectId).some((w) => w.branch === branch && !nodeIds.includes(w.nodeId))
    )
      return true;
    return store.automationItems
      .list("project_id = ?", [projectId])
      .some((i) => i.branch === branch && !isTerminal(i.state));
  }

  private async startItem(a: Automation, itemId: string): Promise<void> {
    const { store, hostHub } = this.ctx;
    const item = store.automationItems.require(itemId);
    if (item.state !== "queued") return;
    const hold = (code: AutomationHoldCode, message: string) =>
      this.putItem(item, { state: "held", hold: { code, message }, waitReason: null });
    const project = store.projects.get(item.projectId);
    if (!project) return void hold("no_checkout", "The project no longer exists");
    if (!project.automationEnabled)
      return void hold("auto_start_off", "Auto-start is off for this project");
    const w = automationWork(a);
    const recipe = RECIPES.get(w.recipe.kind);
    if (!recipe) throw new Error(`Unknown recipe ${w.recipe.kind}`);

    // Sent back to the queue (allowed hours ended before it launched): restart the same task.
    if (item.taskId) {
      const task = store.tasks.get(item.taskId);
      if (task && (task.state === "backlog" || task.state === "ready")) {
        store.tx(() => {
          putTaskState(this.ctx, task, "ready", { blocked: null });
          this.putItem(item, { state: "running", waitReason: null, startedAt: store.nowIso() });
        });
        getService(this.ctx, "dispatcher")?.schedule();
        return;
      }
    }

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
      this.putItem(item, {
        waitReason: { code: "host_offline", message: `Host ${name} is offline` },
      });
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
      if (this.branchTaken(project.id, branch, nodeIds)) {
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
      if (!free)
        return void hold(
          "branch_conflict",
          `Branch ${stem} already exists or belongs to other work`,
        );
      branch = free;
    }

    const bodies = new Map<string, IssueBody>();
    if (s.kind === "issue") {
      for (const ref of [s, ...s.also]) {
        const body = await issueBody(this.ctx, project.id, ref.number);
        if (!body) {
          return void hold(
            "description_unavailable",
            "GitHub did not return the issue description",
          );
        }
        bodies.set(ref.nodeId, body);
      }
    }

    const planned = { ...item, level, branch, base, hostId };
    const spec = recipe.start(this.recipeContext(a, project, planned, bodies));
    if ("hold" in spec) return void hold(spec.hold.code, spec.hold.message);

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
      const occurrenceId = newId("occ");
      const task = createTask(
        this.ctx,
        {
          projectId: project.id,
          title: spec.title,
          objective: spec.objective,
          acceptanceCriteria: spec.acceptanceCriteria,
          priority: spec.priority,
          state: "ready",
          policy: {
            hostId,
            profileId: a.profileId,
            workspace: { mode: "new_worktree", branch, base },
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
        key: `item:${item.id}:${item.attempt}`,
        scheduledFor: null,
        state: "fired",
        taskId: task.id,
        reason: item.title.slice(0, 500),
        outcome: null,
        createdAt: store.nowIso(),
      };
      store.insertOccurrence(occ);
      this.putItem(cur, {
        state: "running",
        stage: spec.stage,
        level,
        hostId,
        branch,
        base,
        taskId: task.id,
        occurrenceId,
        waitReason: null,
        hold: null,
        startedAt: store.nowIso(),
      });
    });
    getService(this.ctx, "dispatcher")?.schedule();
  }

  // ---- reacting to tasks -----------------------------------------------------------------

  private itemOfTask(task: Task): AutomationItem | undefined {
    if (task.origin.kind !== "automation" || !task.origin.itemId) return undefined;
    return this.ctx.store.automationItems.get(task.origin.itemId);
  }

  /** Stage transitions run here, synchronously, before Review's attention is announced. */
  onTaskChanged(task: Task): void {
    const item = this.itemOfTask(task);
    if (!item || isTerminal(item.state)) return;
    const { store } = this.ctx;
    if (item.sessionId !== task.sessionId && task.sessionId) {
      this.putItem(item, { sessionId: task.sessionId });
      this.onTaskChanged(task);
      return;
    }
    if (task.state === "canceled") {
      this.putItem(item, { state: "rejected" });
      return;
    }
    if (task.state === "review" && (item.state === "running" || item.state === "waiting")) {
      this.onReview(item, task);
      return;
    }
    const run = task.currentRunId ? store.runs.get(task.currentRunId) : undefined;
    if (task.blocked && !isLiveRun(run) && item.state !== "needs_you" && item.state !== "queued") {
      this.putItem(item, { state: "needs_you", note: task.blocked.reason });
      return;
    }
    if (
      (task.state === "in_progress" || task.state === "ready") &&
      (SETTLED.includes(item.state) || (item.state === "needs_you" && !task.blocked)) &&
      !task.blocked
    ) {
      // A new attempt (Request changes, Resume, Make ready): the item is at work again.
      this.putItem(item, { state: "running", note: null });
    }
  }

  private onReview(item: AutomationItem, task: Task): void {
    const { store } = this.ctx;
    const a = store.automations.get(item.automationId);
    const project = store.projects.get(item.projectId);
    const run = task.currentRunId ? store.runs.get(task.currentRunId) : undefined;
    if (!a || !project) {
      this.putItem(item, {
        state: "committed",
        note: "The automation is gone: publish it yourself",
      });
      return;
    }
    if (run?.controlMode !== "automation" || run.outcome?.kind !== "review") {
      this.putItem(item, { state: "committed", note: "Finished by hand: publish it yourself" });
      return;
    }
    const recipe = RECIPES.get(automationWork(a).recipe.kind);
    const session = task.sessionId ? store.sessions.get(task.sessionId) : undefined;
    const outcome = parseOutcome(session?.lastAssistantText ?? null);
    const step = recipe?.onReview(
      this.recipeContext(a, project, item, new Map()),
      item.stage ?? "prompt",
      outcome,
    ) ?? { kind: "deliver" as const };
    if (step.kind === "deliver") {
      this.putItem(item, { state: "delivering" });
      store.afterCommit(() => void this.deliver(item.id));
      return;
    }
    if (step.kind === "finish") {
      store.tx(() => {
        this.putItem(item, { state: step.state, reached: step.reached, note: step.note });
        if (step.hideTask)
          putTaskState(this.ctx, task, "done", { blocked: null, hiddenFromBoard: true });
      });
      return;
    }
    store.tx(() => {
      this.putItem(item, { state: "running", stage: step.spec.stage, note: null });
      putTaskState(this.ctx, task, "ready", {
        objective: step.spec.objective,
        blocked: null,
        review: { feedback: [], changesRequested: false },
        policy: {
          ...task.policy,
          continuation: step.spec.continuation,
          completion: step.spec.completion,
        },
      });
    });
    store.afterCommit(() => getService(this.ctx, "dispatcher")?.schedule());
  }

  private onRunChanged(run: Run): void {
    const { store } = this.ctx;
    const task = store.tasks.get(run.taskId);
    if (!task || task.currentRunId !== run.id) return;
    const item = this.itemOfTask(task);
    if (!item) return;
    if (item.state === "waiting" && run.state !== "waiting_input") {
      this.putItem(item, { state: "running" });
    }
  }

  // ---- delivering ------------------------------------------------------------------------

  private finishDelivery(itemId: string, patch: Partial<AutomationItem>): void {
    const cur = this.ctx.store.automationItems.get(itemId);
    if (cur?.state === "delivering") this.putItem(cur, patch);
  }

  /** Publish an item as far as its level allows. Safe to run again. */
  async deliver(itemId: string): Promise<void> {
    if (this.delivering.has(itemId)) return;
    this.delivering.add(itemId);
    try {
      await this.deliverOnce(itemId);
    } catch (err) {
      this.finishDelivery(itemId, {
        state: "needs_you",
        note: shortError(err).message.slice(0, 500),
      });
    } finally {
      this.delivering.delete(itemId);
    }
  }

  private async deliverOnce(itemId: string): Promise<void> {
    const { store, hostHub } = this.ctx;
    const item = store.automationItems.get(itemId);
    if (item?.state !== "delivering" || !item.taskId || !item.hostId || !item.branch) return;
    const task = store.tasks.require(item.taskId);
    const session = task.sessionId ? store.sessions.get(task.sessionId) : undefined;
    const ws = session?.workspaceId ? store.workspaces.get(session.workspaceId) : undefined;
    const path = ws?.path ?? session?.cwd;
    if (!path)
      return this.finishDelivery(itemId, { state: "needs_you", note: "The worktree is gone" });
    const project = store.projects.require(item.projectId);
    const delivery = deliveryOf(project);
    const outcome: Outcome = parseOutcome(session?.lastAssistantText ?? null) ?? "implemented";

    const status = await hostHub.request<{ git: unknown }>(item.hostId, {
      type: "workspace.status",
      path,
      base: item.base,
    });
    const git = GitState.parse(status.git);
    if (git.dirty) {
      return this.finishDelivery(itemId, {
        state: "needs_you",
        note: "Uncommitted changes were left in the worktree",
      });
    }
    if (!git.unmerged || outcome === "no_change")
      return this.finishDelivery(itemId, { state: "no_change" });
    if (outcome === "plan") {
      return this.finishDelivery(itemId, {
        state: "needs_you",
        note: "Stopped before finishing: see the session",
      });
    }
    const committed = { reached: "commit" as const, head: git.head ?? null };

    if (delivery.protectedPaths.length > 0) {
      const diff = DiffResult.parse(
        await hostHub.request(item.hostId, {
          type: "workspace.diff",
          path,
          base: item.base,
          file: null,
        }),
      );
      const hits = diff.files
        .flatMap((f) => [f.path, f.oldPath])
        .filter((p): p is string => !!p && delivery.protectedPaths.some((g) => matchesGlob(p, g)));
      if (hits.length > 0) {
        return this.finishDelivery(itemId, {
          ...committed,
          state: "committed",
          note: `Touches protected paths (${[...new Set(hits)].slice(0, 3).join(", ")}): not published`,
        });
      }
    }
    if (item.level !== "push" && item.level !== "pr") {
      return this.finishDelivery(itemId, { ...committed, state: "committed" });
    }
    if (!hostHub.supportsPush(item.hostId)) {
      const name = store.hosts.get(item.hostId)?.name ?? item.hostId;
      return this.finishDelivery(itemId, {
        ...committed,
        state: "committed",
        note: `Host ${name} cannot push: update PiFi on it`,
      });
    }
    let pushed: WorkspacePushResult;
    try {
      pushed = WorkspacePushResult.parse(
        await hostHub.request(
          item.hostId,
          { type: "workspace.push", path, branch: item.branch },
          { timeoutMs: 180_000 },
        ),
      );
    } catch (err) {
      return this.finishDelivery(itemId, {
        ...committed,
        state: "needs_you",
        note: `Push failed: ${shortError(err).message}`.slice(0, 500),
      });
    }
    const afterPush = {
      reached: "push" as const,
      head: pushed.head,
      previewUrl: delivery.previewUrl ? renderPreviewUrl(delivery.previewUrl, item.branch) : null,
      checks: { state: "pending" as const, total: 0, failing: 0, url: null, checkedAt: null },
    };
    store.setSetting(checkedKey(itemId, "pushedAt"), store.nowIso());
    if (item.level !== "pr") return this.finishDelivery(itemId, { ...afterPush, state: "pushed" });

    const catalog = getService(this.ctx, "catalog");
    const resolved = catalog?.resolveProjectConnection(project);
    const provider = catalog?.provider;
    if (!resolved || !provider?.createPullRequest) {
      return this.finishDelivery(itemId, {
        ...afterPush,
        state: "pushed",
        note: "Pull request not opened: GitHub is not connected for this project",
      });
    }
    const text = parsePullRequestText(session?.lastAssistantText ?? null);
    const s = item.subject;
    const numbers = s.kind === "issue" ? [s.number, ...s.also.map((x) => x.number)] : [];
    try {
      const pr = CreatedPullRequest.parse(
        await provider.createPullRequest(resolved.connectionId, {
          repository: resolved.repository,
          head: item.branch,
          base: item.base ?? "",
          title: text.title ?? item.title,
          body: withClosing(text.body, numbers),
          draft: delivery.draft,
        }),
      );
      return this.finishDelivery(itemId, {
        ...afterPush,
        state: "pr_open",
        reached: "pr",
        pullRequest: { number: pr.number, url: pr.url, draft: pr.draft },
      });
    } catch (err) {
      return this.finishDelivery(itemId, {
        ...afterPush,
        state: "pushed",
        note: `Pull request not opened: ${shortError(err).message}`.slice(0, 500),
      });
    }
  }

  // ---- following -------------------------------------------------------------------------

  private due(itemId: string, what: string, everyMs: number): boolean {
    const { store } = this.ctx;
    const last = store.getSetting<string | null>(checkedKey(itemId, what), null);
    if (last && store.now().getTime() - Date.parse(last) < everyMs) return false;
    store.setSetting(checkedKey(itemId, what), store.nowIso());
    return true;
  }

  async reconcile(): Promise<void> {
    const { store } = this.ctx;
    const now = store.now().getTime();
    const since = new Date(now - RECONCILE_WINDOW_MS).toISOString();
    const items = store.automationItems.list(
      "updated_at >= ? OR state IN ('running','waiting','pr_open','pushed')",
      [since],
    );
    for (const item of items) {
      if (isTerminal(item.state) || this.stopped) continue;
      try {
        await this.follow(item, now);
      } catch (err) {
        this.ctx.log.warn(
          { err: String(err), itemId: item.id },
          "automation item reconcile failed",
        );
      }
    }
  }

  private async follow(item: AutomationItem, now: number): Promise<void> {
    const { store } = this.ctx;
    const task = item.taskId ? store.tasks.get(item.taskId) : undefined;
    if (task) {
      const runs = store.runs.list("task_id = ?", [task.id]);
      const costs = runs.map((r) => r.usage.costUsd).filter((c): c is number => c !== null);
      const costUsd = costs.length ? costs.reduce((x, y) => x + y, 0) : null;
      const patch: Partial<AutomationItem> = {};
      if (costUsd !== item.costUsd) patch.costUsd = costUsd;
      const run = task.currentRunId ? store.runs.get(task.currentRunId) : undefined;
      if (
        item.state === "running" &&
        run?.state === "waiting_input" &&
        now - Date.parse(run.updatedAt) >= WAITING_AFTER_MS
      ) {
        patch.state = "waiting";
      }
      if (Object.keys(patch).length) item = this.putItem(item, patch);
    }
    const catalog = getService(this.ctx, "catalog");
    const provider = catalog?.provider;
    const project = store.projects.get(item.projectId);
    const resolved = project ? catalog?.resolveProjectConnection(project) : null;
    if (!provider || !resolved) return;
    const pushedAt = store.getSetting<string | null>(checkedKey(item.id, "pushedAt"), null);
    if (
      item.head &&
      item.checks?.state === "pending" &&
      provider.commitChecks &&
      pushedAt &&
      now - Date.parse(pushedAt) <= CHECKS_FOR_MS &&
      this.due(item.id, "checks", CHECKS_EVERY_MS)
    ) {
      const c = CommitChecks.parse(
        await provider.commitChecks(resolved.connectionId, {
          repository: resolved.repository,
          sha: item.head,
        }),
      );
      item = this.putItem(item, { checks: { ...c, checkedAt: store.nowIso() } });
    }
    if (
      item.state === "pr_open" &&
      item.branch &&
      provider.prView &&
      this.due(item.id, "pr", PR_EVERY_MS)
    ) {
      const view = await provider.prView(resolved.connectionId, {
        repository: resolved.repository,
        branch: item.branch,
      });
      const state = view.snapshot.pullRequest?.state;
      if (state === "MERGED") {
        this.putItem(item, { state: "merged" });
        if (task?.state === "review")
          await applyMove(this.ctx, task.id, "done", { accepted: true, confirm: true });
      } else if (state === "CLOSED") {
        this.putItem(item, { state: "rejected" });
        if (task && task.state !== "done" && task.state !== "canceled") {
          await applyMove(this.ctx, task.id, "canceled", { confirm: true });
        }
      }
    }
  }

  // ---- writing ---------------------------------------------------------------------------

  /** Every item write: timestamps, columns, and its occurrence's outcome. */
  private putItem(item: AutomationItem, patch: Partial<AutomationItem>): AutomationItem {
    const { store } = this.ctx;
    return store.tx(() => {
      const cur = store.automationItems.get(item.id) ?? item;
      const next: AutomationItem = { ...cur, ...patch, updatedAt: store.nowIso() };
      if (isTerminal(next.state) && !cur.endedAt) next.endedAt = next.updatedAt;
      store.automationItems.upsert(next);
      if (next.occurrenceId && (patch.state !== undefined || patch.note !== undefined)) {
        const occ = store.occurrences.get(next.occurrenceId);
        const label =
          next.state === "running" && next.stage ? STAGE_LABEL[next.stage] : ITEM_LABEL[next.state];
        const outcome = next.note ? `${label}: ${next.note}`.slice(0, 500) : label;
        if (occ && occ.outcome !== outcome)
          store.putOccurrence({ ...occ, outcome }, next.projectId);
      }
      if (patch.state && patch.state !== "queued") store.afterCommit(() => this.scheduleAdmit());
      return next;
    });
  }
}
