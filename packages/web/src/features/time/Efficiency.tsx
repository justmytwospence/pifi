import type { LedgerSummary, LedgerWaiting } from "@pifi/protocol";
import { useState } from "react";
import { useSummary, useWaiting } from "./api";
import { bucketLabels, bucketTitle } from "./buckets";
import { Histogram, type Rank, RankBars } from "./charts/Lists";
import { Scatter } from "./charts/Scatter";
import { TimeBars } from "./charts/TimeBars";
import { groupColor } from "./colors";
import { fmtHm, fmtLeverage, fmtPct, fmtUsd, ratio } from "./format";
import { fresh, Gate, NoHosts } from "./Gate";
import { useTimeHover } from "./hover";
import { attentionOf } from "./Overview";
import { INK, Key, Section, Stat, Stats, TipRow } from "./ui";
import { type TimeState, useGroupLabel } from "./useTime";

export const EDGE_LABELS = ["<30s", "<1m", "<2m", "<5m", "<15m", "<1h", "1h+"];

export function waiterRows(
  s: LedgerSummary,
  d: LedgerWaiting["displacement"],
  label: (key: string) => string,
): Rank[] {
  return d.keys.map((k, i) => {
    const total = d.matrix[i]!.reduce((n, v) => n + v, 0) + d.between[i]!;
    const g = s.groups.find((x) => x.key === k);
    return {
      key: k,
      label: label(k),
      color: groupColor(k, label(k)),
      value: total,
      note: g && g.totals.agentMs > 0 ? fmtPct(ratio(total, g.totals.agentMs + total)) : "",
    };
  });
}

export function EfficiencyStats({
  s,
  focused,
  time,
}: {
  s: LedgerSummary;
  focused: LedgerWaiting;
  time: TimeState;
}) {
  const label = useGroupLabel();
  const group = s.groups.find((g) => g.key === time.project) ?? null;
  const t = group?.totals ?? s.totals;
  const att = attentionOf(t, time.estimated);
  const w = focused.totals;
  const name = group ? label(group.key) : null;
  return (
    <Stats>
      <Stat
        label={name ? `Leverage on ${name}` : "Leverage"}
        value={fmtLeverage(t.agentMs, att)}
        detail={`${fmtHm(t.agentMs)} of agents for ${fmtHm(att)} of you`}
      />
      <Stat
        label="Unattended"
        value={fmtPct(ratio(t.unattendedAgentMs, t.agentMs))}
        color={INK.agents}
        detail="agent time with nobody watching"
      />
      <Stat
        label="Agents kept busy"
        value={fmtPct(w.utilization)}
        detail="running, against running plus waiting on you"
      />
      <Stat
        label="Waiting on you"
        value={fmtHm(w.contendedMs)}
        color={INK.wait}
        spark={focused.buckets.map((b) => b.contendedMs)}
        detail={`while you were in another Pi session \u00b7 ${fmtHm(w.awayMs)} more while away from Pi`}
      />
      <Stat
        label="Time to return, while working"
        value={fmtHm(w.medianReturnMs)}
        unit="median"
        detail={`90% within ${fmtHm(w.p90ReturnMs)} \u00b7 dialogs ${fmtHm(w.medianBlockedMs)}`}
      />
      <Stat
        label="Cache lost to waiting"
        value={fmtUsd(w.cacheCostUsd)}
        detail={`${w.cacheReturns} returns after the prompt cache expired`}
      />
    </Stats>
  );
}

/**
 * Efficiency: how much agent work an hour of your attention buys, and where agents sat waiting
 * for you while you worked on something else.
 */
export function Efficiency({ time }: { time: TimeState }) {
  const summary = useSummary(time.bounds, time.scopeId);
  const all = useWaiting(time.bounds, time.scopeId);
  const one = useWaiting(time.bounds, time.scopeId, time.project);
  return (
    <Gate res={summary} label="efficiency">
      {(s) => (
        <Gate res={all} label="waiting time">
          {(w) => <Body s={s} all={w} focused={time.project ? fresh(one, w) : w} time={time} />}
        </Gate>
      )}
    </Gate>
  );
}

