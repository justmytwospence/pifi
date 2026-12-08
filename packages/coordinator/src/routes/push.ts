import { NotificationSettings, PiFiError, PushSubscriptionRequest } from "@pifi/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { CoordinatorContext } from "../context.js";
import { deviceOf, parse } from "../http.js";
import { requireService } from "../services.js";

const DeleteSubscription = z.object({ endpoint: z.string().optional() });

function originOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

export function registerPushRoutes(app: FastifyInstance, ctx: CoordinatorContext): void {
  const push = () => requireService(ctx, "push");

  app.get("/api/push/vapid-public-key", async () => ({ publicKey: push().vapid().publicKey }));

  app.post("/api/push/subscriptions", async (req, reply) => {
    const body = parse(PushSubscriptionRequest, req.body);
    const device = deviceOf(req);
    const updated = push().subscribe(
      device.id,
      { endpoint: body.endpoint, keys: body.keys },
      body.permission,
      body.formFactor ?? null,
      { features: body.features ?? null, origin: originOf(req.headers.origin) },
    );
    return reply.code(201).send(updated);
  });

  app.delete("/api/push/subscriptions", async (req) => {
    const body = parse(DeleteSubscription, req.body ?? {});
    return push().unsubscribe(deviceOf(req).id, body.endpoint ?? null);
  });

  /** Send a test notification to the calling device's subscriptions. */
  app.post("/api/push/test", async (req) => {
    const device = deviceOf(req);
    if (push().subscriptions(device.id).length === 0) {
      throw new PiFiError("conflict", "This device has no push subscription");
    }
    const r = await push().sendToDevice(device.id, {
      type: "show",
      title: "PiFi",
      body: "Test notification from PiFi",
      tag: "pifi-test",
      url: "/settings",
      renotify: true,
    });
    return { ok: r.sent > 0, ...r };
  });

  app.get("/api/me/notification-settings", async () => ctx.presence.settings());

  app.patch("/api/me/notification-settings", async (req) => {
    const body = parse(NotificationSettings.partial(), req.body);
    return ctx.presence.updateSettings(body);
  });
}
