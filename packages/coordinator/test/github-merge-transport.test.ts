// @module-tag slow
import {
  ERROR_CODES,
  type GitHubMergeResult,
  type GitHubViewResult,
  SwitchyardError,
  type WorkspaceGitHub,
} from "@switchyard/protocol";
import {
  connectFixtureCatalog,
  FakeRepositoryProvider,
  fixtureRepository,
} from "@switchyard/test-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UNKNOWN_MERGE_REASON } from "../src/github.js";
import { requireService } from "../src/services.js";
import { enrollHost, startCoordinator, type TestCoordinator } from "./helpers.js";

const SHA = "a".repeat(40);
const NEW_SHA = "b".repeat(40);
const AVAILABLE = { available: true, reason: null };
const ROUTE = "/api/workspaces/workspace/pr";
const REPO = fixtureRepository("upstream", "app");
let t: TestCoordinator;
let provider: FakeRepositoryProvider;
let connectionId: string;
let mergeCalls: Array<{
  connectionId: string;
  repository: string;
  number: number;
  expectedHeadOid: string;
  expectedPullRequestNodeId: string;
}>;
let viewCalls: Array<{
  connectionId: string;
  repository: string;
  branch: string;
  headRepository?: string | null;
}>;

afterEach(async () => {
  vi.restoreAllMocks();
  await t?.cleanup();
});

function snapshot(headRefOid = SHA, nodeId = "PR_transport"): WorkspaceGitHub {
  return {
    repository: "upstream/app",
    headRepository: "fork/app",
    branch: "topic",
    fetchedAt: t.c.store.nowIso(),
    attemptedAt: t.c.store.nowIso(),
    status: "ready",
    reason: null,
    pullRequest: {
      nodeId,
      number: 23,
      url: "https://github.com/upstream/app/pull/23",
      title: "Fix",
      state: "OPEN",
      isDraft: false,
      headRefName: "topic",
      headRefOid,
      headRepository: "fork/app",
      baseRefName: "main",
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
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
  };
}

function cache(value = snapshot()) {
  t.c.store.putWorkspace({ ...t.c.store.workspaces.require("workspace"), github: value });
}

function fences() {
  return t.c.store.db.prepare("SELECT * FROM github_merge_fences ORDER BY id").all();
}

function confirm(expectedHeadOid = SHA) {
  return t.admin("POST", `${ROUTE}/merge`, { expectedHeadOid });
}

function unknownResult(): GitHubMergeResult {
  return {
    status: "outcome_unknown",
    github: AVAILABLE,
    repository: "upstream/app",
    number: 23,
    url: "https://github.com/upstream/app/pull/23",
    expectedHeadOid: SHA,
    attemptedAt: t.c.store.nowIso(),
    reason: "Provider-specific uncertainty is not safe-retry guidance",
  };
}

let mergeImpl: (input: (typeof mergeCalls)[number]) => unknown | Promise<unknown>;
let viewImpl: (input: (typeof viewCalls)[number]) => unknown | Promise<unknown>;

async function setup() {
  mergeCalls = [];
  viewCalls = [];
  mergeImpl = () => unknownResult();
  viewImpl = () => ({ github: AVAILABLE, snapshot: snapshot() });
  provider = new FakeRepositoryProvider(() => [REPO], "github.com", undefined, {
    prView: async (cid, input) => {
      const call = { connectionId: cid, ...input };
      viewCalls.push(call);
      return (await viewImpl(call)) as GitHubViewResult;
    },
    prMerge: async (cid, input) => {
      const call = { connectionId: cid, ...input };
      mergeCalls.push(call);
      return (await mergeImpl(call)) as GitHubMergeResult;
    },
  });
  t = await startCoordinator({
    dispatcher: { tickMs: 0 },
    schedulerTickMs: 0,
    projectScanIntervalMs: 0,
    cacheAlertTickMs: 0,
    repositoryProvider: provider,
  });
  connectionId = await connectFixtureCatalog(requireService(t.c.ctx, "catalog"));
  const project = t.c.store.projects.list()[0]!;
  // Enroll a host without ever connecting it: direct-API PR merge works with offline hosts.
  const creds = await enrollHost(t);
  const store = t.c.store;
  const now = store.nowIso();
  store.putCheckout({
    id: "checkout",
    projectId: project.id,
    hostId: creds.hostId,
    path: "/repo",
    commonDir: "/repo/.git",
    defaultBranch: "main",
    createdAt: now,
  });
  store.putWorkspace({
    id: "workspace",
    hostId: creds.hostId,
    projectId: project.id,
    checkoutId: "checkout",
    path: "/repo/topic",
    branch: "topic",
    baseBranch: "main",
    provenance: "managed",
    git: { dirty: false, changedFiles: 0, ahead: 1, behind: 0, unmerged: true },
    setup: { state: "none", log: "" },
    archivedAt: null,
    updatedAt: now,
    github: snapshot(),
  });
}

function expectUnknown(response: { status: number; body: unknown }) {
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ ...unknownResult(), reason: UNKNOWN_MERGE_REASON });
  expect(fences()).toEqual([
    expect.objectContaining({
      state: "unknown",
      pull_request_node_id: "PR_transport",
      expected_head_oid: SHA,
    }),
  ]);
  expect(t.c.store.workspaces.require("workspace").github).toMatchObject({
    status: "error",
    reason: UNKNOWN_MERGE_REASON,
    checksComplete: false,
    threadsComplete: false,
  });
}

