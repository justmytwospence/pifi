import type { LedgerSummary } from "@pifi/protocol";
import { useMemo, useState } from "react";
import { useSummary } from "../api";
import { bucketLabels, bucketTitle } from "../buckets";
import { RankBars } from "../charts/Lists";
import { TimeBars } from "../charts/TimeBars";
import { groupColor } from "../colors";
import { cacheHit, modelLayers, Plans, tokensOf } from "../cost";
import { fmtHm, fmtPct, fmtTokens, fmtUsd, ratio } from "../format";
import { fresh, Gate, NoHosts } from "../Gate";
import { attentionOf } from "../metric";
import { QuotaWindows } from "../QuotaWindows";
import { INK, Key, Section, Stat, Stats } from "../ui";
import { type TimeState, useGroupLabel } from "../useTime";

/** Cost on a phone: four numbers, the cost over time, projects as a ranked list, and the plans. */
export function CostMobile({ time }: { time: TimeState }) {
  const all = useSummary(time.bounds, time.scopeId);
  const one = useSummary(time.bounds, time.scopeId, time.project);
  return (
    <Gate res={all} label="cost">
      {(s) => <Body all={s} s={time.project ? fresh(one, s) : s} time={time} reload={all.reload} />}
    </Gate>
  );
}

function Body({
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
  const [picked, setPicked] = useState<number | null>(null);
  const layers = useMemo(() => modelLayers(s, 3), [s]);
  if (all.coverage.reportingHostIds.length === 0) return <NoHosts />;
  const t = s.totals;
  const att = attentionOf(t, time.estimated);
  const name = time.project ? label(time.project) : null;
  const plan = s.subscription.reduce((n, p) => n + p.periodFeeUsd, 0);
  const sel = picked !== null && picked < s.buckets.length ? picked : null;
  const { labels, every, until } = bucketLabels(time.kind, s.buckets);
  const rows = all.groups
    .map((g) => ({
      key: g.key,
      label: label(g.key),
      color: groupColor(g.key, label(g.key)),
      value: g.totals.apiCostUsd,
      note: plan > 0 ? fmtUsd(g.totals.subscriptionCostUsd) : undefined,
    }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value);
  return (
    <div className="flex flex-col pb-4">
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
          detail={`${fmtPct(cacheHit(t.tokens))} of input read from the prompt cache`}
        />
        <Stat
          label="Per hour of you"
          value={att > 0 ? fmtUsd(ratio(t.apiCostUsd, att / 3_600_000)) : "\u2013"}
          unit="API-equivalent"
          detail={`over ${fmtHm(att)} of attention`}
        />
      </Stats>
      <Section
        title="Cost by model"
        hint={
          sel !== null
            ? bucketTitle(time.kind, s.buckets[sel]!.from)
            : `API-equivalent, ${time.kind === "day" ? "per hour" : "per day"}`
        }
        actions={
          sel !== null ? (
            <span className="text-[13px] font-semibold tabular-nums">
              {fmtUsd(s.buckets[sel]!.apiCostUsd)}
            </span>
          ) : null
        }
      >
        <div className="h-44">
          <TimeBars
            tap
            labels={labels}
            every={every}
            until={until}
            layers={layers}
            format={(v) => (v >= 10 ? `$${Math.round(v)}` : `$${v.toFixed(v === 0 ? 0 : 1)}`)}
            hovered={sel}
            onHover={setPicked}
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
          {layers.map((l) => (
            <Key key={l.key} color={l.color}>
              {l.label}
              {sel !== null ? ` ${fmtUsd(l.values[sel] ?? 0)}` : ""}
            </Key>
          ))}
        </div>
      </Section>
      <Section
        title="By project"
        hint={plan > 0 ? "API-equivalent, and subscription share" : "API-equivalent"}
        className="border-t border-border"
        bodyClassName="px-2.5 pb-2"
      >
        <RankBars
          roomy
          rows={rows}
          format={fmtUsd}
          barColor={INK.agents}
          selected={time.project}
          onPick={time.focus}
          empty="No model calls in this range."
        />
      </Section>
      <QuotaWindows className="border-t border-border" />
      <Plans s={all} reload={reload} compact />
    </div>
  );
}
