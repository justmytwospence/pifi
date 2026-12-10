import { AnswerDecision, type DecisionList } from "@pifi/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { CoordinatorContext } from "../context.js";
import { parse } from "../http.js";
import { requireService } from "../services.js";

const ListQuery = z.object({
  state: z.enum(["open", "all"]).default("open"),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export function registerDecisionRoutes(app: FastifyInstance, ctx: CoordinatorContext): void {
  const svc = () => requireService(ctx, "decisions");

  app.get("/api/decisions", async (req): Promise<DecisionList> => {
    const q = parse(ListQuery, req.query, "query");
    return { decisions: svc().list(q.state, q.limit) };
  });

  app.get("/api/decisions/:id", async (req) => svc().get((req.params as { id: string }).id));

  app.post("/api/decisions/:id/answer", async (req) => {
    const body = parse(AnswerDecision, req.body);
    const deviceId = req.device?.id ?? null;
    return svc().answer((req.params as { id: string }).id, body, deviceId);
  });
}
