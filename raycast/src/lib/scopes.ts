/**
 * Which scope holds which session. A faithful port of sessionScopeReason/issueBranchSet in PiFi's
 * protocol package (docs/scopes.md), so a scope filter here matches the web app's.
 */
import type { RuntimeState, Scope, Session, TrackedIssue, Workspace } from "./types.ts";

export const LIVE_RUNTIMES: readonly RuntimeState[] = ["starting", "idle", "running", "waiting_input"];

export const isLiveRuntime = (r: RuntimeState): boolean => LIVE_RUNTIMES.includes(r);

export interface IssueBranchSet {
  scopeId: string;
  workspaceIds: Set<string>;
  /** `${projectId}\n${branch}` */
  branches: Set<string>;
}

type IssueRef = Pick<TrackedIssue, "scopeId" | "projectId" | "workspaceId" | "branch" | "branches">;
type WorkspaceRef = Pick<Workspace, "projectId" | "branch">;

/** The issue branches of a scope with a GitHub source; null for a scope of projects you choose. */
export function issueBranchSet(scope: Pick<Scope, "id" | "source">, issues: Iterable<IssueRef>): IssueBranchSet | null {
  if (!scope.source) return null;
  const set: IssueBranchSet = { scopeId: scope.id, workspaceIds: new Set(), branches: new Set() };
  for (const i of issues) {
    if (i.scopeId !== scope.id) continue;
    if (i.workspaceId) set.workspaceIds.add(i.workspaceId);
    if (i.branch) set.branches.add(`${i.projectId}\n${i.branch}`);
    for (const b of i.branches) set.branches.add(`${i.projectId}\n${b}`);
  }
  return set;
}

export type ScopeReason = "pinned" | "issue" | "live" | "filter";

export function sessionScopeReason(
  scope: Scope,
  s: Pick<Session, "id" | "projectId" | "workspaceId" | "hostId" | "archivedAt" | "runtime">,
  workspaces: ReadonlyMap<string, WorkspaceRef>,
  issueSet?: IssueBranchSet | null,
): ScopeReason | null {
  if (s.archivedAt !== null) return null;
  if (scope.sessionIds.includes(s.id)) return "pinned";
  if (scope.mode === "pinned") return null;
  const ws = s.workspaceId ? workspaces.get(s.workspaceId) : undefined;
  const projectId = s.projectId ?? ws?.projectId ?? null;
  if (scope.projectIds !== null && (projectId === null || !scope.projectIds.includes(projectId))) return null;
  if (scope.hostIds !== null && !scope.hostIds.includes(s.hostId)) return null;
  if (scope.source && issueSet) {
    if (s.workspaceId) {
      if (issueSet.workspaceIds.has(s.workspaceId)) return "issue";
      if (ws?.branch && issueSet.branches.has(`${ws.projectId}\n${ws.branch}`)) return "issue";
    }
    return isLiveRuntime(s.runtime) ? "live" : null;
  }
  return "filter";
}
