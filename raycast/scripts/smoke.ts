/**
 * Live smoke test against a real coordinator, using ~/.config/pifi/client.json read-only.
 *
 *   npm run smoke
 *
 * Prints counts only (no titles, ids of sessions, or credentials). The one mutation: create a backlog
 * task through the same lib function the Create Task form uses, delete it, and check it is gone.
 */
import {
  createTask,
  deleteTask,
  getHealth,
  getMe,
  getNow,
  listAttention,
  listHosts,
  listIssues,
  listProfiles,
  listProjects,
  listScopes,
  listSessions,
  listTasks,
  listWorkspaces,
} from "../src/lib/api.ts";
import { clientConfigPath, readClientConfig } from "../src/lib/auth.ts";
import { PifiApiError, PifiClient } from "../src/lib/client.ts";
import {
  attentionCount,
  buildAttentionRows,
  buildSessionRows,
  buildTaskRows,
  filterSessionRows,
} from "../src/lib/model.ts";
import { webBase } from "../src/lib/links.ts";

let failures = 0;

async function step<T>(name: string, fn: () => Promise<T>, describe: (value: T) => string): Promise<T | undefined> {
  try {
    const value = await fn();
    console.log(`ok    ${name}: ${describe(value)}`);
    return value;
  } catch (err) {
    failures++;
    const detail = err instanceof PifiApiError ? `${err.code} (HTTP ${err.status}): ${err.message}` : String(err);
    console.log(`FAIL  ${name}: ${detail}`);
    return undefined;
  }
}

function histogram(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return (
    [...counts.entries()]
      .sort()
      .map(([k, n]) => `${k}=${n}`)
      .join(" ") || "none"
  );
}

const path = clientConfigPath(process.env.PIFI_SMOKE_CLIENT_CONFIG);
const config = readClientConfig(path);
if (!config) {
  console.error(`No client config at ${path}. Run \`pifi login\` first.`);
  process.exit(2);
}
console.log(`coordinator: ${new URL(config.coordinatorUrl).origin} (credential from client.json, not printed)`);

const anon = new PifiClient({ coordinatorUrl: config.coordinatorUrl });
const client = new PifiClient({ coordinatorUrl: config.coordinatorUrl, credential: config.credential });

await step(
  "GET /healthz",
  () => getHealth(anon),
  (ok) => (ok ? "healthy" : "unexpected body"),
);
const me = await step(
  "GET /api/me",
  () => getMe(client),
  (m) =>
    `device kind=${m.device.kind} admin=${m.admin} publicUrl=${webBase(m.publicUrl, config.coordinatorUrl) === m.publicUrl.replace(/\/+$/, "") ? "same-as-coordinator-or-public" : "differs"}`,
);
const hosts = await step(
  "GET /api/hosts",
  () => listHosts(client),
  (h) => `${h.length} hosts (${histogram(h.map((x) => x.connectivity))})`,
);
const sessions = await step(
  "GET /api/sessions?topLevel=true",
  () => listSessions(client),
  (s) => `${s.length} sessions (${histogram(s.map((x) => x.runtime))})`,
);
const archived = await step(
  "GET /api/sessions?archived=only",
  () => listSessions(client, { archived: "only", limit: 50 }),
  (s) => `${s.length} archived (limit 50)`,
);
const attention = await step(
  "GET /api/attention",
  () => listAttention(client),
  (a) => `${a.length} open items (${histogram(a.map((x) => x.reason))})`,
);
const tasks = await step(
  "GET /api/tasks",
  () => listTasks(client),
  (t) => `${t.length} tasks (${histogram(t.map((x) => x.state))})`,
);
const now = await step(
  "GET /api/now",
  () => getNow(client),
  (n) => `running=${n.running.length} queued=${n.queued.length} dispatchPaused=${n.dispatchPaused}`,
);
const projects = await step(
  "GET /api/projects",
  () => listProjects(client),
  (p) => `${p.length} projects`,
);
const workspaces = await step(
  "GET /api/workspaces",
  () => listWorkspaces(client),
  (w) => `${w.length} workspaces`,
);
const scopes = await step(
  "GET /api/scopes",
  () => listScopes(client),
  (s) => `${s.length} scopes`,
);
const issues = await step(
  "GET /api/issues",
  () => listIssues(client),
  (i) => `${i.length} tracked issues`,
);
await step(
  "GET /api/profiles",
  () => listProfiles(client),
  (p) => `${p.length} profiles`,
);

if (sessions && projects && workspaces && hosts && scopes && attention && issues) {
  await step(
    "join sessions",
    async () =>
      buildSessionRows([...sessions, ...(archived ?? [])], { projects, workspaces, hosts, scopes, attention, issues }),
    (rows) => {
      const withProject = rows.filter((r) => r.projectName).length;
      const withBranch = rows.filter((r) => r.branch).length;
      const withHost = rows.filter((r) => r.hostName).length;
      return `${rows.length} rows; project=${withProject} branch=${withBranch} host=${withHost}; active=${filterSessionRows(rows, "active").length} needs-input=${filterSessionRows(rows, "needs-input").length} archived=${filterSessionRows(rows, "archived").length}; scopes=${scopes.map((s) => filterSessionRows(rows, `scope:${s.id}`).length).join("/") || "-"}`;
    },
  );
  if (tasks) {
    await step(
      "join attention + tasks",
      async () => ({
        attention: buildAttentionRows(attention, { sessions, tasks, projects, workspaces }),
        task: buildTaskRows(tasks, projects, now ?? null),
      }),
      (v) =>
        `${v.attention.length} attention rows, ${v.task.length} task rows, menu-bar count=${attentionCount(attention, sessions)}`,
    );
  }
}

// ---- the one allowed mutation: create a backlog task, delete it, verify it is gone -------------------
const TITLE = "raycast-pifi smoke test (auto-deleted)";
if (projects && projects.length > 0) {
  const project = [...projects].sort((a, b) => a.name.localeCompare(b.name))[0]!;
  const created = await step(
    "POST /api/tasks (backlog)",
    () => createTask(client, { projectId: project.id, title: TITLE, state: "backlog", priority: 3 }),
    (t) => `created, state=${t.state}`,
  );
  if (created) {
    await step(
      "DELETE /api/tasks/:id",
      () => deleteTask(client, created.id),
      (r) => `ok=${r.ok}`,
    );
    await step(
      "verify task is gone",
      async () => (await listTasks(client)).some((t) => t.id === created.id),
      (stillThere) => {
        if (stillThere) throw new Error("task still present");
        return "gone";
      },
    );
  }
} else {
  console.log("skip  create/delete task: no projects");
}
void me;

console.log(failures === 0 ? "\nsmoke: all steps passed" : `\nsmoke: ${failures} step(s) failed`);
process.exit(failures === 0 ? 0 : 1);
