import { LedgerSettings, PiFiError } from "@pifi/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { CoordinatorContext } from "../context.js";
import { parse } from "../http.js";
import { getService } from "../services.js";

const Iso = z.string().refine((v) => Number.isFinite(Date.parse(v)), "Not a time");
const MAX_SPAN_MS = 93 * 86_400_000;

const Bounds = z
  .string()
  .transform((v) => v.split(",").map((x) => Date.parse(x)))
  .refine(
    (a) =>
      a.length >= 2 &&
      a.length <= 94 &&
      a.every((n, i) => Number.isFinite(n) && (i === 0 || n > a[i - 1]!)) &&
      a[a.length - 1]! - a[0]! <= MAX_SPAN_MS,
    "bounds must be 2 to 94 ascending times spanning at most 93 days",
  );

const SummaryQuery = z.object({
  bounds: Bounds,
  scope: z.string().optional(),
  project: z.string().optional(),
});
const WaitingQuery = z.object({
  bounds: Bounds,
  scope: z.string().optional(),
  project: z.string().optional(),
});
const RangeQuery = z.object({
  from: Iso,
  to: Iso,
  scope: z.string().optional(),
  project: z.string().optional(),
});

function range(q: { from: string; to: string }): { from: number; to: number } {
  const from = Date.parse(q.from);
  const to = Date.parse(q.to);
  if (to <= from || to - from > MAX_SPAN_MS) {
    throw new PiFiError("invalid_request", "Invalid time range");
  }
  return { from, to };
}

export function registerLedgerRoutes(app: FastifyInstance, ctx: CoordinatorContext): void {
  const { ledger } = ctx;

  app.get("/api/ledger/summary", async (req) => {
    const q = parse(SummaryQuery, req.query, "query");
    return ledger.summary({
      bounds: q.bounds,
      scopeId: q.scope,
      project: q.project,
    });
  });
  app.get("/api/ledger/timeline", async (req) => {
    const q = parse(RangeQuery, req.query, "query");
    return ledger.timeline({ ...range(q), scopeId: q.scope });
  });
  app.get("/api/ledger/sessions", async (req) => {
    const q = parse(RangeQuery, req.query, "query");
    return ledger.sessions({ ...range(q), scopeId: q.scope, project: q.project });
  });
  app.get("/api/ledger/waiting", async (req) => {
    const q = parse(WaitingQuery, req.query, "query");
    return ledger.waiting({ bounds: q.bounds, scopeId: q.scope, project: q.project });
  });
  const settings = () => ({
    planFees: ledger.rows.getPlanFees(),
    providers: ledger.rows.providers(),
  });
  app.get("/api/settings/ledger", async () => settings());
  app.put("/api/settings/ledger", async (req) => {
    const body = parse(LedgerSettings, req.body);
    // What pifi.yaml declares is changed there (docs/configuration.md).
    getService(ctx, "config")?.guard("settings", "time", ["planFees"]);
    ledger.rows.setPlanFees(body.planFees);
    return settings();
  });
}
