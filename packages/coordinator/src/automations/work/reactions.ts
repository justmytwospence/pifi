import {
  type Automation,
  type AutomationItem,
  automationWork,
  BranchHeads,
  ChecksResult,
  CommitChecks,
  ConflictsResult,
  type ContinuationPolicy,
  deliveryOf,
  GitState,
  type ItemBlockCode,
  type ItemEvent,
  PiFiError,
  type Project,
  WorkspaceRebaseResult,
} from "@pifi/protocol";
import { applyMove } from "../../routes/tasks.js";
import { getService } from "../../services.js";
import { shortError } from "../../tasks/common.js";
import { dateTimeIn } from "../describe.js";
import {
  checkedKey,
  DAY_MS,
  type FixInfo,
  fixKey,
  type ItemCore,
  isPublished,
  isTerminal,
  NOT_ALLOWED,
  ontoOf,
  type Settled,
  STANDING,
  settledKey,
  sqlList,
  standingState,
  watchKey,
} from "./core.js";
import { fixPrompt } from "./prompts.js";
import type { TaskSpec } from "./recipes.js";

const WAITING_AFTER_MS = 10 * 60_000;
const CHECKS_EVERY_MS = 2 * 60_000;
const CHECKS_FOR_MS = 60 * 60_000;
const PR_EVERY_MS = 15 * 60_000;
const WATCH_EVERY_MS = 5 * 60_000;
const RECONCILE_WINDOW_MS = 14 * DAY_MS;
const CHECKS_TIMEOUT_MS = 2 * 3_600_000;
/** Fix attempts per branch head before the item is left for you. */
export const MAX_FIXES = 2;
/** Updates (rebase, the project's checks, push) running at once. */
const MAX_UPDATES = 2;

const FIX_CONTINUATION = (branch: string): ContinuationPolicy => ({
  enabled: true,
  objective: `Make the checks pass on branch ${branch} without pushing`,
  maxContinuations: 6,
  maxElapsedMinutes: 90,
  maxTokens: null,
  maxCostUsd: null,
});

const PENDING_CHECKS = {
  state: "pending" as const,
  total: 0,
  failing: 0,
  url: null,
  checkedAt: null,
};

/**
 * Events and reactions. Standing work is watched (its base, its branch, its checks, its pull
 * request); what happens to it is an event on the item, and the automation's reaction answers an
 * event with a stage: `refresh` when its base moved, `fix` when its checks fail. A stage starts
 * only when the item's workspace is free; until then the event stays pending.
 */
export class Reactions {
  private working = new Set<string>();
  /** The remote head of a published item's branch, as last seen. */
  private remote = new Map<string, string>();

  constructor(
    private readonly core: ItemCore,
    /** Why an agent stage on standing work cannot start now under the automation's limits. */
    private readonly hooks: { pace(a: Automation): string | null },
  ) {}

  private get ctx() {
    return this.core.ctx;
  }

  private item(id: string): AutomationItem {
    return this.ctx.store.automationItems.require(id);
  }

  // ---- following -------------------------------------------------------------------------

  async reconcile(): Promise<void> {
    const { store } = this.ctx;
    const now = store.now().getTime();
    const since = new Date(now - RECONCILE_WINDOW_MS).toISOString();
    const live = ["running", "waiting", "gated", "refreshing", ...STANDING];
    const items = store.automationItems
      .list(`updated_at >= ? OR state IN (${sqlList(live)})`, [since])
      .filter((i) => !isTerminal(i.state));
    for (const item of items) {
      try {
        await this.follow(item, now);
      } catch (err) {
        this.ctx.log.warn(
          { err: String(err), itemId: item.id },
          "automation item reconcile failed",
        );
      }
    }
    if (store.dispatchPaused) return;
    const byProject = new Map<string, AutomationItem[]>();
    for (const item of store.automationItems.list(`state IN (${sqlList(STANDING)})`)) {
      byProject.set(item.projectId, [...(byProject.get(item.projectId) ?? []), item]);
    }
    for (const [projectId, list] of byProject) {
      const project = store.projects.get(projectId);
      if (!project) continue;
      try {
        await this.watch(project, list);
      } catch (err) {
        this.ctx.log.warn({ err: String(err), projectId }, "automation watch failed");
      }
    }
  }

