import type { LedgerSettingsView, LedgerSummary } from "@pifi/protocol";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { TextInput, toast } from "../../components/ui";
import { cn } from "../../lib/cn";
import { apiPut, errorMessage } from "../../sync/api";
import { useHosts } from "../../sync/store";
import { ManagedNote } from "../config/ManagedNote";
import { useLockedReason } from "../config/useConfigStatus";
import { useLedgerSettings } from "./api";
import type { Layer } from "./charts/TimeBars";
import { effortColor, effortLabel, effortRank, MODEL_COLORS } from "./colors";
import { fmtPct, fmtTokens, fmtUsd, ratio } from "./format";
import { tokensOf } from "./metric";
import { Dot, Section, TABLE, TD, TH } from "./ui";

export { cacheHit, tokensOf } from "./metric";

/** The top `top` models by cost as layers, and the rest folded into one. */
export function modelLayers(s: LedgerSummary, top: number): (Layer & { label: string })[] {
  const keys = s.models.slice(0, top).map((m) => `${m.provider}/${m.model}`);
  const out = keys.map((k, i) => ({
    key: k,
    label: k.split("/").slice(1).join("/"),
    color: MODEL_COLORS[i % MODEL_COLORS.length]!,
    values: s.buckets.map((b) => b.costByModel[k] ?? 0),
  }));
  const other = s.buckets.map((b) =>
    Object.entries(b.costByModel)
      .filter(([k]) => !keys.includes(k))
      .reduce((n, [, v]) => n + v, 0),
  );
  if (other.some((v) => v > 0)) {
    out.push({ key: "other", label: "Other models", color: "var(--pifi-subtle)", values: other });
  }
  return out;
}

/** Cost per thinking level as layers, lowest effort first; none when the backend sends no levels. */
export function effortLayers(s: LedgerSummary): (Layer & { label: string })[] {
  const keys = new Set<string>();
  for (const b of s.buckets) for (const k of Object.keys(b.costByEffort ?? {})) keys.add(k);
  return [...keys]
    .sort((a, b) => effortRank(a) - effortRank(b))
    .map((k) => ({
      key: k,
      label: effortLabel(k),
      color: effortColor(k),
      values: s.buckets.map((b) => b.costByEffort?.[k] ?? 0),
    }));
}

const MATRIX_MODELS = 8;

