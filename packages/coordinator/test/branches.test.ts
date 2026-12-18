// @module-tag slow
import type { HostCommand } from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { familyBudget } from "../src/agents/family.js";
import { spawnSession, stopStartedSession } from "../src/agents/spawn.js";
import { openBranch, startSessionOnBranch } from "../src/branches.js";
import { createWorkspace } from "../src/sessions/service.js";
import { refreshCheckoutWorkspaces } from "../src/workspaces.js";
import { enrollHost, FakeHost, until } from "./helpers.js";
import {
  commandsOf,
  type Harness,
  HostState,
  ROOT,
  setupHarness,
  smartHandler,
} from "./task-helpers.js";

let h: Harness;

beforeEach(async () => {
  h = await setupHarness();
  h.override = (cmd: HostCommand) => {
    if (cmd.type === "workspace.create") {
      return { path: `${ROOT}/.worktrees/${cmd.branch.replaceAll("/", "-")}`, branch: cmd.branch };
    }
    if (cmd.type === "session.start") {
      return {
        nativeHandle: { sessionId: `n-${cmd.sessionId}`, sessionFile: `/s/${cmd.sessionId}` },
      };
    }
    return undefined;
  };
});

afterEach(async () => {
  await h.t.cleanup();
});

const store = () => h.t.c.store;
const open = (body: Record<string, unknown>) =>
  h.t.admin("POST", "/api/branches/open", { projectId: h.project.id, ...body });
const mainWs = () =>
  store()
    .workspaces.list()
    .find((w) => w.provenance === "main")!;

describe("rescan", () => {
  it("follows a default branch that moved, for worktrees whose base was only the old default", async () => {
    const checkout = store().checkouts.list()[0]!;
    expect(checkout.defaultBranch).toBe("main");
    const wt = (name: string) => ({
      path: `${ROOT}/.worktrees/${name}`,
      head: "def",
      branch: `refs/heads/${name}`,
      bare: false,
      detached: false,
      locked: false,
      prunable: false,
      // Anything under the managed folder is reported as managed, whoever created it.
      provenance: "managed",
      git: null,
    });
    let defaultBranch = "main";
    h.override = (cmd) => {
      if (cmd.type === "checkout.inspect") {
        return {
          root: ROOT,
          commonDir: `${ROOT}/.git`,
          repoIdentity: "https://github.com/me/app",
          defaultBranch,
        };
      }
      if (cmd.type === "workspace.discover") {
        return [
          { ...wt("x"), path: ROOT, branch: "refs/heads/dev", provenance: "main" },
          wt("x"),
          wt("y"),
        ];
      }
      return undefined;
    };
    await refreshCheckoutWorkspaces(h.t.c.ctx, checkout);
    const at = (name: string) => store().workspaceByPath(h.creds.hostId, wt(name).path)!;
    // What an older coordinator stored: the default frozen in, and one deliberately chosen base.
    store().putWorkspace({ ...at("x"), baseBranch: "main" });
    store().putWorkspace({ ...at("y"), baseBranch: "release" });
    defaultBranch = "dev";
    await refreshCheckoutWorkspaces(h.t.c.ctx, store().checkouts.require(checkout.id));
    expect(store().checkouts.require(checkout.id).defaultBranch).toBe("dev");
    expect(at("x").baseBranch).toBeNull();
    expect(at("y").baseBranch).toBe("release");
  });

  it("keeps a chosen base through rescans and default moves, even when it equals the default", async () => {
    const checkout = store().checkouts.list()[0]!;
    const wt = (name: string) => ({
      path: `${ROOT}/.worktrees/${name}`,
      head: "def",
      branch: `refs/heads/${name}`,
      bare: false,
      detached: false,
      locked: false,
      prunable: false,
      provenance: "managed",
      git: null,
    });
    let defaultBranch = "main";
    h.override = (cmd) => {
      if (cmd.type === "checkout.inspect") {
        return {
          root: ROOT,
          commonDir: `${ROOT}/.git`,
          repoIdentity: "https://github.com/me/app",
          defaultBranch,
        };
      }
      if (cmd.type === "workspace.discover") {
        return [
          { ...wt("x"), path: ROOT, branch: "refs/heads/main", provenance: "main" },
          wt("hotfix"),
          wt("feature"),
        ];
      }
      if (cmd.type === "workspace.create") {
        return { path: `${ROOT}/.worktrees/${cmd.branch}`, branch: cmd.branch };
      }
      return undefined;
    };
    await h.t.admin("POST", "/api/workspaces", {
      checkoutId: checkout.id,
      branch: "hotfix",
      base: "main",
    });
    await h.t.admin("POST", "/api/workspaces", { checkoutId: checkout.id, branch: "feature" });
    const at = (name: string) => store().workspaceByPath(h.creds.hostId, wt(name).path)!;
    expect(at("hotfix")).toMatchObject({ baseBranch: "main", baseExplicit: true });
    expect(at("feature").baseBranch).toBeNull();

    await refreshCheckoutWorkspaces(h.t.c.ctx, store().checkouts.require(checkout.id));
    expect(at("hotfix").baseBranch).toBe("main");
    defaultBranch = "dev";
    await refreshCheckoutWorkspaces(h.t.c.ctx, store().checkouts.require(checkout.id));
    expect(store().checkouts.require(checkout.id).defaultBranch).toBe("dev");
    expect(at("hotfix").baseBranch).toBe("main");
    expect(at("feature").baseBranch).toBeNull();
  });

  it("discovery keeps landed while the head is unchanged", async () => {
    const checkout = store().checkouts.list()[0]!;
    const H1 = "1".repeat(40);
    const H2 = "2".repeat(40);
    let head = H1;
    const path = `${ROOT}/.worktrees/done`;
    const git = () => ({
      dirty: false,
      changedFiles: 0,
      ahead: 1,
      behind: 0,
      unmerged: true,
      head,
    });
    h.override = (cmd) => {
      if (cmd.type === "workspace.discover") {
        return [
          {
            path,
            head,
            branch: "refs/heads/done",
            bare: false,
            detached: false,
            locked: false,
            prunable: false,
            provenance: "managed",
            git: git(),
          },
        ];
      }
      return undefined;
    };
    await refreshCheckoutWorkspaces(h.t.c.ctx, checkout);
    const at = () => store().workspaceByPath(h.creds.hostId, path)!;
    // What the landed check stored.
    store().putWorkspace({
      ...at(),
      git: { ...git(), landed: true },
      landedNote: "Landed; kept: session running",
    });
    const before = at();
    await refreshCheckoutWorkspaces(h.t.c.ctx, checkout);
    expect(at().git.landed).toBe(true);
    expect(at().landedNote).toBe("Landed; kept: session running");
    // Nothing changed, so nothing was written.
    expect(at().updatedAt).toBe(before.updatedAt);
    head = H2;
    await refreshCheckoutWorkspaces(h.t.c.ctx, checkout);
    expect(at().git.head).toBe(H2);
    expect(at().git.landed).toBeUndefined();
  });

  it("rescans a host's checkouts when it connects", async () => {
    await h.t.cleanup();
    h = await setupHarness({ coordinator: { workspaceLifecycleTickMs: 3_600_000 } });
    const before = commandsOf(h.host, "workspace.discover").length;
    await h.host.close();
    await h.host.open();
    await until(() => commandsOf(h.host, "workspace.discover").length > before);
  });
});

