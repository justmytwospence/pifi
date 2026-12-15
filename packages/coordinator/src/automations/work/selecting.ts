import {
  type Automation,
  type AutomationHoldCode,
  type AutomationItem,
  type AutomationItemState,
  automationWork,
  deliveryOf,
  effectiveLevel,
  type IssueRef,
  newId,
  PiFiError,
  type PreviewItem,
  type Project,
  usesItems,
} from "@pifi/protocol";
import { shortError } from "../../tasks/common.js";
import { dateTimeIn, zoneOf } from "../describe.js";
import type { TemplateVars } from "../service.js";
import { automationProjects } from "../targets.js";
import {
  baselineKey,
  errorsKey,
  type ItemCore,
  isTerminal,
  keysOf,
  type ProjectError,
  pollKey,
  retryKey,
  STANDING,
  UNSTARTED,
} from "./core.js";
import { mayRetry } from "./pure.js";
import type { SelectionTrace } from "./selection-trace.js";
import { type Candidate, type Firing, type OpenItem, SOURCES } from "./sources.js";

type Hold = { code: AutomationHoldCode; message: string };

/** Holds that stay until you lift them, whatever the source says later. */
const STICKY: AutomationHoldCode[] = ["backlog", "retry_blocked", "skipped"];
const KEY_PREFIX: Record<string, string> = { issues: "issue:", branches: "branch:" };

const overlaps = (a: string[], b: string[]) => a.some((k) => b.includes(k));

/** Run now on a coordinated issue watch: what it marks may start outside the allowed hours. */
export type BatchMark = NonNullable<AutomationItem["manualStart"]>;

/** What one check selected: the items a batch start marked, and the projects it could not read. */
export interface PollResult {
  marked: string[];
  errors: ProjectError[];
}

/** Sources to items: what an automation's sources select becomes its items. */
export class Selecting {
  private polling = new Map<string, Promise<PollResult | null>>();

  constructor(private readonly core: ItemCore) {}

  private get ctx() {
    return this.core.ctx;
  }

  automations(): Automation[] {
    return this.ctx.store.automations
      .list("enabled = 1", [], "created_at")
      .filter((a) => usesItems(a));
  }

  /** An automation's sources that are polled (the others run once per trigger firing). */
  watched(a: Automation) {
    return automationWork(a).sources.filter((s) => SOURCES.get(s.kind)?.watched);
  }

  async pollDue(): Promise<void> {
    const { store } = this.ctx;
    const now = store.now().getTime();
    for (const a of this.automations()) {
      const watched = this.watched(a);
      if (watched.length === 0) continue;
      const every = Math.min(...watched.map((s) => ("pollMinutes" in s ? s.pollMinutes : 15)));
      const last = store.getSetting<string | null>(pollKey(a.id), null);
      if (last && now - Date.parse(last) < every * 60_000) continue;
      await this.poll(a.id);
    }
  }

  /** The keys (and other names) of an automation's unfinished items in a project. */
  private openKeys(a: Automation, projectId: string): Map<string, OpenItem> {
    const open = new Map<string, OpenItem>();
    for (const i of this.ctx.store.automationItems.list("automation_id = ? AND project_id = ?", [
      a.id,
      projectId,
    ])) {
      if (isTerminal(i.state)) continue;
      const started = i.state !== "queued" && i.state !== "held";
      const sticky = i.state === "held" && !!i.hold && STICKY.includes(i.hold.code);
      for (const k of keysOf(i)) open.set(k, { state: i.state, settled: started || sticky });
    }
    return open;
  }