/** Models down, thinking levels across, cost or tokens in each cell. */
export function EffortMatrix({
  s,
  measure,
  lit,
  onLit,
  onOpen,
  actions,
}: {
  s: LedgerSummary;
  measure: "cost" | "tokens";
  /** The model (`provider/model`) lit here and in the map and chart. */
  lit: string | null;
  onLit: (key: string | null) => void;
  /** Select a model's row to open it in the map. */
  onOpen?: (modelKey: string) => void;
  actions?: ReactNode;
}) {
  const rows = s.modelEfforts ?? [];
  const modelKeys = s.models.slice(0, MATRIX_MODELS).map((m) => `${m.provider}/${m.model}`);
  const efforts = [...new Set(rows.map((r) => r.thinking))].sort(
    (a, b) => effortRank(a) - effortRank(b),
  );
  const cell = new Map<string, { cost: number; tokens: number }>();
  const add = (k: string, cost: number, tokens: number) => {
    const e = cell.get(k) ?? { cost: 0, tokens: 0 };
    e.cost += cost;
    e.tokens += tokens;
    cell.set(k, e);
  };
  let hasOther = false;
  for (const r of rows) {
    const mk = `${r.provider}/${r.model}`;
    const row = modelKeys.includes(mk) ? mk : "other";
    if (row === "other") hasOther = true;
    const tk = tokensOf(r.tokens);
    add(`${row}|${r.thinking}`, r.apiCostUsd, tk);
    add(`${row}|*`, r.apiCostUsd, tk);
    add(`*|${r.thinking}`, r.apiCostUsd, tk);
    add("*|*", r.apiCostUsd, tk);
  }
  // An older coordinator sends no levels: each model is then one row with its total.
  if (rows.length === 0) {
    s.models.forEach((m, i) => {
      const row = i < MATRIX_MODELS ? `${m.provider}/${m.model}` : "other";
      if (row === "other") hasOther = true;
      const tk = tokensOf(m.tokens);
      add(`${row}|*`, m.apiCostUsd, tk);
      add("*|*", m.apiCostUsd, tk);
    });
  }
  const rowKeys = [...modelKeys, ...(hasOther ? ["other"] : [])];
  const rowLabel = (k: string) =>
    k === "other" ? "Other models" : k.split("/").slice(1).join("/");
  const value = (k: string) => {
    const c = cell.get(k);
    return measure === "cost" ? (c?.cost ?? 0) : (c?.tokens ?? 0);
  };
  const show = (v: number) => (measure === "cost" ? fmtUsd(v) : fmtTokens(v));
  const total = value("*|*");
  const maxCell = Math.max(...rowKeys.flatMap((r) => efforts.map((e) => value(`${r}|${e}`))), 0);
  return (
    <Section
      title={"Models \u00d7 effort"}
      hint={`by ${measure === "cost" ? "cost" : "tokens"}${onOpen ? " \u00b7 select a model to open it" : ""}`}
      actions={actions}
      bodyClassName="overflow-auto px-0 pb-0"
    >
      <table className={TABLE} onPointerLeave={() => onLit(null)}>
        <thead>
          <tr>
            <th className={TH}>Model</th>
            {efforts.map((e) => (
              <th key={e} className={TH}>
                <span className="inline-flex items-center gap-1.5">
                  <Dot color={effortColor(e)} />
                  {effortLabel(e)}
                </span>
              </th>
            ))}
            <th className={TH}>Total</th>
          </tr>
        </thead>
        <tbody>
          {rowKeys.map((r) => {
            const open =
              onOpen && r !== "other" && value(`${r}|*`) > 0 ? () => onOpen(r) : undefined;
            return (
              <tr
                key={r}
                onPointerEnter={() => onLit(r === "other" ? null : r)}
                onClick={open}
                className={cn(
                  "transition-opacity",
                  open && "cursor-pointer",
                  lit === r && "bg-surface-2",
                  lit && lit !== r && "opacity-50",
                )}
              >
                <td className={TD} title={r === "other" ? undefined : r}>
                  {rowLabel(r)}
                </td>
                {efforts.map((e) => {
                  const c = cell.get(`${r}|${e}`);
                  const v = value(`${r}|${e}`);
                  return (
                    <td
                      key={e}
                      className={TD}
                      title={`${rowLabel(r)} at ${effortLabel(e)}: ${fmtUsd(c?.cost ?? 0)}, ${fmtTokens(c?.tokens ?? 0)} tokens, ${fmtPct(ratio(v, total))} of the range`}
                      style={{
                        background:
                          v > 0
                            ? `color-mix(in oklab, var(--pifi-accent) ${Math.round(6 + (44 * v) / maxCell)}%, transparent)`
                            : undefined,
                      }}
                    >
                      {v > 0 ? show(v) : "\u2013"}
                    </td>
                  );
                })}
                <td className={TD}>{show(value(`${r}|*`))}</td>
              </tr>
            );
          })}
          <tr className="font-semibold">
            <td className={TD}>Total</td>
            {efforts.map((e) => (
              <td key={e} className={TD}>
                {show(value(`*|${e}`))}
              </td>
            ))}
            <td className={TD}>{show(total)}</td>
          </tr>
        </tbody>
      </table>
    </Section>
  );
}

