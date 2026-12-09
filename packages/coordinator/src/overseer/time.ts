import {
  type LedgerTotals,
  PiFiError,
  type ReadTime,
  type TimeReport,
  type TimeTotals,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const MAX_PROJECTS = 25;
const MAX_MODELS = 8;
const MAX_SESSIONS = 40;

const rounded = (ms: number) => Math.round((ms / MINUTE_MS) * 10) / 10;
const usd = (n: number) => Math.round(n * 100) / 100;

function totalsOf(t: LedgerTotals): TimeTotals {
  const attentionMs = t.attentionMs + t.estimatedAttentionMs;
  return {
    attentionMin: rounded(t.attentionMs),
    estimatedAttentionMin: rounded(t.estimatedAttentionMs),
    agentMin: rounded(t.agentMs),
    agentWallMin: rounded(t.agentWallMs),
    unattendedAgentMin: rounded(t.unattendedAgentMs),
    contendedWaitMin: rounded(t.contendedWaitMs),
    awayWaitMin: rounded(t.awayWaitMs),
    leverage: attentionMs > 0 ? Math.round((t.agentMs / attentionMs) * 100) / 100 : null,
    apiCostUsd: usd(t.apiCostUsd),
    subscriptionCostUsd: usd(t.subscriptionCostUsd),
    runs: t.runs,
    sessions: t.sessions,
  };
}

/**
 * The Time ledger as a compact report for the Desk: minutes to one decimal, dollars to cents,
 * projects named, lists capped. `days` daily buckets (UTC midnights) end with the day `end`.
 * Reads only; a coordinator no host has reported to gets zeros and a note, never an error.
 */
export function buildTime(ctx: CoordinatorContext, args: ReadTime): TimeReport {
  const { store, ledger } = ctx;
  const endDay = args.end
    ? Date.parse(`${args.end}T00:00:00.000Z`)
    : Math.floor(store.now().getTime() / DAY_MS) * DAY_MS;
  const to = endDay + DAY_MS;
  const from = to - args.days * DAY_MS;
  const bounds = Array.from({ length: args.days + 1 }, (_, i) => from + i * DAY_MS);
  const range = {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    days: args.days,
  };
  const hosts = ledger.rows.reportingHostIds();
  const notes: string[] = [
    "Durations are in minutes and money in USD. Days are UTC days.",
    "Cost is the API list-price equivalent; the subscription share is added only where plan fees are set in Settings.",
  ];
  if (hosts.length === 0) {
    notes.push("No host has reported Time ledger data yet, so every number here is zero.");
  }
  const nameOf = (key: string | null): string =>
    key === null || key === "unassigned" ? "Unassigned" : (store.projects.get(key)?.name ?? key);
  const hostName = (id: string): string => store.hosts.get(id)?.name ?? id;

  if (args.view === "sessions") {
    if (!args.project) {
      throw new PiFiError("invalid_request", "The sessions view needs a project id.");
    }
    const all = ledger.sessions({ from, to, project: args.project }).sessions;
    const attention = (s: { attentionMs: number; estimatedAttentionMs: number }) =>
      s.attentionMs + s.estimatedAttentionMs;
    const top = [...all]
      .sort((a, b) => attention(b) - attention(a) || b.agentMs - a.agentMs)
      .slice(0, MAX_SESSIONS);
    notes.push(
      "Sessions are sorted by attention (measured plus estimated). Estimated attention comes from prompt timing where no focus or input was measured.",
    );
    return {
      view: "sessions",
      range,
      project: args.project,
      projectName: nameOf(args.project),
      total: all.length,
      sessions: top.map((s) => ({
        title: s.title,
        host: hostName(s.hostId),
        subagent: s.subagent,
        attentionMin: rounded(s.attentionMs),
        estimatedAttentionMin: rounded(s.estimatedAttentionMs),
        agentMin: rounded(s.agentMs),
        contendedWaitMin: rounded(s.contendedWaitMs),
        apiCostUsd: usd(s.apiCostUsd),
        visits: s.visits,
      })),
      notes,
    };
  }

  if (args.view === "waiting") {
    const w = ledger.waiting({ bounds, project: args.project });
    // Contended waits per project come from the summary's project groups: the displacement
    // matrix keeps only the eight busiest projects and attributes part of each wait elsewhere.
    const groups = ledger.summary({ bounds, project: args.project }).groups;
    notes.push(
      "Waiting means agents idle on the user while the user was in another Pi session, each wait counted up to 30 minutes; away waits (the user was not in any session) are separate.",
      "Return times are how long the user took to come back to a waiting agent.",
    );
    return {
      view: "waiting",
      range,
      totals: {
        contendedWaitMin: rounded(w.totals.contendedMs),
        awayWaitMin: rounded(w.totals.awayMs),
        medianReturnMin: rounded(w.totals.medianReturnMs),
        p90ReturnMin: rounded(w.totals.p90ReturnMs),
        utilization: Math.round(w.totals.utilization * 1000) / 1000,
        cacheCostUsd: usd(w.totals.cacheCostUsd),
        cacheReturns: w.totals.cacheReturns,
        open: w.totals.open,
        abandoned: w.totals.abandoned,
      },
      perProject: groups
        .filter((g) => g.totals.contendedWaitMs > 0)
        .sort((a, b) => b.totals.contendedWaitMs - a.totals.contendedWaitMs)
        .slice(0, MAX_PROJECTS)
        .map((g) => ({
          project: g.key === "unassigned" ? null : g.key,
          name: nameOf(g.key),
          contendedWaitMin: rounded(g.totals.contendedWaitMs),
        })),
      notes,
    };
  }

  const s = ledger.summary({ bounds, project: args.project });
  notes.push(
    "Attention is measured from focus and input; estimatedAttentionMin is a separate estimate from prompt timing where nothing was measured. Leverage is agent minutes per minute of attention, measured plus estimated.",
    "Waits are counted up to 30 minutes each.",
  );
  if (s.coverage.estimatedVisits > 0) {
    notes.push(
      `${s.coverage.estimatedVisits} of ${s.coverage.estimatedVisits + s.coverage.measuredVisits} visits have estimated attention only.`,
    );
  }
  const att = (t: LedgerTotals) => t.attentionMs + t.estimatedAttentionMs;
  return {
    view: "summary",
    range,
    coverage: {
      reportingHosts: hosts.length,
      measuredVisits: s.coverage.measuredVisits,
      estimatedVisits: s.coverage.estimatedVisits,
    },
    totals: totalsOf(s.totals),
    previous: totalsOf(s.previous),
    perProject: [...s.groups]
      .sort((a, b) => att(b.totals) - att(a.totals))
      .slice(0, MAX_PROJECTS)
      .map((g) => ({
        project: g.key === "unassigned" ? null : g.key,
        name: nameOf(g.key),
        ...totalsOf(g.totals),
      })),
    perDay: s.buckets.map((b) => ({
      date: b.from.slice(0, 10),
      attentionMin: rounded(
        Object.values(b.attentionMs).reduce((n, v) => n + v, 0) +
          Object.values(b.estimatedAttentionMs).reduce((n, v) => n + v, 0),
      ),
      agentMin: rounded(b.agentMs),
      contendedWaitMin: rounded(b.contendedWaitMs),
      apiCostUsd: usd(b.apiCostUsd),
    })),
    models: s.models.slice(0, MAX_MODELS).map((m) => ({
      provider: m.provider,
      model: m.model,
      apiCostUsd: usd(m.apiCostUsd),
    })),
    workStyle: {
      composingMin: rounded(s.mix.composingMs),
      reviewingMin: rounded(s.mix.reviewingMs),
      decidingMin: rounded(s.mix.decidingMs),
      watchingMin: rounded(s.mix.watchingMs),
      sittings: { count: s.sittings.count, medianMin: rounded(s.sittings.medianMs) },
      visits: { count: s.visits.count, medianMin: rounded(s.visits.medianMs) },
      switchesPerHour: Math.round(s.switchesPerHour * 10) / 10,
    },
    notes,
  };
}
