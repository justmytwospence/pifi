// @module-tag slow
import type { DiffResult, Session, Workspace } from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listOverlaps, overlapFiles } from "../src/overlaps.js";
import { requireService } from "../src/services.js";
import {
  enrollHost,
  FakeHost,
  hostSession,
  startCoordinator,
  type TestCoordinator,
} from "./helpers.js";

let t: TestCoordinator;
let host: FakeHost;
let files: Record<string, string[]>;
/** Predicted conflicts by `ours|theirs` head; absent: merges cleanly. */
let conflicts: Record<string, string[]>;
/** What the host reports for a workspace's git state right now; absent: the host cannot say. */
let status: Record<string, { head: string; dirty: boolean }>;

/** Changed paths; `new <- old` is a rename. */
const diff = (paths: string[]): DiffResult => ({
  base: "main",
  files: paths.map((p) => {
    const [path, oldPath = null] = p.split(" <- ");
    return {
      path: path!,
      oldPath,
      added: 1,
      deleted: 0,
      status: oldPath ? ("renamed" as const) : ("modified" as const),
    };
  }),
  patch: null,
});

function workspace(id: string, branch: string | null, over: Partial<Workspace> = {}): Workspace {
  return {
    id,
    hostId: host.hostId,
    projectId: "project",
    checkoutId: "checkout",
    path: `/repo/${id}`,
    branch,
    baseBranch: "main",
    provenance: "managed",
    git: { dirty: false, changedFiles: 0, ahead: 1, behind: 0, unmerged: true },
    setup: { state: "none", log: "" },
    archivedAt: null,
    updatedAt: t.c.store.nowIso(),
    ...over,
  };
}

async function session(id: string, workspaceId: string, over: Partial<Session> = {}) {
  await host.event("session.updated", hostSession(id));
  return t.c.store.putSession({
    ...t.c.store.sessions.require(id),
    projectId: "project",
    workspaceId,
    ...over,
  });
}

const notices = () =>
  t.c.store.db
    .prepare(
      "SELECT recipient_session_id AS recipient, kind, sender_session_id AS sender FROM agent_messages ORDER BY seq",
    )
    .all() as { recipient: string; kind: string; sender: string | null }[];