  /**
   * One project's candidates from every watched source. What a source with `since: now` matched
   * the first time it was checked is held for you to release, and the same work found by two
   * sources (an issue and the pull request that closes it) is one candidate.
   */
  private async gather(
    a: Automation,
    project: Project,
    dry: boolean,
    selection?: { members: Set<string>; seed?: AutomationItem },
    trace?: SelectionTrace,
  ): Promise<Candidate[]> {
    const { store } = this.ctx;
    const open = this.openKeys(a, project.id);
    const out: Candidate[] = [];
    for (const source of this.watched(a)) {
      const list = await SOURCES.get(source.kind)!.select(
        { ctx: this.ctx, automation: a, project, now: store.now(), selection, trace },
        source,
        selection ? new Map() : open,
        null,
      );
      const key = baselineKey(a.id, source.kind, project.id);
      let baseline = store.getSetting<string[] | null>(key, null);
      if (baseline === null) {
        // Everything the source picks counts, whatever its holds and whether it was read yet.
        const fromNow = "since" in source && source.since === "now";
        baseline = fromNow
          ? list.filter((c) => !overlaps(keysOf(c), [...open.keys()])).flatMap(keysOf)
          : [];
        // Turned off, a check (Run now) is a dry run: "from now on" starts when it is turned on.
        // Read again: it may have been turned off while the source was read.
        if (!dry && a.enabled && store.automations.get(a.id)?.enabled)
          store.setSetting(key, baseline);
      }
      for (const found of list) {
        const keys = keysOf(found);
        // An item held for another reason (its description was not read) is from before too.
        const going = keys.some((k) => open.has(k) && open.get(k)!.state !== "held");
        const before = overlaps(keys, baseline) && !found.hold && !going;
        const c: Candidate = before
          ? { ...found, hold: { code: "backlog", message: "Was already there when this started" } }
          : found;
        if (before && trace) for (const k of keys) trace.hold(k, c.hold!);
        const same = out.find((o) => overlaps(keysOf(o), keys));
        if (!same) out.push(c);
        else if (same.deferred && !c.deferred) {
          const aliases = [...new Set([...keysOf(same), ...c.aliases])].filter((k) => k !== c.key);
          Object.assign(same, { ...c, aliases, deferred: false });
        } else {
          same.aliases = [...new Set([...same.aliases, ...keys])].filter((k) => k !== same.key);
          same.existing ??= c.existing;
          same.parentBranch ??= c.parentBranch;
        }
      }
    }
    return out;
  }

  /** Fresh selection evidence for a bounded page. Deferred results are not eligibility evidence. */
  async freshCandidates(
    a: Automation,
    project: Project,
    members: IssueRef[],
    seed?: AutomationItem,
    trace?: SelectionTrace,
  ): Promise<Candidate[]> {
    return this.gather(
      a,
      project,
      true,
      { members: new Set(members.map((m) => m.nodeId)), seed },
      trace,
    );
  }

  /** Whether a check of this automation's sources is under way. */
  isPolling(automationId: string): boolean {
    return this.polling.has(automationId);
  }

  /**
   * Check an automation's watched sources now, in every target project. A check already under
   * way makes another one unnecessary, except for a batch start: it waits for that check and
   * then checks again itself, so what it marks is what is queued after its own selection.
   */
  async poll(automationId: string, batch?: BatchMark): Promise<PollResult | null> {
    let running = this.polling.get(automationId);
    if (running && !batch) return null;
    while (running) {
      await running.catch(() => null);
      running = this.polling.get(automationId);
    }
    const once = this.pollOnce(automationId, batch);
    this.polling.set(automationId, once);
    let result: PollResult | null;
    try {
      result = await once;
    } finally {
      if (this.polling.get(automationId) === once) this.polling.delete(automationId);
    }
    this.core.onChange();
    return result;
  }

