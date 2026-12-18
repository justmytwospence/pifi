// @module-tag slow
import type { GitState, HostCommand, Session } from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireService } from "../src/index.js";
import { LANDED_GRACE_MS } from "../src/workspace-lifecycle.js";
import { until } from "./helpers.js";
import { commandsOf, type Harness, ROOT, setupHarness } from "./task-helpers.js";

const WT = `${ROOT}/.worktrees/feat-x`;
const HEAD = "a".repeat(40);

function worktree(path: string, branch: string, provenance: "main" | "discovered" | "managed") {
  return {
    path,
    head: HEAD,
    branch: `refs/heads/${branch}`,
    bare: false,
    detached: false,
    locked: false,
    prunable: false,
    provenance,
    git: null,
  };
}

let h: Harness;
let trees: ReturnType<typeof worktree>[];
let status: GitState;
let pr: { state: "OPEN" | "MERGED"; headRefOid: string } | null;
/** What the host answers for `inUse` (undefined: it leaves the field out). */
let inUse: string | null | undefined;

beforeEach(async () => {
  h = await setupHarness();
  trees = [worktree(ROOT, "main", "main"), worktree(WT, "feat/x", "discovered")];
  status = { dirty: false, changedFiles: 0, ahead: 0, behind: 0, unmerged: true, head: HEAD };
  pr = null;
  inUse = null;
  h.override = (cmd: HostCommand) => {
    if (cmd.type === "workspace.discover") return trees;
    if (cmd.type === "workspace.status") {
      return {
        path: cmd.path,
        git: status,
        ...(cmd.inUse && inUse !== undefined ? { inUse } : {}),
      };
    }
    if (cmd.type === "workspace.remove") {
      trees = trees.filter((t) => t.path !== cmd.path);
      return { ok: true, path: cmd.path };
    }
    return undefined;
  };
  vi.spyOn(requireService(h.t.c.ctx, "github"), "refresh").mockImplementation(async () => ({
    github: { available: true, reason: null },
    snapshot: pr
      ? ({ status: "ready", pullRequest: { number: 7, ...pr } } as never)
      : ({ status: "ready", pullRequest: null } as never),
  }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await h.t.cleanup();
});

const lifecycle = () => requireService(h.t.c.ctx, "workspaceLifecycle");
const store = () => h.t.c.store;
const patch = (body: Record<string, unknown>) =>
  h.t.admin("PATCH", `/api/projects/${h.project.id}`, body);
const openSessions = () =>
  store()
    .sessions.list("archived_at IS NULL", [])
    .filter((s) => s.cwd === WT);

/** The workspace at `path`, discovered now. */
async function workspaceAt(path: string) {
  expect((await h.t.admin("POST", `/api/projects/${h.project.id}/refresh`)).status).toBe(200);
  return store().workspaceByPath(h.creds.hostId, path)!;
}

/** A stopped session of the workspace at WT (archived with the worktree when it is removed). */
async function stoppedSession(id = "ses_done", over: Partial<Session> = {}) {
  const ws = await workspaceAt(WT);
  const now = store().nowIso();
  store().putSession({
    id,
    title: "done",
    subtitle: null,
    hostId: h.creds.hostId,
    workspaceId: ws.id,
    projectId: h.project.id,
    cwd: WT,
    nativeHandle: null,
    profileSnapshot: store().profiles.list()[0]!,
    runtime: "stopped",
    runtimeDetail: null,
    connectivity: "connected",
    runId: null,
    taskId: null,
    provenance: "created",
    readOnly: false,
    lastActivityAt: now,
    archivedAt: null,
    queue: { steering: [], followUp: [] },
    stats: null,
    lastAssistantText: null,
    createdAt: now,
    ...over,
  });
  return () => store().sessions.require(id).archivedAt;
}

describe("ensure sessions", () => {
  beforeEach(async () => {
    expect((await patch({ ensureSessions: true })).status).toBe(200);
  });

  it("starts one session per non-main worktree, once", async () => {
    await lifecycle().tick();
    await until(() => commandsOf(h.host, "session.start").length === 1);
    expect(commandsOf(h.host, "session.start")[0]!.workspacePath).toBe(WT);
    expect(openSessions()).toHaveLength(1);
    expect(openSessions()[0]!.title).toBe("feat/x");

    // Archiving it does not bring it back.
    const s = openSessions()[0]!;
    store().putSession({ ...s, runtime: "stopped", archivedAt: store().nowIso() });
    await lifecycle().tick();
    expect(commandsOf(h.host, "session.start")).toHaveLength(1);
  });

  it("does not start one when a session already uses the worktree", async () => {
    expect((await h.t.admin("POST", `/api/projects/${h.project.id}/refresh`)).status).toBe(200);
    const ws = store().workspaceByPath(h.creds.hostId, WT)!;
    const r = await h.t.admin("POST", "/api/sessions", {
      projectId: h.project.id,
      workspace: { existingId: ws.id },
    });
    expect(r.status).toBe(202);
    await until(() => commandsOf(h.host, "session.start").length === 1);
    await lifecycle().tick();
    expect(commandsOf(h.host, "session.start")).toHaveLength(1);
  });

  it("ensures again once a worktree was archived and came back", async () => {
    await lifecycle().tick();
    await until(() => commandsOf(h.host, "session.start").length === 1);
    const s = openSessions()[0]!;
    store().putSession({ ...s, runtime: "stopped", archivedAt: store().nowIso() });
    const saved = trees;
    trees = trees.filter((t) => t.path !== WT);
    await lifecycle().tick();
    trees = saved;
    await lifecycle().tick();
    await until(() => commandsOf(h.host, "session.start").length === 2);
  });

  it("does not start one in a landed worktree", async () => {
    trees = [
      worktree(ROOT, "main", "main"),
      { ...worktree(WT, "feat/x", "discovered"), git: { ...status, landed: true } as never },
    ];
    await lifecycle().tick();
    expect(openSessions()).toHaveLength(0);
    expect(commandsOf(h.host, "session.start")).toHaveLength(0);
  });

  it("is off unless the project opts in", async () => {
    await patch({ ensureSessions: false });
    await lifecycle().tick();
    expect(commandsOf(h.host, "session.start")).toHaveLength(0);
  });
});

describe("rescans", () => {
  it("run a few at a time when a host connects", async () => {
    await h.t.cleanup();
    h = await setupHarness({ coordinator: { workspaceLifecycleTickMs: 3_600_000 } });
    for (let i = 0; i < 6; i++) {
      store().putCheckout({
        ...store().checkouts.list("project_id = ?", [h.project.id])[0]!,
        id: `chk_extra${i}`,
        path: `/repos/extra${i}`,
        commonDir: `/repos/extra${i}/.git`,
      });
    }
    let inFlight = 0;
    let most = 0;
    const seen = new Set<string>();
    h.override = async (cmd: HostCommand) => {
      if (cmd.type !== "checkout.inspect") return undefined;
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 30));
      inFlight--;
      seen.add(cmd.path);
      return undefined;
    };
    await h.host.close();
    await h.host.open();
    await until(() => seen.size === 7);
    expect(most).toBeLessThanOrEqual(2);
  });

  it("ask the host to refresh the default branch from origin", async () => {
    expect((await patch({ ensureSessions: true })).status).toBe(200);
    await lifecycle().tick();
    expect(commandsOf(h.host, "checkout.inspect").at(-1)).toMatchObject({ refreshDefault: true });
  });
});

