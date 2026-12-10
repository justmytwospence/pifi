import type { LedgerTokens, LedgerTotals } from "@pifi/protocol";
import { fmtHm, fmtTokens, fmtUsd, ratio } from "./format";

/** What the Overview's map is sized by and its table sorted by, picked on the headline numbers. */
export type Metric = "attention" | "agents" | "waiting" | "cost" | "tokens";
export const METRICS: Metric[] = ["attention", "agents", "waiting", "cost", "tokens"];

/** What the map groups by: projects and their Pi sessions, or models and their effort levels. */
export type Grouping = "project" | "model";

/** The measures that are money and tokens: the only ones split by model. */
export const MONEY: Metric[] = ["cost", "tokens"];
export const isMoney = (m: Metric): boolean => MONEY.includes(m);

export const tokensOf = (t: LedgerTokens): number =>
  t.input + t.output + t.cacheRead + t.cacheWrite;
export const cacheHit = (t: { cacheRead: number; input: number; cacheWrite: number }): number =>
  ratio(t.cacheRead, t.cacheRead + t.input + t.cacheWrite);

export const METRIC_NAME: Record<Metric, string> = {
  attention: "Your attention",
  agents: "Agent-hours",
  waiting: "Waiting on you",
  cost: "Cost",
  tokens: "Tokens",
};

export function parseMetric(s: string | null | undefined): Metric {
  return METRICS.includes(s as Metric) ? (s as Metric) : "attention";
}

/** The numbers a project, a Pi session or a slice of either has for every metric. */
export interface Amounts {
  attentionMs: number;
  estimatedAttentionMs: number;
  agentMs: number;
  /** The part of agentMs plugin-declared background work added, and its sources by name. */
  backgroundAgentMs?: number;
  backgroundAgentMsBySource?: Record<string, number>;
  contendedWaitMs: number;
  apiCostUsd: number;
  tokens?: LedgerTokens;
}

export const ZERO: Amounts = {
  attentionMs: 0,
  estimatedAttentionMs: 0,
  agentMs: 0,
  contendedWaitMs: 0,
  apiCostUsd: 0,
};

function addRecords(
  a: Record<string, number> = {},
  b: Record<string, number> = {},
): Record<string, number> {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v;
  return out;
}

export function addAmounts(a: Amounts, b: Amounts): Amounts {
  return {
    attentionMs: a.attentionMs + b.attentionMs,
    estimatedAttentionMs: a.estimatedAttentionMs + b.estimatedAttentionMs,
    agentMs: a.agentMs + b.agentMs,
    ...(a.backgroundAgentMs !== undefined || b.backgroundAgentMs !== undefined
      ? { backgroundAgentMs: (a.backgroundAgentMs ?? 0) + (b.backgroundAgentMs ?? 0) }
      : {}),
    ...(a.backgroundAgentMsBySource || b.backgroundAgentMsBySource
      ? {
          backgroundAgentMsBySource: addRecords(
            a.backgroundAgentMsBySource,
            b.backgroundAgentMsBySource,
          ),
        }
      : {}),
    contendedWaitMs: a.contendedWaitMs + b.contendedWaitMs,
    apiCostUsd: a.apiCostUsd + b.apiCostUsd,
    ...(a.tokens || b.tokens
      ? {
          tokens: {
            input: (a.tokens?.input ?? 0) + (b.tokens?.input ?? 0),
            output: (a.tokens?.output ?? 0) + (b.tokens?.output ?? 0),
            cacheRead: (a.tokens?.cacheRead ?? 0) + (b.tokens?.cacheRead ?? 0),
            cacheWrite: (a.tokens?.cacheWrite ?? 0) + (b.tokens?.cacheWrite ?? 0),
          },
        }
      : {}),
  };
}

export function metricOf(m: Metric, a: Amounts, estimated: boolean): number {
  switch (m) {
    case "attention":
      return a.attentionMs + (estimated ? a.estimatedAttentionMs : 0);
    case "agents":
      return a.agentMs;
    case "waiting":
      return a.contendedWaitMs;
    case "cost":
      return a.apiCostUsd;
    case "tokens":
      return a.tokens ? tokensOf(a.tokens) : 0;
  }
}

/** The estimated part of a metric's value: only attention has one. */
export function softOf(m: Metric, a: Amounts, estimated: boolean): number {
  return m === "attention" && estimated ? a.estimatedAttentionMs : 0;
}

export function fmtMetric(m: Metric, v: number): string {
  if (m === "tokens") return fmtTokens(v);
  return m === "cost" ? fmtUsd(v) : fmtHm(v);
}

export const attentionOf = (t: LedgerTotals, estimated: boolean) =>
  t.attentionMs + (estimated ? t.estimatedAttentionMs : 0);
