import assert from "node:assert/strict";
import { test } from "node:test";
import {
  abortSession,
  buildCreateTaskBody,
  buildOpenBranchBody,
  cancelTask,
  createTask,
  deleteTask,
  moveTask,
  normalizeGithubIssueUrl,
  openBranch,
  openIssue,
  parseCriteria,
  promptSession,
  TaskValidationError,
  validateCreateTask,
  waitForTerminal,
} from "../src/lib/api.ts";
import { PifiApiError, PifiClient } from "../src/lib/client.ts";
import { json, mockServer } from "./helpers.ts";

test("GitHub issue URLs are normalized like the coordinator does", () => {
  assert.equal(
    normalizeGithubIssueUrl(" https://github.com/me/repo/issues/12/ "),
    "https://github.com/me/repo/issues/12",
  );
  assert.equal(
    normalizeGithubIssueUrl("https://github.com/me/repo/issues/12#issuecomment-1"),
    "https://github.com/me/repo/issues/12",
  );
  assert.equal(normalizeGithubIssueUrl("https://GitHub.example.com/o/r/issues/007"), null);
  assert.equal(normalizeGithubIssueUrl("https://GHE.example.com/o/r/issues/7"), "https://ghe.example.com/o/r/issues/7");
  assert.equal(normalizeGithubIssueUrl("https://www.github.com/me/repo/issues/1"), null);
  assert.equal(normalizeGithubIssueUrl("http://github.com/me/repo/issues/1"), null);
  assert.equal(normalizeGithubIssueUrl("https://github.com/me/repo/pull/1"), null);
  assert.equal(normalizeGithubIssueUrl("https://github.com/me/repo/issues/0"), null);
  assert.equal(normalizeGithubIssueUrl("nonsense"), null);
});

test("criteria: one per line, bullets and numbering stripped, blanks dropped", () => {
  assert.deepEqual(parseCriteria("- one\n\n  * two  \n3. three\r\nplain"), ["one", "two", "three", "plain"]);
  assert.deepEqual(parseCriteria(["a", " ", "b"]), ["a", "b"]);
  assert.deepEqual(parseCriteria(undefined), []);
});

test("create task validation mirrors CreateTaskRequest", () => {
  assert.deepEqual(validateCreateTask({ projectId: "p", title: "Do it" }), {});
  assert.deepEqual(Object.keys(validateCreateTask({ projectId: "", title: "x" })), ["projectId"]);
  assert.deepEqual(Object.keys(validateCreateTask({ projectId: "p", title: "  " })), ["title"]);
  assert.deepEqual(Object.keys(validateCreateTask({ projectId: "p", title: "x".repeat(301) })), ["title"]);
  // a GitHub issue stands in for the title
  assert.deepEqual(validateCreateTask({ projectId: "p", githubIssueUrl: "https://github.com/a/b/issues/3" }), {});
  assert.deepEqual(Object.keys(validateCreateTask({ projectId: "p", githubIssueUrl: "https://github.com/a/b" })), [
    "githubIssueUrl",
  ]);
  // and is exclusive with objective and criteria
  assert.deepEqual(
    Object.keys(
      validateCreateTask({
        projectId: "p",
        githubIssueUrl: "https://github.com/a/b/issues/3",
        objective: "o",
        acceptanceCriteria: "c",
      }),
    ).sort(),
    ["acceptanceCriteria", "objective"],
  );
});

test("create task body", () => {
  assert.deepEqual(
    buildCreateTaskBody({
      projectId: "p",
      title: " T ",
      objective: " obj ",
      acceptanceCriteria: "a\nb",
      priority: 1,
      state: "ready",
      hostId: "h",
      profileId: "pr",
    }),
    {
      projectId: "p",
      title: "T",
      objective: "obj",
      acceptanceCriteria: ["a", "b"],
      priority: 1,
      state: "ready",
      policy: { hostId: "h", profileId: "pr" },
    },
  );
  assert.deepEqual(buildCreateTaskBody({ projectId: "p", title: "T" }), {
    projectId: "p",
    title: "T",
    priority: 2,
    state: "backlog",
  });
  assert.deepEqual(buildCreateTaskBody({ projectId: "p", githubIssueUrl: "https://github.com/a/b/issues/3/" }), {
    projectId: "p",
    githubIssueUrl: "https://github.com/a/b/issues/3",
    priority: 2,
    state: "backlog",
  });
  assert.throws(() => buildCreateTaskBody({ projectId: "p" }), TaskValidationError);
});