describe("remove landed", () => {
  beforeEach(async () => {
    // The host that checks for programs in the worktree and reports `git.landed`.
    await h.host.close();
    await h.host.open({
      features: ["agentRequests.v1", "policies.v1", "workspace.landed.v1"],
    });
    expect((await patch({ removeLanded: true })).status).toBe(200);
    pr = { state: "MERGED", headRefOid: HEAD };
  });

  const removes = () => commandsOf(h.host, "workspace.remove");

  it("waits for the grace period, then archives sessions and removes the worktree", async () => {
    await lifecycle().tick(1_000);
    expect(removes()).toHaveLength(0);
    await lifecycle().tick(1_000 + LANDED_GRACE_MS - 1);
    expect(removes()).toHaveLength(0);
    await lifecycle().tick(1_000 + LANDED_GRACE_MS);
    expect(removes()).toHaveLength(1);
    // A merged pull request at the tip vouches for the branch; the host checks HEAD did not move.
    expect(removes()[0]).toMatchObject({
      path: WT,
      force: { dirty: false, unmerged: true },
      deleteBranch: true,
      checkInUse: true,
      expectHead: HEAD,
    });
    const ws = store().workspaceByPath(h.creds.hostId, WT)!;
    expect(ws.archivedAt).not.toBeNull();
    // Its sessions went with it (the lifecycle archives them before removal).
    expect(
      store()
        .sessions.list("workspace_id = ?", [ws.id])
        .every((s) => s.archivedAt !== null),
    ).toBe(true);
  });

  it("removes a worktree landed in the base without a pull request", async () => {
    pr = null;
    status = { ...status, landed: true };
    await lifecycle().tick(1_000);
    expect(removes()).toHaveLength(0);
    await lifecycle().tick(1_000 + LANDED_GRACE_MS);
    expect(commandsOf(h.host, "workspace.status").at(-1)).toMatchObject({
      landed: true,
      inUse: true,
    });
    expect(removes()).toHaveLength(1);
    // Git alone: the host checks again that the branch is in the base.
    expect(removes()[0]).toMatchObject({
      path: WT,
      force: { dirty: false, unmerged: false },
      deleteBranch: true,
      checkInUse: true,
      expectHead: HEAD,
    });
    // GitHub is not asked when git already says so.
    expect(requireService(h.t.c.ctx, "github").refresh).not.toHaveBeenCalled();
  });

  it("a new commit before the grace resets it", async () => {
    pr = null;
    status = { ...status, landed: true };
    await lifecycle().tick(1_000);
    status = { ...status, head: "b".repeat(40) };
    await lifecycle().tick(1_000 + LANDED_GRACE_MS);
    expect(removes()).toHaveLength(0);
    await lifecycle().tick(1_000 + LANDED_GRACE_MS * 2 - 1);
    expect(removes()).toHaveLength(0);
    await lifecycle().tick(1_000 + LANDED_GRACE_MS * 2);
    expect(removes()).toHaveLength(1);
  });

  it("keeps a worktree the host reports in use", async () => {
    const prev = h.override!;
    h.override = (cmd, id) => {
      if (cmd.type === "workspace.remove") {
        return { __error: { code: "conflict", message: "Workspace is in use by vim (pid 5)" } };
      }
      return prev(cmd, id);
    };
    await lifecycle().tick(0);
    await lifecycle().tick(LANDED_GRACE_MS);
    expect(removes()).toHaveLength(1);
    expect(store().workspaceByPath(h.creds.hostId, WT)?.archivedAt).toBeNull();
  });

  it("the global setting covers a project that did not opt in", async () => {
    expect((await patch({ removeLanded: false })).status).toBe(200);
    pr = null;
    status = { ...status, landed: true };
    await lifecycle().tick(0);
    await lifecycle().tick(LANDED_GRACE_MS);
    expect(removes()).toHaveLength(0);
    const put = await h.t.admin("PUT", "/api/settings/sessions", { removeLandedWorktrees: true });
    expect(put.status).toBe(200);
    await lifecycle().tick(1_000_000_000);
    await lifecycle().tick(1_000_000_000 + LANDED_GRACE_MS);
    expect(removes()).toHaveLength(1);
  });

  it("remove-landed now skips the grace but not a running session", async () => {
    pr = null;
    status = { ...status, landed: true };
    await lifecycle().tick(0);
    const ws = store().workspaceByPath(h.creds.hostId, WT)!;
    const now = store().nowIso();
    const running = {
      id: "ses_running2",
      title: "busy",
      subtitle: null,
      hostId: h.creds.hostId,
      workspaceId: ws.id,
      projectId: h.project.id,
      cwd: WT,
      nativeHandle: null,
      profileSnapshot: store().profiles.list()[0]!,
      runtime: "running" as const,
      runtimeDetail: null,
      connectivity: "connected" as const,
      runId: null,
      taskId: null,
      provenance: "created" as const,
      readOnly: false,
      lastActivityAt: now,
      archivedAt: null,
      queue: { steering: [], followUp: [] },
      stats: null,
      lastAssistantText: null,
      createdAt: now,
    };
    store().putSession(running);
    expect(await lifecycle().removeLandedNow(h.project.id)).toEqual([]);
    expect(removes()).toHaveLength(0);
    store().putSession({ ...running, runtime: "stopped", archivedAt: now });
    const removed = await lifecycle().removeLandedNow();
    expect(removed).toEqual([{ workspaceId: ws.id, project: h.project.name, branch: "feat/x" }]);
    expect(removes()).toHaveLength(1);
    const res = await h.t.admin("POST", "/api/workspaces/remove-landed", {});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ removed: [] });
  });

  it("leaves a landed worktree untouched when the project is delisted during the check", async () => {
    await lifecycle().tick(0);
    const project = store().projects.require(h.project.id);
    const prev = h.override!;
    h.override = (cmd, id) => {
      if (cmd.type === "workspace.status") {
        store().putProject({ ...project, catalog: { ...project.catalog, state: "delisted" } });
      }
      return prev(cmd, id);
    };
    await lifecycle().tick(LANDED_GRACE_MS);
    await lifecycle().tick(LANDED_GRACE_MS * 2);
    expect(removes()).toHaveLength(0);
    expect(store().workspaceByPath(h.creds.hostId, WT)?.archivedAt).toBeNull();
  });

  const neverRemoves = async () => {
    await lifecycle().tick(0);
    await lifecycle().tick(LANDED_GRACE_MS * 2);
    expect(removes()).toHaveLength(0);
  };

  it("keeps a worktree whose HEAD is not the merged head", async () => {
    status = { ...status, head: "b".repeat(40) };
    await neverRemoves();
  });

  it("keeps a dirty worktree", async () => {
    status = { ...status, dirty: true, changedFiles: 1 };
    await neverRemoves();
  });

  it("keeps a worktree whose host reports no HEAD", async () => {
    const { head: _head, ...rest } = status;
    status = rest;
    await neverRemoves();
  });

  it("keeps a worktree whose pull request is open", async () => {
    pr = { state: "OPEN", headRefOid: HEAD };
    await neverRemoves();
  });

  it("keeps a worktree with a running session", async () => {
    await lifecycle().tick(0);
    const ws = store().workspaceByPath(h.creds.hostId, WT)!;
    const now = store().nowIso();
    store().putSession({
      id: "ses_running",
      title: "busy",
      subtitle: null,
      hostId: h.creds.hostId,
      workspaceId: ws.id,
      projectId: h.project.id,
      cwd: WT,
      nativeHandle: null,
      profileSnapshot: store().profiles.list()[0]!,
      runtime: "running",
      runtimeDetail: null,
      connectivity: "connected",
      runId: null,
      taskId: null,
      provenance: "created",
      readOnly: false,
      lastActivityAt: now,
      archivedAt: null,
      queue: { steering: [], followUp: [] },
      stats: null,
      lastAssistantText: null,
      createdAt: now,
    });
    await lifecycle().tick(LANDED_GRACE_MS * 2);
    expect(removes()).toHaveLength(0);
  });
  it("keeps a worktree, and its sessions, while the host reports it in use", async () => {
    inUse = "vim (pid 5)";
    const archivedAt = await stoppedSession();
    await lifecycle().tick(0);
    await lifecycle().tick(LANDED_GRACE_MS);
    expect(removes()).toHaveLength(0);
    expect(archivedAt()).toBeNull();
    inUse = null;
    await lifecycle().tick(LANDED_GRACE_MS + 1);
    expect(removes()).toHaveLength(1);
    expect(archivedAt()).not.toBeNull();
  });

  describe("kept log", () => {
    const kept = () =>
      (h.t.c.ctx.log.info as unknown as { mock: { calls: unknown[][] } }).mock.calls
        .filter(([, msg]) => msg === "landed removal: kept workspace")
        .map(([fields]) => (fields as { reason: string }).reason);

    beforeEach(() => {
      vi.spyOn(h.t.c.ctx.log, "info");
    });

    it("says why a landed worktree is kept, once per reason", async () => {
      inUse = "vim (pid 5)";
      const archivedAt = await stoppedSession();
      await lifecycle().tick(0);
      await lifecycle().tick(LANDED_GRACE_MS);
      await lifecycle().tick(LANDED_GRACE_MS + 1);
      expect(kept()).toEqual(["in use"]);
      store().putSession({ ...store().sessions.require("ses_done"), runtime: "running" });
      await lifecycle().tick(LANDED_GRACE_MS + 2);
      await lifecycle().tick(LANDED_GRACE_MS + 3);
      expect(kept()).toEqual(["in use", "session running"]);
      expect(removes()).toHaveLength(0);
      store().putSession({ ...store().sessions.require("ses_done"), runtime: "stopped" });
      inUse = null;
      await lifecycle().tick(LANDED_GRACE_MS + 4);
      expect(removes()).toHaveLength(1);
      expect(archivedAt()).not.toBeNull();
    });

    it("says when the host cannot check, once", async () => {
      await h.host.close();
      await h.host.open({ features: ["agentRequests.v1", "policies.v1"] });
      await neverRemoves();
      expect(kept()).toEqual(["host lacks workspace.landed.v1"]);
    });
  });

  it("a host that does not say who works in it keeps the worktree", async () => {
    inUse = undefined;
    const archivedAt = await stoppedSession();
    await neverRemoves();
    expect(archivedAt()).toBeNull();
  });

  it("keeps a worktree, and its sessions, on a host without the feature", async () => {
    await h.host.close();
    await h.host.open({ features: ["agentRequests.v1", "policies.v1"] });
    const archivedAt = await stoppedSession();
    await neverRemoves();
    expect(archivedAt()).toBeNull();
    expect(await lifecycle().removeLandedNow()).toEqual([]);
    expect(archivedAt()).toBeNull();
  });

  describe("git alone", () => {
    beforeEach(() => {
      pr = null;
      status = { ...status, landed: true };
    });

    const only = (t: ReturnType<typeof worktree>) => {
      trees = [worktree(ROOT, "main", "main"), t];
    };

    it("does not remove a worktree outside the worktree folder", async () => {
      only(worktree("/elsewhere/feat-z", "feat/z", "discovered"));
      await neverRemoves();
      // A merged pull request at its tip still does.
      pr = { state: "MERGED", headRefOid: HEAD };
      await lifecycle().tick(LANDED_GRACE_MS * 3);
      await lifecycle().tick(LANDED_GRACE_MS * 4);
      expect(removes()).toHaveLength(1);
      expect(removes()[0]).toMatchObject({ force: { dirty: false, unmerged: true } });
    });

    it("removes a worktree PiFi made, wherever it is", async () => {
      only(worktree("/elsewhere/feat-m", "feat/m", "managed"));
      await lifecycle().tick(0);
      await lifecycle().tick(LANDED_GRACE_MS);
      expect(removes()).toHaveLength(1);
    });

    it("removes one in the project's worktree folder", async () => {
      store().putProject({ ...store().projects.require(h.project.id), worktreeDir: "wt" });
      only(worktree(`${ROOT}/wt/feat-y`, "feat/y", "discovered"));
      await lifecycle().tick(0);
      await lifecycle().tick(LANDED_GRACE_MS);
      expect(removes()).toHaveLength(1);
    });
  });

  it("never removes a subagent's worktree", async () => {
    trees = [
      worktree(ROOT, "main", "main"),
      worktree(`${ROOT}/.worktrees/subagent-1`, "feat/sub", "managed"),
    ];
    status = { ...status, landed: true };
    await neverRemoves();
  });

  it("carries a grace started before the head was kept, for a merged pull request", async () => {
    const ws = await workspaceAt(WT);
    store().setSetting(`landedAt:${ws.id}`, 1_000);
    await lifecycle().tick(1_000 + LANDED_GRACE_MS);
    expect(removes()).toHaveLength(1);
    expect(store().getSetting(`landedAt:${ws.id}`, null)).toBeNull();
    expect(store().getSetting(`landed:${ws.id}`, null)).toBeNull();
  });

  it("does not carry an old grace for git alone", async () => {
    pr = null;
    status = { ...status, landed: true };
    const ws = await workspaceAt(WT);
    store().setSetting(`landedAt:${ws.id}`, 1_000);
    await lifecycle().tick(1_000 + LANDED_GRACE_MS);
    expect(removes()).toHaveLength(0);
    expect(store().getSetting(`landedAt:${ws.id}`, null)).toBeNull();
    expect(store().getSetting(`landed:${ws.id}`, null)).toEqual({
      at: 1_000 + LANDED_GRACE_MS,
      head: HEAD,
    });
  });

  it("a preview's copy removes nothing, whatever the configuration says", async () => {
    store().setSetting("previewInert", true);
    const put = await h.t.admin("PUT", "/api/settings/sessions", { removeLandedWorktrees: true });
    expect(put.status).toBe(200);
    await neverRemoves();
    await expect(lifecycle().removeLandedNow()).rejects.toMatchObject({ code: "conflict" });
    expect(removes()).toHaveLength(0);
  });

  it("remove-landed now waits for a tick, never checking one worktree twice at once", async () => {
    let inFlight = 0;
    let most = 0;
    const prev = h.override!;
    h.override = async (cmd, id) => {
      if (cmd.type === "workspace.status") {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 30));
        inFlight--;
      }
      return prev(cmd, id);
    };
    await lifecycle().tick(0);
    const [removed] = await Promise.all([
      lifecycle().removeLandedNow(),
      lifecycle().tick(LANDED_GRACE_MS),
    ]);
    expect(most).toBe(1);
    expect(removes()).toHaveLength(1);
    expect(removed).toHaveLength(1);
  });

  it("an idle session's Pi does not keep its worktree", async () => {
    // The host leaves PiFi's own Pi out of the in-use check, so it reports nobody.
    const archivedAt = await stoppedSession("ses_idle", { runtime: "idle" });
    await lifecycle().tick(0);
    await lifecycle().tick(LANDED_GRACE_MS);
    expect(removes()).toHaveLength(1);
    expect(archivedAt()).not.toBeNull();
    expect(commandsOf(h.host, "session.stop").map((c) => c.sessionId)).toContain("ses_idle");
    // Who works in it is asked once, after the grace, and HEAD is checked again then.
    const statuses = commandsOf(h.host, "workspace.status").filter((c) => c.path === WT);
    expect(statuses.filter((c) => c.inUse === true)).toHaveLength(1);
    expect(statuses.at(-1)).toMatchObject({ landed: true, inUse: true });
    expect(statuses.at(-2)).toMatchObject({ landed: true });
    expect(statuses.at(-2)?.inUse).toBeUndefined();
  });

  it("HEAD moving between the two checks keeps the worktree", async () => {
    await lifecycle().tick(0);
    const prev = h.override!;
    h.override = (cmd, id) => {
      if (cmd.type === "workspace.status" && cmd.inUse) {
        return { path: cmd.path, git: { ...status, head: "c".repeat(40) }, inUse: null };
      }
      return prev(cmd, id);
    };
    await lifecycle().tick(LANDED_GRACE_MS);
    expect(removes()).toHaveLength(0);
    const ws = store().workspaceByPath(h.creds.hostId, WT)!;
    expect(store().getSetting(`landed:${ws.id}`, null)).toBeNull();
  });

  it("a project with keepLanded is skipped", async () => {
    expect((await patch({ removeLanded: false, keepLanded: true })).status).toBe(200);
    expect(store().projects.require(h.project.id).keepLanded).toBe(true);
    const put = await h.t.admin("PUT", "/api/settings/sessions", { removeLandedWorktrees: true });
    expect(put.status).toBe(200);
    await neverRemoves();
    expect(commandsOf(h.host, "workspace.status")).toHaveLength(0);
    // remove-landed for every project leaves it out too; naming it still removes.
    expect(await lifecycle().removeLandedNow()).toEqual([]);
    expect(removes()).toHaveLength(0);
    expect(await lifecycle().removeLandedNow(h.project.id)).toHaveLength(1);
  });

  it("a session on another host at the same path is untouched", async () => {
    // Another host's checkout at the same path: its sessions are not this worktree's.
    const archivedAt = await stoppedSession("ses_other", {
      hostId: "hst_other",
      workspaceId: null,
      runtime: "running",
    });
    await lifecycle().tick(0);
    await lifecycle().tick(LANDED_GRACE_MS);
    expect(removes()).toHaveLength(1);
    expect(archivedAt()).toBeNull();
    expect(commandsOf(h.host, "session.stop")).toHaveLength(0);
  });

  it("a task's worktree is kept", async () => {
    const archivedAt = await stoppedSession("ses_task", { taskId: "tsk_1" });
    await neverRemoves();
    expect(archivedAt()).toBeNull();
    expect(store().workspaceByPath(h.creds.hostId, WT)?.landedNote).toBe(
      "Landed; kept: task session",
    );
    // The in-use check is not asked for a worktree a task keeps.
    expect(commandsOf(h.host, "workspace.status").some((c) => c.inUse)).toBe(false);
  });

  it("the kept reason is stored and cleared", async () => {
    inUse = "vim (pid 5)";
    const note = () => store().workspaceByPath(h.creds.hostId, WT)?.landedNote;
    await lifecycle().tick(0);
    // Within the grace nothing is kept yet.
    expect(note() ?? null).toBeNull();
    await lifecycle().tick(LANDED_GRACE_MS);
    expect(note()).toBe("Landed; kept: in use (vim (pid 5))");
    // Discovery keeps it.
    await workspaceAt(WT);
    expect(note()).toBe("Landed; kept: in use (vim (pid 5))");
    // No longer landed: cleared.
    pr = { state: "OPEN", headRefOid: HEAD };
    await lifecycle().tick(LANDED_GRACE_MS + 1);
    expect(note()).toBeNull();
    // Kept again, then the project stops removing: cleared.
    pr = { state: "MERGED", headRefOid: HEAD };
    await lifecycle().tick(LANDED_GRACE_MS * 2);
    await lifecycle().tick(LANDED_GRACE_MS * 3);
    expect(note()).toBe("Landed; kept: in use (vim (pid 5))");
    expect((await patch({ removeLanded: false })).status).toBe(200);
    await lifecycle().tick(LANDED_GRACE_MS * 3 + 1);
    expect(note()).toBeNull();
    // Removed: cleared on the archived workspace too.
    expect((await patch({ removeLanded: true })).status).toBe(200);
    await lifecycle().tick(LANDED_GRACE_MS * 4);
    await lifecycle().tick(LANDED_GRACE_MS * 5);
    expect(note()).toBe("Landed; kept: in use (vim (pid 5))");
    inUse = null;
    await lifecycle().tick(LANDED_GRACE_MS * 5 + 1);
    expect(removes()).toHaveLength(1);
    const ws = store()
      .workspaces.list()
      .find((w) => w.path === WT)!;
    expect(ws.archivedAt).not.toBeNull();
    expect(ws.landedNote).toBeNull();
  });

  it("a host that cannot check leaves no landed note", async () => {
    await h.host.close();
    await h.host.open({ features: ["agentRequests.v1", "policies.v1"] });
    await neverRemoves();
    expect(store().workspaceByPath(h.creds.hostId, WT)?.landedNote ?? null).toBeNull();
  });

  it("remove-landed now keeps dirty worktrees and those in use", async () => {
    status = { ...status, dirty: true, changedFiles: 1 };
    expect(await lifecycle().removeLandedNow()).toEqual([]);
    status = { ...status, dirty: false, changedFiles: 0 };
    inUse = "vim (pid 5)";
    expect(await lifecycle().removeLandedNow()).toEqual([]);
    expect(removes()).toHaveLength(0);
  });
});
