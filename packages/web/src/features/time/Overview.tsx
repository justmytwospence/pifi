import type { LedgerSummary, LedgerTotals } from "@pifi/protocol";
import { ArrowLeft } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { cn } from "../../lib/cn";
import { useLedgerSessions, useSummary } from "./api";
import { bucketLabels, bucketTitle } from "./buckets";
import { type Layer, TimeBars } from "./charts/TimeBars";
import { groupColor } from "./colors";
import { fmtDelta, fmtHm, fmtLeverage, fmtPct, fmtUsd, fmtX, ratio } from "./format";
import { Gate, NoHosts } from "./Gate";
import { useTimeHover } from "./hover";
import {
  BarCell,
  INK,
  Key,
  MIX,
  ProjectTile,
  Section,
  Stat,
  Stats,
  TABLE,
  TD,
  TH,
  TipRow,
} from "./ui";
import { type TimeState, useGroupLabel, useHostName } from "./useTime";

const sum = (rec: Record<string, number>) => Object.values(rec).reduce((n, v) => n + v, 0);

export const attentionOf = (t: LedgerTotals, estimated: boolean) =>
  t.attentionMs + (estimated ? t.estimatedAttentionMs : 0);

export function Overview({ time }: { time: TimeState }) {
  const res = useSummary(time.bounds, time.scopeId);
  return (
    <Gate res={res} label="time">
      {(s) => <OverviewBody s={s} time={time} />}
    </Gate>
  );
}