test("createTask posts the body; delete and move use the documented routes", async () => {
  const server = await mockServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/tasks")
      return json(res, 200, { id: "tsk_1", title: "T", state: "backlog" });
    if (req.method === "DELETE") return json(res, 200, { ok: true });
    if (req.url?.endsWith("/move")) return json(res, 200, { id: "tsk_1", state: "ready" });
    json(res, 404, { error: { code: "not_found", message: "no" } });
  });
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    const task = await createTask(client, { projectId: "prj_1", title: "T" });
    assert.equal(task.id, "tsk_1");
    assert.deepEqual(JSON.parse(server.requests[0]!.body), {
      projectId: "prj_1",
      title: "T",
      priority: 2,
      state: "backlog",
    });
    assert.deepEqual(await deleteTask(client, "tsk_1"), { ok: true });
    assert.equal(server.requests[1]!.method, "DELETE");
    assert.equal(server.requests[1]!.url, "/api/tasks/tsk_1");
    await moveTask(client, "tsk_1", "ready");
    assert.deepEqual(JSON.parse(server.requests[2]!.body), { to: "ready" });
    await assert.rejects(createTask(client, { projectId: "prj_1", title: "" }), TaskValidationError);
    assert.equal(server.requests.length, 3, "invalid input never reaches the network");
  } finally {
    await server.close();
  }
});

test("session actions", async () => {
  const server = await mockServer((_req, res) => json(res, 200, { ok: true }));
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    await promptSession(client, "ses_1", "  hello  ", "steer");
    assert.deepEqual(JSON.parse(server.requests[0]!.body), { text: "hello", mode: "steer" });
    assert.equal(server.requests[0]!.url, "/api/sessions/ses_1/prompt");
    await abortSession(client, "ses_1");
    assert.deepEqual(JSON.parse(server.requests[1]!.body), { clearQueue: false });
    await assert.rejects(promptSession(client, "ses_1", "   "), /empty/);
  } finally {
    await server.close();
  }
});

test("open branch body and result, 200 vs 202", async () => {
  assert.deepEqual(
    buildOpenBranchBody({ projectId: "p", branch: " feat/x ", base: " main ", hostId: "", prompt: "", scopeId: "s" }),
    { projectId: "p", branch: "feat/x", base: "main", scopeId: "s" },
  );
  assert.throws(() => buildOpenBranchBody({ projectId: "p", branch: "  " }), /branch/);

  let created = true;
  const server = await mockServer((_req, res) => json(res, created ? 202 : 200, { session: { id: "ses_9" }, created }));
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    const fresh = await openBranch(client, { projectId: "p", branch: "b", prompt: "go" });
    assert.equal(fresh.created, true);
    assert.equal(fresh.status, 202);
    assert.deepEqual(JSON.parse(server.requests[0]!.body), { projectId: "p", branch: "b", prompt: "go" });
    created = false;
    const existing = await openBranch(client, { projectId: "p", branch: "b" });
    assert.equal(existing.created, false);
    assert.equal(existing.status, 200);
    const viaIssue = await openIssue(client, "scp_1:node/1", { hostId: "h" });
    assert.equal(viaIssue.session.id, "ses_9");
    assert.equal(server.requests[2]!.url, "/api/issues/scp_1%3Anode%2F1/open");
    assert.deepEqual(JSON.parse(server.requests[2]!.body), { hostId: "h" });
  } finally {
    await server.close();
  }
});

test("a delete the coordinator refuses surfaces its message", async () => {
  const server = await mockServer((_req, res) =>
    json(res, 409, {
      error: { code: "invalid_transition", message: "Only Backlog or Canceled tasks can be deleted; cancel it first" },
    }),
  );
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    await assert.rejects(
      deleteTask(client, "t"),
      (err: unknown) => err instanceof PifiApiError && /cancel it first/.test(err.message),
    );
  } finally {
    await server.close();
  }
});

test("waitForTerminal polls until the session has a terminal", async () => {
  const states = [{ runtime: "starting" }, { runtime: "idle" }, { runtime: "idle", terminal: true }];
  let i = 0;
  const server = await mockServer((_req, res) => json(res, 200, states[Math.min(i++, states.length - 1)]));
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    assert.equal(await waitForTerminal(client, "ses_1", { sleep: async () => {} }), true);
    assert.equal(server.requests.length, 3);
    assert.equal(server.requests[0]!.url, "/api/sessions/ses_1");
  } finally {
    await server.close();
  }
});

test("waitForTerminal gives up on failure, stop and timeout", async () => {
  let body: object = { runtime: "failed" };
  const server = await mockServer((_req, res) => json(res, 200, body));
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    assert.equal(await waitForTerminal(client, "s", { sleep: async () => {} }), false);
    body = { runtime: "idle" };
    let t = 0;
    assert.equal(
      await waitForTerminal(client, "s", {
        timeoutMs: 5000,
        intervalMs: 1000,
        sleep: async () => {
          t += 1000;
        },
        now: () => t,
      }),
      false,
    );
    assert.ok(t >= 5000);
  } finally {
    await server.close();
  }
});

test("cancel sends onRunning only when asked", async () => {
  const server = await mockServer((_req, res) => json(res, 200, {}));
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    await cancelTask(client, "tsk_1");
    await cancelTask(client, "tsk_1", "pause");
    assert.equal(server.requests[0]!.url, "/api/tasks/tsk_1/cancel");
    assert.equal(server.requests[0]!.body, "{}");
    assert.deepEqual(JSON.parse(server.requests[1]!.body), { onRunning: "pause" });
  } finally {
    await server.close();
  }
});
