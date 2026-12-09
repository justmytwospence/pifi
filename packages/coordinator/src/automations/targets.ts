import { type Automation, automationWork, type Project } from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";
import { canWorkOnProject } from "../work-projects.js";

/** The projects an automation works in, available ones only, by name. */
export function automationProjects(
  ctx: CoordinatorContext,
  a: Pick<Automation, "projectId" | "target">,
): Project[] {
  const { store } = ctx;
  const target = automationWork(a).target;
  let ids: string[];
  if (target.kind === "project") ids = [a.projectId];
  else if (target.kind === "projects") ids = target.projectIds;
  else {
    const scope = store.scopes.get(target.scopeId);
    if (!scope) return [];
    ids = scope.projectIds ?? store.projects.list().map((p) => p.id);
  }
  return [...new Set(ids)]
    .map((id) => store.projects.get(id))
    .filter((p): p is Project => !!p && canWorkOnProject(ctx, p.id))
    .sort((x, y) => x.name.localeCompare(y.name));
}
