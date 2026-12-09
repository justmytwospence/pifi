import type { LedgerSettingsView, LedgerSummary } from "@pifi/protocol";
import { useEffect, useMemo, useState } from "react";
import { TextInput, toast } from "../../components/ui";
import { cn } from "../../lib/cn";
import { apiPut, errorMessage } from "../../sync/api";
import { useHosts } from "../../sync/store";
import { useLedgerSettings, useSummary } from "./api";
import { bucketLabels, bucketTitle } from "./buckets";
import { type Layer, TimeBars } from "./charts/TimeBars";
import { effortColor, effortLabel, effortRank, MODEL_COLORS } from "./colors";
import { fmtHm, fmtPct, fmtTokens, fmtUsd, ratio } from "./format";
import { fresh, Gate, NoHosts } from "./Gate";
import { useTimeHover } from "./hover";
import { attentionOf } from "./Overview";
import { BarCell, INK, Key, ProjectTile, Section, Stat, Stats, TABLE, TD, TH, TipRow } from "./ui";
import { type TimeState, useGroupLabel } from "./useTime";

const TOP_MODELS = 5;
export const tokensOf = (t: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}) => t.input + t.output + t.cacheRead + t.cacheWrite;
export const cacheHit = (t: { cacheRead: number; input: number; cacheWrite: number }) =>
  ratio(t.cacheRead, t.cacheRead + t.input + t.cacheWrite);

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

const MATRIX_MODELS = 6;

