import { basename } from "node:path";
import {
  type Checkout,
  type EventEnvelope,
  PiFiError,
  type Project,
  type Session,
  type Workspace,
  workspaceLanded,
} from "@pifi/protocol";
import type { CoordinatorContext } from "./context.js";
import { requireService } from "./services.js";
import { sessionLifecycleSettings } from "./session-retention.js";
import { archiveSession } from "./sessions/control.js";
import { createSession } from "./sessions/service.js";
import type { Store } from "./store.js";
import { canWorkOnProject, requireWorkProject } from "./work-projects.js";
import {
  refreshCheckoutWorkspaces,
  refreshWorkspaceStatus,
  removeWorkspace,
  worktreeDirOf,
} from "./workspaces.js";

/** On-connect rescans in flight at once. */
const RESCAN_CONCURRENCY = 2;

/** A landed worktree must look landed this long before it is removed. */
export const LANDED_GRACE_MS = 10 * 60_000;

const BUSY: Session["runtime"][] = ["starting", "running", "waiting_input"];
const LIVE: Session["runtime"][] = ["starting", "idle", "running", "waiting_input"];

const ensuredKey = (id: string) => `ensuredSession:${id}`;
/** `{ at, head }`: when the worktree was first seen landed, at which HEAD. */
const landedKey = (id: string) => `landed:${id}`;
/** A bare time, from coordinators before the head was kept: read only to migrate. */
const legacyLandedKey = (id: string) => `landedAt:${id}`;

/**
 * A backend preview's copy of the real backend's data (`scripts/preview-seed.mjs` sets it): its
 * worktrees are the real ones, so it never removes any, whatever the configuration says.
 */
export const PREVIEW_INERT_SETTING = "previewInert";

function previewInert(store: Store): boolean {
  return store.getSetting<unknown>(PREVIEW_INERT_SETTING, false) === true;
}

/** `path` is `dir` or below it. */
function within(path: string, dir: string): boolean {
  const d = dir.replace(/\/+$/, "");
  return path === d || path.startsWith(`${d}/`);
}

/** The longest `landedNote` a workspace stores. */
const NOTE_MAX = 200;

/**
 * Per-project workspace rules: keep one session in every worktree (`ensureSessions`) and remove
 * landed worktrees (`removeLanded`, or the global setting, unless `keepLanded`). Both are off
 * unless opted in.
 */
export class WorkspaceLifecycleService {
  private timer: NodeJS.Timeout | null = null;
  /** A tick is queued or running (another one is skipped). */
  private ticking = false;
  /** Ticks and remove-landed runs, one after the other: never two on one workspace at once. */
  private chain: Promise<unknown> = Promise.resolve();
  /** `${sessionId}\n${cwd}` already checked for an unknown worktree (per process). */
  private readonly checked = new Set<string>();
  /** Checkouts with a rescan in flight. */
  private readonly rescanning = new Set<string>();
  /** Why each landed worktree was last kept, so the reason is logged once per change. */
  private readonly keptFor = new Map<string, string>();
  private readonly onEvent = (ev: EventEnvelope) => {
    if (ev.type === "session.updated") this.noteSession(ev.data as Session);
  };

  constructor(
    private readonly ctx: CoordinatorContext,
    private readonly opts: { tickMs: number },
  ) {}

  /** Checkouts waiting for an on-connect rescan, and how many run now. */
  private readonly queued: Checkout[] = [];
  private active = 0;

  /**
   * A host (re)connected: rescan its checkouts, so a moved default branch or new worktree is seen.
   * Every host reconnects together after a coordinator restart, so the rescans queue and run a
   * few at a time instead of all at once.
   */
  private readonly onHostConnected = ({ hostId }: { hostId: string }) => {
    for (const checkout of this.ctx.store.checkouts.list("host_id = ?", [hostId])) {
      if (this.rescanning.has(checkout.id) || !canWorkOnProject(this.ctx, checkout.projectId)) {
        continue;
      }
      this.rescanning.add(checkout.id);
      this.queued.push(checkout);
    }
    this.drain();
  };

  private drain(): void {
    while (this.active < RESCAN_CONCURRENCY && this.queued.length > 0) {
      const checkout = this.queued.shift()!;
      if (!this.ctx.hostHub.isConnected(checkout.hostId)) {
        this.rescanning.delete(checkout.id);
        continue;
      }
      this.active++;
      void refreshCheckoutWorkspaces(this.ctx, checkout, { refreshDefault: true })
        .catch((err) => {
          this.ctx.log.debug({ err, checkoutId: checkout.id }, "workspace discovery failed");
        })
        .finally(() => {
          this.rescanning.delete(checkout.id);
          this.active--;
          this.drain();
        });
    }
  }

