import type { LedgerSummary, LedgerWaiting } from "@pifi/protocol";
import { useSummary, useWaiting } from "../api";
import { Histogram, RankBars } from "../charts/Lists";
import { groupColor } from "../colors";
import { EDGE_LABELS, EfficiencyStats, waiterRows } from "../Efficiency";
import { fmtHm, fmtX } from "../format";
import { fresh, Gate, NoHosts } from "../Gate";
import { attentionOf } from "../Overview";
import { INK, Key, Section } from "../ui";
import { type TimeState, useGroupLabel } from "../useTime";

/** Efficiency on a phone: the numbers, then leverage and waiting as ranked lists. */
export function EfficiencyMobile({ time }: { time: TimeState }) {
  const summary = useSummary(time.bounds, time.scopeId);
  const all = useWaiting(time.bounds, time.scopeId);
  const one = useWaiting(time.bounds, time.scopeId, time.project);
  return (
    <Gate res={summary} label="efficiency">
      {(s) => (
        <Gate res={all} label="waiting time">
          {(w) => (
            <EfficiencyMobileBody
              s={s}
              all={w}
              focused={time.project ? fresh(one, w) : w}
              time={time}
            />
          )}
        </Gate>
      )}
    </Gate>
  );
}

export function EfficiencyMobileBody({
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
  if (s.coverage.reportingHostIds.length === 0) return <NoHosts />;
  const leverage = s.groups
    .map((g) => {
      const a = attentionOf(g.totals, time.estimated);
      return {
        key: g.key,
        label: label(g.key),
        color: groupColor(g.key, label(g.key)),
        value: a > 0 ? g.totals.agentMs / a : 0,
      };
    })
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value);
  const waiters = waiterRows(s, all.displacement, label)
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value);
  return (
    <div className="flex flex-col pb-4">
      <EfficiencyStats s={s} focused={focused} time={time} />
      <Section
        title="Leverage by project"
        hint="agent-hours per hour of your attention"
        bodyClassName="px-2.5 pb-2"
      >
        <RankBars
          roomy
          rows={leverage}
          format={fmtX}
          barColor={INK.agents}
          selected={time.project}
          onPick={time.focus}
          empty="No project has both attention and agent time in this range."
        />
      </Section>
      <Section
        title="Whose agents waited on you"
        hint="while you were in another Pi session, and its share of their time"
        className="border-t border-border"
        bodyClassName="px-2.5 pb-2"
      >
        <RankBars
          roomy
          rows={waiters}
          format={fmtHm}
          barColor={INK.wait}
          selected={time.project}
          onPick={time.focus}
          empty="No agent waited while you were working."
        />
      </Section>
      <Section
        title="How fast you came back"
        className="border-t border-border"
        actions={
          <>
            <Key color={INK.wait}>Awaiting a reply</Key>
            <Key color={INK.blocked}>Blocked dialog</Key>
          </>
        }
      >
        <div className="h-40">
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
        </div>
      </Section>
    </div>
  );
}