/** Models down, thinking levels across, API-equivalent cost in each cell. */
export function EffortMatrix({
  s,
  lit,
  onLit,
  by,
}: {
  s: LedgerSummary;
  /** The model (`provider/model`) or level lit here and in the chart. */
  lit: string | null;
  onLit: (key: string | null) => void;
  by: "model" | "effort";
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
  const rowKeys = [...modelKeys, ...(hasOther ? ["other"] : [])];
  const rowLabel = (k: string) =>
    k === "other" ? "Other models" : k.split("/").slice(1).join("/");
  const total = cell.get("*|*")?.cost ?? 0;
  const maxCell = Math.max(
    ...rowKeys.flatMap((r) => efforts.map((e) => cell.get(`${r}|${e}`)?.cost ?? 0)),
    0,
  );
  const lightRow = (k: string) => by === "model" && lit === k;
  const lightCol = (k: string) => by === "effort" && lit === k;
  return (
    <Section
      title={"Model \u00d7 effort"}
      hint="API-equivalent over the range"
      className="max-h-64 border-t border-border"
      bodyClassName="overflow-auto px-0 pb-0"
    >
      <table className={TABLE} onPointerLeave={() => onLit(null)}>
        <thead>
          <tr>
            <th className={TH}>Model</th>
            {efforts.map((e) => (
              <th key={e} className={cn(TH, lightCol(e) && "bg-surface-2 text-text")}>
                {effortLabel(e)}
              </th>
            ))}
            <th className={TH}>Total</th>
          </tr>
        </thead>
        <tbody>
          {rowKeys.map((r) => (
            <tr key={r}>
              <td className={cn(TD, "max-w-0 truncate", lightRow(r) && "bg-surface-2")}>
                {rowLabel(r)}
              </td>
              {efforts.map((e) => {
                const c = cell.get(`${r}|${e}`);
                const cost = c?.cost ?? 0;
                return (
                  <td
                    key={e}
                    className={TD}
                    title={`${rowLabel(r)} at ${effortLabel(e)}: ${fmtUsd(cost)}, ${fmtPct(ratio(cost, total))} of the range, ${fmtTokens(c?.tokens ?? 0)} tokens`}
                    onPointerEnter={() => onLit(by === "model" ? r : e)}
                    style={{
                      background:
                        cost > 0
                          ? `color-mix(in oklab, var(--pifi-accent) ${Math.round(6 + (44 * cost) / maxCell)}%, transparent)`
                          : undefined,
                    }}
                  >
                    {cost > 0 ? fmtUsd(cost) : "\u2013"}
                  </td>
                );
              })}
              <td className={TD}>{fmtUsd(cell.get(`${r}|*`)?.cost ?? 0)}</td>
            </tr>
          ))}
          <tr className="font-semibold">
            <td className={TD}>Total</td>
            {efforts.map((e) => (
              <td key={e} className={TD}>
                {fmtUsd(cell.get(`*|${e}`)?.cost ?? 0)}
              </td>
            ))}
            <td className={TD}>{fmtUsd(total)}</td>
          </tr>
        </tbody>
      </table>
    </Section>
  );
}

export function CostPage({ time }: { time: TimeState }) {
  const all = useSummary(time.bounds, time.scopeId);
  const one = useSummary(time.bounds, time.scopeId, time.project);
  return (
    <Gate res={all} label="cost">
      {(s) => (
        <CostBody all={s} s={time.project ? fresh(one, s) : s} time={time} reload={all.reload} />
      )}
    </Gate>
  );
}

function CostBody({
  all,
  s,
  time,
  reload,
}: {
  all: LedgerSummary;
  s: LedgerSummary;
  time: TimeState;
  reload: () => void;
}) {
  const label = useGroupLabel();
  const hover = useTimeHover((h) => h.key);
  const setHover = useTimeHover((h) => h.set);
  const [bucket, setBucket] = useState<number | null>(null);
  const t = s.totals;
  const att = attentionOf(t, time.estimated);
  const layers = useMemo(() => modelLayers(s, TOP_MODELS), [s]);
  const efforts = useMemo(() => effortLayers(s), [s]);
  const hasEffort = efforts.length > 0 && (s.modelEfforts?.length ?? 0) > 0;
  const [pick, setPick] = useState<"model" | "effort">("model");
  const [lit, setLit] = useState<string | null>(null);
  const by = hasEffort ? pick : "model";
  const shown = by === "effort" ? efforts : layers;
  const { labels, every, until } = bucketLabels(time.kind, s.buckets);
  if (all.coverage.reportingHostIds.length === 0) return <NoHosts />;
  const name = time.project ? label(time.project) : null;
  const maxCost = Math.max(...all.groups.map((g) => g.totals.apiCostUsd), 0);
  const plan = s.subscription.reduce((n, p) => n + p.periodFeeUsd, 0);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Stats>
        <Stat
          label={name ? `API-equivalent for ${name}` : "API-equivalent"}
          value={fmtUsd(t.apiCostUsd)}
          spark={s.buckets.map((b) => b.apiCostUsd)}
          detail="every call at list price, whatever you pay"
        />
        <Stat
          label="Subscription share"
          value={plan > 0 ? fmtUsd(t.subscriptionCostUsd) : "\u2013"}
          unit={plan > 0 ? `of ${fmtUsd(plan)}` : undefined}
          detail={
            plan > 0
              ? "the plan fee for this range, split by usage"
              : "set a monthly plan fee below"
          }
        />
        <Stat
          label="Tokens"
          value={fmtTokens(tokensOf(t.tokens))}
          detail={`${fmtTokens(t.tokens.output)} written by models`}
        />
        <Stat
          label="Cache hit"
          value={fmtPct(cacheHit(t.tokens))}
          detail="of input read from the prompt cache"
        />
        <Stat
          label="Per hour of you"
          value={att > 0 ? fmtUsd(ratio(t.apiCostUsd, att / 3_600_000)) : "\u2013"}
          unit="API-equivalent"
          detail={`over ${fmtHm(att)} of attention`}
        />
      </Stats>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid min-h-0 grid-rows-[minmax(0,1fr)_auto]">
          <Section
            title={
              hasEffort ? (
                <span className="inline-flex items-center gap-2">
                  Cost by
                  <span className="inline-flex gap-0.5 rounded-lg bg-surface-2 p-0.5">
                    {(["model", "effort"] as const).map((k) => (
                      <button
                        key={k}
                        type="button"
                        aria-pressed={by === k}
                        onClick={() => {
                          setPick(k);
                          setLit(null);
                        }}
                        className={cn(
                          "rounded-md px-2 py-0.5 text-xs font-normal",
                          by === k
                            ? "bg-surface text-text shadow-sm"
                            : "text-muted hover:text-text",
                        )}
                      >
                        {k === "model" ? "Model" : "Effort"}
                      </button>
                    ))}
                  </span>
                </span>
              ) : (
                "Cost by model"
              )
            }
            hint={`API-equivalent, ${time.kind === "day" ? "per hour" : "per day"}${name ? `, ${name}` : ""}`}
            actions={shown.map((l) => (
              <Key key={l.key} color={l.color}>
                {l.label}
              </Key>
            ))}
          >
            <TimeBars
              labels={labels}
              every={every}
              until={until}
              layers={shown}
              highlight={lit ? shown.filter((l) => l.key === lit) : null}
              format={(v) => (v >= 10 ? `$${Math.round(v)}` : `$${v.toFixed(v === 0 ? 0 : 1)}`)}
              hovered={bucket}
              onHover={setBucket}
              tip={(i) => (
                <>
                  <div className="mb-1 font-semibold">
                    {bucketTitle(time.kind, s.buckets[i]!.from)}
                  </div>
                  <TipRow label="Total" value={fmtUsd(s.buckets[i]!.apiCostUsd)} strong />
                  {shown
                    .filter((l) => (l.values[i] ?? 0) > 0)
                    .map((l) => (
                      <TipRow
                        key={l.key}
                        color={l.color}
                        label={l.label}
                        value={fmtUsd(l.values[i] ?? 0)}
                      />
                    ))}
                </>
              )}
            />
          </Section>
          {hasEffort ? <EffortMatrix s={s} lit={lit} onLit={setLit} by={by} /> : null}
        </div>
        <div className="grid min-h-0 grid-rows-[minmax(0,1fr)_auto] border-l border-border">
          <Section title="By project" bodyClassName="overflow-y-auto px-0 pb-0">
            <table className={TABLE}>
              <thead>
                <tr>
                  <th className={TH}>Project</th>
                  <th className={TH}>API-equivalent</th>
                  <th className={TH}>Subscription</th>
                  <th className={TH}>Tokens</th>
                  <th className={TH}>Cache hit</th>
                </tr>
              </thead>
              <tbody onPointerLeave={() => setHover(null)}>
                {[...all.groups]
                  .sort((a, b) => b.totals.apiCostUsd - a.totals.apiCostUsd)
                  .map((g) => (
                    <tr
                      key={g.key}
                      onPointerEnter={() => setHover(g.key)}
                      onClick={() => time.focus(g.key)}
                      className={cn(
                        "cursor-pointer",
                        (hover === g.key || time.project === g.key) && "bg-surface-2",
                      )}
                    >
                      <td className={cn(TD, "w-full max-w-0 truncate")}>
                        <ProjectTile id={g.key} name={label(g.key)} className="mr-2" />
                        <button type="button" title={`Focus every view on ${label(g.key)}`}>
                          {label(g.key)}
                        </button>
                      </td>
                      <td className={TD}>
                        <BarCell value={g.totals.apiCostUsd} max={maxCost} color={INK.agents}>
                          {fmtUsd(g.totals.apiCostUsd)}
                        </BarCell>
                      </td>
                      <td className={TD}>
                        {plan > 0 ? fmtUsd(g.totals.subscriptionCostUsd) : "\u2013"}
                      </td>
                      <td className={TD}>{fmtTokens(tokensOf(g.totals.tokens))}</td>
                      <td className={TD}>{fmtPct(cacheHit(g.totals.tokens))}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </Section>
          <Plans s={all} reload={reload} />
        </div>
      </div>
    </div>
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