describe("create a worktree", () => {
  it("adopts the worktree an earlier, given-up attempt created, and waits for its turn", async () => {
    const checkout = store().checkouts.list()[0]!;
    const path = `${ROOT}/.worktrees/feat-late`;
    let timeoutMs: number | undefined;
    const request = h.t.c.ctx.hostHub.request.bind(h.t.c.ctx.hostHub);
    vi.spyOn(h.t.c.ctx.hostHub, "request").mockImplementation((hostId, cmd, opts) => {
      if ((cmd as HostCommand).type === "workspace.create") timeoutMs = opts?.timeoutMs;
      return request(hostId, cmd, opts);
    });
    h.override = (cmd) => {
      if (cmd.type === "workspace.create")
        return { __error: { code: "path_collision", message: "exists" } };
      if (cmd.type === "workspace.discover")
        return [
          {
            path: ROOT,
            head: "abc",
            branch: "refs/heads/main",
            bare: false,
            detached: false,
            locked: false,
            prunable: false,
            provenance: "main",
            git: null,
          },
          {
            path,
            head: "def",
            branch: "refs/heads/feat/late",
            bare: false,
            detached: false,
            locked: false,
            prunable: false,
            provenance: "managed",
            git: null,
          },
        ];
      return undefined;
    };
    const ws = await createWorkspace(h.t.c.ctx, checkout, "feat/late", null);
    expect(ws).toMatchObject({ path, branch: "feat/late" });
    expect(timeoutMs).toBeGreaterThan(30_000);
  });
});

