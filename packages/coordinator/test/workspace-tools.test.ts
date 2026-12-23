// @module-tag slow
import {
  type HostCommand,
  hostToolFeature,
  WORKSPACE_ACTIONS_FEATURE,
  WORKSPACE_EDIT_FEATURE,
  WORKSPACE_SEARCH_FEATURE,
} from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { enrollDevice, NO_REPLY } from "./helpers.js";
import { commandsOf, type Harness, ROOT, setupHarness } from "./task-helpers.js";

const BASE = ["agentRequests.v1", "policies.v1", "gitLog.v1", "gitGraph.v1", "fileIndex.v1"];
const TOOLS = [WORKSPACE_SEARCH_FEATURE, WORKSPACE_EDIT_FEATURE, WORKSPACE_ACTIONS_FEATURE];
const FOUND = {
  lines: [{ path: "a.ts", line: 3, text: "retry", ranges: [[0, 5]] }],
  truncated: false,
};

let h: Harness;
let url: string;
let answer: (cmd: HostCommand) => unknown;

async function connect(features: string[]) {
  await h.host.close();
  await h.host.open({ features });
}

beforeEach(async () => {
  h = await setupHarness();
  answer = () => FOUND;
  h.override = (cmd: HostCommand) => (hostToolFeature(cmd.type) ? answer(cmd) : undefined);
  expect((await h.t.admin("POST", `/api/projects/${h.project.id}/refresh`)).status).toBe(200);
  await connect([...BASE, ...TOOLS]);
  url = `/api/workspaces/${h.t.c.store.workspaceByPath(h.creds.hostId, ROOT)!.id}`;
});
afterEach(async () => {
  await h.t.cleanup();
});

/** A person's browser: its cookie, the CSRF header and this site's origin. */
async function browser() {
  const device = await enrollDevice(h.t, "browser");
  const headers = { "X-PiFi-Request": "1", Origin: h.t.c.localUrl };
  return {
    call: (method: string, path: string, body?: unknown, over: Record<string, string> = headers) =>
      h.t.api(method, path, { cookie: device.cookie!, body, headers: over }),
  };
}

const search = (body: unknown = { query: "retry" }) => h.t.admin("POST", `${url}/search`, body);

describe("workspace tools", () => {
  it("say what the connected host can do", async () => {
    const r = await h.t.admin("GET", `${url}/tools`);
    expect(r.body).toEqual({ search: true, edit: true, actions: true });
    expect(r.headers.get("Cache-Control")).toBe("private, no-store");
    await connect([...BASE, WORKSPACE_SEARCH_FEATURE]);
    expect((await h.t.admin("GET", `${url}/tools`)).body).toEqual({
      search: true,
      edit: false,
      actions: false,
    });
    await h.host.close();
    expect((await h.t.admin("GET", `${url}/tools`)).body).toEqual({
      search: false,
      edit: false,
      actions: false,
    });
  });
});

describe("saving a file", () => {
  const SHA = "a".repeat(64);
  const body = { file: "a.ts", text: "two\n", expectedSha256: SHA };
  const written = { sha256: "b".repeat(64), size: 4 };

  it("sends the host the recorded worktree, not one from the request", async () => {
    answer = () => written;
    const { call } = await browser();
    const r = await call("PUT", `${url}/file`, body);
    expect(r.status).toBe(200);
    expect(r.body).toEqual(written);
    const [cmd] = commandsOf(h.host, "workspace.writeFile");
    expect(cmd).toEqual({
      type: "workspace.writeFile",
      target: { path: ROOT, checkoutPath: ROOT, branch: expect.anything() },
      ...body,
    });
    expect((await call("PUT", `${url}/file`, { ...body, root: "/" })).status).toBe(400);
    expect(commandsOf(h.host, "workspace.writeFile")).toHaveLength(1);
  });

  it("is for a person in a signed-in browser on this site", async () => {
    answer = () => written;
    const { call } = await browser();
    const { credential: token } = await enrollDevice(h.t, "cli");
    expect((await h.t.api("PUT", `${url}/file`, { token, body })).status).toBe(403);
    expect((await h.t.admin("PUT", `${url}/file`, body)).status).toBe(403);
    expect((await call("PUT", `${url}/file`, body, {})).status).toBe(403);
    expect(commandsOf(h.host, "workspace.writeFile")).toEqual([]);
  });

  it("passes a conflict on with the version that is there", async () => {
    const details = { currentSha256: "c".repeat(64) };
    answer = () => ({ __error: { code: "conflict", message: "changed", details } });
    const { call } = await browser();
    const r = await call("PUT", `${url}/file`, body);
    expect(r.status).toBe(409);
    expect(r.body.error.details).toEqual(details);
  });

  it("is never sent again on another connection", async () => {
    answer = () => NO_REPLY;
    const { call } = await browser();
    const pending = call("PUT", `${url}/file`, body);
    await h.host.waitForCommand("workspace.writeFile");
    await connect([...BASE, ...TOOLS]);
    expect((await pending).body.error.code).toBe("host_unreachable");
    expect(commandsOf(h.host, "workspace.writeFile")).toHaveLength(1);
  });
});