function Body({
  s,
  all,
  focused,
  time,
}: {
  s: LedgerSummary;
  all: LedgerWaiting;
  focused: LedgerWaiting;
  time: TimeState;
}) {
  const label = useGroupLabel();
  const hover = useTimeHover((h) => h.key);
  const setHover = useTimeHover((h) => h.set);
  const [bucket, setBucket] = useState<number | null>(null);
  if (s.coverage.reportingHostIds.length === 0) return <NoHosts />;
  const group = s.groups.find((g) => g.key === time.project) ?? null;
  const name = group ? label(group.key) : null;
  const d = all.displacement;
  // The row whose "while you were on" breakdown shows: hovered, else focused, else everything.
  const lit = hover ?? time.project;
  const row = lit ? d.keys.indexOf(lit) : -1;
  const during = d.keys
    .map((k, j) => ({
      key: k,
      label: label(k),
      color: groupColor(k, label(k)),
      value:
        row >= 0 ? d.matrix[row]![j]! : d.matrix.reduce((n, r, i) => n + (i === j ? 0 : r[j]!), 0),
    }))
    .filter((r) => r.value > 0 && r.key !== lit)
    .sort((a, b) => b.value - a.value);
  const between = row >= 0 ? d.between[row]! : d.between.reduce((n, v) => n + v, 0);
  const waiters = waiterRows(s, d, label);
  const points = s.groups
    .map((g) => ({
      key: g.key,
      label: label(g.key),
      color: groupColor(g.key, label(g.key)),
      x: attentionOf(g.totals, time.estimated) / 3_600_000,
      y: g.totals.agentMs / 3_600_000,
    }))
    .filter((p) => p.x > 0 || p.y > 0);
  const { labels, every, until } = bucketLabels(time.kind, focused.buckets);
  const unit = time.kind === "day" ? 60_000 : 3_600_000;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <EfficiencyStats s={s} focused={focused} time={time} />
      <div className="grid min-h-0 flex-1 grid-cols-3 divide-x divide-border">
        <Section
          title="Leverage by project"
          hint="further above a ray is more agent work per hour of you"
        >
          <Scatter
            points={points}
            hovered={hover}
            selected={time.project}
            onHover={setHover}
            onPick={time.focus}
            format={(v) => (v >= 1 ? `${Number(v.toFixed(1))}h` : `${Math.round(v * 60)}m`)}
            xLabel="Your attention"
            yLabel="Agent-hours"
            tip={(p) => (
              <>
                <div className="mb-1 font-semibold">{p.label}</div>
                <TipRow color={INK.you} label="Your attention" value={fmtHm(p.x * 3_600_000)} />
                <TipRow color={INK.agents} label="Agent-hours" value={fmtHm(p.y * 3_600_000)} />
                <TipRow label="Leverage" value={fmtLeverage(p.y, p.x)} strong />
              </>
            )}
          />
        </Section>
        <div className="grid min-h-0 grid-rows-[minmax(0,3fr)_minmax(0,2fr)]">
          <Section
            title="Whose agents waited on you"
            hint="while you were in another Pi session, and its share of their time"
            bodyClassName="overflow-y-auto px-2.5"
          >
            <RankBars
              rows={waiters}
              format={fmtHm}
              barColor={INK.wait}
              hovered={hover}
              selected={time.project}
              onHover={setHover}
              onPick={time.focus}
              empty="No agent waited while you were working."
            />
          </Section>
          <Section
            title={
              lit && row >= 0
                ? `While ${label(lit)} waited, you were on`
                : "While they waited, you were on"
            }
            className="border-t border-border"
            bodyClassName="overflow-y-auto px-2.5"
          >
            <RankBars
              rows={[
                ...during,
                ...(between > 0
                  ? [
                      {
                        key: "__between",
                        label: "Between sessions",
                        color: "var(--pifi-subtle)",
                        value: between,
                      },
                    ]
                  : []),
              ]}
              format={fmtHm}
              empty="Nothing to show."
            />
          </Section>
        </div>
        <div className="grid min-h-0 grid-rows-[minmax(0,1fr)_minmax(0,1fr)]">
          <Section
            title="How fast you came back"
            hint={name ?? undefined}
            actions={
              <>
                <Key color={INK.wait}>Awaiting a reply</Key>
                <Key color={INK.blocked}>Blocked dialog</Key>
              </>
            }
          >
            <Histogram
              labels={EDGE_LABELS}
              series={[
                {
                  key: "a",
                  label: "awaiting",
                  color: INK.wait,
                  values: focused.histogram.awaiting,
                },
                {
                  key: "b",
                  label: "blocked",
                  color: INK.blocked,
                  values: focused.histogram.blocked,
                },
              ]}
            />
          </Section>
          <Section
            title="Waiting on you over time"
            hint={time.kind === "day" ? "minutes per hour" : "hours per day"}
            className="border-t border-border"
          >
            <TimeBars
              labels={labels}
              every={every}
              until={until}
              layers={[
                {
                  key: "w",
                  color: INK.wait,
                  values: focused.buckets.map((b) => b.contendedMs / unit),
                },
              ]}
              format={(v) =>
                time.kind === "day" ? `${Math.round(v)}m` : `${Number(v.toFixed(1))}h`
              }
              hovered={bucket}
              onHover={setBucket}
              tip={(i) => (
                <>
                  <div className="mb-1 font-semibold">
                    {bucketTitle(time.kind, focused.buckets[i]!.from)}
                  </div>
                  <TipRow
                    color={INK.wait}
                    label="While you worked"
                    value={fmtHm(focused.buckets[i]!.contendedMs)}
                    strong
                  />
                  <TipRow label="While away" value={fmtHm(focused.buckets[i]!.awayMs)} />
                  <TipRow label="Most waiting at once" value={focused.buckets[i]!.maxDepth} />
                </>
              )}
            />
          </Section>
        </div>
      </div>
    </div>
  );
}