describe("open branch", () => {
  it("does not provision when strict remote preparation fails", async () => {
    const request = vi.spyOn(h.t.c.hostHub, "request").mockRejectedValue(new Error("fetch failed"));
    await expect(
      openBranch(h.t.c.ctx, {
        projectId: h.project.id,
        branch: "remote-issue",
        requireRemoteBranch: true,
      }),
    ).rejects.toThrow("fetch failed");
    expect(store().sessions.list()).toHaveLength(0);
    request.mockRestore();
  });

  it("requires a positive preparation result for a linked remote branch", async () => {
    const request = vi.spyOn(h.t.c.hostHub, "request").mockResolvedValue({ ok: false });
    try {
      await expect(
        openBranch(h.t.c.ctx, {
          projectId: h.project.id,
          branch: "remote-issue",
          requireRemoteBranch: true,
        }),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(store().sessions.list()).toHaveLength(0);
    } finally {
      request.mockRestore();
    }
  });

  it("starts a session in an existing worktree that has none, then opens it", async () => {
    const first = await open({ branch: "main" });
    expect(first.status).toBe(202);
    expect(first.body.session.workspaceId).toBe(mainWs().id);
    const again = await open({ branch: "main" });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ created: false, session: { id: first.body.session.id } });
  });

  it("starts another session when asked", async () => {
    const first = await open({ branch: "main" });
    const second = await open({ branch: "main", another: true });
    expect(second.status).toBe(202);
    expect(second.body.session.id).not.toBe(first.body.session.id);
  });

  it("creates the worktree for a new branch", async () => {
    const r = await open({ branch: "feat/z", title: "Z" });
    expect(r.status).toBe(202);
    expect(r.body.session.title).toBe("Z");
    await until(() => commandsOf(h.host, "workspace.create").length === 1);
    expect(commandsOf(h.host, "workspace.create")[0]).toMatchObject({ branch: "feat/z" });
    expect(commandsOf(h.host, "tracker.prepareBranch")[0]).toMatchObject({ branch: "feat/z" });
  });

  it("records a worktree already created but does not start Pi after delisting", async () => {
    const previous = h.override!;
    h.override = (cmd, id) => {
      if (cmd.type === "workspace.create") {
        const p = store().projects.require(h.project.id);
        store().putProject({ ...p, catalog: { ...p.catalog, state: "delisted" } });
      }
      return previous(cmd, id);
    };
    const r = await open({ branch: "feat/removed" });
    expect(r.status).toBe(202);
    await until(() => store().sessions.get(r.body.session.id)?.runtime === "failed");
    expect(
      store().workspaceByPath(h.creds.hostId, `${ROOT}/.worktrees/feat-removed`),
    ).toBeDefined();
    expect(commandsOf(h.host, "workspace.create")).toHaveLength(1);
    expect(commandsOf(h.host, "session.start")).toHaveLength(0);
    expect(commandsOf(h.host, "workspace.remove")).toHaveLength(0);
  });

  it("picks the host that has the branch, then the project default", async () => {
    const creds2 = await enrollHost(h.t, "second");
    const host2 = await FakeHost.connect(
      h.t,
      creds2,
      smartHandler(new HostState(), () => h.override),
    );
    store().putCheckout({
      id: "chk_second",
      projectId: h.project.id,
      hostId: creds2.hostId,
      path: "/other/app",
      commonDir: "/other/app/.git",
      defaultBranch: "main",
      createdAt: store().nowIso(),
    });
    store().putProject({ ...store().projects.require(h.project.id), defaultHostId: creds2.hostId });
    const onMain = await open({ branch: "main" });
    expect(onMain.body.session.hostId).toBe(h.creds.hostId);
    const fresh = await open({ branch: "feat/new" });
    expect(fresh.body.session.hostId).toBe(creds2.hostId);
    await host2.close();
  });

  it("rejects a host without a checkout of the project", async () => {
    const creds2 = await enrollHost(h.t, "second");
    const r = await open({ branch: "main", hostId: creds2.hostId });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toBe("Prepare a checkout on this host");
  });

  it("keeps history readable and live sessions stoppable while blocking fresh work", async () => {
    const started = await open({ branch: "main" });
    const id = started.body.session.id;
    await until(() => !!store().sessions.get(id)?.nativeHandle);
    const project = store().projects.require(h.project.id);
    store().putProject({ ...project, catalog: { ...project.catalog, state: "delisted" } });
    store().putSession({ ...store().sessions.require(id), runtime: "idle" });

    expect((await h.t.admin("GET", `/api/sessions/${id}`)).status).toBe(200);
    expect((await h.t.admin("GET", `/api/workspaces/${mainWs().id}`)).status).toBe(200);
    expect((await h.t.admin("POST", `/api/sessions/${id}/stop`)).status).toBe(200);
    expect(commandsOf(h.host, "session.abort")).toHaveLength(1);
    store().putSession({ ...store().sessions.require(id), runtime: "stopped" });
    expect((await h.t.admin("POST", `/api/sessions/${id}/resume`)).status).toBe(409);
    expect((await open({ branch: "feat/new" })).status).toBe(409);
    expect(
      (
        await h.t.admin("POST", "/api/sessions", {
          projectId: project.id,
          workspace: { existingId: mainWs().id },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await h.t.admin("POST", "/api/workspaces", {
          checkoutId: mainWs().checkoutId,
          branch: "feat/new",
        })
      ).status,
    ).toBe(409);
    expect(store().sessions.list()).toHaveLength(1);
    expect(commandsOf(h.host, "session.start")).toHaveLength(1);
    expect(commandsOf(h.host, "workspace.create")).toHaveLength(0);
    expect(commandsOf(h.host, "tracker.prepareBranch")).toHaveLength(0);
  });

  it("pins to the scope when the scope would not show it", async () => {
    const v = await h.t.admin("POST", "/api/scopes", { name: "mine", mode: "pinned" });
    const r = await open({ branch: "main", scopeId: v.body.id });
    expect(store().scopes.require(v.body.id).sessionIds).toEqual([r.body.session.id]);
  });

  it("does not pin a new session to a GitHub scope of its project", async () => {
    const v = await h.t.admin("POST", "/api/scopes", {
      name: "tracked",
      projectIds: [h.project.id],
    });
    store().putScope({
      ...store().scopes.require(v.body.id),
      source: {
        kind: "github",
        hostId: h.creds.hostId,
        owner: "acme",
        repositories: null,
        board: null,
        writeBack: false,
        moveShared: true,
        enabled: false,
        login: null,
        lastSyncedAt: null,
        lastError: null,
      },
    });
    await open({ branch: "main", scopeId: v.body.id });
    expect(store().scopes.require(v.body.id).sessionIds).toEqual([]);
  });
});

describe("start a session on a branch", () => {
  const spawnFeatures = [
    "agentRequests.v1",
    "policies.v1",
    "trackers.v1",
    "gitLog.v1",
    "gitGraph.v1",
    "fileIndex.v1",
    "sessionSpawn.v1",
  ];

  it("records who started it and contacts the host only after the transaction commits", async () => {
    const before = h.host.commands.length;
    const session = store().tx(() => {
      const s = startSessionOnBranch(h.t.c.ctx, {
        projectId: h.project.id,
        branch: "feat/child",
        prompt: "Do the thing",
        startedBy: { kind: "session", sessionId: "ses_parent" },
      });
      expect(h.host.commands).toHaveLength(before);
      return s;
    });
    expect(store().sessions.require(session.id).startedBy).toEqual({
      kind: "session",
      sessionId: "ses_parent",
    });
    await until(() => commandsOf(h.host, "session.start").length === 1);
    expect(commandsOf(h.host, "workspace.create")[0]).toMatchObject({ branch: "feat/child" });
    // The branch has a session now: a second writer is refused with its id.
    expect(() =>
      startSessionOnBranch(h.t.c.ctx, {
        projectId: h.project.id,
        branch: "feat/child",
        prompt: "Again",
      }),
    ).toThrow(expect.objectContaining({ code: "conflict", details: { sessionId: session.id } }));
  });

  it("nothing reaches the host when the surrounding transaction rolls back", async () => {
    expect(() =>
      store().tx(() => {
        startSessionOnBranch(h.t.c.ctx, {
          projectId: h.project.id,
          branch: "feat/gone",
          prompt: "x",
        });
        throw new Error("tool failed");
      }),
    ).toThrow("tool failed");
    await new Promise((r) => setTimeout(r, 50));
    expect(store().sessions.list()).toHaveLength(0);
    expect(h.host.commands.filter((c) => c.command.type === "workspace.create")).toHaveLength(0);
  });

  it("forks a session's conversation into the new worktree before starting Pi", async () => {
    const parent = await open({ branch: "main" });
    await until(() => !!store().sessions.get(parent.body.session.id)?.nativeHandle);
    const forkFrom = { sessionId: parent.body.session.id };
    expect(() =>
      startSessionOnBranch(h.t.c.ctx, {
        projectId: h.project.id,
        branch: "feat/f",
        prompt: "x",
        forkFrom,
      }),
    ).toThrow(expect.objectContaining({ code: "unsupported_capability" }));
    await h.host.close();
    await h.host.open({ features: spawnFeatures });
    const previous = h.override!;
    h.override = (cmd, id) =>
      cmd.type === "session.fork"
        ? { sessionId: "forked", sessionFile: `/s/forked-${cmd.cwd.split("/").pop()}.jsonl` }
        : previous(cmd, id);
    const child = startSessionOnBranch(h.t.c.ctx, {
      projectId: h.project.id,
      branch: "feat/f",
      prompt: "Continue here",
      forkFrom,
    });
    await until(() => commandsOf(h.host, "session.start").length === 2);
    expect(commandsOf(h.host, "session.fork")[0]).toEqual({
      type: "session.fork",
      sessionId: parent.body.session.id,
      cwd: `${ROOT}/.worktrees/feat-f`,
    });
    expect(commandsOf(h.host, "session.start")[1]).toMatchObject({
      sessionId: child.id,
      nativeHandle: { sessionId: "forked", sessionFile: "/s/forked-feat-f.jsonl" },
      initialPrompt: "Continue here",
    });
  });

  it("fails the starter's wait when the host could not deliver the first prompt", async () => {
    h.override = (cmd) => {
      if (cmd.type === "workspace.create") {
        return { path: `${ROOT}/.worktrees/feat-np`, branch: cmd.branch };
      }
      if (cmd.type === "session.start") {
        return {
          nativeHandle: { sessionId: "n-np", sessionFile: "/s/np" },
          promptError: "bridge not ready",
        };
      }
      return undefined;
    };
    const child = startSessionOnBranch(h.t.c.ctx, {
      projectId: h.project.id,
      branch: "feat/np",
      prompt: "Do it",
      subscribe: { subscriber: { kind: "session", sessionId: "ses_parent" }, trigger: "launch" },
    });
    await until(
      () =>
        store()
          .db.prepare("SELECT outcome FROM session_outcomes WHERE session_id = ?")
          .all(child.id).length === 1,
    );
    expect(
      store().db.prepare("SELECT outcome FROM session_outcomes WHERE session_id = ?").get(child.id),
    ).toEqual({ outcome: "failed" });
  });

  it("openBranch passes who started it through", async () => {
    const r = await openBranch(h.t.c.ctx, {
      projectId: h.project.id,
      branch: "feat/desk",
      startedBy: { kind: "overseer", sessionId: "ses_desk" },
      subscribe: { subscriber: { kind: "session", sessionId: "ses_desk" }, trigger: "launch" },
    });
    expect(store().sessions.require(r.session.id).startedBy).toEqual({
      kind: "overseer",
      sessionId: "ses_desk",
    });
    await until(() => commandsOf(h.host, "session.start").length === 1);
    // Saved several times as it starts, subscribed once.
    expect(
      store().db.prepare("SELECT session_id, subscriber_id FROM session_subscriptions").all(),
    ).toEqual([{ session_id: r.session.id, subscriber_id: "ses_desk" }]);
  });
});

describe("a branch that must be new", () => {
  const NEW_BRANCH = [
    "agentRequests.v1",
    "policies.v1",
    "trackers.v1",
    "gitLog.v1",
    "gitGraph.v1",
    "fileIndex.v1",
    "workspace.newBranch.v1",
  ];
  const withFeature = async () => {
    await h.host.close();
    await h.host.open({ features: NEW_BRANCH });
  };

  it("asks the host to refuse an existing branch, and by default asks for nothing", async () => {
    await withFeature();
    startSessionOnBranch(h.t.c.ctx, {
      projectId: h.project.id,
      branch: "feat/new",
      prompt: "Go",
      requireNew: true,
    });
    store().tx(() => {
      startSessionOnBranch(h.t.c.ctx, {
        projectId: h.project.id,
        branch: "feat/plain",
        prompt: "",
      });
    });
    await until(() => commandsOf(h.host, "workspace.create").length === 2);
    const create = (branch: string) =>
      commandsOf(h.host, "workspace.create").find((c) => c.branch === branch)!;
    expect(create("feat/new")).toMatchObject({ requireNew: true });
    expect(create("feat/plain")).not.toHaveProperty("requireNew");
  });

  it("refuses a branch PiFi already has a worktree for, and keeps the default", async () => {
    await open({ branch: "feat/known" });
    await until(() => commandsOf(h.host, "workspace.create").length === 1);
    await until(() =>
      store()
        .workspaces.list()
        .some((w) => w.branch === "feat/known"),
    );
    const refused = { projectId: h.project.id, branch: "feat/known", requireNew: true };
    expect(() => startSessionOnBranch(h.t.c.ctx, refused)).toThrow(
      expect.objectContaining({ code: "branch_exists" }),
    );
    await expect(openBranch(h.t.c.ctx, refused)).rejects.toMatchObject({ code: "branch_exists" });
    // Without the option the branch is opened as before.
    const again = await open({ branch: "feat/known" });
    expect(again.body.created).toBe(false);
  });

  it("fails the session with the host's refusal, and creates no worktree", async () => {
    await withFeature();
    h.override = (cmd) => {
      if (cmd.type === "workspace.create") {
        return {
          __error: { code: "branch_exists", message: `Branch ${cmd.branch} already exists` },
        };
      }
      return undefined;
    };
    const { created, session } = await openBranch(h.t.c.ctx, {
      projectId: h.project.id,
      branch: "local-only",
      requireNew: true,
    });
    expect(created).toBe(true);
    await until(() => store().sessions.require(session.id).runtime === "failed");
    expect(store().sessions.require(session.id).runtimeDetail).toContain(
      "Branch local-only already exists",
    );
    expect(commandsOf(h.host, "session.start")).toHaveLength(0);
    expect(
      store()
        .workspaces.list()
        .some((w) => w.branch === "local-only"),
    ).toBe(false);
  });

  it("is never sent to a host that would check the branch out", async () => {
    const { session } = await openBranch(h.t.c.ctx, {
      projectId: h.project.id,
      branch: "feat/old-host",
      requireNew: true,
    });
    await until(() => store().sessions.require(session.id).runtime === "failed");
    expect(store().sessions.require(session.id).runtimeDetail).toContain(
      "cannot check that the branch is new",
    );
    expect(commandsOf(h.host, "workspace.create")).toHaveLength(0);
  });
});

describe("pifi_start_session", () => {
  const features = [
    "agentRequests.v1",
    "policies.v1",
    "trackers.v1",
    "gitLog.v1",
    "gitGraph.v1",
    "fileIndex.v1",
    "sessionSpawn.v1",
  ];
  const args = (branch: string, over: Record<string, unknown> = {}) => ({
    branch,
    prompt: "Fix the login retry",
    context: "fresh" as const,
    gate: "none" as const,
    ...over,
  });

  async function parent() {
    const r = await open({ branch: "main" });
    await until(() => !!store().sessions.get(r.body.session.id)?.nativeHandle);
    return store().sessions.require(r.body.session.id);
  }

  it("starts a child on its own branch with a preamble, and subscribes the caller", async () => {
    const caller = await parent();
    expect(() =>
      spawnSession(h.t.c.ctx, caller, args("feat/a"), { chainId: null, depth: -1 }),
    ).toThrow(expect.objectContaining({ code: "unsupported_capability" }));
    await h.host.close();
    await h.host.open({ features });
    const result = store().tx(() =>
      spawnSession(h.t.c.ctx, caller, args("feat/a"), { chainId: "chain", depth: 0 }),
    );
    expect(result.session).toMatchObject({ branch: "feat/a", runtime: "starting" });
    const child = store().sessions.require(result.session.id);
    expect(child.startedBy).toEqual({ kind: "session", sessionId: caller.id });
    expect(
      store()
        .db.prepare(
          "SELECT id, subscriber_id, trigger_kind, chain_id, depth FROM session_subscriptions",
        )
        .all(),
    ).toEqual([
      {
        id: result.subscriptionId,
        subscriber_id: caller.id,
        trigger_kind: "launch",
        chain_id: "chain",
        depth: 1,
      },
    ]);
    await until(() => commandsOf(h.host, "session.start").length === 2);
    const prompt = commandsOf(h.host, "session.start")[1]!.initialPrompt!;
    expect(prompt).toContain(`started by another session, "${caller.title}" (${caller.id})`);
    expect(prompt).toContain(`in its own worktree, ${child.cwd}.`);
    expect(prompt).toContain("look it up with pifi_read_session");
    expect(prompt.endsWith("Task:\nFix the login retry")).toBe(true);
    // The web app sees who waits on whom, and later the reply that came back.
    const families = await h.t.admin("GET", "/api/session-families");
    expect(families.body.waits).toMatchObject([
      {
        id: result.subscriptionId,
        sessionId: child.id,
        subscriberSessionId: caller.id,
        trigger: "launch",
        gate: "none",
      },
    ]);
    expect(families.body.outcomes).toEqual([]);
    h.t.c.events.emit("session.settled", {
      session: store().sessions.require(child.id),
      previousRuntime: "running",
      aborted: false,
      lastAssistantText: "All done",
      runText: `All done. ${"Details. ".repeat(500)}`,
      deliveryIds: [],
    });
    await until(
      async () => (await h.t.admin("GET", "/api/session-families")).body.waits.length === 0,
    );
    // The list, polled often, carries the start of each reply; the reply by id is whole.
    const after = await h.t.admin("GET", "/api/session-families");
    expect(after.body.outcomes).toMatchObject([
      { subscriberSessionId: caller.id, snapshot: { sessionId: child.id }, replyPreview: true },
    ]);
    expect(after.body.outcomes[0].snapshot.lastReply).toMatch(/^All done\. Details\./);
    expect(after.body.outcomes[0].snapshot.lastReply.length).toBe(301);
    const one = await h.t.admin(
      "GET",
      `/api/session-outcomes/${after.body.outcomes[0].snapshot.outcomeId}`,
    );
    expect(one.body.snapshot.outcome).toBe("replied");
    expect(one.body.snapshot.lastReply).toBe(`All done. ${"Details. ".repeat(500)}`);
    expect(one.body.replyPreview).toBeUndefined();
    expect((await h.t.admin("GET", "/api/session-outcomes/out_missing")).status).toBe(404);
    // A child may start sessions one level further, and a grandchild cannot.
    expect(prompt).toContain("You may start sessions of your own");
    const grand = store().tx(() =>
      spawnSession(h.t.c.ctx, child, args("feat/b"), { chainId: null, depth: -1 }),
    );
    const grandchild = store().sessions.require(grand.session.id);
    expect(grandchild.startedBy).toEqual({ kind: "session", sessionId: child.id });
    await until(() => commandsOf(h.host, "session.start").length === 3);
    expect(commandsOf(h.host, "session.start")[2]!.initialPrompt).toContain(
      "You cannot start sessions yourself.",
    );
    expect(() =>
      spawnSession(h.t.c.ctx, grandchild, args("feat/c"), { chainId: null, depth: -1 }),
    ).toThrow(expect.objectContaining({ code: "forbidden" }));
  });

  it("caps a whole family at twelve open started sessions, counted against its root", async () => {
    const caller = await parent();
    await h.host.close();
    await h.host.open({ features });
    const children = [];
    for (let i = 0; i < 6; i++) {
      children.push(
        store().sessions.require(
          spawnSession(h.t.c.ctx, caller, args(`feat/f${i}`), { chainId: null, depth: -1 }).session
            .id,
        ),
      );
    }
    for (let i = 0; i < 6; i++) {
      spawnSession(h.t.c.ctx, children[i % 2]!, args(`feat/g${i}`), { chainId: null, depth: -1 });
    }
    // Each child is under its own six, but the family has twelve.
    expect(() =>
      spawnSession(h.t.c.ctx, children[2]!, args("feat/g6"), { chainId: null, depth: -1 }),
    ).toThrow(
      expect.objectContaining({ code: "rate_limited", message: expect.stringMatching(/family/) }),
    );
    // Closing one frees a place anywhere in the family.
    store().putSession({ ...children[5]!, archivedAt: store().nowIso() });
    expect(() =>
      spawnSession(h.t.c.ctx, children[2]!, args("feat/g6"), { chainId: null, depth: -1 }),
    ).not.toThrow();
  });

  it("refuses past the reply limit and at six live children", async () => {
    const caller = await parent();
    await h.host.close();
    await h.host.open({ features });
    expect(() =>
      spawnSession(h.t.c.ctx, caller, args("feat/deep"), { chainId: "c", depth: 4 }),
    ).toThrow(expect.objectContaining({ code: "invalid_request" }));
    for (let i = 0; i < 6; i++) {
      spawnSession(h.t.c.ctx, caller, args(`feat/c${i}`), { chainId: null, depth: -1 });
    }
    expect(() =>
      spawnSession(h.t.c.ctx, caller, args("feat/c6"), { chainId: null, depth: -1 }),
    ).toThrow(expect.objectContaining({ code: "rate_limited" }));
  });

  it("refuses to start sessions once the run's budget is spent, counting what it started", async () => {
    const caller = await parent();
    await h.host.close();
    await h.host.open({ features });
    const now = store().nowIso();
    store().runs.upsert({
      id: "run_budget",
      taskId: "tsk_budget",
      sessionId: caller.id,
      hostId: caller.hostId,
      dispatchKey: "run_budget",
      attempt: 1,
      state: "running",
      controlMode: "automated",
      controlRevision: 1,
      continuationsUsed: 0,
      infraRetries: 0,
      nextAttemptAt: null,
      startedAt: now,
      endedAt: null,
      outcome: null,
      limits: {
        enabled: true,
        objective: "Keep going",
        maxContinuations: 5,
        maxElapsedMinutes: 60,
        maxTokens: null,
        maxCostUsd: 1,
      },
      usage: { tokens: null, costUsd: null, accounting: "unavailable", note: null },
      checks: [],
      createdAt: now,
      updatedAt: now,
    } as never);
    store().putSession({
      ...store().sessions.require(caller.id),
      runId: "run_budget",
      stats: { tokens: 10, costUsd: 0.4 } as never,
    });
    const first = spawnSession(h.t.c.ctx, store().sessions.require(caller.id), args("feat/b1"), {
      chainId: null,
      depth: -1,
    });
    // The started session spends the rest: neither the starter nor it can start more.
    store().putSession({
      ...store().sessions.require(first.session.id),
      stats: { tokens: 10, costUsd: 0.7 } as never,
    });
    for (const who of [caller.id, first.session.id]) {
      expect(() =>
        spawnSession(h.t.c.ctx, store().sessions.require(who), args(`feat/b-${who}`), {
          chainId: null,
          depth: -1,
        }),
      ).toThrow(
        expect.objectContaining({ code: "forbidden", message: expect.stringMatching(/budget/) }),
      );
    }
  });

  it("counts a fork's copied conversation once in the family budget", async () => {
    const caller = await parent();
    await h.host.close();
    await h.host.open({ features });
    const now = store().nowIso();
    store().runs.upsert({
      id: "run_fork",
      taskId: "tsk_fork",
      sessionId: caller.id,
      hostId: caller.hostId,
      dispatchKey: "run_fork",
      attempt: 1,
      state: "running",
      controlMode: "automated",
      controlRevision: 1,
      continuationsUsed: 0,
      infraRetries: 0,
      nextAttemptAt: null,
      startedAt: now,
      endedAt: null,
      outcome: null,
      limits: {
        enabled: true,
        objective: "Keep going",
        maxContinuations: 5,
        maxElapsedMinutes: 60,
        maxTokens: null,
        maxCostUsd: 1,
      },
      usage: { tokens: null, costUsd: null, accounting: "unavailable", note: null },
      checks: [],
      createdAt: now,
      updatedAt: now,
    } as never);
    store().putSession({
      ...store().sessions.require(caller.id),
      runId: "run_fork",
      stats: { tokens: 10, costUsd: 0.6 } as never,
    });
    const fork = spawnSession(
      h.t.c.ctx,
      store().sessions.require(caller.id),
      args("feat/fork-budget", { context: "fork" }),
      { chainId: null, depth: -1 },
    );
    // Pi counts the copied conversation as the fork's own: 0.6 carried over, 0.1 its own.
    store().putSession({
      ...store().sessions.require(fork.session.id),
      stats: { tokens: 12, costUsd: 0.7 } as never,
    });
    expect(familyBudget(store(), store().sessions.require(caller.id))).toMatchObject({
      costUsd: expect.closeTo(0.7, 5),
      spent: false,
    });
  });

  it("counts stopped and interrupted children that can be resumed toward the six", async () => {
    const caller = await parent();
    await h.host.close();
    await h.host.open({ features });
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      ids.push(
        spawnSession(h.t.c.ctx, caller, args(`feat/r${i}`), { chainId: null, depth: -1 }).session
          .id,
      );
    }
    await until(() => commandsOf(h.host, "session.start").length === 7);
    // A host restart leaves them stopped or interrupted, each one message from running again.
    for (const [i, id] of ids.entries()) {
      store().putSession({
        ...store().sessions.require(id),
        runtime: i % 2 ? "stopped" : "interrupted",
        nativeHandle: { sessionId: `n-${id}`, sessionFile: `/s/${id}.jsonl` },
      });
    }
    expect(() =>
      spawnSession(h.t.c.ctx, caller, args("feat/r6"), { chainId: null, depth: -1 }),
    ).toThrow(expect.objectContaining({ code: "rate_limited" }));
    // A start that failed with no conversation frees its place.
    store().putSession({
      ...store().sessions.require(ids[0]!),
      runtime: "failed",
      nativeHandle: null,
    });
    expect(() =>
      spawnSession(h.t.c.ctx, caller, args("feat/r6"), { chainId: null, depth: -1 }),
    ).not.toThrow();
  });

  it("starts again on a branch whose earlier start failed", async () => {
    const caller = await parent();
    await h.host.close();
    await h.host.open({ features });
    const first = spawnSession(h.t.c.ctx, caller, args("feat/retry"), {
      chainId: null,
      depth: -1,
    }).session.id;
    await until(() => commandsOf(h.host, "session.start").length === 2);
    const conflict = () =>
      spawnSession(h.t.c.ctx, caller, args("feat/retry"), { chainId: null, depth: -1 });
    expect(conflict).toThrow(expect.objectContaining({ code: "conflict" }));
    store().putSession({
      ...store().sessions.require(first),
      runtime: "failed",
      nativeHandle: null,
    });
    const second = conflict().session;
    expect(second.id).not.toBe(first);
    expect(store().sessions.require(second.id).workspaceId).toBe(
      store().sessions.require(first).workspaceId,
    );
  });

  it("forks the caller's conversation and says so", async () => {
    const caller = await parent();
    await h.host.close();
    await h.host.open({ features });
    const previous = h.override!;
    h.override = (cmd, id) =>
      cmd.type === "session.fork"
        ? { sessionId: "forked", sessionFile: "/s/forked.jsonl" }
        : previous(cmd, id);
    spawnSession(
      h.t.c.ctx,
      caller,
      args("feat/fork", { context: "fork" }),
      { chainId: null, depth: -1 },
      "call_spawn",
    );
    await until(() => commandsOf(h.host, "session.start").length === 2);
    // The copy ends at the call, not at whatever the caller did while the worktree was made.
    expect(commandsOf(h.host, "session.fork")[0]).toMatchObject({
      sessionId: caller.id,
      toolCallId: "call_spawn",
    });
    const prompt = commandsOf(h.host, "session.start")[1]!.initialPrompt!;
    expect(prompt).toContain("Everything above this message is that session's conversation");
    expect(prompt).not.toContain("pifi_read_session");
    // The copied conversation's paths are the starter's: the child is told where it works.
    expect(prompt).toContain(
      `its working directory is ${caller.cwd}): work in ${ROOT}/.worktrees/feat-fork, not there.`,
    );
  });

  it("runs a fork on the caller's model, a fresh child on its profile's, or on the one asked for", async () => {
    const caller = store().putSession({
      ...(await parent()),
      model: {
        provider: "anthropic",
        id: "claude-opus",
        name: null,
        contextWindow: null,
        reasoning: true,
        thinkingLevels: ["off", "high"],
      },
    });
    await h.host.close();
    await h.host.open({ features });
    const previous = h.override!;
    h.override = (cmd, id) =>
      cmd.type === "session.fork"
        ? { sessionId: `f-${cmd.cwd}`, sessionFile: `/s/f-${cmd.cwd.split("/").pop()}.jsonl` }
        : previous(cmd, id);
    const cause = { chainId: null, depth: -1 };
    spawnSession(h.t.c.ctx, caller, args("feat/m1", { context: "fork" }), cause);
    spawnSession(h.t.c.ctx, caller, args("feat/m2"), cause);
    spawnSession(
      h.t.c.ctx,
      caller,
      args("feat/m3", { context: "fork", model: "openai/gpt-x", thinking: "low" }),
      cause,
    );
    await until(() => commandsOf(h.host, "session.start").length === 4);
    const profiles = Object.fromEntries(
      commandsOf(h.host, "session.start").map((c) => [c.workspacePath.split("/").pop(), c.profile]),
    );
    expect(profiles["feat-m1"]).toMatchObject({ provider: "anthropic", model: "claude-opus" });
    expect(profiles["feat-m2"]).toMatchObject({ provider: null, model: null });
    expect(profiles["feat-m3"]).toMatchObject({
      provider: "openai",
      model: "gpt-x",
      thinking: "low",
    });
  });

  it("refuses a second start on a branch whose worktree is still being created", async () => {
    const caller = await parent();
    await h.host.close();
    await h.host.open({ features });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const base = h.override;
    h.override = async (cmd: HostCommand) => {
      if (cmd.type === "workspace.create") await held;
      return base?.(cmd);
    };
    store().tx(() =>
      spawnSession(h.t.c.ctx, caller, args("feat/twice"), { chainId: null, depth: -1 }),
    );
    await until(() => commandsOf(h.host, "workspace.create").length > 0);
    expect(() =>
      spawnSession(h.t.c.ctx, caller, args("feat/twice"), { chainId: null, depth: -1 }),
    ).toThrow(
      expect.objectContaining({
        code: "conflict",
        message: expect.stringMatching(/already has a session/),
      }),
    );
    release();
  });

  it("closes a child still being created, and it never starts", async () => {
    const caller = await parent();
    await h.host.close();
    await h.host.open({ features });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const base = h.override;
    h.override = async (cmd: HostCommand) => {
      if (cmd.type === "workspace.create") await held;
      // A host that has never seen the session answers stop with not_found (an older host).
      if (cmd.type === "session.stop")
        return { __error: { code: "not_found", message: "unknown" } };
      return base?.(cmd);
    };
    const starts = commandsOf(h.host, "session.start").length;
    const { session } = store().tx(() =>
      spawnSession(h.t.c.ctx, caller, args("feat/creating"), { chainId: null, depth: -1 }),
    );
    await until(() => commandsOf(h.host, "workspace.create").length > 0);
    stopStartedSession(h.t.c.ctx, caller, { sessionId: session.id, action: "close" });
    await until(() => store().sessions.require(session.id).archivedAt !== null);
    release();
    await until(() => store().sessions.require(session.id).runtime === "stopped");
    await new Promise((r) => setTimeout(r, 100));
    expect(commandsOf(h.host, "session.start")).toHaveLength(starts);
    expect(store().sessions.require(session.id).runtimeDetail).toBe("Closed before it started");
  });

  it("closes a child's own started sessions with it, and lets the root stop a grandchild", async () => {
    const caller = await parent();
    await h.host.close();
    await h.host.open({ features });
    const child = spawnSession(h.t.c.ctx, caller, args("feat/mid"), { chainId: null, depth: -1 });
    const middle = () => store().sessions.require(child.session.id);
    await until(() => commandsOf(h.host, "session.start").length === 2);
    const grand = spawnSession(h.t.c.ctx, middle(), args("feat/leaf"), {
      chainId: null,
      depth: -1,
    });
    const leaf = () => store().sessions.require(grand.session.id);
    await until(() => commandsOf(h.host, "session.start").length === 3);
    store().putSession({ ...leaf(), runtime: "running" });
    // The root may interrupt a session its child started.
    expect(
      stopStartedSession(h.t.c.ctx, caller, { sessionId: leaf().id, action: "interrupt" }),
    ).toMatchObject({ ok: true });
    await until(() => commandsOf(h.host, "session.abort").length === 1);
    store().putSession({ ...leaf(), runtime: "idle" });
    store().putSession({ ...middle(), runtime: "idle" });
    // Closing the child closes the grandchild first: nothing is left without a starter.
    stopStartedSession(h.t.c.ctx, caller, { sessionId: middle().id, action: "close" });
    await until(() => middle().archivedAt !== null);
    expect(leaf().archivedAt).not.toBeNull();
    // A sibling family is not reachable this way.
    expect(() =>
      stopStartedSession(h.t.c.ctx, middle(), { sessionId: caller.id, action: "close" }),
    ).toThrow(expect.objectContaining({ code: "forbidden" }));
  });

  it("lets a session interrupt or close the sessions it started, and no others", async () => {
    const caller = await parent();
    await h.host.close();
    await h.host.open({ features });
    const { session } = spawnSession(h.t.c.ctx, caller, args("feat/stop"), {
      chainId: null,
      depth: -1,
    });
    await until(() => commandsOf(h.host, "session.start").length === 2);
    const child = () => store().sessions.require(session.id);
    // Not its own: refused, and nothing reaches the host.
    expect(() =>
      stopStartedSession(h.t.c.ctx, child(), { sessionId: caller.id, action: "close" }),
    ).toThrow(expect.objectContaining({ code: "forbidden" }));
    // Still starting: nothing to interrupt yet, and saying it worked would be wrong.
    store().putSession({ ...child(), runtime: "starting" });
    expect(() =>
      stopStartedSession(h.t.c.ctx, caller, { sessionId: session.id, action: "interrupt" }),
    ).toThrow(expect.objectContaining({ code: "conflict" }));
    store().putSession({ ...child(), runtime: "running" });
    expect(
      stopStartedSession(h.t.c.ctx, caller, { sessionId: session.id, action: "interrupt" }),
    ).toMatchObject({ ok: true, action: "interrupt", status: "started" });
    await until(() => commandsOf(h.host, "session.abort").length === 1);
    expect(child().archivedAt).toBeNull();
    store().putSession({ ...child(), runtime: "idle" });
    stopStartedSession(h.t.c.ctx, caller, { sessionId: session.id, action: "close" });
    await until(() => child().archivedAt !== null);
    expect(commandsOf(h.host, "session.stop")).toHaveLength(1);
    expect(() =>
      stopStartedSession(h.t.c.ctx, caller, { sessionId: session.id, action: "close" }),
    ).toThrow(expect.objectContaining({ code: "conflict" }));
  });
});