describe("E.4 coordinator merge HTTP attempt boundary", () => {
  it("returns 409 for a locally known stale reviewed SHA without a call or fence", async () => {
    await setup();
    cache(snapshot(NEW_SHA));
    const response = await confirm();
    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: { code: "conflict", message: "PR head changed. Refresh and confirm the new SHA." },
    });
    expect(mergeCalls).toEqual([]);
    expect(fences()).toEqual([]);
  });

  it("does not clear an unrelated previous fence on local stale-SHA rejection", async () => {
    await setup();
    cache(snapshot(SHA, "PR_previous"));
    mergeImpl = () => unknownResult();
    expect((await confirm()).status).toBe(200);
    const previous = fences();
    cache(snapshot(NEW_SHA));
    expect((await confirm()).status).toBe(409);
    expect(fences()).toEqual(previous);
    expect(mergeCalls).toHaveLength(1);
  });

  it("rechecks a changed SHA inside the reservation transaction and returns 409 without inserting a fence", async () => {
    await setup();
    const tx = t.c.store.tx.bind(t.c.store);
    vi.spyOn(t.c.store, "tx").mockImplementationOnce((fn) => {
      cache(snapshot(NEW_SHA));
      return tx(fn);
    });
    expect((await confirm()).status).toBe(409);
    expect(mergeCalls).toEqual([]);
    expect(fences()).toEqual([]);
  });

  it("uses committed insertion, not a rolled-back reservation, as the boundary", async () => {
    await setup();
    vi.spyOn(t.c.store, "putWorkspace").mockImplementationOnce(() => {
      throw new Error("Rollback the write-ahead transaction after INSERT");
    });
    const warn = vi.spyOn(t.c.ctx.log, "warn");
    const response = await confirm();
    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe("internal");
    expect(fences()).toEqual([]);
    expect(mergeCalls).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps a no-fence disconnected-provider failure non-2xx instead of fabricating an attempt result", async () => {
    await setup();
    await requireService(t.c.ctx, "catalog").disconnect(connectionId);
    const response = await confirm();
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("unsupported_capability");
    expect(fences()).toEqual([]);
    expect(mergeCalls).toEqual([]);
  });

  it.each(ERROR_CODES)("returns typed HTTP 200 after a fenced provider %s error", async (code) => {
    await setup();
    const message = `Provider rejected with ${code}`;
    mergeImpl = () => {
      expect(fences()).toEqual([expect.objectContaining({ state: "pending" })]);
      throw new SwitchyardError(code, message, { expectedHeadOid: SHA, actualHeadOid: NEW_SHA });
    };
    const warn = vi.spyOn(t.c.ctx.log, "warn");
    expectUnknown(await confirm());
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.objectContaining({ code, message }),
        workspaceId: "workspace",
        fenceId: expect.any(Number),
        attemptId: expect.any(String),
      }),
      "Merge outcome unknown after fenced attempt",
    );
    expect(mergeCalls).toHaveLength(1);
    const unknownFence = fences();
    // Neither a background read nor another confirmation can authorize automatic retry.
    viewImpl = () => ({ github: AVAILABLE, snapshot: snapshot(NEW_SHA) });
    await requireService(t.c.ctx, "github").refresh("workspace");
    expect((await confirm(NEW_SHA)).status).toBe(409);
    expect(fences()).toEqual(unknownFence);
    expect(mergeCalls).toHaveLength(1);
  });

  it.each(["malformed", "wrong-association", "typed-unknown"])(
    "retains the fence and exact public reason for a %s response",
    async (kind) => {
      await setup();
      mergeImpl = () => {
        if (kind === "malformed") return { status: "merged" };
        if (kind === "wrong-association") return { ...unknownResult(), expectedHeadOid: NEW_SHA };
        return unknownResult();
      };
      expectUnknown(await confirm());
      expect(mergeCalls).toHaveLength(1);
    },
  );

  it("returns unknown for a non-protocol transport exception after committed insertion without retrying", async () => {
    await setup();
    mergeImpl = () => {
      throw new Error("Unclassified transport exception");
    };
    expectUnknown(await confirm());
    expect(mergeCalls).toHaveLength(1);
    expect((await confirm()).status).toBe(409);
    expect(mergeCalls).toHaveLength(1);
  });

  it("returns unknown on timeout error after committed insertion without retrying", async () => {
    await setup();
    mergeImpl = () => {
      throw new SwitchyardError("timeout", "GitHub API request timed out");
    };
    expectUnknown(await confirm());
    expect(mergeCalls).toHaveLength(1);
    expect((await confirm()).status).toBe(409);
    expect(mergeCalls).toHaveLength(1);
  });

  it("merges even when workspace host is offline and requires explicit complete reconciliation after unknown", async () => {
    await setup();
    expect(t.c.hostHub.connectedHostIds()).toEqual([]);
    mergeImpl = () => {
      throw new SwitchyardError("conflict", "PR head changed on GitHub");
    };
    expectUnknown(await confirm());
    viewImpl = () =>
      ({ github: AVAILABLE, snapshot: snapshot(NEW_SHA) }) satisfies GitHubViewResult;
    const refreshed = await t.admin("POST", `${ROUTE}/refresh`, {});
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.snapshot.pullRequest.headRefOid).toBe(NEW_SHA);
    expect(fences()).toEqual([]);
    expect(mergeCalls).toHaveLength(1);
    expect((await confirm()).status).toBe(409);
    mergeImpl = () => ({
      status: "merged",
      github: AVAILABLE,
      repository: "upstream/app",
      number: 23,
      url: "https://github.com/upstream/app/pull/23",
      expectedHeadOid: NEW_SHA,
      mergeCommitOid: null,
      confirmedAt: t.c.store.nowIso(),
    });
    const response = await confirm(NEW_SHA);
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("merged");
    expect(fences()).toEqual([]);
    expect(mergeCalls).toHaveLength(2);
    expect(t.c.store.tasks.list()).toEqual([]);
  });
});
