import {
  type AutomationItem,
  CreatedPullRequest,
  deliveryOf,
  GitState,
  renderPreviewUrl,
  WorkspacePushResult,
} from "@pifi/protocol";
import { shortError } from "../../tasks/common.js";
import {
  checkedKey,
  type FixInfo,
  fixKey,
  type ItemCore,
  isPublished,
  NOT_ALLOWED,
  ontoOf,
  standingState,
} from "./core.js";
import { type Outcome, parseOutcome, parsePullRequestText } from "./pure.js";

/**
 * The deliver stage: publish an item's committed work as far as its level allows. PiFi publishes,
 * not the agent: the host pushes with its own credentials, and the pull request is opened through
 * the repository connection.
 */
export class Delivery {
  private working = new Set<string>();

  constructor(
    private readonly core: ItemCore,
    private readonly hooks: { fixFailed(itemId: string, reason: string): Promise<void> },
  ) {}

  /** Publish an item in `delivering`. Safe to run again. */
  async deliver(itemId: string): Promise<void> {
    if (this.working.has(itemId)) return;
    this.working.add(itemId);
    try {
      await this.deliverOnce(itemId);
    } catch (err) {
      // A host that went away (a restart, a sleeping laptop) is not a failure: the item stays
      // in `delivering` and a later tick publishes it.
      const item = this.core.ctx.store.automationItems.get(itemId);
      const place = item ? this.core.placeOf(item) : null;
      if (place && !this.core.ctx.hostHub.isConnected(place.hostId)) return;
      await this.stop(itemId, shortError(err).message.slice(0, 500));
    } finally {
      this.working.delete(itemId);
    }
  }

  private finish(itemId: string, patch: Partial<AutomationItem>): void {
    const cur = this.core.ctx.store.automationItems.get(itemId);
    if (cur?.state === "delivering") this.core.putItem(cur, { waitReason: null, ...patch });
  }

  /** It could not be published: a fix goes back to how the branch was, anything else needs you. */
  private async stop(itemId: string, note: string, patch: Partial<AutomationItem> = {}) {
    const { store } = this.core.ctx;
    if (store.getSetting<FixInfo | null>(fixKey(itemId), null)) {
      // It leaves delivering: what it waited for no longer applies.
      const cur = store.automationItems.get(itemId);
      if (cur?.waitReason) this.core.putItem(cur, { waitReason: null });
      await this.hooks.fixFailed(itemId, note);
      return;
    }
    this.finish(itemId, { ...patch, state: "needs_you", note });
  }