beforeEach(async () => {
  files = {};
  conflicts = {};
  status = {};
  t = await startCoordinator({ schedulerTickMs: 0, dispatcher: { tickMs: 0 } });
  const creds = await enrollHost(t);
  host = new FakeHost(t.c.localUrl.replace("http", "ws"), creds.hostId, creds.credential);
  host.handler = (command) => {
    if (command.type === "workspace.diff") {
      const name = command.path.split("/").pop()!;
      if (files[name] === undefined) return { __error: { code: "internal", message: "no diff" } };
      return diff(files[name]);
    }
    if (command.type === "workspace.status") {
      const now = status[command.path.split("/").pop()!];
      if (!now) return { __error: { code: "internal", message: "no status" } };
      return {
        git: {
          dirty: now.dirty,
          changedFiles: 0,
          ahead: 1,
          behind: 0,
          unmerged: true,
          head: now.head,
        },
      };
    }
    if (command.type === "workspace.conflicts") {
      return {
        results: command.pairs.map((p) => ({
          ...p,
          conflicts: conflicts[`${p.ours}|${p.theirs}`] ?? [],
        })),
      };
    }
    return null;
  };
  await host.open({ features: ["agentRequests.v1", "policies.v1", "gitConflicts.v1"] });
  const now = t.c.store.nowIso();
  t.c.store.putProject({
    id: "project",
    name: "Project",
    repoIdentity: "https://github.com/test/project",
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
  t.c.store.putCheckout({
    id: "checkout",
    projectId: "project",
    hostId: creds.hostId,
    path: "/repo",
    commonDir: "/repo/.git",
    defaultBranch: "main",
    createdAt: now,
  });
  t.c.store.putWorkspace(workspace("wa", "branch-a"));
  t.c.store.putWorkspace(workspace("wb", "branch-b"));
  t.c.store.putWorkspace(workspace("wm", "main", { provenance: "main" }));
});

afterEach(async () => {
  await host?.close();
  await t?.cleanup();
});

describe("overlap notices", () => {
  it("tells both branches' sessions once about the files they share", async () => {
    const a = await session("sa", "wa");
    const b = await session("sb", "wb");
    const overlaps = requireService(t.c.ctx, "overlaps");
    files.wa = ["x.ts", "y.ts"];
    files.wb = ["y.ts", "z.ts"];
    await overlaps.measure(a);
    expect(notices()).toHaveLength(0); // wb is not measured yet
    await overlaps.measure(b);
    expect(notices()).toEqual([
      { recipient: "sa", kind: "completion", sender: null },
      { recipient: "sb", kind: "completion", sender: null },
    ]);
    const text = t.c.store.getSetting<{ text: string } | null>(
      `agentMessagePayload:${(t.c.store.db.prepare("SELECT id FROM agent_messages ORDER BY seq LIMIT 1").get() as { id: string }).id}`,
      null,
    );
    expect(text?.text).toContain("y.ts");
    expect(text?.text).toContain("branch-b"); // the first notice goes to sa, about wb
    // A note for later: it never starts a turn in a session whose prompt cache has expired.
    const ids = t.c.store.db.prepare("SELECT id FROM agent_messages").all() as { id: string }[];
    for (const { id } of ids) {
      expect(
        t.c.store.getSetting<{ wake: string }>(`agentMessageMeta:${id}`, { wake: "" }).wake,
      ).toBe("warm");
    }

    await overlaps.measure(b);
    expect(notices()).toHaveLength(2); // same shared files: nothing new

    files.wb = ["x.ts", "y.ts"];
    await overlaps.measure(b);
    expect(notices()).toHaveLength(4); // a new shared file notifies again
    expect(listOverlaps(t.c.store, ["project"])).toMatchObject([
      { workspaceIds: ["wa", "wb"], branches: ["branch-a", "branch-b"], files: ["x.ts", "y.ts"] },
    ]);
  });

  it("drops a pair when a branch is archived and forgets it so a new collision notifies", async () => {
    const a = await session("sa", "wa");
    const b = await session("sb", "wb");
    const overlaps = requireService(t.c.ctx, "overlaps");
    files.wa = ["y.ts"];
    files.wb = ["y.ts"];
    await overlaps.measure(a);
    await overlaps.measure(b);
    expect(notices()).toHaveLength(2);
    t.c.store.putWorkspace({
      ...t.c.store.workspaces.require("wb"),
      archivedAt: t.c.store.nowIso(),
    });
    expect(listOverlaps(t.c.store, ["project"])).toEqual([]);
    overlaps.notify("project"); // the stale notified hash goes away
    t.c.store.putWorkspace({ ...t.c.store.workspaces.require("wb"), archivedAt: null });
    t.clock.advance(1000);
    overlaps.notify("project");
    expect(notices()).toHaveLength(4);
  });

  it("stores nothing for a diff past the cap and ignores a stored truncated list", async () => {
    const a = await session("sa", "wa");
    const b = await session("sb", "wb");
    const overlaps = requireService(t.c.ctx, "overlaps");
    const many = Array.from({ length: 501 }, (_, i) => `f${i}.ts`);
    files.wa = many;
    files.wb = many;
    await overlaps.measure(a);
    await overlaps.measure(b);
    expect(overlapFiles(t.c.store, "wa")).toBeNull();
    expect(notices()).toHaveLength(0);
    // An older coordinator stored lists cut at 500: they never pair.
    const at = t.c.store.nowIso();
    const stored = { head: null, files: many.slice(0, 500), at, base: "main" };
    t.c.store.setSetting("overlap.files:wa", stored);
    t.c.store.setSetting("overlap.files:wb", stored);
    overlaps.notify("project");
    expect(notices()).toHaveLength(0);
    expect(listOverlaps(t.c.store, ["project"])).toEqual([]);
    expect(overlapFiles(t.c.store, "wa")).toBeNull(); // pifi_peers shows nothing either
  });

  it("forgets a list measured against a base the branch no longer has", async () => {
    const a = await session("sa", "wa");
    const b = await session("sb", "wb");
    const overlaps = requireService(t.c.ctx, "overlaps");
    files.wa = ["y.ts"];
    files.wb = ["y.ts"];
    await overlaps.measure(a);
    await overlaps.measure(b);
    expect(listOverlaps(t.c.store, ["project"])).toHaveLength(1);
    t.c.store.putWorkspace({ ...t.c.store.workspaces.require("wa"), baseBranch: "dev" });
    expect(overlapFiles(t.c.store, "wa")).toBeNull();
    expect(listOverlaps(t.c.store, ["project"])).toEqual([]);
    // A list from before bases were recorded is not trusted either.
    t.c.store.setSetting("overlap.files:wb", {
      head: null,
      files: ["y.ts"],
      at: t.c.store.nowIso(),
    });
    expect(overlapFiles(t.c.store, "wb")).toBeNull();
  });

  it("stamps the base the files were measured against when the default moves meanwhile", async () => {
    t.c.store.putWorkspace({ ...t.c.store.workspaces.require("wa"), baseBranch: null });
    const a = await session("sa", "wa");
    const overlaps = requireService(t.c.ctx, "overlaps");
    files.wa = ["y.ts"];
    const handler = host.handler;
    host.handler = (command, id) => {
      if (command.type === "workspace.diff") {
        // The default branch moves while the host measures against the old one.
        t.c.store.putCheckout({ ...t.c.store.checkouts.require("checkout"), defaultBranch: "dev" });
      }
      return handler(command, id);
    };
    await overlaps.measure(a);
    const sent = host.commands.find(({ command }) => command.type === "workspace.diff");
    expect(sent?.command).toMatchObject({ base: "main" });
    expect(t.c.store.getSetting<{ base?: string } | null>("overlap.files:wa", null)?.base).toBe(
      "main",
    );
    expect(overlapFiles(t.c.store, "wa")).toBeNull(); // measured against a base it no longer has
  });

  it("does not pair branches measured against different bases", async () => {
    t.c.store.putWorkspace({ ...t.c.store.workspaces.require("wb"), baseBranch: "dev" });
    const a = await session("sa", "wa");
    const b = await session("sb", "wb");
    const overlaps = requireService(t.c.ctx, "overlaps");
    files.wa = ["y.ts"];
    files.wb = ["y.ts"];
    await overlaps.measure(a);
    await overlaps.measure(b);
    expect(overlapFiles(t.c.store, "wb")).toMatchObject({ base: "dev" });
    expect(listOverlaps(t.c.store, ["project"])).toEqual([]);
    expect(notices()).toHaveLength(0);
  });

  it("ignores the main checkout and stores nothing when the host fails", async () => {
    const m = await session("sm", "wm");
    const a = await session("sa", "wa");
    const overlaps = requireService(t.c.ctx, "overlaps");
    files.wm = ["y.ts"];
    await overlaps.measure(m);
    expect(host.commands.some(({ command }) => command.type === "workspace.diff")).toBe(false);
    await expect(overlaps.measure(a)).rejects.toBeDefined(); // no files.wa: the host errors
    expect(overlapFiles(t.c.store, "wa")).toBeNull();
  });

  describe("conflict prediction", () => {
    const head = (c: string) => c.repeat(40);
    function heads(a: string, b: string) {
      t.c.store.putWorkspace({
        ...t.c.store.workspaces.require("wa"),
        git: { ...t.c.store.workspaces.require("wa").git, head: head(a) },
      });
      t.c.store.putWorkspace({
        ...t.c.store.workspaces.require("wb"),
        git: { ...t.c.store.workspaces.require("wb").git, head: head(b) },
      });
    }
    const texts = () =>
      (
        t.c.store.db.prepare("SELECT id FROM agent_messages ORDER BY seq").all() as { id: string }[]
      ).map(
        ({ id }) =>
          t.c.store.getSetting<{ text: string } | null>(`agentMessagePayload:${id}`, null)?.text ??
          "",
      );
    const conflictRequests = () =>
      host.commands.filter(({ command }) => command.type === "workspace.conflicts");

    it("sends a conflict notice for a pair that would conflict, naming only the conflicting files", async () => {
      const a = await session("sa", "wa");
      const b = await session("sb", "wb");
      heads("a", "b");
      conflicts[`${head("a")}|${head("b")}`] = ["y.ts"];
      files.wa = ["x.ts", "y.ts"];
      files.wb = ["x.ts", "y.ts"];
      const overlaps = requireService(t.c.ctx, "overlaps");
      await overlaps.measure(a);
      await overlaps.measure(b);
      expect(texts()).toHaveLength(2);
      expect(texts()[0]).toContain("[PiFi conflict notice]");
      expect(texts()[0]).toContain("would conflict in:\ny.ts");
      expect(texts()[0]).not.toContain("x.ts");
      expect(listOverlaps(t.c.store, ["project"])[0]).toMatchObject({ conflicts: ["y.ts"] });
      // Same heads: not asked again.
      await overlaps.measure(b);
      expect(conflictRequests()).toHaveLength(1);
      // A new head is predicted again.
      heads("a", "c");
      await overlaps.measure(b);
      expect(conflictRequests()).toHaveLength(2);
    });

    it("measures the head and dirty state fresh, so a clean prediction never hides new work", async () => {
      const a = await session("sa", "wa");
      const b = await session("sb", "wb");
      const overlaps = requireService(t.c.ctx, "overlaps");
      // Stored state is stale (no head at all); the host knows both are clean at a and b.
      status.wa = { head: head("a"), dirty: false };
      status.wb = { head: head("b"), dirty: false };
      files.wa = ["x.ts"];
      files.wb = ["x.ts"];
      await overlaps.measure(a);
      await overlaps.measure(b);
      expect(notices()).toHaveLength(0); // predicted clean at the real heads
      expect(t.c.store.workspaces.require("wa").git.head).toBe(head("a"));
      // wa leaves uncommitted work on a shared file: the old prediction no longer applies.
      status.wa = { head: head("a"), dirty: true };
      files.wa = ["x.ts", "z.ts"];
      files.wb = ["x.ts", "z.ts"];
      await overlaps.measure(b);
      await overlaps.measure(a);
      expect(texts().at(-1)).toContain("[PiFi overlap notice]");
      // wa commits: a new head is predicted, and this time it conflicts.
      status.wa = { head: head("c"), dirty: false };
      conflicts[`${head("c")}|${head("b")}`] = ["z.ts"];
      await overlaps.measure(a);
      expect(texts().at(-1)).toContain("[PiFi conflict notice]");
    });

    it("notifies again when a conflict comes back after a clean spell", async () => {
      const a = await session("sa", "wa");
      const b = await session("sb", "wb");
      const overlaps = requireService(t.c.ctx, "overlaps");
      files.wa = ["y.ts"];
      files.wb = ["y.ts"];
      heads("a", "b");
      conflicts[`${head("a")}|${head("b")}`] = ["y.ts"];
      await overlaps.measure(a);
      await overlaps.measure(b);
      expect(notices()).toHaveLength(2);
      heads("c", "b"); // resolved
      await overlaps.measure(a);
      expect(notices()).toHaveLength(2);
      t.clock.advance(1000);
      heads("d", "b"); // the same conflict again
      conflicts[`${head("d")}|${head("b")}`] = ["y.ts"];
      await overlaps.measure(a);
      expect(notices()).toHaveLength(4);
    });

    it("keeps the predicted kind while a prediction is pending, failed or blind to dirty work", async () => {
      const a = await session("sa", "wa");
      const b = await session("sb", "wb");
      const overlaps = requireService(t.c.ctx, "overlaps");
      files.wa = ["x.ts", "y.ts"];
      files.wb = ["x.ts", "y.ts"];
      status.wa = { head: head("a"), dirty: false };
      status.wb = { head: head("b"), dirty: false };
      conflicts[`${head("a")}|${head("b")}`] = ["y.ts"];
      await overlaps.measure(a);
      await overlaps.measure(b);
      expect(notices()).toHaveLength(2);
      expect(texts().at(-1)).toContain("[PiFi conflict notice]");
      // Uncommitted work at a new head, then a commit that conflicts the same way, then more
      // uncommitted work: the same conflict all along, told once.
      for (const [h, dirty] of [
        ["c", true],
        ["d", false],
        ["e", true],
      ] as const) {
        t.clock.advance(1000);
        status.wa = { head: head(h), dirty };
        conflicts[`${head(h)}|${head("b")}`] = ["y.ts"];
        await overlaps.measure(a);
      }
      expect(notices()).toHaveLength(2);
      // A prediction that fails does not downgrade the notice either.
      t.clock.advance(1000);
      status.wa = { head: head("f"), dirty: false };
      const handler = host.handler;
      host.handler = (command) =>
        command.type === "workspace.conflicts"
          ? { __error: { code: "internal", message: "timed out" } }
          : handler(command);
      await overlaps.measure(a);
      expect(notices()).toHaveLength(2);
    });

    it("tells an overlap of uncommitted work once across clean spells", async () => {
      const a = await session("sa", "wa");
      const b = await session("sb", "wb");
      const overlaps = requireService(t.c.ctx, "overlaps");
      files.wa = ["x.ts"];
      files.wb = ["x.ts"];
      status.wa = { head: head("a"), dirty: false };
      status.wb = { head: head("b"), dirty: false };
      await overlaps.measure(a);
      await overlaps.measure(b);
      expect(notices()).toHaveLength(0); // predicted clean
      for (const [h, dirty] of [
        ["a", true],
        ["c", false],
        ["c", true],
      ] as const) {
        t.clock.advance(1000);
        status.wa = { head: head(h), dirty };
        await overlaps.measure(a);
      }
      expect(notices()).toHaveLength(2);
      expect(texts().at(-1)).toContain("[PiFi overlap notice]");
    });

    it("predicts conflicts that share no path: a rename against a delete, a file against a folder", async () => {
      const a = await session("sa", "wa");
      const b = await session("sb", "wb");
      heads("a", "b");
      conflicts[`${head("a")}|${head("b")}`] = ["x.ts", "y.ts"];
      files.wa = ["y.ts <- x.ts", "lib/util.ts"];
      files.wb = ["x.ts", "lib"];
      const overlaps = requireService(t.c.ctx, "overlaps");
      await overlaps.measure(a);
      await overlaps.measure(b);
      expect(listOverlaps(t.c.store, ["project"])).toMatchObject([
        { files: ["lib", "lib/util.ts", "x.ts"], conflicts: ["x.ts", "y.ts"] },
      ]);
      expect(conflictRequests()).toHaveLength(1);
      expect(texts()[0]).toContain("[PiFi conflict notice]");
    });

    it("stays quiet for a pair that merges cleanly", async () => {
      const a = await session("sa", "wa");
      const b = await session("sb", "wb");
      heads("a", "b");
      files.wa = ["x.ts"];
      files.wb = ["x.ts"];
      const overlaps = requireService(t.c.ctx, "overlaps");
      await overlaps.measure(a);
      await overlaps.measure(b);
      expect(notices()).toHaveLength(0);
      expect(listOverlaps(t.c.store, ["project"])[0]).toMatchObject({ conflicts: [] });
    });

    it("keeps the overlap notice for a dirty worktree, which merge-tree cannot see", async () => {
      const a = await session("sa", "wa");
      const b = await session("sb", "wb");
      heads("a", "b");
      t.c.store.putWorkspace({
        ...t.c.store.workspaces.require("wb"),
        git: { ...t.c.store.workspaces.require("wb").git, dirty: true },
      });
      files.wa = ["x.ts"];
      files.wb = ["x.ts"];
      const overlaps = requireService(t.c.ctx, "overlaps");
      await overlaps.measure(a);
      await overlaps.measure(b);
      expect(conflictRequests()).toHaveLength(0);
      expect(texts()[0]).toContain("[PiFi overlap notice]");
    });
  });
});
