// @module-tag slow

import type { Workspace } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  archiveEndedSessions,
  DEFAULT_SESSION_LIFECYCLE,
  sweepStaleSessionState,
  updateSessionLifecycleSettings,
} from "../src/session-retention.js";
import {
  enrollHost,
  FakeHost,
  hostSession,
  startCoordinator,
  type TestCoordinator,
} from "./helpers.js";

let t: TestCoordinator;
afterEach(async () => {
  await t?.cleanup();
});

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

describe("archiving ended sessions", () => {
  it("keeps a branch's latest session and archives the older ended ones", async () => {
    t = await startCoordinator();
    const store = t.c.store;
    const host = await FakeHost.connect(t, await enrollHost(t));
    const put = (id: string, over: Record<string, unknown>) =>
      host.event("session.updated", hostSession(id, { runtime: "stopped", ...over }));
    await put("ses_old", { lastActivityAt: ago(10) });
    await put("ses_older_pinned", { lastActivityAt: ago(9) });
    await put("ses_mid", { lastActivityAt: ago(5) });
    await put("ses_recent", { lastActivityAt: ago(1) });
    await put("ses_latest", { lastActivityAt: ago(0.1) });
    await put("ses_live_old", { runtime: "idle", lastActivityAt: ago(20) });
    // Alone on its branch: the primary, however old.
    await put("ses_alone", { cwd: "/tmp/elsewhere", lastActivityAt: ago(30) });
    const now = store.nowIso();
    store.scopes.upsert({
      id: "viw_pin",
      name: "pins",
      mode: "pinned",
      projectIds: null,
      hostIds: null,
      sessionIds: ["ses_older_pinned"],
      source: null,
      createdAt: now,
      updatedAt: now,
    });

    const archived = archiveEndedSessions(store).map((s) => s.id);
    // A pin is membership only: the pinned session is archived like any other, and unpinned.
    expect(archived.sort()).toEqual(["ses_alone", "ses_mid", "ses_old", "ses_older_pinned"]);
    expect(store.sessions.require("ses_old").archivedAt).not.toBeNull();
    expect(store.scopes.require("viw_pin").sessionIds).toEqual([]);
    for (const id of ["ses_recent", "ses_latest", "ses_live_old"])
      expect(store.sessions.require(id).archivedAt, id).toBeNull();
    expect(archiveEndedSessions(store)).toEqual([]);
    expect(
      archiveEndedSessions(store, { ...DEFAULT_SESSION_LIFECYCLE, archiveEndedAfterDays: 0 }),
    ).toEqual([]);

    // Its Pi comes back in a terminal: the session is work again.
    await put("ses_old", { runtime: "idle", lastActivityAt: store.nowIso() });
    expect(store.sessions.require("ses_old").archivedAt).toBeNull();
  });

  it("clears questions and pins an older release left behind", async () => {
    t = await startCoordinator();
    const store = t.c.store;
    const host = await FakeHost.connect(t, await enrollHost(t));
    await host.event("session.updated", hostSession("ses_stuck", { runtime: "stopped" }));
    await host.event("session.updated", hostSession("ses_live", { runtime: "running" }));
    await host.event("session.updated", hostSession("ses_gone", { runtime: "stopped" }));
    const now = store.nowIso();
    // What 0.19 left: a terminal-only dialog and an adapter question on a stopped session.
    const dialog = (id: string, sessionId: string) => ({
      id,
      sessionId,
      revision: 1,
      source: { kind: "unsupported_custom" as const, title: null },
      adapterId: null,
      title: "Terminal-only interface requested",
      presentation: { t: "text" as const, text: "unsupported" },
      state: "unsupported" as const,
      resolution: null,
      createdAt: now,
    });
    store.putInteraction(dialog("int_stuck", "ses_stuck"));
    store.putInteraction(dialog("int_live", "ses_live"));
    const raise = (sessionId: string, reason: "needs_input" | "ready_for_review") =>
      store.putAttention({
        id: `att_${sessionId}_${reason}`,
        sessionId,
        taskId: null,
        projectId: null,
        reason,
        severity: "warning",
        summary: "x",
        interactionId: null,
        deepLink: "/attention",
        acknowledgedAt: now,
        resolvedAt: null,
        createdAt: now,
      });
    raise("ses_stuck", "needs_input");
    raise("ses_stuck", "ready_for_review");
    raise("ses_live", "needs_input");
    store.putSession({ ...store.sessions.require("ses_gone"), archivedAt: now });
    store.scopes.upsert({
      id: "viw_old",
      name: "old",
      mode: "pinned",
      projectIds: null,
      hostIds: null,
      sessionIds: ["ses_stuck", "ses_gone", "ses_missing"],
      source: null,
      createdAt: now,
      updatedAt: now,
    });

    expect(sweepStaleSessionState(store, t.c.attention)).toEqual({ sessions: 1, pins: 2 });
    expect(store.interactions.require("int_stuck").state).toBe("expired");
    expect(store.interactions.require("int_live").state).toBe("unsupported");
    const open = store.attention.list("resolved_at IS NULL").map((a) => a.id);
    expect(open.sort()).toEqual(["att_ses_live_needs_input", "att_ses_stuck_ready_for_review"]);
    expect(store.scopes.require("viw_old").sessionIds).toEqual(["ses_stuck"]);
    expect(sweepStaleSessionState(store, t.c.attention)).toEqual({ sessions: 0, pins: 0 });
  });
});