export function Plans({
  s,
  reload,
  compact,
}: {
  s: LedgerSummary;
  reload: () => void;
  compact?: boolean;
}) {
  const settings = useLedgerSettings();
  const hosts = useHosts();
  const locked = useLockedReason("settings", "time", "planFees");
  const note = locked ? (
    <div className="px-4 py-1">
      <ManagedNote reason={locked} kind="settings" id="time" />
    </div>
  ) : null;
  // Every provider there is usage for in any range, plus those with a fee or a subscription.
  const providers = useMemo(() => {
    const set = new Set<string>(s.models.map((m) => m.provider));
    for (const p of settings.data?.providers ?? []) set.add(p);
    for (const p of Object.keys(settings.data?.planFees ?? {})) set.add(p);
    for (const h of hosts) for (const u of h.usage ?? []) set.add(u.provider);
    const fee = (p: string) => settings.data?.planFees[p] ?? 0;
    const cost = (p: string) =>
      s.models.filter((m) => m.provider === p).reduce((n, m) => n + m.apiCostUsd, 0);
    // Plans you pay for first, then what you used most in this range.
    return [...set].sort(
      (a, b) => Number(fee(b) > 0) - Number(fee(a) > 0) || cost(b) - cost(a) || a.localeCompare(b),
    );
  }, [s.models, settings.data, hosts]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  useEffect(() => {
    if (settings.data) {
      setDraft(
        Object.fromEntries(Object.entries(settings.data.planFees).map(([k, v]) => [k, String(v)])),
      );
    }
  }, [settings.data]);
  const save = async (provider: string) => {
    const raw = (draft[provider] ?? "").trim();
    const fees = { ...(settings.data?.planFees ?? {}) };
    const n = Number(raw);
    if (raw === "" || !Number.isFinite(n) || n <= 0) delete fees[provider];
    else fees[provider] = n;
    if (JSON.stringify(fees) === JSON.stringify(settings.data?.planFees ?? {})) return;
    try {
      const next = await apiPut<LedgerSettingsView>("/api/settings/ledger", { planFees: fees });
      settings.setData(next);
      reload();
    } catch (e) {
      toast.error(`Could not save the fee for ${provider}: ${errorMessage(e)}`);
      setDraft((d) => ({ ...d, [provider]: String(settings.data?.planFees[provider] ?? "") }));
    }
  };
  const fee = (p: string) => (
    <span className="inline-flex items-center gap-1 text-muted">
      $
      <TextInput
        inputMode="decimal"
        aria-label={`Monthly fee for ${p}`}
        className="h-7 w-24 text-right"
        value={draft[p] ?? ""}
        disabled={!!locked}
        placeholder="0"
        onChange={(e) => setDraft({ ...draft, [p]: e.target.value })}
        onBlur={() => void save(p)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
      a month
    </span>
  );
  const quota = (provider: string) =>
    hosts
      .flatMap((h) => h.usage ?? [])
      .filter((u) => u.provider === provider && u.status === "available")
      .flatMap((u) => u.windows)
      .find((w) => w.id === "weekly");
  if (providers.length === 0) return null;
  if (compact) {
    return (
      <Section
        title="Plans"
        hint="what you pay each month"
        className="border-t border-border"
        bodyClassName="px-0 pb-2"
      >
        {note}
        <ul>
          {providers.map((p) => {
            const row = s.subscription.find((x) => x.provider === p);
            const q = quota(p);
            const facts = [
              row ? `${fmtUsd(row.periodFeeUsd)} this range` : null,
              q ? `${Math.round(q.usedPct)}% of weekly quota used` : null,
            ].filter(Boolean);
            return (
              <li key={p} className="border-t border-border px-4 py-2">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm">{p}</span>
                  {fee(p)}
                </div>
                {facts.length > 0 ? (
                  <div className="mt-0.5 text-xs text-subtle tabular-nums">
                    {facts.join(" \u00b7 ")}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Section>
    );
  }
  return (
    <Section
      title="Plans"
      hint="what you pay each month; split across projects by usage"
      className="border-t border-border"
      bodyClassName="max-h-52 overflow-y-auto px-0 pb-1"
    >
      {note}
      <table className={TABLE}>
        <tbody>
          {providers.map((p) => {
            const row = s.subscription.find((x) => x.provider === p);
            const q = quota(p);
            return (
              <tr key={p}>
                <td className={TD}>{p}</td>
                <td className={TD}>{fee(p)}</td>
                <td className={cn(TD, "text-muted")}>
                  {row ? `${fmtUsd(row.periodFeeUsd)} this range` : ""}
                </td>
                <td className={cn(TD, "text-muted")}>
                  {q ? `${Math.round(q.usedPct)}% of weekly quota used` : ""}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Section>
  );
}
