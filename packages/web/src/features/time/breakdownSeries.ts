import type { LedgerSummary } from "@pifi/protocol";
import type { Layer } from "./charts/TimeBars";
import { modelLayers } from "./cost";
import { fmtTokens } from "./format";
import { type Grouping, tokensOf } from "./metric";
import type { RangeKind } from "./range";
import { INK } from "./ui";

/** Agent wall-clock, drawn inside the agent-hours bars. */
export const WALL_INK = "color-mix(in oklab, var(--pifi-text) 92%, transparent)";
export const COST_INK = "color-mix(in oklab, var(--pifi-success) 75%, transparent)";
export const CACHE_INK = "var(--pifi-info)";

export interface DailySeries {
  up: Layer[];
  down: Layer[];
  downCore: Layer | null;
  upHighlight: Layer[] | null;
  downHighlight: Layer[] | null;
  downCoreLit: Layer | null;
  format: (v: number) => string;
  formatDown: (v: number) => string;
  upName: string;
  downName: string;
  upKey: { color: string; label: string }[];
  downKey: { color: string; label: string }[];
}

const sum = (rec: Record<string, number>) => Object.values(rec).reduce((n, v) => n + v, 0);

/** Your attention above the middle line, agent-hours below it with wall-clock inside. */
export function timeSeries(
  s: LedgerSummary,
  o: { unit: number; est: boolean; lit: string | null; litColor: string | null; kind: RangeKind },
): DailySeries {
  const { unit, est, lit, litColor, kind } = o;
  const measured = s.buckets.map((b) => sum(b.attentionMs) / unit);
  const soft = s.buckets.map((b) => (est ? sum(b.estimatedAttentionMs) / unit : 0));
  const up: Layer[] = [
    { key: "measured", color: INK.you, values: measured },
    { key: "estimated", color: INK.youSoft, values: soft },
  ];
  const down: Layer[] = [
    { key: "agents", color: INK.agents, values: s.buckets.map((b) => b.agentMs / unit) },
  ];
  // Older coordinators do not send wall-clock per bucket; then there is no core to draw.
  const hasWall = s.buckets.some((b) => b.agentWallMs !== undefined);
  const downCore: Layer | null = hasWall
    ? { key: "wall", color: WALL_INK, values: s.buckets.map((b) => (b.agentWallMs ?? 0) / unit) }
    : null;
  const on = lit !== null && litColor !== null;
  const fmt = (v: number) => (kind === "day" ? `${Math.round(v)}m` : `${Number(v.toFixed(1))}h`);
  return {
    up,
    down,
    downCore,
    upHighlight: on
      ? [
          {
            key: "g",
            color: litColor,
            values: s.buckets.map(
              (b) =>
                ((b.attentionMs[lit] ?? 0) + (est ? (b.estimatedAttentionMs[lit] ?? 0) : 0)) / unit,
            ),
          },
        ]
      : null,
    downHighlight: on
      ? [
          {
            key: "g",
            color: downCore ? `color-mix(in oklab, ${litColor} 50%, transparent)` : litColor,
            values: s.buckets.map((b) => (b.agentMsByGroup[lit] ?? 0) / unit),
          },
        ]
      : null,
    downCoreLit:
      on && downCore
        ? {
            key: "gw",
            color: litColor,
            values: s.buckets.map((b) => (b.agentWallMsByGroup?.[lit] ?? 0) / unit),
          }
        : null,
    format: fmt,
    formatDown: fmt,
    upName: "Your attention",
    downName: "Agent-hours",
    upKey: [
      { color: INK.you, label: "Measured" },
      ...(est ? [{ color: INK.youSoft, label: "Estimated" }] : []),
    ],
    downKey: [
      { color: INK.agents, label: "Agent-hours" },
      ...(downCore ? [{ color: WALL_INK, label: "Wall-clock" }] : []),
    ],
  };
}

const dollars = (v: number) => (v >= 10 ? `$${Math.round(v)}` : `$${v.toFixed(v === 0 ? 0 : 1)}`);

/** Cost above the middle line, tokens below it with cache reads inside. */
export function moneySeries(
  s: LedgerSummary,
  o: { grouping: Grouping; lit: string | null; litColor: string | null },
): DailySeries {
  const { grouping, lit, litColor } = o;
  const models = grouping === "model" ? modelLayers(s, 5) : null;
  const up: Layer[] = models ?? [
    { key: "cost", color: COST_INK, values: s.buckets.map((b) => b.apiCostUsd) },
  ];
  const down: Layer[] = [
    {
      key: "tokens",
      color: INK.agents,
      values: s.buckets.map((b) => (b.tokens ? tokensOf(b.tokens) : 0)),
    },
  ];
  const hasTokens = s.buckets.some((b) => b.tokens !== undefined);
  const downCore: Layer | null = hasTokens
    ? { key: "cache", color: CACHE_INK, values: s.buckets.map((b) => b.tokens?.cacheRead ?? 0) }
    : null;
  const on = lit !== null && litColor !== null;
  let upHighlight: Layer[] | null = null;
  if (on) {
    if (models) {
      const hit = models.find((l) => l.key === lit);
      upHighlight = hit ? [hit] : null;
    } else {
      upHighlight = [
        { key: "g", color: litColor, values: s.buckets.map((b) => b.costByGroup?.[lit] ?? 0) },
      ];
    }
  }
  const downHighlight: Layer[] | null = on
    ? [
        {
          key: "g",
          color: litColor,
          values: s.buckets.map(
            (b) => (models ? b.tokensByModel?.[lit] : b.tokensByGroup?.[lit]) ?? 0,
          ),
        },
      ]
    : null;
  return {
    up,
    down,
    downCore,
    upHighlight,
    downHighlight,
    downCoreLit: null,
    format: dollars,
    formatDown: fmtTokens,
    upName: "Cost",
    downName: "Tokens",
    upKey: models
      ? models.map((l) => ({ color: l.color, label: l.label }))
      : [{ color: COST_INK, label: "Cost" }],
    downKey: [
      { color: INK.agents, label: "Tokens" },
      ...(downCore ? [{ color: CACHE_INK, label: "Cache reads" }] : []),
    ],
  };
}
