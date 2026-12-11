import { UpdateOverseerSettings } from "@pifi/protocol";
import type { FastifyInstance } from "fastify";
import type { CoordinatorContext } from "../context.js";
import { parse } from "../http.js";
import { getService, requireService } from "../services.js";
import { stopSession } from "../sessions/control.js";
import { LIVE_RUNTIMES } from "../sessions/service.js";

export function registerOverseerRoutes(app: FastifyInstance, ctx: CoordinatorContext): void {
  const svc = () => requireService(ctx, "overseer");
  app.get("/api/overseer", async () => svc().state());
  app.put("/api/settings/overseer", async (req) => {
    const body = parse(UpdateOverseerSettings, req.body);
    // What pifi.yaml declares is changed there (docs/configuration.md).
    const { expectedRevision: _revision, ...patch } = body;
    getService(ctx, "config")?.guard("settings", "askPifi", Object.keys(patch));
    return svc().updateSettings(body);
  });
  /** The Desk's current session, started when needed. */
  app.post("/api/overseer/session", async () => ({ sessionId: (await svc().ensureSession()).id }));
  /** A new conversation: the current session stops and stays readable as a chapter. */
  app.post("/api/overseer/chapters", async () => {
    const current = svc().currentSession();
    if (current && LIVE_RUNTIMES.includes(current.runtime)) {
      await stopSession(ctx, current.id).catch(() => undefined);
    }
    return { sessionId: (await svc().newChapter()).id };
  });
}