  private async deliverOnce(itemId: string): Promise<void> {
    const { core } = this;
    const { store, hostHub } = core.ctx;
    const item = store.automationItems.get(itemId);
    if (item?.state !== "delivering" || !item.branch || store.dispatchPaused) return;
    const place = core.placeOf(item);
    if (!place) return this.stop(itemId, "The worktree is gone");
    const { hostId, path } = place;
    // Held for publish hours: nothing to look at again until they open (a worktree you touch
    // meanwhile is judged then, not every minute).
    if (item.waitReason?.code === "outside_publish_hours") {
      const still = core.publishWait(item);
      if (still) {
        if (still !== item.waitReason.message) {
          core.putItem(item, { waitReason: { code: "outside_publish_hours", message: still } });
        }
        return;
      }
    }
    if (!hostHub.isConnected(hostId)) return;
    const task = item.taskId ? store.tasks.get(item.taskId) : undefined;
    const session = task?.sessionId ? store.sessions.get(task.sessionId) : undefined;
    const project = store.projects.require(item.projectId);
    const delivery = deliveryOf(project);
    const outcome: Outcome = parseOutcome(session?.lastAssistantText ?? null) ?? "implemented";
    const onto = ontoOf(item);
    const published = isPublished(item);
    const fix = store.getSetting<FixInfo | null>(fixKey(itemId), null);

    const status = await hostHub.request<{ git: unknown }>(hostId, {
      type: "workspace.status",
      path,
      base: onto,
    });
    const git = GitState.parse(status.git);
    if (git.dirty) return this.stop(itemId, "Uncommitted changes were left in the worktree");
    if (!published && !fix && (!git.unmerged || outcome === "no_change")) {
      return this.finish(itemId, { state: "no_change" });
    }
    if (outcome === "plan") return this.stop(itemId, "Stopped before finishing: see the session");

    /** Every successful end: a fix that followed an update completes that update. */
    const done = (patch: Partial<AutomationItem>) => {
      store.deleteSetting(fixKey(itemId));
      this.finish(itemId, {
        resumeState: null,
        // Where the branch left its base (or the work it is stacked on) is remembered from the
        // first time it is seen: a later update replays only what came after it.
        ...(!item.baseHead && git.mergeBase ? { baseHead: git.mergeBase } : {}),
        ...(fix
          ? {
              restoreHead: null,
              blocked: null,
              ...(fix.base ? { baseHead: fix.base, refreshedAt: store.nowIso() } : {}),
            }
          : {}),
        ...patch,
      });
    };
    const committed: Partial<AutomationItem> = published
      ? {}
      : { reached: "commit", head: git.head ?? null };
    if (published && outcome === "no_change" && !fix) {
      return done({ state: standingState(item) });
    }

    // Every push is checked against the project's protected paths: the whole change the first
    // time, and afterwards the commits added since what was published (a fix, requested changes).
    const hits = await core.protectedHits(project, hostId, path, published ? item.head : onto);
    if (hits.length > 0) {
      const note = `Touches protected paths (${hits.slice(0, 3).join(", ")}): not published`;
      if (published) return this.stop(itemId, note);
      return done({ ...committed, state: "committed", note });
    }
    // The level is read now, not as it was when the item started.
    const level = core.allowedLevel(item);
    if (level !== "push" && level !== "pr") {
      const lowered = level !== item.level ? `Not published: ${NOT_ALLOWED.toLowerCase()}` : null;
      // New commits on work that is already published stay local; a fix is put back.
      if (published && fix) return this.stop(itemId, lowered ?? NOT_ALLOWED);
      return done({
        ...committed,
        state: published ? standingState(item) : "committed",
        ...(lowered ? { note: lowered } : {}),
      });
    }
    // Everything past here is visible on the git provider: it waits for the project's publish
    // hours, and the item stays here until they open (the engine looks at it again each tick).
    const publishWait = core.publishWait(item);
    if (publishWait) {
      if (item.waitReason?.message !== publishWait) {
        core.putItem(item, {
          waitReason: { code: "outside_publish_hours", message: publishWait },
        });
      }
      return;
    }
    if (!hostHub.supportsPush(hostId)) {
      const name = store.hosts.get(hostId)?.name ?? hostId;
      return done({
        ...committed,
        state: published ? standingState(item) : "committed",
        note: `Host ${name} cannot push: update PiFi on it`,
      });
    }
    // A plain push only ever adds commits. After an update rewrote the branch (a fix that follows
    // one), it replaces exactly the remote head that update was built on, and nothing else.
    let pushed: WorkspacePushResult;
    try {
      pushed = WorkspacePushResult.parse(
        await hostHub.request(
          hostId,
          {
            type: "workspace.push",
            path,
            branch: item.branch,
            ...(fix?.lease ? { lease: fix.lease } : {}),
            // A branch published for the first time must be new on the remote.
            ...(!published && !fix?.lease && hostHub.supportsRebase(hostId)
              ? { absent: true }
              : {}),
          },
          { timeoutMs: 180_000 },
        ),
      );
    } catch (err) {
      return this.stop(itemId, `Push failed: ${shortError(err).message}`.slice(0, 500), committed);
    }
    store.setSetting(checkedKey(itemId, "pushedAt"), store.nowIso());
    const afterPush: Partial<AutomationItem> = {
      reached: item.reached === "pr" ? "pr" : "push",
      head: pushed.head,
      hostId,
      previewUrl: delivery.previewUrl ? renderPreviewUrl(delivery.previewUrl, item.branch) : null,
      checks: { state: "pending", total: 0, failing: 0, url: null, checkedAt: null },
      pending: item.pending.filter((p) => p.event !== "checks_failed"),
      note: null,
    };
    if (item.pullRequest) return done({ ...afterPush, state: "pr_open" });
    if (level !== "pr") return done({ ...afterPush, state: "pushed" });

    const repo = core.repository(project);
    if (!repo?.provider.createPullRequest) {
      return done({
        ...afterPush,
        state: "pushed",
        note: "Pull request not opened: this project has no repository connection",
      });
    }
    const text = parsePullRequestText(session?.lastAssistantText ?? null);
    const s = item.subject;
    const numbers = s.kind === "issue" ? [s.number, ...s.also.map((x) => x.number)] : [];
    try {
      const pr = CreatedPullRequest.parse(
        await repo.provider.createPullRequest(repo.connectionId, {
          repository: repo.repository,
          head: item.branch,
          base: onto ?? "",
          title: text.title ?? item.title,
          body: text.body,
          // How "this closes that issue" is written is the provider's to know.
          ...(numbers.length > 0 ? { closes: numbers } : {}),
          draft: delivery.draft,
        }),
      );
      return done({
        ...afterPush,
        state: "pr_open",
        reached: "pr",
        pullRequest: { number: pr.number, url: pr.url, draft: pr.draft },
      });
    } catch (err) {
      return done({
        ...afterPush,
        state: "pushed",
        note: `Pull request not opened: ${shortError(err).message}`.slice(0, 500),
      });
    }
  }
}
