import type { LedgerTimeline } from "@pifi/protocol";
import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router";
import { Button, buttonClasses, SegmentedControl, Sheet } from "../../../components/ui";
import { cn } from "../../../lib/cn";
import { useTimeline } from "../api";
import { groupColor } from "../colors";
import { fmtHm } from "../format";
import { Gate } from "../Gate";
import { dayKey, dayRange } from "../range";
import { Bars, clock } from "../timeline/DayChart";
import { Dial } from "../timeline/Dial";
import { Facts } from "../timeline/Inspector";
import {
  activeWindow,
  buildModel,
  type Iv,
  laneStats,
  lanesIn,
  windowStats,
} from "../timeline/model";
import { INK, Key, ProjectTile, Section, StatStrip } from "../ui";
import { type TimeState, useGroupLabel, useHostName } from "../useTime";
import { DayLanes } from "./DayLanes";

/** Timeline on a phone: the week strip, the day's lanes to scrub, and its sessions as a list. */
export function TimelineMobile({ time }: { time: TimeState }) {
  const week = time.strip;
  const res = useTimeline(week[0]!, week[7]!, time.scopeId);
  return (
    <Gate res={res} label="the timeline">
      {(data) => <Body data={data} week={week} time={time} />}
    </Gate>
  );
}

function Body({ data, week, time }: { data: LedgerTimeline; week: Date[]; time: TimeState }) {
  const label = useGroupLabel();
  const hostName = useHostName();
  const color = useCallback((key: string) => groupColor(key, label(key)), [label]);
  const [open, setOpen] = useState<string | null>(null);
  const key = dayKey(time.day);
  const model = useMemo(() => buildModel(data), [data]);
  const day = useMemo((): Iv => {
    const [a, b] = dayRange(time.day);
    return [a.getTime(), b.getTime()];
  }, [time.day]);
  const days = useMemo(
    () => week.slice(0, 7).map((d, i): Iv => [d.getTime(), week[i + 1]!.getTime()]),
    [week],
  );
  const slice = useMemo(
    () => ({ project: time.project, subagents: false, onlyVisited: false }),
    [time.project],
  );
  const weekLanes = useMemo(() => lanesIn(model, model.from, model.to, slice), [model, slice]);
  const dayLanes = useMemo(() => lanesIn(model, day[0], day[1], slice), [model, day, slice]);
  const view = useMemo(() => activeWindow(model, dayLanes, day[0], day[1]), [model, dayLanes, day]);
  const stats = useMemo(() => windowStats(model, dayLanes, day[0], day[1]), [model, dayLanes, day]);
  const rows = useMemo(
    () =>
      dayLanes
        .map((l) => ({ l, st: laneStats(l, day[0], day[1]) }))
        .sort(
          (a, b) =>
            b.st.attentionMs - a.st.attentionMs ||
            b.st.agentMs - a.st.agentMs ||
            a.l.title.localeCompare(b.l.title),
        ),
    [dayLanes, day],
  );
  const setParams = time.set;
  const pickDay = useCallback(
    (i: number) => setParams({ day: dayKey(new Date(days[i]![0])) }),
    [days, setParams],
  );
  const picked = open ? (rows.find((r) => r.l.key === open) ?? null) : null;
  const vs = picked ? picked.l.visits.filter((v) => v.to > day[0] && v.from < day[1]) : [];
  const span = view[1] - view[0];
  const pct = (t: number) => ((Math.max(view[0], Math.min(view[1], t)) - view[0]) / span) * 100;
  return (
    <div className="flex flex-col pb-4">
      <div className="relative border-b border-border px-4 py-2">
        <SegmentedControl<"week" | "day">
          label="Dial"
          className="absolute top-2 left-2 z-10"
          value={time.dialDay ? "day" : "week"}
          onChange={(v) => time.set({ w: v === "day" ? "day" : null })}
          options={[
            { value: "week", label: "7d", title: "The last seven days, a ring each" },
            { value: "day", label: "Day", title: "The selected day alone" },
          ]}
        />
        <div className="mx-auto aspect-square w-full max-w-[360px]">
          <Dial
            model={model}
            lanes={weekLanes}
            days={days}
            selected={days.findIndex(([a]) => a === day[0])}
            single={time.dialDay}
            color={color}
            label={label}
            onPick={pickDay}
          />
        </div>
      </div>
      <StatStrip
        label="This day"
        items={[
          {
            key: "attention",
            label: "Attention",
            value: fmtHm(stats.attentionMs + stats.estimatedMs),
          },
          { key: "agents", label: "Agent-hours", value: fmtHm(stats.agentMs) },
          { key: "waiting", label: "Waited on you", value: fmtHm(stats.contendedWaitMs) },
        ]}
      />
      <DayLanes key={key} model={model} lanes={dayLanes} day={day} view={view} color={color} />
      <div className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-2 text-[11.5px]">
        <Key color={INK.agents}>Agent running</Key>
        <Key color={INK.wait}>Waiting on you</Key>
        <Key color="color-mix(in oklab, var(--pifi-text) 22%, transparent)">You were there</Key>
      </div>
      <Section
        title="Pi sessions"
        hint={`${rows.length}, most attention first`}
        bodyClassName="px-0 pb-0"
      >
        {rows.length === 0 ? (
          <p className="px-4 py-4 text-sm text-muted">Nothing recorded on this day.</p>
        ) : (
          <ul>
            {rows.map(({ l, st }) => (
              <li key={l.key}>
                <button
                  type="button"
                  className="block w-full border-t border-border/60 px-4 py-2 text-left"
                  onClick={() => setOpen(l.key)}
                >
                  <span className="flex items-center gap-1.5">
                    <ProjectTile id={l.projectKey} name={label(l.projectKey)} />
                    <span className="min-w-0 flex-1 truncate text-sm">{l.title}</span>
                    <span className="shrink-0 text-xs text-muted tabular-nums">
                      {st.attentionMs > 0 ? fmtHm(st.attentionMs) : ""}
                    </span>
                  </span>
                  <span className="relative mt-1.5 block h-3 overflow-hidden rounded-[3px] bg-surface-2">
                    {l.visits.map((v) =>
                      v.to <= view[0] || v.from >= view[1] ? null : (
                        <span
                          key={v.id}
                          className={cn(
                            "absolute inset-y-0",
                            v.estimated ? "bg-text/10" : "bg-text/25",
                          )}
                          style={{
                            left: `${pct(v.from)}%`,
                            width: `max(2px, ${pct(v.to) - pct(v.from)}%)`,
                          }}
                        />
                      ),
                    )}
                    <Bars
                      ivs={l.work}
                      view={view}
                      className="inset-y-[3px] rounded-[2px]"
                      style={{ background: color(l.projectKey), opacity: 0.4 }}
                    />
                    <Bars
                      ivs={l.runs}
                      view={view}
                      className="inset-y-[3px] rounded-[2px]"
                      style={{ background: color(l.projectKey) }}
                    />
                    <Bars
                      ivs={l.waits}
                      view={view}
                      className="top-[5px] h-0.5 rounded-full"
                      style={{ background: INK.wait }}
                    />
                    <Bars
                      ivs={l.blocks}
                      view={view}
                      className="top-1 h-1 rounded-full"
                      style={{ background: INK.blocked }}
                    />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Sheet
        open={picked !== null}
        onClose={() => setOpen(null)}
        title={picked?.l.title ?? "Pi session"}
        description={
          picked ? `${label(picked.l.projectKey)} \u00b7 ${hostName(picked.l.hostId)}` : undefined
        }
        footer={
          picked ? (
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  time.focus(picked.l.projectKey);
                  setOpen(null);
                }}
              >
                {time.project === picked.l.projectKey
                  ? "Stop focusing"
                  : `Focus on ${label(picked.l.projectKey)}`}
              </Button>
              {picked.l.sessionId ? (
                <Link to={`/code/${picked.l.sessionId}`} className={buttonClasses("primary")}>
                  Open session
                </Link>
              ) : null}
            </>
          ) : undefined
        }
      >
        {picked ? (
          <>
            <Facts
              rows={[
                [
                  "Your attention",
                  `${fmtHm(picked.st.attentionMs)} in ${picked.st.visits} ${picked.st.visits === 1 ? "visit" : "visits"}`,
                ],
                ["Agent ran", fmtHm(picked.st.agentMs)],
                ["Waited, away included", fmtHm(picked.st.waitMs)],
              ]}
            />
            <h3 className="mt-4 mb-1 text-xs text-muted">Visits</h3>
            {vs.length === 0 ? (
              <p className="text-xs text-subtle">You did not visit this session on this day.</p>
            ) : (
              <ul className="text-[12.5px] tabular-nums">
                {vs.map((v) => (
                  <li
                    key={v.id}
                    className="flex items-baseline gap-2 border-t border-border/60 py-1.5"
                  >
                    <span className="min-w-0 flex-1">
                      {clock(v.from)} – {clock(v.to)}
                    </span>
                    <span>{fmtHm(v.to - v.from)}</span>
                    <span className="w-20 text-right text-subtle">
                      {v.estimated ? "estimated" : "measured"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}
      </Sheet>
    </div>
  );
}
