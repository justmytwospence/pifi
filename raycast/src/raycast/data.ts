/** Data loaders for the commands: one coordinator round of requests, joined into view models. */
import {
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
} from "../lib/api.ts";
import { webBase } from "../lib/links.ts";
import {
  buildAttentionRows,
  buildIssueRows,
  buildSessionRows,
  buildTaskRows,
  sortHosts,
  sortProjects,
  type AttentionRow,
  type IssueRow,
  type SessionRow,
  type TaskRow,
} from "../lib/model.ts";
import type { Host, NowResponse, Profile, Project, Scope, Workspace } from "../lib/types.ts";
import { connect } from "./connection.ts";

export interface Base {
  coordinatorUrl: string;
  /** Origin for web links (see webBase). */
  webBase: string;
}

async function base(): Promise<{
  handle: Awaited<ReturnType<typeof connect>>;
  info: Base;
  me: Awaited<ReturnType<typeof getMe>>;
}> {
  const handle = await connect();
  const me = await getMe(handle.client);
  return {
    handle,
    me,
    info: {
      coordinatorUrl: handle.connection.coordinatorUrl,
      webBase: webBase(me.publicUrl, handle.connection.coordinatorUrl),
    },
  };
}

// ---- sessions ---------------------------------------------------------------------------------

export interface SessionsData extends Base {
  rows: SessionRow[];
  scopes: { id: string; name: string }[];
  archived: boolean;
}

export async function loadSessions(archived: boolean): Promise<SessionsData> {
  const { handle, info } = await base();
  const { client } = handle;
  const [sessions, projects, workspaces, hosts, scopes, attention, issues] = await Promise.all([
    listSessions(client, archived ? { archived: "only", limit: 200 } : {}),
    listProjects(client),
    listWorkspaces(client),
    listHosts(client),
    listScopes(client),
    listAttention(client),
    listIssues(client),
  ]);
  return {
    ...info,
    archived,
    scopes: scopes.map((s) => ({ id: s.id, name: s.name })),
    rows: buildSessionRows(sessions, { projects, workspaces, hosts, scopes, attention, issues }),
  };
}

// ---- attention --------------------------------------------------------------------------------

export interface AttentionData extends Base {
  rows: AttentionRow[];
}

export async function loadAttention(): Promise<AttentionData> {
  const { handle, info } = await base();
  const { client } = handle;
  const [items, sessions, tasks, projects, workspaces] = await Promise.all([
    listAttention(client),
    listSessions(client),
    listTasks(client),
    listProjects(client),
    listWorkspaces(client),
  ]);
  return { ...info, rows: buildAttentionRows(items, { sessions, tasks, projects, workspaces }) };
}

// ---- tasks ------------------------------------------------------------------------------------

export interface TasksData extends Base {
  rows: TaskRow[];
  now: NowResponse | null;
}

export async function loadTasks(): Promise<TasksData> {
  const { handle, info } = await base();
  const { client } = handle;
  const [tasks, projects, now] = await Promise.all([
    listTasks(client),
    listProjects(client),
    getNow(client).catch(() => null),
  ]);
  return { ...info, now, rows: buildTaskRows(tasks, projects, now) };
}

// ---- issues -----------------------------------------------------------------------------------

export interface IssuesData extends Base {
  rows: IssueRow[];
  scopes: { id: string; name: string }[];
}

export async function loadIssues(): Promise<IssuesData> {
  const { handle, info } = await base();
  const { client } = handle;
  const [issues, scopes, projects, sessions] = await Promise.all([
    listIssues(client),
    listScopes(client),
    listProjects(client),
    listSessions(client),
  ]);
  return {
    ...info,
    scopes: scopes.map((s) => ({ id: s.id, name: s.name })),
    rows: buildIssueRows(issues, { scopes, projects, sessions }),
  };
}

// ---- hosts ------------------------------------------------------------------------------------

export interface HostsData extends Base {
  hosts: Host[];
}

export async function loadHosts(): Promise<HostsData> {
  const { handle, info } = await base();
  return { ...info, hosts: sortHosts(await listHosts(handle.client)) };
}

// ---- form data --------------------------------------------------------------------------------

export interface FormData extends Base {
  projects: Project[];
  hosts: Host[];
  profiles: Profile[];
  scopes: Scope[];
  workspaces: Workspace[];
}

export async function loadFormData(): Promise<FormData> {
  const { handle, info } = await base();
  const { client } = handle;
  const [projects, hosts, profiles, scopes, workspaces] = await Promise.all([
    listProjects(client),
    listHosts(client),
    listProfiles(client),
    listScopes(client),
    listWorkspaces(client),
  ]);
  return { ...info, projects: sortProjects(projects), hosts: sortHosts(hosts), profiles, scopes, workspaces };
}
