import { createHash } from "node:crypto";
import {
  AutomationInput,
  type AutomationView,
  CombineItems,
  DiscardQueuedBatch,
  newId,
  PiFiError,
  ReviseAssessment,
  UpdateAutomationsSettings,
} from "@pifi/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { filtersMatch, startsBatch } from "../automations/service.js";
import {
  batchForMember,
  discardQueued,
  getBatch,
  listBatches,
} from "../automations/work/batches.js";
import type { CoordinatorContext } from "../context.js";
import { parse } from "../http.js";
import { getService, requireService } from "../services.js";

const ListQuery = z.object({ projectId: z.string().optional() });
const HistoryQuery = z.object({ limit: z.coerce.number().int().min(1).max(1000).default(100) });
const ItemsQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).default(200) });
const BatchesQuery = z.object({
  automationId: z.string().min(1).optional(),
  activeOnly: z.enum(["true", "false"]).optional(),
});
const ActivityQuery = z.object({
  since: z.string().datetime({ offset: true }).optional(),
  automationId: z.string().optional(),
});
/** Webhook bodies are capped at 256 KB. */
export const WEBHOOK_BODY_LIMIT = 256 * 1024;

export function registerAutomationRoutes(app: FastifyInstance, ctx: CoordinatorContext): void {
  const { store } = ctx;
  const svc = () => requireService(ctx, "automations");
  // What pifi.yaml declares is changed there (docs/configuration.md); running it is not.
  const guard = (kind: "automation" | "settings", id: string, fields?: string[]) =>
    getService(ctx, "config")?.guard(kind, id, fields);
  const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;
  /** Automation plus its human-readable trigger summary. */
  const view = (id: string): AutomationView => {
    const a = store.automations.require(id);
    return { ...a, summary: svc().describe(a) };
  };

  app.get("/api/automations", async (req) => {
    const q = parse(ListQuery, req.query, "query");
    const list = q.projectId
      ? store.automations.list("project_id = ?", [q.projectId], "created_at")
      : store.automations.list(undefined, [], "created_at");
    return list.map((a): AutomationView => ({ ...a, summary: svc().describe(a) }));
  });

  app.post("/api/automations", async (req, reply) => {
    const a = svc().create(validated(req.body));
    return reply.code(201).send(view(a.id));
  });

  const engine = () => requireService(ctx, "automationEngine");

  /** What automations took on, across all of them (default: the last 24 hours plus open work). */
  app.get("/api/automations/activity", async (req) => {
    const q = parse(ActivityQuery, req.query, "query");
    const since = q.since ?? new Date(store.now().getTime() - 24 * 3_600_000).toISOString();
    return engine().activity({ since, automationId: q.automationId });
  });

  /** Coordinated planning passes, newest first: every active one and the latest finished ones. */
  app.get("/api/automations/batches", async (req) => {
    const q = parse(BatchesQuery, req.query, "query");
    return {
      batches: listBatches(ctx, {
        automationId: q.automationId,
        activeOnly: q.activeOnly === "true",
      }),
    };
  });

  /** One batch: its plan and where each of its changes is. */
  app.get("/api/automations/batches/:id", async (req) => ({ batch: getBatch(ctx, idOf(req)) }));

  /** The batch an item belongs to (its own, or the one it was grouped from), or null. */
  app.get("/api/automations/items/:id/batch", async (req) => ({
    batch: batchForMember(ctx, idOf(req)),
  }));

  /** Forget the unstarted changes of a plan whose automation is off (exactly these). */
  app.post("/api/automations/batches/:id/discard-queued", async (req) => ({
    batch: discardQueued(ctx, idOf(req), parse(DiscardQueuedBatch, req.body).memberIds),
  }));

  app.get("/api/settings/automations", async () => engine().settings());
  app.put("/api/settings/automations", async (req) => {
    const body = parse(UpdateAutomationsSettings, req.body);
    guard("settings", "automations", Object.keys(body));
    return engine().updateSettings(body);
  });

  app.post("/api/automations/items/:id/retry", async (req) => {
    await engine().retryItem(idOf(req));
    return { ok: true };
  });

  /** Start work that was already there when its automation started. */
  app.post("/api/automations/items/:id/release", async (req) => engine().releaseItem(idOf(req)));

  /** Take another unstarted item's issues into this one. */
  app.post("/api/automations/items/:id/combine", async (req) =>
    engine().combine(idOf(req), parse(CombineItems, req.body).from),
  );

  /** What an assessed plan says and whether it can be answered with guidance. */
  app.get("/api/automations/items/:id/assessment", async (req) => ({
    assessment: engine().assessmentReview(idOf(req)),
  }));

  /** Send guidance for another assessment of the same plan; never approves implementation. */
  app.post("/api/automations/items/:id/revise", async (req) =>
    engine().reviseAssessment(idOf(req), parse(ReviseAssessment, req.body)),
  );

  app.get("/api/automations/:id/items", async (req) => {
    const q = parse(ItemsQuery, req.query, "query");
    store.automations.require(idOf(req));
    return engine().items(idOf(req), q.limit);
  });

  app.get("/api/automations/:id", async (req) => view(idOf(req)));

  app.patch("/api/automations/:id", async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body !== "object" || Array.isArray(body)) {
      throw new PiFiError("invalid_request", "Expected an object");
    }
    guard("automation", idOf(req));
    svc().update(idOf(req), body);
    return view(idOf(req));
  });

  app.delete("/api/automations/:id", async (req) => {
    guard("automation", idOf(req));
    svc().delete(idOf(req));
    return { ok: true };
  });

  app.get("/api/automations/:id/preview", async (req) =>
    svc().preview(store.automations.require(idOf(req))),
  );

  /** Preview an unsaved draft (editor "Preview resulting task"). */
  app.post("/api/automations/preview", async (req) => {
    const input = svc().normalize(validated(req.body));
    const now = store.nowIso();
    return svc().preview({
      id: "aut_preview",
      ...input,
      nextAt: null,
      lastEvaluatedAt: null,
      lastOutcome: null,
      failureCount: 0,
      webhookTokenSet: false,
      createdAt: now,
      updatedAt: now,
    });
  });

  /** Manual fire. On a coordinated issue watch it also starts what is queued now (a batch). */
  app.post("/api/automations/:id/run", async (req, reply) => {
    const a = store.automations.require(idOf(req));
    const r = svc().fire(a.id, {
      key: `manual:${newId("occ")}`,
      scheduledFor: null,
      payload: (req.body as unknown) ?? {},
      ...(startsBatch(a) ? { manualBatch: true } : {}),
    });
    return reply.code(201).send({ occurrence: r.occurrence, task: r.task });
  });

  app.get("/api/automations/:id/history", async (req) => {
    const q = parse(HistoryQuery, req.query, "query");
    return svc().history(idOf(req), q.limit);
  });

  /** Rotate the webhook token. The token is returned once; only its sha256 is stored. */
  app.post("/api/automations/:id/webhook-token", async (req, reply) => {
    store.automations.require(idOf(req));
    return reply.code(201).send(svc().rotateWebhookToken(idOf(req)));
  });

  /** Authenticated webhook (bearer token, not device auth). */
  app.post("/api/hooks/:automationId", { bodyLimit: WEBHOOK_BODY_LIMIT }, async (req, reply) => {
    const { automationId } = req.params as { automationId: string };
    const header = req.headers.authorization ?? "";
    const token = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim() ?? null;
    if (!svc().verifyWebhookToken(automationId, token)) {
      throw new PiFiError("unauthorized", "Invalid webhook token");
    }
    const a = store.automations.require(automationId);
    if (a.trigger.kind !== "webhook") {
      throw new PiFiError("conflict", "This automation is not triggered by webhooks");
    }
    if (!a.enabled) throw new PiFiError("conflict", "This automation is disabled");
    const idem =
      headerValue(req.headers["idempotency-key"]) ?? headerValue(req.headers["x-github-delivery"]);
    const payload = req.body ?? {};
    // Without a delivery id, a sender's retry of the same body within the same 10-minute window
    // is the same occurrence (see docs/operations.md, Webhooks).
    const key = idem ? `hook:${idem}` : derivedWebhookKey(payload, store.now());
    const match = filtersMatch(a.filters, payload);
    const r = svc().fire(
      a.id,
      match.ok
        ? { key, scheduledFor: null, payload }
        : { key, scheduledFor: null, record: { state: "filtered", reason: match.reason } },
    );
    return reply.code(202).send({
      occurrenceId: r.occurrence.id,
      state: r.occurrence.state,
      ...(r.duplicate ? { duplicate: true } : {}),
    });
  });
}

/** Window in which identical webhook bodies without a delivery id are one occurrence. */
export const WEBHOOK_DEDUPE_WINDOW_MS = 10 * 60_000;

/** Occurrence key for a delivery without `Idempotency-Key`/`X-GitHub-Delivery`. */
export function derivedWebhookKey(payload: unknown, now: Date): string {
  const bucket = Math.floor(now.getTime() / WEBHOOK_DEDUPE_WINDOW_MS);
  const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return `hook:body:${digest}:${bucket}`;
}

function headerValue(v: string | string[] | undefined): string | null {
  const s = Array.isArray(v) ? v[0] : v;
  return s?.trim() ? s.trim().slice(0, 200) : null;
}

/** Validate a create/preview body into an `AutomationInput` (400 on failure). */
function validated(body: unknown) {
  return parse(AutomationInput, body);
}
