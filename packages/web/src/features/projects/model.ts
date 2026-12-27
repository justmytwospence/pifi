import {
  type Branch,
  branchKeyOf,
  buildBranches,
  type Checkout,
  type Host,
  type Project,
  primarySession,
  type Session,
  type Workspace,
} from "@pifi/protocol";
import { matchesProject } from "../../lib/repo";
import type { EntityState } from "../../sync/reduce";
import { isActiveProject } from "../../sync/store";

/** Repositories and their real checkouts and worktrees, derived from the synced catalog. */

export interface WorktreeRow {
  workspace: Workspace;
  primary: Session | null;
  /** Other top-level sessions, most recently active first. */
  others: Session[];
  branch: Branch | null;
}

export interface LocationRow {
  host: Host;
  /** Null when the host has no (known) checkout of the project. */
  checkout: Checkout | null;
  worktrees: WorktreeRow[];
}

export interface ProjectRow {
  project: Project;
  locations: LocationRow[];
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** The latest session activity in a worktree, else when the worktree last changed. */
export function worktreeActivity(row: WorktreeRow): string {
  let best = "";
  for (const s of [
    ...(row.primary ? [row.primary] : []),
    ...row.others,
    ...(row.branch?.subagents ?? []),
  ])
    if (s.lastActivityAt > best) best = s.lastActivityAt;
  return best || row.workspace.updatedAt;
}

export function projectActivity(row: ProjectRow): string {
  let best = "";
  for (const location of row.locations)
    for (const w of location.worktrees) {
      const at = worktreeActivity(w);
      if (at > best) best = at;
    }
  return best;
}

interface Index {
  checkoutsByProject: Map<string, Checkout[]>;
  workspacesByCheckout: Map<string, Workspace[]>;
  workspacesByProject: Map<string, Workspace[]>;
  sessionsByWorkspace: Map<string, Session[]>;
  subagentsByParent: Map<string, Session[]>;
}

function indexState(state: EntityState): Index {
  const index: Index = {
    checkoutsByProject: new Map(),
    workspacesByCheckout: new Map(),
    workspacesByProject: new Map(),
    sessionsByWorkspace: new Map(),
    subagentsByParent: new Map(),
  };
  for (const c of Object.values(state.checkouts)) push(index.checkoutsByProject, c.projectId, c);
  for (const w of Object.values(state.workspaces)) {
    if (w.archivedAt) continue;
    push(index.workspacesByCheckout, w.checkoutId, w);
    push(index.workspacesByProject, w.projectId, w);
  }
  for (const s of Object.values(state.sessions)) {
    if (s.archivedAt !== null) continue;
    if (s.provenance === "subagent" && s.parentSessionId)
      push(index.subagentsByParent, s.parentSessionId, s);
    else if (s.workspaceId) push(index.sessionsByWorkspace, s.workspaceId, s);
  }
  return index;
}

/** The worktrees of one checkout (or of one removed checkout): main first, then by activity. */
function worktreeRows(state: EntityState, index: Index, workspaces: Workspace[]): WorktreeRow[] {
  const sessions = workspaces.flatMap((w) => {
    const tops = index.sessionsByWorkspace.get(w.id) ?? [];
    return [...tops, ...tops.flatMap((s) => index.subagentsByParent.get(s.id) ?? [])];
  });
  const projectId = workspaces[0]?.projectId;
  const { branches } = buildBranches(
    {
      workspaces,
      sessions,
      issues: Object.values(state.issues).filter((i) => i.projectId === projectId),
    },
    { perHost: true },
  );
  const byKey = new Map(branches.map((b) => [b.key, b]));
  return workspaces
    .map((workspace): WorktreeRow => {
      const tops = index.sessionsByWorkspace.get(workspace.id) ?? [];
      const primary = primarySession(tops.filter((s) => s.provenance !== "subagent"));
      const key = branchKeyOf(
        { hostId: workspace.hostId, cwd: workspace.path, workspaceId: workspace.id },
        workspace,
        true,
      );
      return {
        workspace,
        primary,
        others: tops
          .filter((s) => s !== primary && s.provenance !== "subagent")
          .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt)),
        branch: byKey.get(key) ?? null,
      };
    })
    .sort(
      (a, b) =>
        Number(b.workspace.provenance === "main") - Number(a.workspace.provenance === "main") ||
        worktreeActivity(b).localeCompare(worktreeActivity(a)) ||
        a.workspace.id.localeCompare(b.workspace.id),
    );
}

