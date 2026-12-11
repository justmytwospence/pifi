import { ConfigKind, ConfigPlanRequest, PiFiError } from "@pifi/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { CoordinatorContext } from "../context.js";
import { parse } from "../http.js";
import { requireService } from "../services.js";

const ExportQuery = z.object({ kind: ConfigKind.optional(), id: z.string().min(1).optional() });

/** `pifi.yaml`: what it declares, reloading it, and exporting what is set as YAML. */
export function registerConfigRoutes(app: FastifyInstance, ctx: CoordinatorContext): void {
  const service = () => requireService(ctx, "config");
  app.get("/api/config", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return service().status();
  });
  app.post("/api/config/reload", async () => service().reload());
  /** What these files would change, without changing it (pifi config plan). */
  app.post("/api/config/plan", async (req) => service().plan(parse(ConfigPlanRequest, req.body)));
  app.get("/api/config/export", async (req, reply) => {
    const q = parse(ExportQuery, req.query, "query");
    if (q.id && !q.kind) throw new PiFiError("invalid_request", "Name the kind of thing to export");
    reply.header("Cache-Control", "no-store");
    return reply.type("text/yaml; charset=utf-8").send(service().exportYaml(q.kind, q.id));
  });
}
