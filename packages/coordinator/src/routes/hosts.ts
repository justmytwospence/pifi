import {
  HOST_ACTIVITY_TTL_MS,
  type Host,
  HostActivityResult,
  HostEnrollRequest,
  HostResources,
  PiFiError,
  ProviderList,
  ProviderSignIn,
  ProviderSignInAnswerRequest,
  ProviderSignInStartRequest,
  type SessionFeedsResponse,
  UpdateHostRequest,
} from "@pifi/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { CoordinatorContext } from "../context.js";
import { deviceOf, parse } from "../http.js";
import { getService } from "../services.js";
import { requireConnected } from "../sessions/service.js";
import { enrollmentResponse } from "./devices.js";

export function registerHostRoutes(app: FastifyInstance, ctx: CoordinatorContext): void {
  /**
   * Host side of enrollment: unauthenticated, authorized by a single-use token or by the shared
   * `PIFI_HOST_ENROLL_SECRET` when the server enables it.
   */
  app.post("/api/hosts/enroll", async (req, reply) => {
    ctx.limiters.hosts.check(req);
    const body = parse(HostEnrollRequest, req.body);
    const { host, credential } =
      "token" in body
        ? ctx.auth.redeemHost(body.token, body.name, body.platform)
        : ctx.auth.redeemHostSecret(body.secret, body.name, body.platform);
    return reply.code(201).send({ hostId: host.id, credential });
  });

  app.post("/api/hosts/enrollments", async (req, reply) =>
    reply.code(201).send(await enrollmentResponse(ctx, "host", deviceOf(req).id)),
  );

  app.get("/api/hosts", async () => ctx.store.hosts.list(undefined, [], "created_at"));

  app.get("/api/hosts/:id", async (req) => {
    const { id } = req.params as { id: string };
    const host = ctx.store.hosts.require(id);
    return { ...host, adapters: ctx.store.adaptersByHost()[id] ?? [] };
  });

  const HostParams = z.object({ id: z.string().min(1).max(200) });
  const liveHost = (id: string) => {
    const host = ctx.store.hosts.require(id);
    if (host.revokedAt) throw new PiFiError("forbidden", "This host was revoked");
    requireConnected(ctx, id);
    return host;
  };
  app.get("/api/hosts/:id/activity", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const deviceId = deviceOf(req).id;
    const { id } = parse(HostParams, req.params, "params");
    liveHost(id);
    const start = performance.now();
    const result = await ctx.hostHub.request(id, { type: "host.activity" }, { timeoutMs: 4000 });
    // A device or host may have been revoked while the read was in flight.
    const device = ctx.store.devices.get(deviceId);
    if (!device || device.revokedAt) throw new PiFiError("forbidden", "Device is no longer active");
    liveHost(id);
    const parsed = HostActivityResult.safeParse(result);
    if (!parsed.success) throw new PiFiError("internal", "Invalid host activity response");
    if (parsed.data.state !== "available") return parsed.data;
    // Conservatively account for time in transit without comparing clocks on different hosts.
    const ageMs = parsed.data.ageMs + Math.ceil(performance.now() - start);
    return ageMs >= HOST_ACTIVITY_TTL_MS ? { state: "stale" } : { ...parsed.data, ageMs };
  });

  /** The machine's CPU, memory and disk, measured now for whoever looks; nothing is kept. */
  app.get("/api/hosts/:id/resources", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const deviceId = deviceOf(req).id;
    const { id } = parse(HostParams, req.params, "params");
    liveHost(id);
    const result = await ctx.hostHub.request(id, { type: "host.resources" }, { timeoutMs: 4000 });
    const device = ctx.store.devices.get(deviceId);
    if (!device || device.revokedAt) throw new PiFiError("forbidden", "Device is no longer active");
    liveHost(id);
    const parsed = HostResources.safeParse(result);
    if (!parsed.success) throw new PiFiError("internal", "Invalid host resources response");
    return parsed.data;
  });

  /**
   * Sessions other runtimes own, as hosts forward them (`sessionFeed.v1`): read-only rows for the signed-in owner's
   * device, from memory, never cached. No agent, host or token reaches it.
   */
  app.get("/api/session-feeds", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const device = ctx.store.devices.get(deviceOf(req).id);
    if (!device || device.revokedAt) throw new PiFiError("forbidden", "Device is no longer active");
    return { feeds: ctx.hostHub.sessionFeeds() } satisfies SessionFeedsResponse;
  });

  // Model provider sign-in (`providerSignIn.v1`): Pi's own login, run on the host.
  const FlowParams = HostParams.extend({ flowId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });
  const providerSignIn = async (
    id: string,
    cmd: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<ProviderSignIn> => {
    liveHost(id);
    const result = await ctx.hostHub.request(
      id,
      { type: "host.providerSignIn", ...cmd } as never,
      timeoutMs === undefined ? {} : { timeoutMs },
    );
    return ProviderSignIn.parse(result);
  };
  app.get("/api/hosts/:id/providers", async (req) => {
    const { id } = req.params as { id: string };
    liveHost(id);
    return ProviderList.parse(
      await ctx.hostHub.request(id, { type: "host.providers" }, { timeoutMs: 25_000 }),
    );
  });
  app.post("/api/hosts/:id/provider-signin", async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(ProviderSignInStartRequest, req.body);
    return providerSignIn(id, { op: "start", ...body }, 45_000);
  });
  app.get("/api/hosts/:id/provider-signin/:flowId", async (req) => {
    const { id, flowId } = parse(FlowParams, req.params, "params");
    return providerSignIn(id, { op: "status", flowId });
  });
  app.post("/api/hosts/:id/provider-signin/:flowId", async (req) => {
    const { id, flowId } = parse(FlowParams, req.params, "params");
    const body = parse(ProviderSignInAnswerRequest, req.body);
    return providerSignIn(id, { op: "answer", flowId, ...body }, 50_000);
  });
  app.delete("/api/hosts/:id/provider-signin/:flowId", async (req) => {
    const { id, flowId } = parse(FlowParams, req.params, "params");
    return providerSignIn(id, { op: "cancel", flowId });
  });

  /** Change the clone destination without scanning or moving existing checkouts. */
  app.patch("/api/hosts/:id", async (req) => {
    const { id } = req.params as { id: string };
    if (req.body && typeof req.body === "object" && "projectFolders" in req.body) {
      throw new PiFiError(
        "unsupported_capability",
        "Projects come from your Git provider. Set this host's Checkout location instead.",
      );
    }
    const { checkoutRoot } = parse(UpdateHostRequest, req.body);
    // What pifi.yaml declares is changed there (docs/configuration.md).
    if (checkoutRoot !== undefined) getService(ctx, "config")?.guard("host", id, ["checkoutRoot"]);
    return setCheckoutRoot(ctx, id, checkoutRoot);
  });

  app.post("/api/hosts/:id/scan-projects", async () => {
    throw new PiFiError(
      "unsupported_capability",
      "Folder scanning is no longer available. Select repositories on your Git provider instead.",
    );
  });

  app.get("/api/hosts/:id/project-suggestions", async () => ({ suggestions: [] }));

  const revoke = async (req: { params: unknown }) => {
    const { id } = req.params as { id: string };
    const host = ctx.store.tx(() => {
      const h = ctx.store.hosts.require(id);
      if (h.revokedAt) return h;
      return ctx.store.putHost({ ...h, revokedAt: ctx.store.nowIso() });
    });
    ctx.hostHub.disconnect(id, "This host was revoked");
    return host;
  };
  app.post("/api/hosts/:id/revoke", revoke);
  app.delete("/api/hosts/:id", revoke);
}

/** Change a host's clone destination: `PATCH /api/hosts/:id`, and what `pifi.yaml` applies. */
export function setCheckoutRoot(
  ctx: CoordinatorContext,
  id: string,
  checkoutRoot: string | null | undefined,
): Host {
  return ctx.store.tx(() => {
    const host = ctx.store.hosts.require(id);
    if (host.revokedAt) throw new PiFiError("forbidden", "This host was revoked");
    if (checkoutRoot === undefined || checkoutRoot === host.checkoutRoot) return host;
    return ctx.store.putHost({ ...host, checkoutRoot });
  });
}
