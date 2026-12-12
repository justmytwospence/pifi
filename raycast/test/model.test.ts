import assert from "node:assert/strict";
import { test } from "node:test";
import {
  attentionCount,
  branchSuggestions,
  buildAttentionRows,
  buildIssueRows,
  buildSessionRows,
  buildTaskRows,
  canCancel,
  canRunNow,
  taskMoves,
  filterSessionRows,
  groupSessionRows,
  queueCounts,
  sessionDetailMarkdown,
  sortHosts,
  sortProjects,
  taskSections,
} from "../src/lib/model.ts";
import { relativeTime, truncate, usageSummary } from "../src/lib/format.ts";
import type { Session } from "../src/lib/types.ts";
import {
  ago,
  attention,
  HOUR,
  hosts,
  issue,
  MIN,
  NOW,
  projects,
  scope,
  session,
  task,
  workspaces,
} from "./fixtures.ts";

const sessions: Session[] = [
  session({
    id: "s_login",
    title: "Login retry",
    workspaceId: "ws_a_login",
    projectId: "prj_alpha",
    runtime: "running",
    lastActivityAt: ago(2 * MIN),
    terminal: true,
  }),
  session({
    id: "s_wait",
    title: "Waiting",
    workspaceId: "ws_b_x",
    projectId: "prj_beta",
    runtime: "waiting_input",
    hostId: "host_mbp",
    lastActivityAt: ago(5 * MIN),
  }),
  session({
    id: "s_attn",
    title: "Has attention",
    workspaceId: "ws_a_main",
    runtime: "idle",
    lastActivityAt: ago(10 * MIN),
  }),
  session({
    id: "s_stopped",
    title: "Stopped",
    workspaceId: "ws_a_main",
    projectId: "prj_alpha",
    runtime: "stopped",
    lastActivityAt: ago(HOUR),
  }),
  session({
    id: "s_arch",
    title: "Archived",
    runtime: "stopped",
    archivedAt: ago(HOUR),
    lastActivityAt: ago(2 * HOUR),
  }),
];
const attn = [
  attention({
    id: "a1",
    sessionId: "s_attn",
    reason: "ready_for_review",
    severity: "info",
    summary: "Ready to review",
  }),
];
const scopes = [
  scope({ id: "scp_alpha", name: "Alpha work", projectIds: ["prj_alpha"] }),
  scope({ id: "scp_pins", name: "Pins", mode: "pinned", sessionIds: ["s_wait"] }),
  scope({ id: "scp_gh", name: "GitHub", source: { kind: "github" } }),
];
const issues = [issue({ id: "scp_gh:1", workspaceId: "ws_a_login", branch: "login-retry" })];
const ctx = { projects, workspaces, hosts, scopes, attention: attn, issues };

test("buildSessionRows joins project, branch, host and scopes, newest first", () => {
  const rows = buildSessionRows(sessions, ctx);
  assert.deepEqual(
    rows.map((r) => r.session.id),
    ["s_login", "s_wait", "s_attn", "s_stopped", "s_arch"],
  );
  const login = rows[0]!;
  assert.equal(login.projectName, "Alpha");
  assert.equal(login.branch, "login-retry");
  assert.equal(login.hostName, "NUC");
  assert.deepEqual(login.scopeNames, ["Alpha work", "GitHub"]); // the issue's scope holds it
  const wait = rows[1]!;
  assert.equal(wait.projectName, "beta");
  assert.equal(wait.hostName, "MacBook-Pro");
  assert.deepEqual(wait.scopeNames, ["Pins", "GitHub"]); // pinned, and live in the GitHub scope's repository
  // project comes from the workspace when the session has none
  assert.equal(rows[2]!.projectName, "Alpha");
});

test("needs input: waiting_input or an open attention item, never for archived", () => {
  const rows = buildSessionRows(sessions, ctx);
  const byId = Object.fromEntries(rows.map((r) => [r.session.id, r]));
  assert.equal(byId.s_wait!.needsInput, true);
  assert.equal(byId.s_attn!.needsInput, true);
  assert.equal(byId.s_login!.needsInput, false);
  assert.equal(byId.s_arch!.needsInput, false);
  const resolved = buildSessionRows(sessions, {
    ...ctx,
    attention: [attention({ id: "a2", sessionId: "s_login", resolvedAt: ago(MIN) })],
  });
  assert.equal(resolved[0]!.needsInput, false);
});

