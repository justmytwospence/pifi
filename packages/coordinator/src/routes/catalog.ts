import { ConnectPatRequest, UpdateCatalogSelectionRequest } from "@switchyard/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { CoordinatorContext } from "../context.js";
import { deviceOf, parse } from "../http.js";
import { requireService } from "../services.js";

const Poll = z.strictObject({ flowId: z.string().min(1).max(128) });
const Complete = z.strictObject({
  state: z.string().min(1).max(128),
  code: z.string().min(1).max(512),
});
const Resolve = z.strictObject({ externalId: z.string().min(1), projectId: z.string().min(1) });

export function registerCatalogRoutes(app: FastifyInstance, ctx: CoordinatorContext) {
  const catalog = () => requireService(ctx, "catalog");
  const base = "/api/catalog/connections";
  app.get(base, async (_, reply) => {
    reply.header("Cache-Control", "no-store");
    return catalog().status();
  });
  app.post(`${base}/begin`, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    return catalog().begin(deviceOf(req).id);
  });
  app.post(`${base}/complete`, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const { state, code } = parse(Complete, req.body);
    const connection = await catalog().completeWeb(deviceOf(req).id, state, code);
    return { connection };
  });
  app.post(`${base}/poll`, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const { flowId } = parse(Poll, req.body);
    return catalog().poll(deviceOf(req).id, flowId);
  });
  app.post(`${base}/pat`, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const { token, selection } = parse(ConnectPatRequest, req.body);
    const connection = await catalog().connectPat(token, selection);
    return reply.code(201).send({ connection });
  });
  app.get<{ Params: { id: string } }>(`${base}/:id/available`, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    return catalog().listAvailable(req.params.id);
  });
  app.patch<{ Params: { id: string } }>(`${base}/:id/selection`, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const { selection } = parse(UpdateCatalogSelectionRequest, req.body);
    return catalog().updateSelection(req.params.id, selection);
  });
  app.post<{ Params: { id: string } }>(`${base}/:id/refresh`, async (req) => {
    await catalog().refresh(req.params.id);
    return catalog().status();
  });
  app.post<{ Params: { id: string } }>(`${base}/:id/disconnect`, async (req, reply) => {
    await catalog().disconnect(req.params.id);
    return reply.code(204).send();
  });
  app.post<{ Params: { id: string } }>(`${base}/:id/resolve-history`, async (req, reply) => {
    const { externalId, projectId } = parse(Resolve, req.body);
    catalog().resolveHistory(req.params.id, externalId, projectId);
    return reply.code(204).send();
  });
}