describe("quick actions", () => {
  const digest = "d".repeat(64);
  const action = {
    id: "tests",
    label: "Tests",
    command: "pnpm test",
    timeoutSeconds: 600,
    digest,
  };
  const run = {
    runId: "r1",
    id: "tests",
    state: "running",
    startedAt: 1,
    endedAt: null,
    exitCode: null,
    tail: "",
  };
  const start = { id: "tests", digest, requestId: "req_12345678" };

  it("lists, starts, watches and stops the host's own commands in the recorded worktree", async () => {
    const { call } = await browser();
    const listed = { actions: [action], latest: null, problem: null };
    answer = () => listed;
    expect((await call("GET", `${url}/actions`)).body).toEqual(listed);
    answer = () => ({ runId: "r1" });
    expect((await call("POST", `${url}/actions/start`, start)).body).toEqual({ runId: "r1" });
    answer = () => run;
    expect((await call("GET", `${url}/actions/status?runId=r1`)).body).toEqual(run);
    expect((await call("POST", `${url}/actions/cancel`, { runId: "r1" })).status).toBe(200);
    const target = {
      path: ROOT,
      checkoutPath: ROOT,
      branch: expect.anything(),
      projectId: h.project.id,
      workspaceId: h.t.c.store.workspaceByPath(h.creds.hostId, ROOT)!.id,
    };
    expect(commandsOf(h.host, "workspace.actionStart")).toEqual([
      { type: "workspace.actionStart", target, ...start },
    ]);
    expect(commandsOf(h.host, "workspace.actionCancel")).toEqual([
      { type: "workspace.actionCancel", target, runId: "r1" },
    ]);
  });

  it("take no command from a request, and nothing from a token", async () => {
    const { call } = await browser();
    for (const extra of [{ command: "rm -rf /" }, { env: { A: "1" } }, { hostId: "x" }])
      expect((await call("POST", `${url}/actions/start`, { ...start, ...extra })).status).toBe(400);
    const { credential: token } = await enrollDevice(h.t, "cli");
    for (const [method, path, body] of [
      ["GET", "actions", undefined],
      ["POST", "actions/start", start],
      ["GET", "actions/status?runId=r1", undefined],
      ["POST", "actions/cancel", { runId: "r1" }],
    ] as const) {
      expect((await h.t.api(method, `${url}/${path}`, { token, body })).status).toBe(403);
      expect((await h.t.admin(method, `${url}/${path}`, body)).status).toBe(403);
    }
    expect((await call("POST", `${url}/actions/start`, start, {})).status).toBe(403);
    expect(commandsOf(h.host, "workspace.actionStart")).toEqual([]);
  });

  it("never start again on another connection", async () => {
    answer = () => NO_REPLY;
    const { call } = await browser();
    const pending = call("POST", `${url}/actions/start`, start);
    await h.host.waitForCommand("workspace.actionStart");
    await connect([...BASE, ...TOOLS]);
    expect((await pending).body.error.code).toBe("host_unreachable");
    expect(commandsOf(h.host, "workspace.actionStart")).toHaveLength(1);
  });
});

describe("content search", () => {
  it("searches the recorded worktree and keeps nothing", async () => {
    const events = () => h.t.c.store.db.prepare("SELECT COUNT(*) AS n FROM events").get();
    const before = events();
    const r = await search({ query: "retry", caseSensitive: true });
    expect(r.status).toBe(200);
    expect(r.body).toEqual(FOUND);
    expect(r.headers.get("Cache-Control")).toBe("private, no-store");
    expect(commandsOf(h.host, "workspace.search")).toEqual([
      { type: "workspace.search", path: ROOT, query: "retry", caseSensitive: true },
    ]);
    expect(events()).toEqual(before);
  });

  it("refuses a request that names a path, or is blank", async () => {
    expect((await search({ query: "x", path: "/etc" })).status).toBe(400);
    expect((await search({ query: " " })).status).toBe(400);
    expect(commandsOf(h.host, "workspace.search")).toEqual([]);
  });

  it("sends an older host nothing", async () => {
    await connect(BASE);
    expect((await search()).body.error.code).toBe("unsupported_capability");
    expect(commandsOf(h.host, "workspace.search")).toEqual([]);
  });

  it("does not pass on an answer it cannot check", async () => {
    answer = () => ({ ...FOUND, secret: "private value" });
    const r = await search();
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain("private value");
  });

  it("answers nobody whose device was revoked while the host worked", async () => {
    const device = await enrollDevice(h.t);
    answer = () => NO_REPLY;
    const pending = h.t.api("POST", `${url}/search`, {
      token: device.credential,
      body: { query: "retry" },
    });
    const { commandId } = await h.host.waitForCommand("workspace.search");
    await h.t.admin("POST", `/api/devices/${device.deviceId}/revoke`);
    h.host.sendRaw({ type: "receipt", receipt: { commandId, ok: true, result: FOUND } });
    const r = await pending;
    expect(r.status).toBe(403);
    expect(r.body).not.toHaveProperty("lines");
  });

  it("fails when the connection is replaced, and never sends the command again", async () => {
    answer = () => NO_REPLY;
    const pending = search();
    await h.host.waitForCommand("workspace.search");
    await connect([...BASE, ...TOOLS]);
    expect((await pending).body.error.code).toBe("host_unreachable");
    expect(commandsOf(h.host, "workspace.search")).toHaveLength(1);
  });

  it("needs a workspace that is still there", async () => {
    expect((await h.t.admin("POST", "/api/workspaces/nope/search", { query: "x" })).status).toBe(
      404,
    );
  });
});
