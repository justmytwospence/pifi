import type { LedgerTotals } from "@pifi/protocol";
import { fmtHm, fmtUsd } from "./format";

/** What the Overview's map is sized by and its table sorted by, picked on the headline numbers. */
export type Metric = "attention" | "agents" | "waiting" | "cost";
export const METRICS: Metric[] = ["attention", "agents", "waiting", "cost"];

export const METRIC_NAME: Record<Metric, string> = {
  attention: "Your attention",
  agents: "Agent-hours",
  waiting: "Waiting on you",
  cost: "Cost",
};

export function parseMetric(s: string | null | undefined): Metric {
  return METRICS.includes(s as Metric) ? (s as Metric) : "attention";
}

/** The numbers a project, a Pi session or a slice of either has for every metric. */
export interface Amounts {
  attentionMs: number;
  estimatedAttentionMs: number;
  agentMs: number;
  contendedWaitMs: number;
  apiCostUsd: number;
}

export const ZERO: Amounts = {
  attentionMs: 0,
  estimatedAttentionMs: 0,
  agentMs: 0,
  contendedWaitMs: 0,
  apiCostUsd: 0,
};

export function addAmounts(a: Amounts, b: Amounts): Amounts {
  return {
    attentionMs: a.attentionMs + b.attentionMs,
    estimatedAttentionMs: a.estimatedAttentionMs + b.estimatedAttentionMs,
    agentMs: a.agentMs + b.agentMs,
    contendedWaitMs: a.contendedWaitMs + b.contendedWaitMs,
    apiCostUsd: a.apiCostUsd + b.apiCostUsd,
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
  }
}

/** The estimated part of a metric's value: only attention has one. */
export function softOf(m: Metric, a: Amounts, estimated: boolean): number {
  return m === "attention" && estimated ? a.estimatedAttentionMs : 0;
}

export function fmtMetric(m: Metric, v: number): string {
  return m === "cost" ? fmtUsd(v) : fmtHm(v);
}

export const attentionOf = (t: LedgerTotals, estimated: boolean) =>
  t.attentionMs + (estimated ? t.estimatedAttentionMs : 0);