test("filters: active, needs-input, all, archived, scope", () => {
  const rows = buildSessionRows(sessions, ctx);
  const ids = (f: Parameters<typeof filterSessionRows>[1]) => filterSessionRows(rows, f).map((r) => r.session.id);
  assert.deepEqual(ids("active"), ["s_login", "s_wait", "s_attn"]);
  assert.deepEqual(ids("needs-input"), ["s_wait", "s_attn"]);
  assert.deepEqual(ids("all"), ["s_login", "s_wait", "s_attn", "s_stopped"]);
  assert.deepEqual(ids("archived"), ["s_arch"]);
  assert.deepEqual(ids("scope:scp_pins"), ["s_wait"]);
  assert.deepEqual(ids("scope:scp_alpha"), ["s_login", "s_attn", "s_stopped"]);
  // GitHub scope: sessions on its issues' branches, plus live sessions in its repositories
  assert.deepEqual(ids("scope:scp_gh"), ["s_login", "s_wait", "s_attn"]);
  assert.deepEqual(ids("scope:missing"), []);
});

test("groups: Needs Input, Live, Inactive", () => {
  const rows = buildSessionRows(sessions, ctx);
  const groups = groupSessionRows(filterSessionRows(rows, "all"), "all");
  assert.deepEqual(
    groups.map((g) => [g.title, g.rows.map((r) => r.session.id)]),
    [
      ["Needs Input", ["s_wait", "s_attn"]],
      ["Live", ["s_login"]],
      ["Inactive", ["s_stopped"]],
    ],
  );
  assert.deepEqual(
    groupSessionRows(filterSessionRows(rows, "archived"), "archived").map((g) => g.title),
    ["Archived"],
  );
  assert.deepEqual(groupSessionRows([], "all"), []);
});