  private async pollOnce(automationId: string, batch?: BatchMark): Promise<PollResult | null> {
    const { store } = this.ctx;
    const a = store.automations.get(automationId);
    if (!a) return null;
    store.setSetting(pollKey(a.id), store.nowIso());
    const replace = this.watched(a).map((s) => KEY_PREFIX[s.kind] ?? `${s.kind}:`);
    const errors: ProjectError[] = [];
    const marked: string[] = [];
    const projects = automationProjects(this.ctx, a);
    // What waits to start in a project it no longer works in goes away.
    const targeted = new Set(projects.map((p) => p.id));
    store.tx(() => {
      for (const i of store.automationItems.list("automation_id = ?", [a.id])) {
        if (i.taskId || !UNSTARTED.includes(i.state) || targeted.has(i.projectId)) continue;
        this.drop(i);
      }
    });
    // A check that began while it was on applies nothing once it is turned off (or deleted):
    // what it read belongs to a run of the automation that has ended.
    const ended = () => {
      const now = store.automations.get(a.id);
      return !now || (a.enabled && !now.enabled);
    };
    for (const project of projects) {
      if (ended()) break;
      try {
        const candidates = await this.gather(a, project, false);
        store.tx(() => {
          if (ended()) return;
          this.apply(a, project, candidates, replace);
          if (batch) marked.push(...this.markBatch(a, project, candidates, batch));
        });
      } catch (err) {
        errors.push({
          projectId: project.id,
          message: shortError(err).message.slice(0, 500),
          at: store.nowIso(),
        });
      }
    }
    store.setSetting(errorsKey(a.id), errors);
    return { marked, errors };
  }

  /**
   * Run now: the issues queued in this project that this check selected (not held, not left
   * for a later check, not started) may start outside the allowed hours until `batch.until`.
   * What arrives later is not marked; every other limit still applies when they start.
   */
  private markBatch(
    a: Automation,
    project: Project,
    candidates: Candidate[],
    batch: BatchMark,
  ): string[] {
    const { store } = this.ctx;
    if (!store.automations.get(a.id)?.enabled) return [];
    const selected = new Set(candidates.filter((c) => !c.deferred && !c.hold).flatMap(keysOf));
    const marked: string[] = [];
    for (const i of store.automationItems.list(
      "automation_id = ? AND project_id = ? AND state = 'queued'",
      [a.id, project.id],
    )) {
      if (i.taskId || i.subject.kind !== "issue" || !keysOf(i).some((k) => selected.has(k)))
        continue;
      this.core.putItem(i, { manualStart: { ...batch } });
      marked.push(i.id);
    }
    return marked;
  }

  /** A trigger fired: check the watched sources, or make one item per target project. */
  onFired(automationId: string, occurrenceId: string, vars: TemplateVars): void {
    const { store } = this.ctx;
    const a = store.automations.get(automationId);
    if (!a) return;
    const run =
      this.watched(a).length > 0 ? this.poll(a.id) : this.fanOut(a.id, occurrenceId, vars);
    run.catch((err) => {
      const message = shortError(err).message.slice(0, 500);
      this.ctx.log.warn({ err: message, automationId }, "automation firing failed");
      const occ = store.occurrences.get(occurrenceId);
      if (occ) store.putOccurrence({ ...occ, state: "failed", reason: message });
    });
  }

