import {
  type DeliveryCeiling,
  deliveryOf,
  type Project,
  type ProjectDeliveryPatch,
} from "@pifi/protocol";
import type { ConnectionFlags } from "../config.js";
import { type Ctx, connect } from "../context.js";
import { resolveProject } from "./work.js";

export interface DeliveryFlags extends ConnectionFlags {
  ceiling?: DeliveryCeiling;
  /** `false` (`--no-base`): back to the checkout's default. */
  base?: string | false;
  branchTemplate?: string;
  draft?: boolean;
  /** `false` (`--no-preview-url`): none. */
  previewUrl?: string | false;
  refreshHours?: number;
}

/** Show or change how far unattended work may go in a project, and how it is delivered. */
export async function projectsDelivery(ctx: Ctx, ref: string, flags: DeliveryFlags): Promise<void> {
  const { api } = connect(ctx, flags);
  const project = await resolveProject(api, ref);
  const patch: ProjectDeliveryPatch = {
    ...(flags.ceiling ? { ceiling: flags.ceiling } : {}),
    ...(flags.base === false ? { base: null } : flags.base ? { base: flags.base } : {}),
    ...(flags.branchTemplate ? { branchTemplate: flags.branchTemplate } : {}),
    ...(flags.draft !== undefined ? { draft: flags.draft } : {}),
    ...(flags.previewUrl === false
      ? { previewUrl: null }
      : flags.previewUrl
        ? { previewUrl: flags.previewUrl }
        : {}),
    ...(flags.refreshHours !== undefined ? { refreshEveryHours: flags.refreshHours } : {}),
  };
  if (Object.keys(patch).length === 0) {
    const d = deliveryOf(project);
    ctx.out(`ceiling: ${d.ceiling}`);
    ctx.out(`base: ${d.base ?? "(the checkout's default)"}`);
    ctx.out(`branch template: ${d.branchTemplate}`);
    ctx.out(`draft: ${d.draft ? "yes" : "no"}`);
    ctx.out(`preview URL: ${d.previewUrl ?? "-"}`);
    ctx.out(`protected paths: ${d.protectedPaths.join(", ") || "-"}`);
    ctx.out(`update from the base: at most every ${d.refreshEveryHours} h`);
    return;
  }
  await api.request<Project>("PATCH", `/api/projects/${encodeURIComponent(project.id)}`, {
    delivery: patch,
  });
  ctx.out(`Updated unattended work for ${project.name}`);
}

/** Remove the worktrees whose branches have landed now, without the ten-minute grace. */
export async function workspacesRemoveLanded(
  ctx: Ctx,
  flags: ConnectionFlags & { project?: string; json?: boolean },
): Promise<void> {
  const { api } = connect(ctx, flags);
  const project = flags.project ? await resolveProject(api, flags.project) : undefined;
  const { removed } = await api.request<{
    removed: { workspaceId: string; project: string; branch: string }[];
  }>("POST", "/api/workspaces/remove-landed", project ? { projectId: project.id } : {});
  if (flags.json) ctx.out(JSON.stringify({ removed }, null, 2));
  else if (removed.length === 0) ctx.out("Nothing to remove.");
  else for (const r of removed) ctx.out(`Removed ${r.project} · ${r.branch}`);
}