/** A project with a main checkout and a managed worktree `topic`, on the enrolled host. */
async function withWorktrees() {
  t = await startCoordinator();
  const store = t.c.store;
  const creds = await enrollHost(t);
  const host = await FakeHost.connect(t, creds);
  const now = store.nowIso();
  store.putProject({
    id: "project",
    name: "App",
    repoIdentity: "https://github.com/upstream/app",
    defaultProfileId: null,
    defaultHostId: creds.hostId,
    maxConcurrentRuns: 1,
    automationEnabled: false,
    setupCommand: null,
    checks: [],
    workspaceSharing: "single_writer",
    worktreeDir: ".worktrees",
    createdAt: now,
    updatedAt: now,
  });
  store.putCheckout({
    id: "checkout",
    projectId: "project",
    hostId: creds.hostId,
    path: "/repo",
    commonDir: "/repo/.git",
    defaultBranch: "main",
    createdAt: now,
  });
  const ws = (id: string, path: string, branch: string, provenance: Workspace["provenance"]) => {
    const w: Workspace = {
      id,
      hostId: creds.hostId,
      projectId: "project",
      checkoutId: "checkout",
      path,
      branch,
      baseBranch: "main",
      provenance,
      git: { dirty: false, changedFiles: 0, ahead: 0, behind: 0, unmerged: false },
      setup: { state: "none", log: "" },
      archivedAt: null,
      updatedAt: now,
    };
    store.putWorkspace(w);
    return w;
  };
  const main = ws("ws_main", "/repo", "main", "main");
  const topic = ws("ws_topic", "/repo/topic", "topic", "managed");
  const put = (id: string, cwd: string, over: Record<string, unknown> = {}) =>
    host.event("session.updated", hostSession(id, { runtime: "stopped", cwd, ...over }));
  return { store, host, main, topic, put };
}