  /** One item's cost, waiting state, checks and pull request. */
  private async follow(item: AutomationItem, now: number): Promise<void> {
    const { store } = this.ctx;
    const { core } = this;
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
      if (Object.keys(patch).length) item = core.putItem(item, patch);
    }
    // What follows reads the provider and can end items and move tasks: not in a paused copy.
    if (store.dispatchPaused) return;
    const repo = core.repository(store.projects.get(item.projectId));
    if (!repo) return;
    const pushedAt = store.getSetting<string | null>(checkedKey(item.id, "pushedAt"), null);
    if (
      item.head &&
      item.checks?.state === "pending" &&
      repo.provider.commitChecks &&
      pushedAt &&
      now - Date.parse(pushedAt) <= CHECKS_FOR_MS &&
      core.due(item.id, "checks", CHECKS_EVERY_MS)
    ) {
      const c = CommitChecks.parse(
        await repo.provider.commitChecks(repo.connectionId, {
          repository: repo.repository,
          sha: item.head,
        }),
      );
      item = core.putItem(item, {
        checks: { ...c, checkedAt: store.nowIso() },
        ...(c.state === "pass" ? { fixes: 0 } : {}),
      });
      if (c.state === "fail") item = this.addPending(item, "checks_failed");
    }
    if (item.pullRequest && item.branch && core.due(item.id, "pr", PR_EVERY_MS)) {
      await this.followPullRequest(item);
    }
  }

  /**
   * The state of an item's own pull request now (null: not known). The pull request is found by
   * its branch and must be the item's by number: another one on a branch of the same name (a
   * fork's, an older closed one) says nothing about this item.
   */
  private async pullRequestNow(
    item: AutomationItem,
  ): Promise<{ state: "OPEN" | "MERGED" | "CLOSED"; base: string } | null> {
    const repo = this.core.repository(this.ctx.store.projects.get(item.projectId));
    if (!repo?.provider.prView || !item.pullRequest || !item.branch) return null;
    const view = await repo.provider.prView(repo.connectionId, {
      repository: repo.repository,
      branch: item.branch,
    });
    const pr = view.snapshot.pullRequest;
    if (!pr || (pr.number !== undefined && pr.number !== item.pullRequest.number)) return null;
    return { state: pr.state, base: pr.baseRefName };
  }

  /** End an item whose pull request was merged or closed. Returns whether it ended. */
  private async followPullRequest(item: AutomationItem): Promise<boolean> {
    const { store } = this.ctx;
    const pr = await this.pullRequestNow(item);
    if (pr?.state === "MERGED") {
      await this.landed(item);
      return true;
    }
    if (pr?.state === "CLOSED") {
      this.core.putItem(item, { state: "rejected" });
      const task = item.taskId ? store.tasks.get(item.taskId) : undefined;
      if (task && task.state !== "done" && task.state !== "canceled") {
        await applyMove(this.ctx, task.id, "canceled", { confirm: true });
      }
      return true;
    }
    return false;
  }

  /** An item's work is in its base: it is finished, and what was stacked on it moves down. */
  private async landed(item: AutomationItem): Promise<void> {
    const { store } = this.ctx;
    this.core.putItem(item, { state: "merged" });
    const task = item.taskId ? store.tasks.get(item.taskId) : undefined;
    if (task?.state === "review") {
      await applyMove(this.ctx, task.id, "done", { accepted: true, confirm: true });
    }
    for (const child of store.automationItems.list("project_id = ?", [item.projectId])) {
      if (isTerminal(child.state) || !child.parent) continue;
      if (child.parent.itemId === item.id || child.parent.branch === item.branch) {
        await this.toBase(child);
      }
    }
  }

  /**
   * What an item was stacked on is gone: its base is the project's again. False when moving its
   * pull request has to wait for the project's publish hours: nothing changes until they open,
   * and the next watch pass tries again.
   */
  private async toBase(child: AutomationItem): Promise<boolean> {
    const { store } = this.ctx;
    const repo = this.core.repository(store.projects.get(child.projectId));
    // Only a pull request that still points at what it was stacked on is moved: one you
    // pointed elsewhere yourself is left alone.
    const now = child.pullRequest && child.parent ? await this.pullRequestNow(child) : null;
    const stale = now?.state === "OPEN" && now.base === child.parent?.branch;
    if (stale && child.pullRequest && child.base && repo?.provider.retargetPullRequest) {
      if (this.core.publishWait(child)) return false;
      await repo.provider
        .retargetPullRequest(repo.connectionId, {
          repository: repo.repository,
          number: child.pullRequest.number,
          base: child.base,
        })
        .catch((err) =>
          this.ctx.log.warn({ err: String(err), itemId: child.id }, "retarget failed"),
        );
    }
    // Its recorded base tip (the parent's old head) stays: only its own commits are replayed.
    // Work that was never measured against its parent is measured now, while it still can be.
    let baseHead = child.baseHead;
    const place = baseHead || !child.parent ? null : this.core.placeOf(child);
    if (place && this.ctx.hostHub.isConnected(place.hostId)) {
      try {
        const status = await this.ctx.hostHub.request<{ git: unknown }>(place.hostId, {
          type: "workspace.status",
          path: place.path,
          base: child.parent!.branch,
        });
        baseHead = GitState.parse(status.git).mergeBase ?? null;
      } catch {
        // Unknown: the update falls back to where the branch left the project's base.
      }
    }
    const next = this.core.putItem(child, { parent: null, baseHead });
    if (next.branch && STANDING.includes(next.resumeState ?? next.state)) {
      this.addPending(next, "base_moved");
    }
    return true;
  }

  // ---- watching --------------------------------------------------------------------------

  /** The remote tips of everything a project's standing items depend on (null: not now). */
  private async heads(
    project: Project,
    items: AutomationItem[],
  ): Promise<Record<string, string | null> | null> {
    const { store } = this.ctx;
    const repo = this.core.repository(project);
    if (!repo?.provider.branchHeads) return null;
    const last = store.getSetting<string | null>(watchKey(project.id), null);
    if (last && store.now().getTime() - Date.parse(last) < WATCH_EVERY_MS) return null;
    store.setSetting(watchKey(project.id), store.nowIso());
    const branches = new Set<string>();
    for (const i of items) {
      const onto = ontoOf(i);
      if (onto) branches.add(onto);
      if (i.base) branches.add(i.base);
      if (i.branch && isPublished(i)) branches.add(i.branch);
    }
    if (branches.size === 0) return null;
    // The provider reads 50 at a time; every branch is watched, however many there are.
    const all = [...branches];
    const heads: Record<string, string | null> = {};
    for (let i = 0; i < all.length; i += 50) {
      const part = BranchHeads.parse(
        await repo.provider.branchHeads(repo.connectionId, {
          repository: repo.repository,
          branches: all.slice(i, i + 50),
        }),
      );
      Object.assign(heads, part.heads);
    }
    return heads;
  }

  private async watch(project: Project, items: AutomationItem[]): Promise<void> {
    const { store } = this.ctx;
    const heads = await this.heads(project, items);
    // Work is updated before what is stacked on it.
    const order = [...items].sort((x, y) => Number(!!x.parent) - Number(!!y.parent));
    for (const listed of order) {
      let item = store.automationItems.get(listed.id);
      if (!item || !STANDING.includes(item.state)) continue;
      if (heads) item = await this.observe(item, heads);
      if (item.pending.length > 0 && STANDING.includes(item.state)) {
        const onto = ontoOf(item);
        await this.react(item, (onto ? heads?.[onto] : null) ?? null);
      }
    }
  }

  /** Compare an item with the remote: its own branch, what it is stacked on, and its base. */
  private async observe(
    item: AutomationItem,
    heads: Record<string, string | null>,
  ): Promise<AutomationItem> {
    const { store } = this.ctx;
    const a = store.automations.get(item.automationId);
    if (!a?.enabled) return item;
    const remote = item.branch && isPublished(item) ? heads[item.branch] : undefined;
    // Right after a push the remote may still answer with the head it replaced.
    const pushedAt = store.getSetting<string | null>(checkedKey(item.id, "pushedAt"), null);
    const settling = !!pushedAt && store.now().getTime() - Date.parse(pushedAt) < 60_000;
    if (remote && !settling) {
      this.remote.set(item.id, remote);
      if (remote !== item.head) {
        // Someone pushed to it: its checks, and any fixing, start over for the new head.
        store.setSetting(checkedKey(item.id, "pushedAt"), store.nowIso());
        item = this.core.putItem(item, {
          head: remote,
          checks: PENDING_CHECKS,
          fixes: 0,
          pending: item.pending.filter((p) => p.event !== "checks_failed"),
          ...(item.blocked && ["checks_failed", "fix_failed"].includes(item.blocked.code)
            ? { blocked: null }
            : {}),
        });
      }
    }
    if (item.parent) {
      const parent = item.parent;
      const siblings = store.automationItems.list("project_id = ?", [item.projectId]);
      const owner = siblings.find((i) => i.branch === parent.branch && !isTerminal(i.state));
      // A parent that is not on the remote and is nobody's open work was merged and deleted; one
      // that landed stays gone from under what is stacked on it, even when its branch is kept
      // (and a move that had to wait for the publish hours is tried again here).
      const landed = siblings.some(
        (i) => (i.id === parent.itemId || i.branch === parent.branch) && i.state === "merged",
      );
      if (!owner && (heads[parent.branch] === null || landed)) {
        if (await this.toBase(item)) return this.item(item.id);
        return item;
      }
    }
    const onto = ontoOf(item);
    const tip = onto ? heads[onto] : null;
    if (!tip || tip === item.baseHead || automationWork(a).reactions.baseMoved === "off") {
      return item;
    }
    if (item.pending.some((p) => p.event === "base_moved")) return item;
    const settled = store.getSetting<Settled | null>(settledKey(item.id), null);
    if (settled) {
      if (settled.tip === tip && settled.head === item.head) return item;
      // (The fix count is not reset here: a branch whose checks stay red is not fixed again
      // for every move of its base.)
      store.deleteSetting(settledKey(item.id));
    }
    return this.addPending(item, "base_moved");
  }

  // ---- events and reactions --------------------------------------------------------------

  private addPending(item: AutomationItem, event: ItemEvent): AutomationItem {
    if (item.pending.some((p) => p.event === event)) return item;
    return this.core.putItem(item, {
      pending: [
        ...item.pending,
        { event, since: this.ctx.store.nowIso(), message: null, until: null },
      ],
    });
  }

  /** Why a pending event has not been answered yet. */
  private waiting(
    itemId: string,
    event: ItemEvent,
    message: string,
    until: string | null = null,
  ): void {
    const item = this.ctx.store.automationItems.get(itemId);
    const cur = item?.pending.find((p) => p.event === event);
    if (!item || !cur || (cur.message === message && (cur.until ?? null) === until)) return;
    this.core.putItem(item, {
      pending: item.pending.map((p) => (p.event === event ? { ...p, message, until } : p)),
    });
  }

  /** Whether updating from `tip` is predicted to conflict (null: it cannot be told). */
  private async predicted(item: AutomationItem, tip: string): Promise<boolean | null> {
    const { store, hostHub } = this.ctx;
    const place = this.core.placeOf(item);
    if (!place || !item.head || !hostHub.supportsGitConflicts(place.hostId)) return null;
    const checkout = store.checkouts
      .list("project_id = ?", [item.projectId])
      .find((c) => c.hostId === place.hostId);
    if (!checkout) return null;
    try {
      const raw = await hostHub.request(place.hostId, {
        type: "workspace.conflicts",
        checkoutPath: checkout.path,
        pairs: [{ ours: item.head, theirs: tip }],
      });
      const files = ConflictsResult.parse(raw).results[0]?.conflicts;
      return files ? files.length > 0 : null;
    } catch {
      return null;
    }
  }

  /**
   * Answer an item's pending events, oldest first. One that only waits (for the project's update
   * interval, say) does not hold up the next; the first that starts something ends the round.
   */
  private async react(item: AutomationItem, tip: string | null): Promise<void> {
    for (const ev of item.pending) {
      const cur = this.ctx.store.automationItems.get(item.id);
      const still = cur?.pending.find((p) => p.event === ev.event);
      if (!cur || !still || !STANDING.includes(cur.state) || this.working.has(item.id)) return;
      if (await this.reactTo(cur, still, tip)) return;
    }
  }

  /** Answer one event. Returns false when it only waits. */
  private async reactTo(
    item: AutomationItem,
    ev: AutomationItem["pending"][number],
    tip: string | null,
  ): Promise<boolean> {
    const { store } = this.ctx;
    const { core } = this;
    const wait = (message: string, until: string | null = null) => {
      this.waiting(item.id, ev.event, message, until);
      return false;
    };
    const a = store.automations.get(item.automationId);
    const project = store.projects.get(item.projectId);
    if (!a?.enabled || !project) return true;
    const reactions = automationWork(a).reactions;
    const rest = item.pending.filter((p) => p.event !== ev.event);
    // Both answers end in a push of published work: not while the project forbids publishing.
    if (isPublished(item) && !core.mayPublish(item)) return wait(NOT_ALLOWED);
    if (ev.event === "base_moved") {
      if (reactions.baseMoved === "off") {
        core.putItem(item, { pending: rest });
        return true;
      }
      // An update ends in a push of published work: it waits for the project's publish hours.
      const hoursWait = isPublished(item) ? core.publishWait(item) : null;
      if (hoursWait) return wait(hoursWait);
      const parent = item.parent?.itemId ? store.automationItems.get(item.parent.itemId) : null;
      if (parent?.state === "refreshing" || parent?.pending.some((p) => p.event === ev.event)) {
        return wait("Waiting for the work it is stacked on");
      }
      const busy = core.occupied(item);
      if (busy) return wait(busy);
      // A base that moves all day is followed at the project's pace; a stack follows at once.
      const every = deliveryOf(project).refreshEveryHours * 3_600_000;
      const last = item.refreshedAt ? Date.parse(item.refreshedAt) : null;
      if (!item.parent && last !== null && store.now().getTime() - last < every) {
        if (!tip || (await this.predicted(item, tip)) !== true) {
          // The time is also given as an instant: a reader shows it in its own time zone.
          const next = new Date(last + every);
          const at = dateTimeIn(next, "UTC").time;
          return wait(`Next update after ${at} UTC`, next.toISOString());
        }
      }
      if (core.gated(a, "refresh") && item.gateStage !== "refresh") {
        core.ask(item, "refresh", {
          body: `Its base, ${ontoOf(item)}, has moved. Update the branch from it and publish it again?`,
          patch: { resumeState: item.state },
          data: { tip },
        });
        return true;
      }
      if (this.working.size >= MAX_UPDATES) return wait("Waiting for another update to finish");
      void this.refresh(item.id);
      return true;
    }
    const exhausted = item.fixes >= MAX_FIXES;
    if (reactions.checksFailed === "off" || exhausted) {
      core.putItem(item, {
        pending: rest,
        blocked: {
          code: exhausted ? "fix_failed" : "checks_failed",
          message: exhausted ? "Its checks still fail after fixing" : "Its checks fail",
          files: [],
        },
      });
      return true;
    }
    const busy = core.occupied(item) ?? this.hooks.pace(a);
    if (busy) return wait(busy);
    const c = item.checks;
    void this.startFix(item.id, {
      cause: null,
      failures: c?.url
        ? `${c.failing} of ${c.total} checks fail on commit ${item.head ?? ""}. Read them: ${c.url}`
        : `The checks on commit ${item.head ?? ""} fail. Read them with the repository's tools.`,
      base: null,
      lease: null,
    });
    return true;
  }

  // ---- the refresh stage -----------------------------------------------------------------

  /** Update an item's branch from its base: rebase, the project's checks, publish again. */
  async refresh(itemId: string): Promise<void> {
    if (this.working.has(itemId)) return;
    this.working.add(itemId);
    try {
      await this.refreshOnce(itemId);
    } catch (err) {
      await this.abandonRefresh(itemId, shortError(err).message).catch(() => {});
    } finally {
      this.working.delete(itemId);
    }
  }

  private async refreshOnce(itemId: string): Promise<void> {
    const { store, hostHub } = this.ctx;
    const { core } = this;
    let item = this.item(itemId);
    const onto = ontoOf(item);
    if (!STANDING.includes(item.state) || !item.branch || !onto) return;
    const a = store.automations.require(item.automationId);
    const project = store.projects.require(item.projectId);
    // One writer per worktree, whoever asked for the update and however long ago.
    const taken = core.occupied(item);
    if (taken) return this.waiting(itemId, "base_moved", taken);
    // A confirmed update does not start (nor rebase and run checks for nothing) while the
    // project's publish hours are closed.
    const hoursWait = isPublished(item) ? core.publishWait(item) : null;
    if (hoursWait) return this.waiting(itemId, "base_moved", hoursWait);
    const resume = item.state;
    const branch = item.branch;
    const published = isPublished(item);
    const place = await core.ensurePlace(item);
    const { hostId, path } = place;
    const hostName = store.hosts.get(hostId)?.name ?? hostId;
    if (!hostHub.isConnected(hostId)) {
      return this.waiting(itemId, "base_moved", `Host ${hostName} is offline`);
    }
    if (!hostHub.supportsRebase(hostId)) {
      return this.waiting(itemId, "base_moved", `Host ${hostName} cannot update branches yet`);
    }
    const status = await hostHub.request<{ git: unknown }>(hostId, {
      type: "workspace.status",
      path,
      base: onto,
    });
    const git = GitState.parse(status.git);
    if (git.dirty || !git.head) {
      return this.waiting(itemId, "base_moved", "Uncommitted changes are in its worktree");
    }
    // The remote head this update may replace: what the host fetches and builds on (it reports
    // `diverged` instead of building on anything else).
    const lease = this.remote.get(itemId) ?? item.head;
    item = core.putItem(item, {
      state: "refreshing",
      resumeState: resume,
      restoreHead: git.head,
      hostId,
    });
    const restore = () =>
      hostHub.request(hostId, { type: "workspace.restore", path, branch, to: git.head! });
    const result = WorkspaceRebaseResult.parse(
      await hostHub.request(
        hostId,
        {
          type: "workspace.rebase",
          path,
          branch,
          onto,
          // Only its own commits are replayed: those after the base tip it was built on, or,
          // for work seen for the first time, after where it left its base.
          ...((item.baseHead ?? git.mergeBase)
            ? { upstream: (item.baseHead ?? git.mergeBase) as string }
            : {}),
        },
        { timeoutMs: 360_000 },
      ),
    );
    const rest = item.pending.filter((p) => p.event !== "base_moved");
    /** Back to where it stood, with what the update found. */
    const settle = (patch: Partial<AutomationItem>) => {
      const cur = this.item(itemId);
      // It ended meanwhile (its pull request was merged or closed): nothing is written back.
      if (cur.state !== "refreshing") return cur;
      return core.putItem(cur, {
        state: resume,
        resumeState: null,
        restoreHead: null,
        gateStage: null,
        pending: rest,
        ...patch,
      });
    };
    const block = (code: ItemBlockCode, message: string, files: string[] = []) => {
      store.setSetting(settledKey(itemId), { tip: result.base, head: item.head } satisfies Settled);
      settle({ blocked: { code, message: message.slice(0, 300), files: files.slice(0, 50) } });
    };
    if (result.status === "dirty") {
      settle({ pending: item.pending });
      return this.waiting(itemId, "base_moved", "Uncommitted changes are in its worktree");
    }
    if (result.status === "diverged") {
      return block("diverged", "Its branch on the remote and in its worktree have diverged");
    }
    if (result.status === "conflict") {
      return block("conflict", `Conflicts with ${onto}`, result.files);
    }
    // The host follows the base the branch was built on, which is the local one when that has
    // commits the remote lacks. The remote tip that raised this is then dealt with without being
    // the branch's base: it is not raised again, and the item says which base it follows.
    const aside = !!result.remote && result.remote !== result.base;
    const seen = (head: string | null) => {
      if (aside)
        store.setSetting(settledKey(itemId), { tip: result.remote, head } satisfies Settled);
      else store.deleteSetting(settledKey(itemId));
    };
    const asideNote = `Follows the local ${onto}, which differs from the remote`;
    const note = aside ? (item.note ?? asideNote) : item.note === asideNote ? null : item.note;
    if (result.landed) {
      // Everything it has is already in its base. Without a pull request that is landing. With
      // one, the pull request says so itself; a branch reduced to its base is never pushed over it.
      if (result.status === "rebased") await restore();
      if (!item.pullRequest) {
        settle({ baseHead: result.base });
        return this.landed(this.item(itemId));
      }
      if (await this.followPullRequest(this.item(itemId))) return;
      store.setSetting(settledKey(itemId), { tip: result.base, head: item.head } satisfies Settled);
      settle({
        note: `Its commits are already in ${onto}: close its pull request if it has landed`,
      });
      return;
    }
    const updated = { blocked: null, baseHead: result.base, refreshedAt: store.nowIso(), note };
    if (result.status === "current") {
      seen(published ? item.head : result.head);
      settle({ ...updated, ...(published ? {} : { head: result.head }) });
      return;
    }
    // Rebased. Nothing is published until the project's checks pass on the new commits.
    const commands = a.completion.checks ?? project.checks;
    if (commands.length > 0) {
      const raw = await hostHub.request(
        hostId,
        { type: "checks.run", sessionId: item.sessionId ?? item.id, path, commands },
        { timeoutMs: CHECKS_TIMEOUT_MS, commandId: `upd_${item.id}_${result.head.slice(0, 12)}` },
      );
      const failing = ChecksResult.parse(raw).results.filter((r) => r.exitCode !== 0);
      if (failing.length > 0) {
        const fixes = this.item(itemId).fixes;
        const full = this.hooks.pace(a);
        if (automationWork(a).reactions.checksFailed === "fix" && fixes < MAX_FIXES && full) {
          // The fix would take a slot that is not free: the update is put back and tried again
          // at the project's pace.
          await restore();
          settle({ pending: item.pending, refreshedAt: store.nowIso() });
          return this.waiting(itemId, "base_moved", `Its checks fail after the update: ${full}`);
        }
        if (automationWork(a).reactions.checksFailed === "fix" && fixes < MAX_FIXES) {
          // The fix stage takes over the rewritten branch; it is put back if the fix fails.
          settle({ restoreHead: git.head });
          await this.startFix(itemId, {
            cause: `it was rebased onto the new \`${onto}\``,
            failures: failing
              .map((r) => `$ ${r.command}\n(exit ${r.exitCode ?? "unknown"})\n${r.outputTail}`)
              .join("\n\n")
              .slice(0, 12_000),
            base: result.base,
            lease: published ? lease : null,
          });
          return;
        }
        await restore();
        return block("checks_failed", `After updating from ${onto}, ${failing[0]!.command} fails`);
      }
    }
    if (published) {
      // What an update publishes is the item's whole change again: never over a protected path
      // (work that was taken over was not checked before).
      const hits = await core.protectedHits(project, hostId, path, onto);
      if (hits.length > 0) {
        await restore();
        return block("protected", `Touches protected paths (${hits.slice(0, 3).join(", ")})`);
      }
      // The checks may have run for a long time: publish only what is still open and waiting,
      // and only if the project still allows it.
      const ended =
        this.item(itemId).state !== "refreshing" ||
        (item.pullRequest !== null && (await this.followPullRequest(this.item(itemId))));
      // Someone started working in the worktree while the checks ran: nothing is pushed
      // from under them.
      // (The hours may have closed while the checks ran.)
      const busy = ended
        ? null
        : !core.mayPublish(item)
          ? NOT_ALLOWED
          : (core.publishWait(item) ?? core.occupied(item));
      if (busy) {
        await restore();
        settle({ pending: item.pending, gateStage: item.gateStage });
        return this.waiting(itemId, "base_moved", busy);
      }
      if (ended || this.item(itemId).state !== "refreshing") {
        await restore().catch((err) =>
          this.ctx.log.warn({ err: String(err), itemId }, "automation item restore failed"),
        );
        return;
      }
      try {
        await hostHub.request(
          hostId,
          { type: "workspace.push", path, branch, ...(lease ? { lease } : {}) },
          { timeoutMs: 180_000 },
        );
      } catch (err) {
        await restore();
        return block("diverged", `The updated branch was not pushed: ${shortError(err).message}`);
      }
      store.setSetting(checkedKey(itemId, "pushedAt"), store.nowIso());
      this.remote.set(itemId, result.head);
    }
    seen(result.head);
    settle({
      ...updated,
      head: result.head,
      ...(published ? { checks: PENDING_CHECKS, pending: [] } : {}),
    });
  }

  /** Updates a restart interrupted are put back once their host is connected again. */
  async recover(): Promise<void> {
    for (const item of this.ctx.store.automationItems.list("state = 'refreshing'")) {
      if (this.working.has(item.id)) continue;
      await this.abandonRefresh(item.id, "PiFi restarted").catch(() => {});
    }
  }

  /**
   * An update could not finish: the branch goes back as it was, and the event stays pending.
   * While its host is away the item stays as it is, with its restore point, for a later try.
   */
  async abandonRefresh(itemId: string, reason: string): Promise<void> {
    const { store, hostHub } = this.ctx;
    const item = store.automationItems.get(itemId);
    if (item?.state !== "refreshing") return;
    const place = this.core.placeOf(item);
    const back = {
      state: item.resumeState ?? standingState(item),
      resumeState: null,
      restoreHead: null,
      refreshedAt: store.nowIso(),
    };
    if (item.restoreHead && place && item.branch) {
      if (!hostHub.isConnected(place.hostId)) return;
      try {
        await hostHub.request(place.hostId, {
          type: "workspace.restore",
          path: place.path,
          branch: item.branch,
          to: item.restoreHead,
        });
      } catch (err) {
        if (!hostHub.isConnected(place.hostId)) return;
        // It cannot be put back (uncommitted changes are in the way): that needs you.
        this.ctx.log.warn({ err: String(err), itemId }, "automation item restore failed");
        store.setSetting(settledKey(itemId), { tip: null, head: item.head } satisfies Settled);
        this.core.putItem(this.item(itemId), {
          ...back,
          pending: item.pending.filter((p) => p.event !== "base_moved"),
          blocked: {
            code: "diverged",
            message:
              `An update did not finish and its worktree could not be put back: ${shortError(err).message}`.slice(
                0,
                300,
              ),
            files: [],
          },
        });
        return;
      }
    }
    this.core.putItem(this.item(itemId), back);
    this.waiting(itemId, "base_moved", `The last update did not finish: ${reason}`.slice(0, 300));
  }

  // ---- the fix stage ---------------------------------------------------------------------

  /** An agent makes failing checks pass, in the item's workspace; delivery publishes the result. */
  async startFix(itemId: string, info: FixInfo, pastGate = false): Promise<void> {
    try {
      await this.startFixOnce(itemId, info, pastGate);
    } catch (err) {
      await this.fixFailed(itemId, shortError(err).message);
    }
  }

  private async startFixOnce(itemId: string, info: FixInfo, pastGate: boolean): Promise<void> {
    const { store } = this.ctx;
    const { core } = this;
    const item = this.item(itemId);
    if (!STANDING.includes(item.state) || !item.branch) return;
    const a = store.automations.require(item.automationId);
    store.setSetting(fixKey(itemId), info);
    // One writer per worktree. A fix that follows an update runs inside it and already holds it.
    const taken = pastGate || info.base === null ? core.occupied(item) : null;
    if (taken) {
      if (info.base !== null) return void (await this.fixFailed(itemId, taken));
      this.addPending(item, "checks_failed");
      return this.waiting(itemId, "checks_failed", taken);
    }
    if (!pastGate && item.gateStage !== "fix" && core.gated(a, "fix")) {
      core.ask(item, "fix", {
        body: `${info.cause ? `After ${info.cause}, its` : "Its"} checks fail. Let the agent fix them?`,
        patch: { resumeState: item.state },
      });
      return;
    }
    const place = await core.ensurePlace(item);
    const spec: TaskSpec = {
      title: `Fix checks: ${item.title}`.slice(0, 300),
      objective: fixPrompt({
        title: item.title,
        branch: item.branch,
        cause: info.cause,
        failures: info.failures,
        rerunAllowed: core.publishWait(item) === null,
      }),
      acceptanceCriteria: [],
      priority: a.template.priority,
      continuation: a.continuation.enabled ? a.continuation : FIX_CONTINUATION(item.branch),
      completion: { checks: a.completion.checks, requireHumanReview: true },
      stage: "fix",
    };
    store.tx(() => {
      const cur = this.item(itemId);
      const task = cur.taskId ? store.tasks.get(cur.taskId) : undefined;
      let ids = { taskId: cur.taskId, occurrenceId: cur.occurrenceId };
      if (task && task.state !== "canceled") core.readyTask(task, spec);
      else {
        if (!place.workspaceId) throw new PiFiError("conflict", "The worktree is gone");
        const made = core.createItemTask(a, cur, spec, {
          hostId: place.hostId,
          workspace: { mode: "existing", workspaceId: place.workspaceId },
        });
        ids = { taskId: made.task.id, occurrenceId: made.occurrenceId };
      }
      core.putItem(cur, {
        ...ids,
        state: "running",
        stage: "fix",
        resumeState: cur.resumeState ?? cur.state,
        gateStage: null,
        // A fix that does not make it is put back: after an update to before the update, else
        // to what is published, so its commits are never published by a later update.
        restoreHead: cur.restoreHead ?? (isPublished(cur) ? cur.head : null),
        fixes: cur.fixes + 1,
        hostId: place.hostId,
        pending: cur.pending.filter((p) => p.event !== "checks_failed"),
        blocked: null,
        note: null,
      });
    });
    getService(this.ctx, "dispatcher")?.schedule();
  }

  /** The fix did not make it: the branch goes back to how it was published, and it needs you. */
  async fixFailed(itemId: string, reason: string): Promise<void> {
    const { store, hostHub } = this.ctx;
    const item = store.automationItems.get(itemId);
    if (!item || isTerminal(item.state)) return;
    const info = store.getSetting<FixInfo | null>(fixKey(itemId), null);
    const place = this.core.placeOf(item);
    if (item.restoreHead && place && item.branch) {
      await hostHub
        .request(place.hostId, {
          type: "workspace.restore",
          path: place.path,
          branch: item.branch,
          to: item.restoreHead,
        })
        .catch((err) =>
          this.ctx.log.warn({ err: String(err), itemId }, "automation item restore failed"),
        );
    }
    store.deleteSetting(fixKey(itemId));
    const cur = this.item(itemId);
    if (isTerminal(cur.state)) return;
    store.setSetting(settledKey(itemId), { tip: info?.base ?? null, head: cur.head });
    this.core.putItem(cur, {
      state: cur.resumeState ?? standingState(cur),
      resumeState: null,
      restoreHead: null,
      decisionId: null,
      gateStage: null,
      pending: cur.pending.filter((p) => p.event !== "base_moved" || !info?.base),
      blocked: {
        code: "fix_failed",
        message:
          `${info?.base ? "Not updated from its base: its" : "Its"} checks still fail (${reason})`.slice(
            0,
            300,
          ),
        files: [],
      },
    });
  }
}
