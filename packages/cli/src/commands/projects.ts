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
  base?: string;
  branchTemplate?: string;
  draft?: boolean;
  previewUrl?: string;
  refreshHours?: number;
}

/** Show or change how far unattended work may go in a project, and how it is delivered. */
export async function projectsDelivery(ctx: Ctx, ref: string, flags: DeliveryFlags): Promise<void> {
  const { api } = connect(ctx, flags);
  const project = await resolveProject(api, ref);
  const patch: ProjectDeliveryPatch = {
    ...(flags.ceiling ? { ceiling: flags.ceiling } : {}),
    ...(flags.base ? { base: flags.base } : {}),
    ...(flags.branchTemplate ? { branchTemplate: flags.branchTemplate } : {}),
    ...(flags.draft !== undefined ? { draft: flags.draft } : {}),
    ...(flags.previewUrl ? { previewUrl: flags.previewUrl } : {}),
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
