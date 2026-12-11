import { PiFiError, type Scope, ScopeInput, ScopePatch } from "@pifi/protocol";
import type { FastifyInstance } from "fastify";
import type { CoordinatorContext } from "../context.js";
import { parse } from "../http.js";
import { createScope, deleteScope, patchScope, syncScopeSoon } from "../scopes/service.js";
import { getService, requireService } from "../services.js";

/** Pin a session to a scope (membership only). An archived session cannot be pinned. */
export function pinSession(ctx: CoordinatorContext, scopeId: string, sessionId: string): Scope {
  const { store } = ctx;
  return store.tx(() => {
    const v = store.scopes.require(scopeId);
    const session = store.sessions.require(sessionId);
    if (v.sessionIds.includes(sessionId)) return v;
    if (session.archivedAt)
      throw new PiFiError("conflict", "Unarchive this session before pinning it");
    return store.putScope({
      ...v,
      sessionIds: [...v.sessionIds, sessionId],
      updatedAt: store.nowIso(),
    });
  });
}

export function unpinSession(ctx: CoordinatorContext, scopeId: string, sessionId: string): Scope {
  const { store } = ctx;
  return store.tx(() => {
    const v = store.scopes.require(scopeId);
    if (!v.sessionIds.includes(sessionId)) return v;
    return store.putScope({
      ...v,
      sessionIds: v.sessionIds.filter((s) => s !== sessionId),
      updatedAt: store.nowIso(),
    });
  });
}

/** Scopes: named parts of your work, optionally fed by a GitHub source (see docs/scopes.md). */
export function registerScopeRoutes(app: FastifyInstance, ctx: CoordinatorContext): void {
  const { store } = ctx;
  const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;
  const guard = (id: string) => getService(ctx, "config")?.guard("scope", id);

  app.get("/api/scopes", async () => store.scopes.list(undefined, [], "created_at, rowid"));

  app.post("/api/scopes", async (req, reply) => {
    const body = parse(ScopeInput, req.body);
    const created = createScope(ctx, body);
    if (created.source) syncScopeSoon(ctx, created.id);
    return reply.code(201).send(created);
  });

  app.patch("/api/scopes/:id", async (req) => {
    const body = parse(ScopePatch, req.body);
    // What pifi.yaml declares is changed there (docs/configuration.md); a scope's pins are not.
    guard(idOf(req));
    const { scope, added } = patchScope(ctx, idOf(req), body);
    if (added) syncScopeSoon(ctx, scope.id);
    return scope;
  });

  app.delete("/api/scopes/:id", async (req) => {
    guard(idOf(req));
    return deleteScope(ctx, idOf(req));
  });

  app.post("/api/scopes/:id/sessions/:sessionId", async (req) =>
    pinSession(ctx, idOf(req), (req.params as { sessionId: string }).sessionId),
  );

  app.delete("/api/scopes/:id/sessions/:sessionId", async (req) =>
    unpinSession(ctx, idOf(req), (req.params as { sessionId: string }).sessionId),
  );

  app.post("/api/scopes/:id/sync", async (req) => {
    store.scopes.require(idOf(req));
    return requireService(ctx, "scopeSources").sync(idOf(req));
  });
}
