import {
  deliveryOf,
  PiFiError,
  type Project,
  ProjectDelivery,
  renderWorkBranch,
  type UpdateProjectRequest,
} from "@pifi/protocol";
import type { CoordinatorContext } from "./context.js";
import { validTimeZone } from "./overseer/service.js";
import { worktreeDirOf } from "./workspaces.js";

/** Projects stored before 0.2 have no worktree folder: report the default. */
export function withDefaults(p: Project): Project {
  return {
    ...p,
    worktreeDir: worktreeDirOf(p),
    ensureSessions: p.ensureSessions ?? false,
    removeLanded: p.removeLanded ?? false,
    keepLanded: p.keepLanded ?? false,
    delivery: deliveryOf(p),
  };
}

/**
 * Change a project's settings: `PATCH /api/projects/:id`, and what `pifi.yaml` applies. A delivery
 * patch merges into the project's delivery profile; the other fields replace.
 */
export function updateProject(
  ctx: CoordinatorContext,
  id: string,
  body: UpdateProjectRequest,
): Project {
  return ctx.store.tx(() => {
    const p = ctx.store.projects.require(id);
    if (body.defaultProfileId) ctx.store.profiles.require(body.defaultProfileId);
    if (body.defaultHostId) ctx.store.hosts.require(body.defaultHostId);
    const next: Project = { ...withDefaults(p), updatedAt: ctx.store.nowIso() };
    const { delivery, ...rest } = body;
    if (delivery) {
      const merged = ProjectDelivery.parse({ ...deliveryOf(p), ...delivery });
      const zone = merged.publishHours?.timezone;
      if (zone && !validTimeZone(zone)) {
        throw new PiFiError("invalid_request", `Unknown time zone "${zone}" in the publish hours`);
      }
      try {
        renderWorkBranch(merged.branchTemplate, { number: 1, title: "example" });
      } catch {
        throw new PiFiError(
          "invalid_request",
          "The branch template does not make a valid branch name",
        );
      }
      next.delivery = merged;
    }
    for (const [k, v] of Object.entries(rest)) {
      if (v !== undefined) (next as Record<string, unknown>)[k] = v;
    }
    return ctx.store.putProject(next);
  });
}

/** The fields of a project a PATCH body sets, as `pifi.yaml` locks them (`delivery.base`). */
export function projectFields(body: UpdateProjectRequest): string[] {
  const { delivery, ...rest } = body;
  return [
    ...Object.entries(rest)
      .filter(([, v]) => v !== undefined)
      .map(([k]) => k),
    ...Object.entries(delivery ?? {})
      .filter(([, v]) => v !== undefined)
      .map(([k]) => `delivery.${k}`),
  ];
}