export function OverviewBody({ s, time }: { s: LedgerSummary; time: TimeState }) {
  const label = useGroupLabel();
  const hover = useTimeHover((h) => h.key);
  const setHover = useTimeHover((h) => h.set);
  const [bucket, setBucket] = useState<number | null>(null);
  const focused = s.groups.find((g) => g.key === time.project) ?? null;
  // The group whose share is drawn in color: the one under the pointer, else the focused one.
  const lit = hover ?? focused?.key ?? null;
  const t = focused?.totals ?? s.totals;
  const att = attentionOf(t, time.estimated);
  const all = attentionOf(s.totals, time.estimated);
  const unit = time.kind === "day" ? 60_000 : 3_600_000;
  const fmtAxis = (v: number) =>
    time.kind === "day" ? `${Math.round(v)}m` : `${Number(v.toFixed(1))}h`;
  const { labels, every, until } = bucketLabels(time.kind, s.buckets);

  const charts = useMemo(() => {
    const measured = s.buckets.map((b) => sum(b.attentionMs) / unit);
    const est = s.buckets.map((b) => (time.estimated ? sum(b.estimatedAttentionMs) / unit : 0));
    const agents = s.buckets.map((b) => b.agentMs / unit);
    const you: Layer[] = [
      { key: "measured", color: INK.you, values: measured },
      { key: "estimated", color: INK.youSoft, values: est },
    ];
    const ag: Layer[] = [{ key: "agents", color: INK.agents, values: agents }];
    return { you, ag };
  }, [s, unit, time.estimated]);
  const overlay = useMemo(() => {
    if (!lit) return null;
    const color = groupColor(lit, label(lit));
    return {
      you: [
        {
          key: "g",
          color,
          values: s.buckets.map(
            (b) =>
              ((b.attentionMs[lit] ?? 0) +
                (time.estimated ? (b.estimatedAttentionMs[lit] ?? 0) : 0)) /
              unit,
          ),
        },
      ],
      ag: [{ key: "g", color, values: s.buckets.map((b) => (b.agentMsByGroup[lit] ?? 0) / unit) }],
    };
  }, [lit, s, unit, time.estimated, label]);

  if (s.coverage.reportingHostIds.length === 0) return <NoHosts />;

  const tip = (i: number) => {
    const b = s.buckets[i]!;
    const per = Object.keys({ ...b.attentionMs, ...b.estimatedAttentionMs })
      .map((k) => ({
        k,
        v: (b.attentionMs[k] ?? 0) + (time.estimated ? (b.estimatedAttentionMs[k] ?? 0) : 0),
      }))
      .filter((x) => x.v > 0)
      .sort((x, y) => y.v - x.v);
    return (
      <>
        <div className="mb-1 font-semibold">{bucketTitle(time.kind, b.from)}</div>
        <TipRow
          color={INK.you}
          label="Your attention"
          value={fmtHm(per.reduce((n, x) => n + x.v, 0))}
          strong
        />
        {per.slice(0, 5).map((x) => (
          <TipRow
            key={x.k}
            color={groupColor(x.k, label(x.k))}
            label={label(x.k)}
            value={fmtHm(x.v)}
          />
        ))}
        {per.length > 5 ? <TipRow label={`${per.length - 5} more`} value="" /> : null}
        <div className="my-1 border-t border-border" />
        <TipRow color={INK.agents} label="Agent-hours" value={fmtHm(b.agentMs)} strong />
        <TipRow color={INK.wait} label="Waited on you" value={fmtHm(b.contendedWaitMs)} />
      </>
    );
  };
  const measured = `${fmtPct(ratio(s.coverage.measuredVisits, s.coverage.measuredVisits + s.coverage.estimatedVisits))} of visits measured`;
  const mixTotal = s.mix.composingMs + s.mix.reviewingMs + s.mix.decidingMs;
  const name = focused ? label(focused.key) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Stats>
        <Stat
          label={name ? `Attention on ${name}` : "Attention"}
          value={fmtHm(att)}
          color={INK.you}
          spark={charts.you[0]!.values.map((v, i) => v + charts.you[1]!.values[i]!)}
          detail={
            focused
              ? `${fmtPct(ratio(att, all))} of your ${fmtHm(all)}`
              : `${fmtDelta(att, attentionOf(s.previous, time.estimated)) ?? "no change"} vs the range before \u00b7 ${measured}`
          }
        />
        <Stat
          label="Agent-hours"
          value={fmtHm(t.agentMs)}
          unit={t.agentWallMs > 0 ? `${fmtX(ratio(t.agentMs, t.agentWallMs))} parallel` : undefined}
          color={INK.agents}
          spark={charts.ag[0]!.values}
          detail={`${fmtHm(t.agentWallMs)} wall-clock \u00b7 ${fmtPct(ratio(t.unattendedAgentMs, t.agentMs))} unattended`}
        />
        <Stat
          label="Leverage"
          value={fmtLeverage(t.agentMs, att)}
          detail="agent-hours per hour of your attention"
        />
        <Stat
          label="Waiting on you"
          value={fmtHm(t.contendedWaitMs)}
          color={INK.wait}
          spark={focused ? undefined : s.buckets.map((b) => b.contendedWaitMs)}
          detail={`while you were in another Pi session \u00b7 ${fmtHm(t.awayWaitMs)} more while away from Pi`}
        />
        <Stat
          label="Cost"
          value={fmtUsd(t.apiCostUsd)}
          unit="API-equivalent"
          spark={focused ? undefined : s.buckets.map((b) => b.apiCostUsd)}
          detail={
            t.subscriptionCostUsd > 0
              ? `${fmtUsd(t.subscriptionCostUsd)} subscription share`
              : "set plan fees on Cost"
          }
        />
      </Stats>
      <div className={cn("grid min-h-0 flex-1", "grid-cols-[minmax(0,11fr)_minmax(0,9fr)]")}>
        <div className={cn("grid min-h-0", "grid-rows-[minmax(0,1fr)_minmax(0,1fr)_auto]")}>
          <Section
            title="Your attention"
            hint={time.kind === "day" ? "minutes per hour" : "hours per day"}
            actions={
              <>
                {lit ? (
                  <Key color={groupColor(lit, label(lit))}>{label(lit)}</Key>
                ) : (
                  <Key color={INK.you}>Measured</Key>
                )}
                {time.estimated && !lit ? <Key color={INK.youSoft}>Estimated</Key> : null}
              </>
            }
          >
            <TimeBars
              labels={labels}
              every={every}
              until={until}
              layers={charts.you}
              highlight={overlay?.you}
              format={fmtAxis}
              hovered={bucket}
              onHover={setBucket}
              tip={tip}
            />
          </Section>
          <Section
            title="Agent-hours"
            hint="summed over every agent"
            className="border-t border-border"
          >
            <TimeBars
              labels={labels}
              every={every}
              until={until}
              layers={charts.ag}
              highlight={overlay?.ag}
              format={fmtAxis}
              hovered={bucket}
              onHover={setBucket}
              tip={tip}
            />
          </Section>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-border px-4 py-2.5 text-xs text-muted">
            <span className="font-semibold text-text">How you worked</span>
            {mixTotal > 0 ? (
              <span className="flex items-center gap-3">
                <span
                  aria-hidden
                  className="flex h-2 w-28 overflow-hidden rounded-full bg-surface-2"
                >
                  <span
                    style={{
                      width: `${ratio(s.mix.composingMs, mixTotal) * 100}%`,
                      background: MIX.composing,
                    }}
                  />
                  <span
                    style={{
                      width: `${ratio(s.mix.reviewingMs, mixTotal) * 100}%`,
                      background: MIX.reviewing,
                    }}
                  />
                  <span
                    style={{
                      width: `${ratio(s.mix.decidingMs, mixTotal) * 100}%`,
                      background: MIX.deciding,
                    }}
                  />
                </span>
                <Key color={MIX.composing}>Composing {fmtHm(s.mix.composingMs)}</Key>
                <Key color={MIX.reviewing}>Reviewing {fmtHm(s.mix.reviewingMs)}</Key>
                <Key color={MIX.deciding}>Deciding {fmtHm(s.mix.decidingMs)}</Key>
                <span>Watching {fmtHm(s.mix.watchingMs)}, not counted</span>
              </span>
            ) : (
              <span>
                No measured visits in this range: attention here is estimated from prompt timing.
              </span>
            )}
            <span className="tabular-nums">
              {s.sittings.count} sittings, median {fmtHm(s.sittings.medianMs)}
            </span>
            <span className="tabular-nums">
              {s.visits.count} visits, median {fmtHm(s.visits.medianMs)}
            </span>
            <span className="tabular-nums">{s.switchesPerHour.toFixed(1)} switches an hour</span>
          </div>
        </div>
        <div className={cn("flex min-h-0 flex-col", "border-l border-border")}>
          {focused ? (
            <SessionsTable time={time} name={name ?? ""} />
          ) : (
            <Section
              title="Projects"
              hint="select one to focus every page on it"
              bodyClassName="overflow-y-auto px-0 pb-0"
            >
              <table className={TABLE}>
                <thead>
                  <tr>
                    <th className={TH}>Project</th>
                    <th className={TH}>Attention</th>
                    <th className={TH}>Agent-hours</th>
                    <th className={TH}>Leverage</th>
                    <th
                      className={TH}
                      title="Agents waiting on you while you were in another Pi session; each wait counts up to 30 minutes"
                    >
                      Waiting on you
                    </th>
                    <th className={TH}>Cost</th>
                  </tr>
                </thead>
                <tbody onPointerLeave={() => setHover(null)}>
                  {s.groups.map((g) => {
                    const a = attentionOf(g.totals, time.estimated);
                    const n = label(g.key);
                    const maxA = Math.max(
                      ...s.groups.map((x) => attentionOf(x.totals, time.estimated)),
                    );
                    const maxG = Math.max(...s.groups.map((x) => x.totals.agentMs));
                    return (
                      <tr
                        key={g.key}
                        onPointerEnter={() => setHover(g.key)}
                        onClick={() => {
                          setHover(null);
                          time.focus(g.key);
                        }}
                        className={cn(
                          "cursor-pointer transition-opacity",
                          hover === g.key && "bg-surface-2",
                          hover && hover !== g.key && "opacity-50",
                        )}
                      >
                        <td className={cn(TD, "w-full max-w-0 truncate")}>
                          <ProjectTile id={g.key} name={n} className="mr-2" />
                          <button type="button" title={`Focus every view on ${n}`}>
                            {n}
                          </button>
                        </td>
                        <td className={TD}>
                          <BarCell value={a} max={maxA} color={INK.you}>
                            {fmtHm(a)}
                          </BarCell>
                        </td>
                        <td className={TD}>
                          <BarCell value={g.totals.agentMs} max={maxG} color={INK.agents}>
                            {fmtHm(g.totals.agentMs)}
                          </BarCell>
                        </td>
                        <td className={TD}>{fmtLeverage(g.totals.agentMs, a)}</td>
                        <td className={TD}>{fmtHm(g.totals.contendedWaitMs)}</td>
                        <td className={TD}>{fmtUsd(g.totals.apiCostUsd)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}

function SessionsTable({ time, name }: { time: TimeState; name: string }) {
  const from = time.bounds[0]!;
  const to = time.bounds[time.bounds.length - 1]!;
  const res = useLedgerSessions(from, to, time.scopeId, time.project);
  const hostName = useHostName();
  return (
    <Section
      title={
        <button
          type="button"
          className="inline-flex items-center gap-1.5 hover:underline"
          onClick={() => time.focus(null)}
        >
          <ArrowLeft className="size-3.5" />
          All projects
        </button>
      }
      hint={`Pi sessions in ${name}`}
      bodyClassName="overflow-y-auto px-0 pb-0"
    >
      <Gate res={res} label="sessions">
        {(d) => {
          const maxA = Math.max(
            ...d.sessions.map((r) => r.attentionMs + (time.estimated ? r.estimatedAttentionMs : 0)),
            0,
          );
          const maxG = Math.max(...d.sessions.map((r) => r.agentMs), 0);
          return (
            <table className={TABLE}>
              <thead>
                <tr>
                  <th className={TH}>Pi session</th>
                  <th className={TH}>Attention</th>
                  <th className={TH}>Agent-hours</th>
                  <th className={TH}>Waited</th>
                  <th className={TH}>Cost</th>
                </tr>
              </thead>
              <tbody>
                {d.sessions.map((r) => {
                  const a = r.attentionMs + (time.estimated ? r.estimatedAttentionMs : 0);
                  return (
                    <tr key={r.sessionKey} className="hover:bg-surface-2">
                      <td className={cn(TD, "max-w-0 w-full")}>
                        <span className="block truncate" title={r.title}>
                          {r.sessionId ? (
                            <Link to={`/code/${r.sessionId}`} className="hover:underline">
                              {r.title}
                            </Link>
                          ) : (
                            r.title
                          )}
                        </span>
                        <span className="block truncate text-xs text-subtle">
                          {hostName(r.hostId)} · {r.visits} {r.visits === 1 ? "visit" : "visits"}
                          {r.subagent
                            ? " \u00b7 subagent"
                            : r.visits === 0
                              ? " \u00b7 unattended"
                              : ""}
                        </span>
                      </td>
                      <td className={TD}>
                        <BarCell value={a} max={maxA} color={INK.you}>
                          {fmtHm(a)}
                        </BarCell>
                      </td>
                      <td className={TD}>
                        <BarCell value={r.agentMs} max={maxG} color={INK.agents}>
                          {fmtHm(r.agentMs)}
                        </BarCell>
                      </td>
                      <td className={TD}>{fmtHm(r.contendedWaitMs)}</td>
                      <td className={TD}>{fmtUsd(r.apiCostUsd)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          );
        }}
      </Gate>
    </Section>
  );
}
