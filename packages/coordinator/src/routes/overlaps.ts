import type { FastifyInstance } from "fastify";
import type { CoordinatorContext } from "../context.js";
import { requireService } from "../services.js";
import { canWorkOnProject } from "../work-projects.js";

export function registerOverlapRoutes(app: FastifyInstance, ctx: CoordinatorContext): void {
  /** Branches that change the same files, for the Board. */
  app.get("/api/overlaps", async () => {
    const overlaps = requireService(ctx, "overlaps")
      .list()
      .filter((o) => canWorkOnProject(ctx, o.projectId));
    return { overlaps };
  });
}