  private async fanOut(automationId: string, occurrenceId: string, vars: TemplateVars) {
    const { store } = this.ctx;
    const a = store.automations.require(automationId);
    const occ = store.occurrences.require(occurrenceId);
    const firing: Firing = { key: occ.key, vars };
    const source = SOURCES.get("template")!;
    const errors: ProjectError[] = [];
    let n = 0;
    for (const project of automationProjects(this.ctx, a)) {
      try {
        if (!project.automationEnabled) throw new Error("Auto-start is off for this project");
        const candidates = await source.select(
          { ctx: this.ctx, automation: a, project, now: store.now() },
          { kind: "template" },
          this.openKeys(a, project.id),
          firing,
        );
        n += this.apply(a, project, candidates, []);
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
      store.putOccurrence({ ...cur, reason: `Started work in ${n} project${n === 1 ? "" : "s"}` });
    }
    this.core.onChange();
  }

  private newItem(a: Automation, project: Project, c: Candidate, attempt: number): AutomationItem {
    const { store } = this.ctx;
    const now = store.nowIso();
    const delivery = deliveryOf(project);
    const e = c.existing;
    // Work that was already published keeps the level it reached.
    const reached = e ? (e.pullRequest ? ("pr" as const) : ("push" as const)) : null;
    const parent = c.parentBranch
      ? store.automationItems
          .list("project_id = ?", [project.id])
          .find((i) => i.branch === c.parentBranch && !isTerminal(i.state))
      : undefined;
    const checkout = store.checkouts.list("project_id = ?", [project.id])[0];
    return {
      id: newId("wki"),
      automationId: a.id,
      key: c.key,
      attempt,
      projectId: project.id,
      title: c.title,
      subject: c.subject,
      state: c.hold ? "held" : e ? (e.pullRequest ? "pr_open" : "pushed") : "queued",
      stage: null,
      level: reached ?? effectiveLevel(automationWork(a).deliver, delivery.ceiling),
      reached: reached ?? "none",
      declaredBranch: c.declaredBranch,
      aliases: c.aliases,
      combined: [],
      parent: c.parentBranch ? { itemId: parent?.id ?? null, branch: c.parentBranch } : null,
      baseHead: null,
      decisionId: null,
      gateStage: null,
      pending: [],
      blocked: null,
      resumeState: null,
      restoreHead: null,
      refreshedAt: null,
      fixes: 0,
      proposal: null,
      hold: c.hold,
      waitReason: null,
      note: null,
      occurrenceId: null,
      taskId: null,
      sessionId: null,
      hostId: null,
      branch: e?.branch ?? null,
      // Stacked work's own base is still the project's: it goes back to it when its parent lands.
      base: e
        ? c.parentBranch
          ? (delivery.base ?? checkout?.defaultBranch ?? e.base)
          : e.base
        : null,
      head: e?.head ?? null,
      pullRequest: e?.pullRequest ?? null,
      previewUrl: null,
      checks: null,
      costUsd: null,
      startedAt: e ? now : null,
      endedAt: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * Turn one project's candidates into items. Unstarted items whose key starts with one of
   * `replace` go away when they are no longer candidates. Returns the number of new items.
   */
  private apply(a: Automation, project: Project, candidates: Candidate[], replace: string[]) {
    const { store } = this.ctx;
    const core = this.core;
    let created = 0;
    const list = () =>
      store.automationItems.list("automation_id = ? AND project_id = ?", [a.id, project.id]);
    const drop = (i: AutomationItem) => this.drop(i);
    store.tx(() => {
      const taken = new Set<string>();
      for (const c of candidates) {
        const keys = keysOf(c);
        for (const k of keys) taken.add(k);
        // Not looked at this time: whatever stands for it stays as it is.
        if (c.deferred) continue;
        // Read inside the loop: an earlier candidate may have changed what stands.
        let attempts = list()
          .filter((i) => overlaps(keysOf(i), keys))
          .sort((x, y) => x.attempt - y.attempt);
        let current = attempts.find((i) => !isTerminal(i.state));
        if (current?.taskId && (current.state === "held" || current.state === "queued")) continue;
        if (current && (current.state === "held" || current.state === "queued")) {
          // Taken into that item by hand, or by a proposal you confirmed: it is part of it.
          if (current.combined.includes(c.key)) continue;
          if (!keys.includes(current.key)) {
            // It answers to another issue now (the first of a group left): a new item for it.
            drop(current);
            attempts = attempts.filter((i) => i.id !== current!.id);
            current = undefined;
          }
        }
        if (current && (current.state === "held" || current.state === "queued") && c.existing) {
          // Your own pull request (or branch) for it was found: that work is taken over as it is.
          const branch = c.existing.branch;
          const owned = list().some(
            (i) => i.id !== current!.id && i.branch === branch && !isTerminal(i.state),
          );
          if (!owned) {
            const e = this.newItem(a, project, { ...c, hold: null }, current.attempt);
            core.putItem(current, {
              state: e.state,
              level: e.level,
              reached: e.reached,
              branch: e.branch,
              base: e.base,
              head: e.head,
              pullRequest: e.pullRequest,
              startedAt: e.startedAt,
              hold: null,
              waitReason: null,
              title: c.title,
              declaredBranch: c.declaredBranch,
              aliases: [...new Set([...current.aliases, ...keys])].filter(
                (k) => k !== current!.key,
              ),
              ...(current.parent ? {} : this.parentOf(project, c)),
            });
            continue;
          }
        }
        if (current && (current.state === "held" || current.state === "queued")) {
          const sticky = current.hold && STICKY.includes(current.hold.code) ? current.hold : null;
          const hold: Hold | null =
            c.hold?.code === "backlog" ? (sticky ?? c.hold) : (c.hold ?? sticky);
          const next: AutomationItemState = hold ? "held" : "queued";
          // The issues combined into it stay with it.
          const combined = current.combined;
          const kept =
            current.subject.kind === "issue"
              ? current.subject.also.filter((x) => combined.includes(`issue:${x.nodeId}`))
              : [];
          const subject =
            c.subject.kind === "issue"
              ? {
                  ...c.subject,
                  also: [
                    ...c.subject.also,
                    ...kept.filter(
                      (x) =>
                        c.subject.kind === "issue" &&
                        !c.subject.also.some((y) => y.nodeId === x.nodeId),
                    ),
                  ],
                }
              : c.subject;
          const key = current.key;
          const aliases = [...new Set([...c.aliases, ...combined])].filter((k) => k !== key);
          if (
            next !== current.state ||
            JSON.stringify(hold) !== JSON.stringify(current.hold) ||
            JSON.stringify(subject) !== JSON.stringify(current.subject) ||
            JSON.stringify(aliases) !== JSON.stringify(current.aliases)
          ) {
            core.putItem(current, {
              state: next,
              hold,
              waitReason: null,
              subject,
              title: c.title,
              declaredBranch: c.declaredBranch,
              aliases,
              ...(current.parent ? {} : this.parentOf(project, c)),
            });
          }
          continue;
        }
        if (current) {
          // Started work keeps its course; a pull request found for it is remembered.
          const aliases = [...new Set([...current.aliases, ...keys])].filter(
            (k) => k !== current.key,
          );
          const pr = c.existing?.pullRequest;
          const opened = !!pr && !current.pullRequest && STANDING.includes(current.state);
          if (aliases.length !== current.aliases.length || opened) {
            core.putItem(current, {
              aliases,
              ...(opened ? { pullRequest: pr, state: "pr_open", reached: "pr" } : {}),
            });
          }
          continue;
        }
        let hold: Hold | null = c.hold;
        if (c.existing) {
          // A branch has one open item, whichever automation took it first.
          const owned = store.automationItems
            .list("project_id = ?", [project.id])
            .some((i) => i.branch === c.existing!.branch && !isTerminal(i.state));
          if (owned) continue;
        } else if (attempts.length > 0) {
          const decision = mayRetry(
            attempts,
            store.now(),
            store.getSetting<string | null>(retryKey(a.id, c.key), null),
          );
          if (decision === "wait") continue;
          if (decision === "never") {
            // Shown, so that you can allow another attempt.
            hold = { code: "retry_blocked", message: "Was finished, or needed no change, before" };
          }
          if (decision === "blocked") {
            hold = { code: "retry_blocked", message: "Earlier attempts at this did not land" };
          }
        }
        const attempt = (attempts.at(-1)?.attempt ?? 0) + 1;
        store.automationItems.upsert(this.newItem(a, project, { ...c, hold }, attempt));
        created++;
      }
      for (const i of list()) {
        if (i.taskId || !UNSTARTED.includes(i.state)) continue;
        if (!replace.some((p) => i.key.startsWith(p))) continue;
        if (keysOf(i).some((k) => taken.has(k))) continue;
        drop(i);
      }
    });
    return created;
  }

  /** An unstarted item goes away (its request to you is withdrawn). */
  private drop(i: AutomationItem): void {
    if (i.decisionId) this.core.putItem(i, { decisionId: null, gateStage: null, state: "held" });
    this.ctx.store.automationItems.delete(i.id);
  }

  private parentOf(project: Project, c: Candidate): Pick<AutomationItem, "parent"> {
    if (!c.parentBranch) return { parent: null };
    const parent = this.ctx.store.automationItems
      .list("project_id = ?", [project.id])
      .find((i) => i.branch === c.parentBranch && !isTerminal(i.state));
    return { parent: { itemId: parent?.id ?? null, branch: c.parentBranch } };
  }

  /** Read an automation's would-be work without writing anything. */
  async preview(
    a: Automation,
  ): Promise<{ items: PreviewItem[]; errors: { projectName: string; message: string }[] }> {
    const { store } = this.ctx;
    const items: PreviewItem[] = [];
    const errors: { projectName: string; message: string }[] = [];
    const { date, time } = dateTimeIn(store.now(), zoneOf(a));
    const firing: Firing = {
      key: "preview",
      vars: { date, time, occurrence: "preview", payload: {} },
    };
    for (const project of automationProjects(this.ctx, a)) {
      try {
        const open = this.openKeys(a, project.id);
        const candidates =
          this.watched(a).length > 0
            ? await this.gather(a, project, true)
            : await SOURCES.get("template")!.select(
                { ctx: this.ctx, automation: a, project, now: store.now() },
                { kind: "template" },
                open,
                firing,
              );
        const checkouts = store.checkouts.list("project_id = ?", [project.id]);
        const taken = new Set<string>([
          ...checkouts.map((c) => c.defaultBranch),
          ...(deliveryOf(project).base ? [deliveryOf(project).base as string] : []),
          ...store.workspaces
            .list("project_id = ? AND archived_at IS NULL", [project.id])
            .flatMap((w) => (w.branch ? [w.branch] : [])),
        ]);
        for (const c of candidates) {
          if (c.deferred) continue;
          const state = keysOf(c)
            .map((k) => open.get(k)?.state)
            .find((s) => s !== undefined);
          const tracked = state !== undefined && state !== "queued" && state !== "held";
          const note = c.existing ? "Existing work: kept up to date as it is" : null;
          // A branch an issue names is refused at its start when it is a base branch or is
          // checked out: say so here, instead of "would start".
          const refused =
            !c.existing && c.declaredBranch && taken.has(c.declaredBranch)
              ? `Branch ${c.declaredBranch} is a base branch or belongs to other work`
              : null;
          const hold = c.hold?.message ?? refused;
          items.push({
            projectId: project.id,
            projectName: project.name,
            title: c.subject.kind === "issue" ? `#${c.subject.number} ${c.title}` : c.title,
            state: tracked ? "tracked" : hold ? "held" : "would_start",
            message: tracked ? null : (hold ?? note),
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
    if (a && this.watched(a).length > 0) void this.poll(a.id);
  }

  /** Start work that was already there when its automation started, or that you skipped. */
  releaseItem(id: string): AutomationItem {
    const { store } = this.ctx;
    const item = store.automationItems.require(id);
    const code = item.hold?.code;
    if (item.state !== "held" || (code !== "backlog" && code !== "skipped")) {
      throw new PiFiError(
        "invalid_request",
        "Only work held from before, or skipped at its start, can be released",
      );
    }
    const next = store.tx(() => {
      for (const kind of Object.keys(KEY_PREFIX)) {
        const key = baselineKey(item.automationId, kind, item.projectId);
        const list = store.getSetting<string[] | null>(key, null);
        if (list) {
          store.setSetting(
            key,
            list.filter((k) => !keysOf(item).includes(k)),
          );
        }
      }
      return this.core.putItem(item, { state: "queued", hold: null });
    });
    this.core.onChange();
    return next;
  }

  /** Forget where an automation's sources started (it is turned off): `since` applies afresh. */
  forgetCursor(automationId: string): void {
    const { store } = this.ctx;
    const a = store.automations.get(automationId);
    if (!a) return;
    for (const project of automationProjects(this.ctx, a)) {
      for (const kind of Object.keys(KEY_PREFIX)) {
        store.deleteSetting(baselineKey(a.id, kind, project.id));
      }
    }
  }
}
