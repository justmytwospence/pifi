import type { LedgerSummary, LedgerWaiting } from "@pifi/protocol";
import { ArrowLeft } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { useLedgerSessions, useSummary, useWaiting } from "../api";
import { bucketLabels, bucketTitle } from "../buckets";
import { RankBars } from "../charts/Lists";
import { type Layer, TimeBars } from "../charts/TimeBars";
import { groupColor } from "../colors";
import { useFlip } from "../flip";
import { fmtDelta, fmtHm, fmtPct, fmtX, ratio } from "../format";
import { Gate, NoHosts } from "../Gate";
import { attentionOf } from "../metric";
import { INK, Key, MIX, Section, StatStrip } from "../ui";
import { type TimeState, useGroupLabel, useHostName } from "../useTime";

type Metric = "attention" | "agents" | "waiting";
const NAME: Record<Metric, string> = {
  attention: "Your attention",
  agents: "Agent-hours",
  waiting: "Waiting on you",
};
const COLOR: Record<Metric, string> = {
  attention: INK.you,
  agents: INK.agents,
  waiting: INK.wait,
};
const sum = (rec: Record<string, number>) => Object.values(rec).reduce((n, v) => n + v, 0);

/** Overview on a phone: three numbers that pick the chart, then projects as a ranked list. */
export function OverviewMobile({ time }: { time: TimeState }) {
  const res = useSummary(time.bounds, time.scopeId);
  // Waiting per bucket is only split by project in the waiting answer.
  const waiting = useWaiting(time.bounds, time.scopeId, time.project);
  return (
    <Gate res={res} label="time">
      {(s) => (
        <OverviewMobileBody s={s} waiting={waiting.stale ? undefined : waiting.data} time={time} />
      )}
    </Gate>
  );
}

