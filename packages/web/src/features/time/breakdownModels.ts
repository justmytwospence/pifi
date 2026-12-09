import type { LedgerSummary } from "@pifi/protocol";
import type { TreeGroup } from "./charts/squarify";
import { effortColor, effortLabel, MODEL_COLORS } from "./colors";
import { cacheHit, tokensOf } from "./metric";

export const modelKey = (m: { provider: string; model: string }) => `${m.provider}/${m.model}`;
export const effortKey = (m: { provider: string; model: string; thinking: string }) =>
  `${modelKey(m)}|${m.thinking}`;

/** The model part of `provider/model`. */
export const modelLabel = (key: string) => key.split("/").slice(1).join("/");

/** The color a model's tile has: by its place in the list of models. */
export function modelColor(s: LedgerSummary, key: string): string | null {
  const i = s.models.findIndex((m) => modelKey(m) === key);
  return i < 0 ? null : MODEL_COLORS[i % MODEL_COLORS.length]!;
}

/** A tile per model sized by cost or tokens, its thinking levels inside. */
export function modelGroups(
  s: LedgerSummary,
  measure: "cost" | "tokens",
  /** A model's color, kept the same whichever summary (range or pinned day) sizes the map. */
  colorOf?: (key: string) => string | null,
): TreeGroup[] {
  const of = (cost: number, tokens: Parameters<typeof tokensOf>[0]) =>
    measure === "cost" ? cost : tokensOf(tokens);
  const out: TreeGroup[] = [];
  s.models.forEach((m, i) => {
    const key = modelKey(m);
    const value = of(m.apiCostUsd, m.tokens);
    if (!(value > 0)) return;
    out.push({
      key,
      label: m.model,
      color: colorOf?.(key) ?? MODEL_COLORS[i % MODEL_COLORS.length]!,
      value,
      soft: 0,
      leaves: (s.modelEfforts ?? [])
        .filter((r) => modelKey(r) === key)
        .map((r) => ({
          key: effortKey(r),
          label: effortLabel(r.thinking),
          value: of(r.apiCostUsd, r.tokens),
          soft: 0,
          color: effortColor(r.thinking),
        })),
    });
  });
  return out;
}

/** What a model, or one of its effort levels, cost and used; null for an unknown key. */
export function modelAmounts(
  s: LedgerSummary,
  key: string,
): { cost: number; tokens: number; cacheHit: number; calls: number; label: string } | null {
  const sum = (rows: NonNullable<LedgerSummary["modelEfforts"]>, label: string) => {
    const t = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let cost = 0;
    let calls = 0;
    for (const r of rows) {
      cost += r.apiCostUsd;
      calls += r.calls;
      t.input += r.tokens.input;
      t.output += r.tokens.output;
      t.cacheRead += r.tokens.cacheRead;
      t.cacheWrite += r.tokens.cacheWrite;
    }
    return { cost, tokens: tokensOf(t), cacheHit: cacheHit(t), calls, label };
  };
  const rows = s.modelEfforts ?? [];
  const bar = key.indexOf("|");
  if (bar >= 0) {
    const mk = key.slice(0, bar);
    const hit = rows.filter((r) => effortKey(r) === key);
    return hit.length > 0
      ? sum(hit, `${modelLabel(mk)} at ${effortLabel(key.slice(bar + 1))}`)
      : null;
  }
  const hit = rows.filter((r) => modelKey(r) === key);
  if (hit.length > 0) return sum(hit, modelLabel(key));
  const m = s.models.find((x) => modelKey(x) === key);
  if (!m) return null;
  return {
    cost: m.apiCostUsd,
    tokens: tokensOf(m.tokens),
    cacheHit: cacheHit(m.tokens),
    calls: 0,
    label: m.model,
  };
}