test("detail markdown truncates the last reply and shows attention", () => {
  const rows = buildSessionRows(
    [
      session({
        id: "s_x",
        title: "T",
        subtitle: "sub",
        lastAssistantText: "word ".repeat(1000),
        runtimeDetail: "Thinking",
      }),
    ],
    { ...ctx, attention: [attention({ id: "a", sessionId: "s_x", summary: "Pick one" })] },
  );
  const md = sessionDetailMarkdown(rows[0]!, 100);
  assert.match(md, /^# T/);
  assert.match(md, /_sub_/);
  assert.match(md, /needs input:\*\* Pick one/);
  assert.match(md, /\*\*Status:\*\* Thinking/);
  assert.match(md, /…$/);
  assert.ok(md.length < 400);
  const empty = sessionDetailMarkdown(buildSessionRows([session({ id: "e" })], ctx)[0]!);
  assert.match(empty, /No reply yet/);
});

test("queue counts", () => {
  assert.deepEqual(queueCounts({ queue: { steering: ["a"], followUp: ["b", "c"] } }), { steering: 1, followUp: 2 });
});

test("attention rows: joins, severity order, acknowledged last, waiting sessions without items", () => {
  const items = [
    attention({
      id: "a_info",
      sessionId: "s_login",
      severity: "info",
      reason: "ready_for_review",
      createdAt: ago(MIN),
    }),
    attention({
      id: "a_crit_old",
      sessionId: "s_stopped",
      severity: "critical",
      reason: "failed",
      summary: "Crashed",
      createdAt: ago(HOUR),
    }),
    attention({
      id: "a_crit_ack",
      taskId: "t1",
      projectId: "prj_beta",
      severity: "critical",
      reason: "failed",
      acknowledgedAt: ago(MIN),
      createdAt: ago(2 * MIN),
    }),
    attention({ id: "a_resolved", sessionId: "s_login", resolvedAt: ago(MIN) }),
  ];
  const tasks = [task({ id: "t1", title: "Task one", projectId: "prj_beta" })];
  const rows = buildAttentionRows(items, { sessions, tasks, projects, workspaces });
  assert.deepEqual(
    rows.map((r) => r.item?.id ?? "wait:" + r.session?.id),
    ["a_crit_old", "a_crit_ack", "wait:s_wait", "a_info"],
  );
  const [crit, taskRow, wait, info] = rows;
  assert.equal(crit!.projectName, "Alpha");
  assert.equal(crit!.branch, "main");
  assert.equal(crit!.title, "Stopped");
  assert.equal(taskRow!.task?.title, "Task one");
  assert.equal(taskRow!.projectName, "beta");
  assert.equal(taskRow!.title, "Task one");
  assert.equal(wait!.item, null);
  assert.equal(wait!.reason, "needs_input");
  assert.equal(info!.branch, "login-retry");
});

test("a wait in Pi's terminal counts as waiting", () => {
  const trust = { kind: "permission" as const, message: "Trust project folder?" };
  const s = [session({ id: "s_trust", runtime: "starting", terminalWait: trust })];
  assert.equal(attentionCount([], s), 1);
  const rows = buildAttentionRows([], { sessions: s, tasks: [], projects: [], workspaces: [] });
  assert.equal(rows[0]!.summary, "Trust project folder?");
  assert.equal(attentionCount([], [session({ id: "s_old", runtime: "stopped", terminalWait: trust })]), 0);
});

test("attention count does not double count a waiting session that has an item", () => {
  const waiting = sessions.filter((s) => s.runtime === "waiting_input");
  assert.equal(attentionCount([], sessions), 1);
  assert.equal(attentionCount([attention({ id: "x", sessionId: "s_wait" })], sessions), 1);
  assert.equal(
    attentionCount([attention({ id: "x", sessionId: "s_wait" }), attention({ id: "y", taskId: "t" })], sessions),
    2,
  );
  assert.equal(attentionCount([attention({ id: "x", resolvedAt: ago(MIN) })], []), 0);
  assert.equal(
    attentionCount([], [...waiting, session({ id: "arch", runtime: "waiting_input", archivedAt: ago(MIN) })]),
    1,
  );
  assert.equal(attentionCount([], []), 0);
});

test("task board: sections in board order, priority then position", () => {
  const tasks = [
    task({ id: "b1", state: "backlog", priority: 3 }),
    task({ id: "r1", state: "ready", priority: 2, position: 2 }),
    task({ id: "r0", state: "ready", priority: 0, position: 5 }),
    task({ id: "r2", state: "ready", priority: 2, position: 1 }),
    task({ id: "ip", state: "in_progress" }),
    task({ id: "rv", state: "review" }),
    task({ id: "d", state: "done" }),
    task({ id: "c", state: "canceled" }),
  ];
  const now = {
    running: [{ taskId: "ip", runId: "run1", sessionId: "s_login" }],
    queued: [
      { taskId: "r0", eligibility: { eligible: false as const, wait: "host_offline", message: "Host is offline" } },
      { taskId: "r1", eligibility: { eligible: true as const, hostId: "h", hostName: "NUC" } },
    ],
    dispatchPaused: false,
  };
  const rows = buildTaskRows(tasks, projects, now);
  assert.deepEqual(
    taskSections(rows, "open").map((g) => [g.title, g.rows.map((r) => r.task.id)]),
    [
      ["In Progress", ["ip"]],
      ["Review", ["rv"]],
      ["Ready", ["r0", "r2", "r1"]],
      ["Backlog", ["b1"]],
    ],
  );
  assert.deepEqual(
    taskSections(rows, "done").map((g) => g.rows.map((r) => r.task.id)),
    [["d"]],
  );
  assert.deepEqual(
    taskSections(rows, "canceled").map((g) => g.rows.map((r) => r.task.id)),
    [["c"]],
  );
  const nowSections = taskSections(rows, "now");
  assert.deepEqual(
    nowSections.map((g) => [g.title, g.rows.map((r) => r.task.id)]),
    [
      ["Running", ["ip"]],
      ["Queued", ["r0", "r1"]],
    ],
  );
  const byId = Object.fromEntries(rows.map((r) => [r.task.id, r]));
  assert.equal(byId.ip!.running, true);
  assert.equal(byId.ip!.sessionId, "s_login");
  assert.equal(byId.r0!.waiting, "Host is offline");
  assert.equal(byId.r1!.waiting, "Starting soon");
  assert.equal(byId.b1!.waiting, null);
  assert.equal(byId.b1!.projectName, "Alpha");
  assert.equal(buildTaskRows(tasks, projects, null)[0]!.running, false);
});

test("issue rows join scope, project and the live session on the worktree", () => {
  const rows = buildIssueRows(
    [
      issue({ id: "scp_gh:2", number: 2, workspaceId: "ws_a_login" }),
      issue({ id: "scp_gh:1", number: 1 }),
      issue({ id: "scp_gh:3", number: 3, projectId: "prj_beta", workspaceId: "ws_b_x" }),
    ],
    { scopes, projects, sessions },
  );
  assert.deepEqual(
    rows.map((r) => r.issue.number),
    [1, 2, 3],
  );
  assert.equal(rows[0]!.sessionId, null);
  assert.equal(rows[1]!.sessionId, "s_login");
  assert.equal(rows[1]!.scopeName, "GitHub");
  assert.equal(rows[1]!.projectName, "Alpha");
  assert.equal(rows[2]!.sessionId, "s_wait");
});

test("hosts: connected first, revoked hidden", () => {
  assert.deepEqual(
    sortHosts(hosts).map((h) => h.name),
    ["NUC", "MacBook-Pro"],
  );
});

test("projects sort case-insensitively; branch suggestions skip archived and detached", () => {
  assert.deepEqual(
    sortProjects(projects).map((p) => p.name),
    ["Alpha", "beta", "zeta"],
  );
  assert.deepEqual(branchSuggestions(workspaces, "prj_alpha"), ["login-retry", "main"]);
  assert.deepEqual(branchSuggestions(workspaces, "prj_beta"), ["x"]);
  assert.deepEqual(branchSuggestions(workspaces, undefined), []);
});

test("format helpers", () => {
  assert.equal(relativeTime(ago(10_000), NOW), "now");
  assert.equal(relativeTime(ago(5 * MIN), NOW), "5m ago");
  assert.equal(relativeTime(ago(3 * HOUR), NOW), "3h ago");
  assert.equal(relativeTime(ago(2 * 24 * HOUR), NOW), "2d ago");
  assert.equal(relativeTime(ago(90 * 24 * HOUR), NOW), "2025-10-12");
  assert.equal(relativeTime(new Date(NOW + 5 * MIN).toISOString(), NOW), "in 5m");
  assert.equal(relativeTime(null, NOW), "never");
  assert.equal(relativeTime("garbage", NOW), "unknown");
  assert.equal(truncate("short", 10), "short");
  assert.equal(truncate("one two three four five six", 15), "one two three…");
  assert.equal(usageSummary(undefined), null);
  assert.equal(
    usageSummary([
      {
        provider: "anthropic",
        status: "available",
        message: null,
        fetchedAt: "",
        windows: [
          { id: "five_hour", usedPct: 10, resetsAt: null },
          { id: "weekly", usedPct: 42.4, resetsAt: null },
        ],
      },
      { provider: "openai-codex", status: "expired", message: null, fetchedAt: "", windows: [] },
    ]),
    "anthropic 42% weekly, openai-codex: expired",
  );
});

test("task actions by state", () => {
  assert.deepEqual(taskMoves("backlog"), ["ready"]);
  assert.deepEqual(taskMoves("ready"), ["backlog"]);
  assert.deepEqual(taskMoves("in_progress"), []);
  assert.deepEqual(taskMoves("done"), []);
  assert.equal(canRunNow("ready"), true);
  assert.equal(canRunNow("backlog"), false);
  assert.deepEqual((["backlog", "ready", "in_progress", "review", "done", "canceled"] as const).filter(canCancel), [
    "backlog",
    "ready",
    "in_progress",
    "review",
  ]);
});