  start(): void {
    this.ctx.hub.on("event", this.onEvent);
    // Background rescans (on connect, on the timer) are off together.
    if (this.opts.tickMs <= 0) return;
    this.ctx.hub.on("host.connected", this.onHostConnected);
    this.timer = setInterval(() => void this.tick(), this.opts.tickMs);
    this.timer.unref();
  }

  stop(): void {
    this.ctx.hub.off("event", this.onEvent);
    this.ctx.hub.off("host.connected", this.onHostConnected);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const checkout of this.queued.splice(0)) this.rescanning.delete(checkout.id);
  }

  /** A hand-started session below the main checkout, in a folder that is no known worktree: rescan once. */
  private noteSession(s: Session): void {
    const { store, hostHub } = this.ctx;
    if (s?.archivedAt !== null || s.provenance !== "imported" || !s.cwd || !s.workspaceId) return;
    const ws = store.workspaces.get(s.workspaceId);
    if (!ws || ws.archivedAt || ws.provenance !== "main" || s.cwd === ws.path) return;
    const key = `${s.id}\n${s.cwd}`;
    if (this.checked.has(key)) return;
    const checkout = store.checkouts.get(ws.checkoutId);
    if (!checkout || !hostHub.isConnected(checkout.hostId) || this.rescanning.has(checkout.id)) {
      return;
    }
    this.checked.add(key);
    this.rescanning.add(checkout.id);
    void refreshCheckoutWorkspaces(this.ctx, checkout)
      .catch((err) => {
        this.checked.delete(key);
        this.ctx.log.warn({ err, checkoutId: checkout.id }, "workspace discovery failed");
      })
      .finally(() => this.rescanning.delete(checkout.id));
  }

  /** Run `fn` after every tick and remove-landed run queued before it. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  async tick(now?: number): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.exclusive(() => this.runTick(now ?? this.ctx.store.now().getTime()));
    } finally {
      this.ticking = false;
    }
  }

  private async runTick(now: number): Promise<void> {
    const { store } = this.ctx;
    const global = sessionLifecycleSettings(store).removeLandedWorktrees;
    for (const p of store.projects.list()) {
      const removeLanded = !previewInert(store) && !p.keepLanded && (p.removeLanded || global);
      // A worktree this project no longer removes is not "kept" for a reason any more.
      if (!removeLanded) this.clearNotes(p.id);
      if (!p.ensureSessions && !removeLanded) continue;
      for (const checkout of store.checkouts.list("project_id = ?", [p.id])) {
        if (!canWorkOnProject(this.ctx, p.id)) break;
        if (!this.ctx.hostHub.isConnected(checkout.hostId)) continue;
        try {
          await refreshCheckoutWorkspaces(this.ctx, checkout, { refreshDefault: true });
        } catch (err) {
          this.ctx.log.warn({ err, checkoutId: checkout.id }, "workspace discovery failed");
          continue;
        }
        const workspaces = () =>
          store.workspaces
            .list("checkout_id = ? AND archived_at IS NULL", [checkout.id])
            .filter((w) => w.provenance !== "main");
        if (removeLanded) {
          for (const w of workspaces()) await this.removeIfLanded(p, checkout, w, now);
        }
        if (p.ensureSessions) {
          for (const w of workspaces()) await this.ensureSession(p, w, now);
        }
      }
    }
  }

  private sessionsOf(w: Workspace): Session[] {
    return this.ctx.store.sessions
      .list("archived_at IS NULL", [])
      .filter((s) => s.hostId === w.hostId && (s.workspaceId === w.id || s.cwd === w.path));
  }

  /** Store why a landed worktree is kept (null: it is not, or no longer). */
  private setNote(w: Workspace, note: string | null): void {
    const { store } = this.ctx;
    store.tx(() => {
      const cur = store.workspaces.get(w.id);
      if (!cur || (cur.landedNote ?? null) === note) return;
      store.putWorkspace({ ...cur, landedNote: note });
    });
  }

  private clearNotes(projectId: string): void {
    for (const w of this.ctx.store.workspaces.list("project_id = ? AND archived_at IS NULL", [
      projectId,
    ])) {
      if (w.landedNote) this.setNote(w, null);
    }
  }

  /**
   * Remove the worktree when its branch has landed (a merged pull request at its tip, or, for a
   * worktree PiFi made or one in the worktree folder, its tip in the base on origin) and stayed
   * that way, unchanged, for the grace; `force` skips the grace only. Nothing is archived until
   * the host can check the worktree and reports nobody working in it. Returns whether it was
   * removed.
   */
  private async removeIfLanded(
    p: Project,
    checkout: Checkout,
    w: Workspace,
    now: number,
    force = false,
  ): Promise<boolean> {
    const { store, log } = this.ctx;
    if (previewInert(store)) return false;
    if (!w.branch || !canWorkOnProject(this.ctx, w.projectId)) return false;
    // A subagent's worktree belongs to the session that made it.
    if (basename(w.path).startsWith("subagent-")) return false;
    // A host that cannot report who works in the worktree, or guard its HEAD, keeps it (and
    // cannot tell whether it landed, so every worktree on it is kept).
    if (!this.ctx.hostHub.supportsWorkspaceLanded(w.hostId)) {
      if (!this.ctx.hostHub.isConnected(w.hostId)) return false;
      // Not known to have landed: no note.
      return this.keep(w, "host lacks workspace.landed.v1", {}, false);
    }
    const notLanded = () => {
      this.keptFor.delete(w.id);
      store.deleteSetting(landedKey(w.id));
      store.deleteSetting(legacyLandedKey(w.id));
      this.setNote(w, null);
      return false;
    };
    let head: string | undefined;
    let dirty = true;
    let byGit = false;
    try {
      // Who works in the worktree is asked only once it has stayed landed for the grace.
      const fresh = await refreshWorkspaceStatus(this.ctx, w, { landed: true });
      head = fresh.git.head;
      dirty = fresh.git.dirty;
      byGit = fresh.git.landed === true;
    } catch (err) {
      log.warn({ err, workspaceId: w.id }, "landed check: status failed");
      return notLanded();
    }
    if (dirty || !head) return notLanded();
    // Git alone (no pull request) counts only for worktrees made for branches: PiFi's own, or
    // those in the worktree folder, never a checkout someone keeps elsewhere.
    const gitCounts =
      w.provenance === "managed" ||
      within(w.path, `${checkout.path}/.worktrees`) ||
      within(w.path, `${checkout.path}/${worktreeDirOf(p)}`);
    const byGitOnly = byGit && gitCounts;
    let byPr = false;
    let prNumber: number | undefined;
    if (!byGitOnly) {
      try {
        const snapshot = (await requireService(this.ctx, "github").refresh(w.id)).snapshot;
        const pr = snapshot?.status === "ready" ? snapshot.pullRequest : null;
        byPr = pr?.state === "MERGED" && head === pr.headRefOid;
        prNumber = pr?.number;
      } catch (err) {
        log.debug({ err, workspaceId: w.id }, "landed check: GitHub unavailable");
      }
    }
    if (!byGitOnly && !byPr) return notLanded();
    if (!canWorkOnProject(this.ctx, w.projectId)) return false;
    if (!force) {
      let seen = store.getSetting<{ at: number; head: string } | null>(landedKey(w.id), null);
      if (seen === null) {
        // The old time was kept only for a merged pull request at the head it still has.
        const legacy = store.getSetting<number | null>(legacyLandedKey(w.id), null);
        if (typeof legacy === "number" && byPr) {
          seen = { at: legacy, head };
          store.setSetting(landedKey(w.id), seen);
        }
        store.deleteSetting(legacyLandedKey(w.id));
      }
      if (seen === null || seen.head !== head) {
        store.setSetting(landedKey(w.id), { at: now, head });
        return false;
      }
      if (now - seen.at < LANDED_GRACE_MS) return false;
    }
    const sessions = this.sessionsOf(w);
    const busy = sessions.find((s) => BUSY.includes(s.runtime));
    if (busy) return this.keep(w, "session running", { sessionId: busy.id });
    // A Pi the user started is theirs: never remove its worktree from under it.
    const external = sessions.find((s) => s.external && LIVE.includes(s.runtime));
    if (external) return this.keep(w, "external session", { sessionId: external.id });
    // A task's session belongs to its run: the dispatcher, not this rule, ends it.
    const task = sessions.find((s) => s.taskId !== null);
    if (task) return this.keep(w, "task session", { sessionId: task.id, taskId: task.taskId });
    let inUse: string | null | undefined;
    try {
      const fresh = await refreshWorkspaceStatus(this.ctx, w, { landed: true, inUse: true });
      if (fresh.git.head !== head || fresh.git.dirty) return notLanded();
      inUse = fresh.inUse;
    } catch (err) {
      log.warn({ err, workspaceId: w.id }, "landed check: status failed");
      return notLanded();
    }
    // Someone works in it, or the host could not tell: keep it, and its sessions, for now.
    if (inUse !== null) {
      return this.keep(w, "in use", { inUse: inUse ?? "unknown" }, true, inUse ?? undefined);
    }
    this.keptFor.delete(w.id);
    try {
      for (const s of sessions) {
        if (!canWorkOnProject(this.ctx, w.projectId)) return false;
        await archiveSession(this.ctx, s.id);
      }
      if (!canWorkOnProject(this.ctx, w.projectId)) return false;
      await removeWorkspace(this.ctx, w.id, {
        // Without a merged pull request at the tip, the host checks the branch is in the base.
        force: { dirty: false, unmerged: byPr },
        deleteBranch: true,
        checkInUse: true,
        expectHead: head,
        beforeSend: () => {
          requireWorkProject(this.ctx, w.projectId);
        },
      });
      this.setNote(w, null);
      log.info(
        { workspaceId: w.id, branch: w.branch, pr: prNumber, byGit: byGitOnly },
        "removed landed workspace",
      );
      return true;
    } catch (err) {
      const code = (err as { code?: string }).code;
      // A program is working in it, or its HEAD moved: it stays.
      if (code === "conflict") {
        const detail = (err as Error).message;
        return this.keep(w, "removal refused", { detail }, true, detail);
      }
      // A person may have removed it first: normal.
      log[code === "not_found" ? "debug" : "warn"](
        { err, workspaceId: w.id },
        "could not remove landed workspace",
      );
      return false;
    }
  }

  /**
   * Keep a worktree that would otherwise be removed, logging the reason when it changes. With
   * `landed`, the reason (and `more`, such as who works in it) is shown on the workspace as
   * `landedNote`.
   */
  private keep(
    w: Workspace,
    reason: string,
    detail: Record<string, unknown> = {},
    landed = true,
    more?: string,
  ): false {
    if (landed) {
      const note = `Landed; kept: ${reason}${more ? ` (${more})` : ""}`;
      this.setNote(w, note.length > NOTE_MAX ? `${note.slice(0, NOTE_MAX - 1)}…` : note);
    }
    if (this.keptFor.get(w.id) !== reason) {
      this.keptFor.set(w.id, reason);
      this.ctx.log.info(
        { workspaceId: w.id, path: w.path, branch: w.branch, reason, ...detail },
        "landed removal: kept workspace",
      );
    }
    return false;
  }

  /**
   * Remove every landed worktree now, without the grace (a running session, uncommitted changes or
   * a program working in the worktree still keep it). One project, or all but those that keep
   * their landed worktrees.
   */
  removeLandedNow(
    projectId?: string,
  ): Promise<{ workspaceId: string; project: string; branch: string }[]> {
    if (previewInert(this.ctx.store)) {
      return Promise.reject(
        new PiFiError("conflict", "A preview's copy of the data removes no worktrees"),
      );
    }
    return this.exclusive(() => this.runRemoveLandedNow(projectId));
  }

  private async runRemoveLandedNow(
    projectId?: string,
  ): Promise<{ workspaceId: string; project: string; branch: string }[]> {
    const { store } = this.ctx;
    const removed: { workspaceId: string; project: string; branch: string }[] = [];
    const now = store.now().getTime();
    // A project that never removes its landed worktrees is left out unless named.
    const projects = projectId
      ? [store.projects.get(projectId)].filter((p): p is Project => p !== undefined)
      : store.projects.list().filter((p) => !p.keepLanded);
    for (const p of projects) {
      for (const checkout of store.checkouts.list("project_id = ?", [p.id])) {
        if (!canWorkOnProject(this.ctx, p.id)) break;
        if (!this.ctx.hostHub.isConnected(checkout.hostId)) continue;
        try {
          await refreshCheckoutWorkspaces(this.ctx, checkout, { refreshDefault: true });
        } catch (err) {
          this.ctx.log.warn({ err, checkoutId: checkout.id }, "workspace discovery failed");
          continue;
        }
        const workspaces = store.workspaces
          .list("checkout_id = ? AND archived_at IS NULL", [checkout.id])
          .filter((w) => w.provenance !== "main");
        for (const w of workspaces) {
          if (await this.removeIfLanded(p, checkout, w, now, true)) {
            removed.push({ workspaceId: w.id, project: p.name, branch: w.branch ?? "" });
          }
        }
      }
    }
    return removed;
  }

  private async ensureSession(p: Project, w: Workspace, now: number): Promise<void> {
    const { store, log } = this.ctx;
    const current = store.workspaces.get(w.id);
    if (!current || current.archivedAt || !canWorkOnProject(this.ctx, p.id)) return;
    if (store.getSetting<number | null>(ensuredKey(w.id), null) !== null) return;
    if (workspaceLanded(current)) return;
    if (this.sessionsOf(current).length > 0) {
      store.setSetting(ensuredKey(w.id), now);
      return;
    }
    try {
      createSession(this.ctx, {
        projectId: p.id,
        workspace: { existingId: current.id },
        prompt: "",
        title: current.branch ?? basename(current.path),
      });
      store.setSetting(ensuredKey(w.id), now);
    } catch (err) {
      log.warn({ err, workspaceId: w.id }, "could not start a session for the worktree");
    }
  }
}