export function OverviewMobileBody({
  s,
  waiting,
  time,
}: {
  s: LedgerSummary;
  waiting: LedgerWaiting | undefined;
  time: TimeState;
}) {
  const label = useGroupLabel();
  const [metric, setMetric] = useState<Metric>("attention");
  const [picked, setPicked] = useState<number | null>(null);
  if (s.coverage.reportingHostIds.length === 0) return <NoHosts />;
  const focused = s.groups.find((g) => g.key === time.project) ?? null;
  const p = focused?.key ?? null;
  const t = focused?.totals ?? s.totals;
  const att = attentionOf(t, time.estimated);
  const all = attentionOf(s.totals, time.estimated);
  const unit = time.kind === "day" ? 60_000 : 3_600_000;
  const sel = picked !== null && picked < s.buckets.length ? picked : null;
  const { labels, every, until } = bucketLabels(time.kind, s.buckets);
  // Per bucket, in ms: what the bars show and, with a project focused, that project's share.
  const whole = s.buckets.map((b, i) =>
    metric === "attention"
      ? sum(b.attentionMs) + (time.estimated ? sum(b.estimatedAttentionMs) : 0)
      : metric === "agents"
        ? b.agentMs
        : p
          ? (waiting?.buckets[i]?.contendedMs ?? 0)
          : b.contendedWaitMs,
  );
  const own =
    p && metric !== "waiting"
      ? s.buckets.map((b) =>
          metric === "attention"
            ? (b.attentionMs[p] ?? 0) + (time.estimated ? (b.estimatedAttentionMs[p] ?? 0) : 0)
            : (b.agentMsByGroup[p] ?? 0),
        )
      : null;
  const layers: Layer[] =
    metric === "attention"
      ? [
          {
            key: "measured",
            color: INK.you,
            values: s.buckets.map((b) => sum(b.attentionMs) / unit),
          },
          {
            key: "estimated",
            color: INK.youSoft,
            values: s.buckets.map((b) => (time.estimated ? sum(b.estimatedAttentionMs) / unit : 0)),
          },
        ]
      : [{ key: metric, color: COLOR[metric], values: whole.map((v) => v / unit) }];
  const highlight: Layer[] | null =
    own && p
      ? [{ key: "g", color: groupColor(p, label(p)), values: own.map((v) => v / unit) }]
      : null;
  const measured = `${fmtPct(ratio(s.coverage.measuredVisits, s.coverage.measuredVisits + s.coverage.estimatedVisits))} of visits measured`;
  const detail: Record<Metric, string> = {
    attention: focused
      ? `${fmtPct(ratio(att, all))} of your ${fmtHm(all)}`
      : `${fmtDelta(att, attentionOf(s.previous, time.estimated)) ?? "no change"} vs the range before \u00b7 ${measured}`,
    agents: `${fmtHm(t.agentWallMs)} wall-clock \u00b7 ${fmtX(ratio(t.agentMs, t.agentWallMs))} parallel \u00b7 ${fmtPct(ratio(t.unattendedAgentMs, t.agentMs))} unattended${(t.backgroundAgentMs ?? 0) > 0 ? ` \u00b7 ${fmtHm(t.backgroundAgentMs!)} background` : ""}`,
    waiting: `while you were in another Pi session \u00b7 ${fmtHm(t.awayWaitMs)} more while away from Pi`,
  };
  const of = (g: LedgerSummary["groups"][number]) =>
    metric === "attention"
      ? attentionOf(g.totals, time.estimated)
      : metric === "agents"
        ? g.totals.agentMs
        : g.totals.contendedWaitMs;
  const rows = s.groups
    .map((g) => ({
      key: g.key,
      label: label(g.key),
      color: groupColor(g.key, label(g.key)),
      value: of(g),
    }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value);
  const mixTotal = s.mix.composingMs + s.mix.reviewingMs + s.mix.decidingMs;
  const fmtAxis = (v: number) =>
    time.kind === "day" ? `${Math.round(v)}m` : `${Number(v.toFixed(1))}h`;
  return (
    <div className="flex flex-col pb-4">
      <StatStrip<Metric>
        label="Chart"
        value={metric}
        onChange={setMetric}
        items={[
          { key: "attention", label: "Attention", value: fmtHm(att), color: INK.you },
          { key: "agents", label: "Agent-hours", value: fmtHm(t.agentMs), color: INK.agents },
          {
            key: "waiting",
            label: "Waiting on you",
            value: fmtHm(t.contendedWaitMs),
            color: INK.wait,
          },
        ]}
      />
      <p className="px-4 pt-2 text-xs text-subtle">{detail[metric]}</p>
      <Section
        title={NAME[metric]}
        hint={
          sel !== null
            ? bucketTitle(time.kind, s.buckets[sel]!.from)
            : time.kind === "day"
              ? "minutes per hour"
              : "hours per day"
        }
        actions={
          sel !== null ? (
            <span className="text-[13px] font-semibold tabular-nums">
              {fmtHm((own ?? whole)[sel] ?? 0)}
            </span>
          ) : p ? (
            <Key color={groupColor(p, label(p))}>{label(p)}</Key>
          ) : metric === "attention" && time.estimated ? (
            <>
              <Key color={INK.you}>Measured</Key>
              <Key color={INK.youSoft}>Estimated</Key>
            </>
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
            highlight={highlight}
            format={fmtAxis}
            hovered={sel}
            onHover={setPicked}
          />
        </div>
      </Section>
      {focused ? (
        <Sessions time={time} metric={metric} name={label(focused.key)} />
      ) : (
        <Section
          title="Projects"
          hint="tap one to focus every view on it"
          className="border-t border-border"
          bodyClassName="px-2.5 pb-2"
        >
          <RankBars
            roomy
            rows={rows}
            format={fmtHm}
            barColor={COLOR[metric]}
            selected={time.project}
            onPick={time.focus}
            empty="Nothing recorded in this range."
          />
        </Section>
      )}
      <Section title="How you worked" className="border-t border-border">
        {mixTotal > 0 ? (
          <>
            <span aria-hidden className="flex h-2 w-full overflow-hidden rounded-full bg-surface-2">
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
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              <Key color={MIX.composing}>Composing {fmtHm(s.mix.composingMs)}</Key>
              <Key color={MIX.reviewing}>Reviewing {fmtHm(s.mix.reviewingMs)}</Key>
              <Key color={MIX.deciding}>Deciding {fmtHm(s.mix.decidingMs)}</Key>
              <span className="text-xs text-muted">
                Watching {fmtHm(s.mix.watchingMs)}, not counted
              </span>
            </div>
          </>
        ) : (
          <p className="text-xs text-subtle">
            No measured visits in this range: attention here is estimated from prompt timing.
          </p>
        )}
        <p className="mt-2 text-xs text-subtle tabular-nums">
          {s.sittings.count} sittings, median {fmtHm(s.sittings.medianMs)} · {s.visits.count}{" "}
          visits, median {fmtHm(s.visits.medianMs)} · {s.switchesPerHour.toFixed(1)} switches an
          hour
        </p>
      </Section>
    </div>
  );
}

function Sessions({ time, metric, name }: { time: TimeState; metric: Metric; name: string }) {
  const res = useLedgerSessions(
    time.bounds[0]!,
    time.bounds[time.bounds.length - 1]!,
    time.scopeId,
    time.project,
  );
  const hostName = useHostName();
  const list = useRef<HTMLDivElement>(null);
  useFlip(list, `${metric}|${res.data?.sessions.length ?? 0}`);
  return (
    <Section
      title={
        <button
          type="button"
          className="inline-flex items-center gap-1.5"
          onClick={() => time.focus(null)}
        >
          <ArrowLeft className="size-3.5" />
          All projects
        </button>
      }
      hint={`Pi sessions in ${name}`}
      className="border-t border-border"
      bodyClassName="px-0 pb-2"
    >
      <div ref={list}>
        <Gate res={res} label="sessions">
          {(d) => {
            const value = (r: (typeof d.sessions)[number]) =>
              metric === "attention"
                ? r.attentionMs + (time.estimated ? r.estimatedAttentionMs : 0)
                : metric === "agents"
                  ? r.agentMs
                  : r.contendedWaitMs;
            return (
              <ul>
                {[...d.sessions]
                  .sort((a, b) => value(b) - value(a))
                  .map((r) => (
                    <li
                      key={r.sessionKey}
                      data-flip={r.sessionKey}
                      className="flex items-center gap-3 border-t border-border/60 px-4 py-2"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm" title={r.title}>
                          {r.sessionId ? (
                            <Link to={`/code/${r.sessionId}`}>{r.title}</Link>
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
                      </span>
                      <span className="shrink-0 text-sm tabular-nums">{fmtHm(value(r))}</span>
                    </li>
                  ))}
              </ul>
            );
          }}
        </Gate>
      </div>
    </Section>
  );
}