describe("lifecycle rules", () => {
  it("keeps an unlanded worktree's primary, archives its older extras", async () => {
    const { store, put, topic } = await withWorktrees();
    await put("ses_primary", "/repo/topic", { lastActivityAt: ago(30) });
    await put("ses_extra", "/repo/topic", { lastActivityAt: ago(40) });
    expect(archiveEndedSessions(store).map((s) => s.id)).toEqual(["ses_extra"]);
    expect(store.sessions.require("ses_primary").archivedAt).toBeNull();

    // It lands: the whole branch is archived.
    store.putWorkspace({
      ...topic,
      github: {
        repository: "upstream/app",
        headRepository: "upstream/app",
        branch: "topic",
        fetchedAt: store.nowIso(),
        attemptedAt: store.nowIso(),
        status: "ready",
        reason: null,
        pullRequest: {
          nodeId: "PR_node_A",
          number: 1,
          url: "https://github.com/upstream/app/pull/1",
          title: "Fix",
          state: "MERGED",
          isDraft: false,
          headRefName: "topic",
          headRefOid: "a".repeat(40),
          headRepository: "upstream/app",
          baseRefName: "main",
          mergeable: "UNKNOWN",
          mergeStateStatus: "UNKNOWN",
          reviewDecision: null,
          mergeQueueEnabled: false,
          inMergeQueue: false,
          autoMergeEnabled: false,
          squashMergeAllowed: true,
        },
        checks: [],
        checksComplete: true,
        threads: [],
        threadsComplete: true,
        truncated: false,
      },
    });
    expect(
      archiveEndedSessions(store)
        .map((s) => s.id)
        .sort(),
    ).toEqual(["ses_primary"]);
  });

  it("a worktree landed without a pull request no longer keeps its primary", async () => {
    const { store, put, topic } = await withWorktrees();
    await put("ses_primary", "/repo/topic", { lastActivityAt: ago(30) });
    await put("ses_extra", "/repo/topic", { lastActivityAt: ago(40) });
    store.putWorkspace({ ...topic, git: { ...topic.git!, landed: true } });
    expect(
      archiveEndedSessions(store)
        .map((s) => s.id)
        .sort(),
    ).toEqual(["ses_extra", "ses_primary"]);
  });

  it("archives the sessions of a worktree that is gone, whatever their age", async () => {
    const { store, put, topic } = await withWorktrees();
    await put("ses_fresh", "/repo/topic", { lastActivityAt: ago(0.01) });
    store.putWorkspace({ ...topic, archivedAt: store.nowIso() });
    expect(archiveEndedSessions(store).map((s) => s.id)).toEqual(["ses_fresh"]);
  });

  it("gives a main checkout no primary protection", async () => {
    const { store, put } = await withWorktrees();
    await put("ses_old_latest", "/repo", { lastActivityAt: ago(30) });
    await put("ses_recent", "/repo", { lastActivityAt: ago(1) });
    expect(archiveEndedSessions(store).map((s) => s.id)).toEqual(["ses_old_latest"]);
  });

  it("keeps unread sessions longer", async () => {
    const { store, put } = await withWorktrees();
    await put("ses_unread", "/repo", { lastActivityAt: ago(5), unreadSince: ago(5) });
    await put("ses_read", "/repo", { lastActivityAt: ago(5) });
    expect(archiveEndedSessions(store).map((s) => s.id)).toEqual(["ses_read"]);
    await put("ses_unread_old", "/repo", { lastActivityAt: ago(8), unreadSince: ago(8) });
    expect(archiveEndedSessions(store).map((s) => s.id)).toEqual(["ses_unread_old"]);
  });

  it("archives a session when its Pi ends by quit, unless a worktree keeps it", async () => {
    const { store, put } = await withWorktrees();
    await put("ses_main", "/repo", { runtime: "idle" });
    await put("ses_topic", "/repo/topic", { runtime: "idle" });
    await put("ses_hup", "/repo", { runtime: "idle" });
    await put("ses_main", "/repo", { runtime: "stopped", endedBy: "quit" });
    await put("ses_topic", "/repo/topic", { runtime: "stopped", endedBy: "quit" });
    await put("ses_hup", "/repo", { runtime: "stopped", endedBy: "signal" });
    expect(store.sessions.require("ses_main").archivedAt).not.toBeNull();
    expect(store.sessions.require("ses_topic").archivedAt).toBeNull();
    expect(store.sessions.require("ses_hup").archivedAt).toBeNull();

    // Turned off: quitting archives nothing.
    updateSessionLifecycleSettings(store, { archiveWhenClosed: false });
    await put("ses_other", "/repo", { runtime: "idle" });
    await put("ses_other", "/repo", { runtime: "stopped", endedBy: "quit" });
    expect(store.sessions.require("ses_other").archivedAt).toBeNull();
  });

  it("releases a session: archives an ended one, remembers a live hand-started one", async () => {
    const { store, put } = await withWorktrees();
    await put("ses_ended", "/repo");
    const r = await t!.admin("POST", "/api/sessions/ses_ended/release");
    expect(r.status).toBe(200);
    expect(store.sessions.require("ses_ended")).toMatchObject({ releasedAt: expect.any(String) });
    expect(store.sessions.require("ses_ended").archivedAt).not.toBeNull();

    await put("ses_run", "/repo", { runtime: "running" });
    expect((await t!.admin("POST", "/api/sessions/ses_run/release")).status).toBe(409);

    await put("ses_hand", "/repo", {
      runtime: "idle",
      external: { client: "herdr:default@mac" },
    });
    await t!.admin("POST", "/api/sessions/ses_hand/release");
    expect(store.sessions.require("ses_hand").archivedAt).toBeNull();
    expect(store.sessions.require("ses_hand").releasedAt).not.toBeNull();
    await put("ses_hand", "/repo", { runtime: "stopped", endedBy: "signal" });
    expect(store.sessions.require("ses_hand").archivedAt).not.toBeNull();
  });

  it("releasing a session its branch keeps marks it read, so it stops notifying", async () => {
    const { store, put } = await withWorktrees();
    await put("ses_topic", "/repo/topic", {
      runtime: "stopped",
      endedBy: "signal",
      unreadSince: ago(0.1),
    });
    expect(store.sessions.require("ses_topic").unreadSince).not.toBeNull();
    await t!.admin("POST", "/api/sessions/ses_topic/release");
    const s = store.sessions.require("ses_topic");
    expect(s.archivedAt).toBeNull();
    expect(s.releasedAt).not.toBeNull();
    expect(s.unreadSince).toBeNull();
  });

  it("lists archived sessions in pages and searches them", async () => {
    const { store, put } = await withWorktrees();
    for (const [id, title, days] of [
      ["ses_a", "alpha fix", 3],
      ["ses_b", "beta 100%", 2],
      ["ses_c", "gamma fix", 1],
    ] as const) {
      await put(id, "/repo", { title, lastActivityAt: ago(days) });
      store.putSession({ ...store.sessions.require(id), archivedAt: store.nowIso() });
    }
    await put("ses_live", "/repo", { title: "fix live", runtime: "idle" });
    const list = async (qs: string) =>
      ((await t!.admin("GET", `/api/sessions?${qs}`)).body as { id: string }[]).map((s) => s.id);
    expect(await list("archived=only&topLevel=true&limit=2")).toEqual(["ses_c", "ses_b"]);
    expect(await list("archived=only&q=fix")).toEqual(["ses_c", "ses_a"]);
    expect(await list("archived=only&q=100%25")).toEqual(["ses_b"]);
    const before = store.sessions.require("ses_b").lastActivityAt;
    expect(await list(`archived=only&before=${encodeURIComponent(before)}`)).toEqual(["ses_a"]);
  });

  it("reads and changes the lifecycle settings", async () => {
    t = await startCoordinator();
    const get = async () => (await t!.admin("GET", "/api/settings/sessions")).body;
    expect(await get()).toEqual({
      archiveEndedAfterDays: 3,
      keepUnreadDays: 7,
      archiveWhenClosed: true,
      removeLandedWorktrees: false,
      sleepIdleAfterMinutes: 60,
    });
    const put = await t.admin("PUT", "/api/settings/sessions", { keepUnreadDays: 10 });
    expect(put.body).toEqual({
      archiveEndedAfterDays: 3,
      keepUnreadDays: 10,
      archiveWhenClosed: true,
      removeLandedWorktrees: false,
      sleepIdleAfterMinutes: 60,
    });
    expect(
      (await t.admin("PUT", "/api/settings/sessions", { archiveEndedAfterDays: -1 })).status,
    ).toBe(400);
  });
});