function locationsOf(state: EntityState, index: Index, project: Project): LocationRow[] {
  const checkouts = index.checkoutsByProject.get(project.id) ?? [];
  const known = new Set(checkouts.map((c) => c.id));
  const rows: LocationRow[] = [];
  for (const checkout of checkouts) {
    const host = state.hosts[checkout.hostId];
    if (!host) continue;
    rows.push({
      host,
      checkout,
      worktrees: worktreeRows(state, index, index.workspacesByCheckout.get(checkout.id) ?? []),
    });
  }
  // Worktrees whose checkout is gone, and enrolled hosts that could prepare one.
  const orphans = new Map<string, Workspace[]>();
  for (const w of index.workspacesByProject.get(project.id) ?? [])
    if (!known.has(w.checkoutId)) push(orphans, w.hostId, w);
  const hostsWithCheckout = new Set(rows.map((r) => r.host.id));
  for (const host of Object.values(state.hosts)) {
    const workspaces = orphans.get(host.id);
    const preparable =
      project.catalog?.state === "listed" && !host.revokedAt && !hostsWithCheckout.has(host.id);
    if (!workspaces && !preparable) continue;
    rows.push({
      host,
      checkout: null,
      worktrees: workspaces ? worktreeRows(state, index, workspaces) : [],
    });
  }
  return rows.sort(
    (a, b) =>
      a.host.name.localeCompare(b.host.name) ||
      a.host.id.localeCompare(b.host.id) ||
      Number(!a.checkout) - Number(!b.checkout) ||
      (a.checkout?.path ?? "").localeCompare(b.checkout?.path ?? ""),
  );
}

function worktreeMatches(row: WorktreeRow, q: string): boolean {
  const issue = row.branch?.issue;
  return [
    row.workspace.branch,
    row.workspace.path,
    row.primary?.title,
    ...row.others.map((s) => s.title),
    issue ? `#${issue.number} ${issue.title}` : null,
  ].some((v) => v?.toLowerCase().includes(q));
}

/**
 * Repositories, most recently active first. Previous (inactive) projects stay while they still
 * have checkouts or worktrees. A query matching a repository keeps all of it; otherwise only its
 * matching worktrees.
 */
export function projectIndex(
  state: EntityState,
  hostId: string | null,
  query: string,
): ProjectRow[] {
  const index = indexState(state);
  const q = query.trim().toLowerCase();
  const rows: ProjectRow[] = [];
  for (const project of Object.values(state.projects)) {
    let locations = locationsOf(state, index, project);
    if (!isActiveProject(project) && locations.length === 0) continue;
    if (hostId) {
      locations = locations.filter((l) => l.host.id === hostId);
      if (locations.length === 0) continue;
    }
    if (q && !matchesProject(project, q)) {
      locations = locations
        .map((l) => ({ ...l, worktrees: l.worktrees.filter((w) => worktreeMatches(w, q)) }))
        .filter((l) => l.worktrees.length > 0);
      if (locations.length === 0) continue;
    }
    rows.push({ project, locations });
  }
  return rows.sort(
    (a, b) =>
      projectActivity(b).localeCompare(projectActivity(a)) ||
      a.project.name.localeCompare(b.project.name) ||
      a.project.id.localeCompare(b.project.id),
  );
}

/** One worktree by id; null when it is gone, archived or belongs to another project. */
export function worktreeDetail(
  state: EntityState,
  projectId: string,
  workspaceId: string,
): WorktreeRow | null {
  const workspace = state.workspaces[workspaceId];
  if (!workspace || workspace.archivedAt || workspace.projectId !== projectId) return null;
  const index = indexState(state);
  const siblings = index.workspacesByCheckout.get(workspace.checkoutId) ?? [workspace];
  return (
    worktreeRows(
      state,
      index,
      siblings.filter((w) => w.projectId === projectId),
    ).find((r) => r.workspace.id === workspaceId) ?? null
  );
}

export interface LaunchRequest {
  projectId: string;
  hostId?: string | undefined;
  checkoutId?: string | undefined;
  workspaceId?: string | undefined;
}

const LAUNCH_KEYS = ["projectId", "hostId", "checkoutId", "workspaceId"] as const;

/** `/code?launch=new&…`: the launch request as a URL, for the native app and cold links. */
export function launchPath(request: LaunchRequest): string {
  const params = new URLSearchParams({ launch: "new" });
  for (const key of LAUNCH_KEYS) {
    const value = request[key];
    if (value) params.set(key, value);
  }
  return `/code?${params}`;
}

/** The launch request in a `/code` query string, or null when it is not one. */
export function launchFromSearch(search: string): Partial<LaunchRequest> | null {
  const params = new URLSearchParams(search);
  if (params.get("launch") !== "new") return null;
  const request: Partial<LaunchRequest> = {};
  for (const key of LAUNCH_KEYS) {
    const value = params.get(key);
    if (value) request[key] = value;
  }
  return request;
}
