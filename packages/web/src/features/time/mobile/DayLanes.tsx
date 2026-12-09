import { type PointerEvent as ReactPointerEvent, useMemo, useRef, useState } from "react";
import { cn } from "../../../lib/cn";
import { areaPath, Bars, clock, Grid, ticksFor } from "../timeline/DayChart";
import { atInstant, concurrency, type Iv, type Lane, type Model } from "../timeline/model";
import { INK } from "../ui";

/**
 * The day's You and Agents lanes at full width, for a narrow screen. Dragging a finger along
 * them reads out one moment: where you were and how many agents were running or waiting.
 */
export function DayLanes({
  model,
  lanes,
  day,
  view,
  color,
}: {
  model: Model;
  lanes: Lane[];
  day: Iv;
  view: Iv;
  color: (projectKey: string) => string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const span = view[1] - view[0];
  const pct = (t: number) => ((t - view[0]) / span) * 100;
  const ticks = useMemo(() => ticksFor(view, day[0]), [view, day]);
  const every = Math.ceil(ticks.length / 6);
  const keep = useMemo(() => new Set(lanes.map((l) => l.key)), [lanes]);
  const visits = useMemo(
    () => model.visits.filter((v) => v.to > view[0] && v.from < view[1] && keep.has(v.laneKey)),
    [model, view, keep],
  );
  const steps = useMemo(() => concurrency(lanes, view[0], view[1]), [lanes, view]);
  const scrub = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return;
    setAt(view[0] + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * span);
  };
  const now = at === null ? null : atInstant(model, lanes, at);
  const lane = now?.visit ? lanes.find((l) => l.key === now.visit?.laneKey) : null;
  return (
    <div className="border-b border-border px-4 pt-2 pb-2.5 select-none">
      <div ref={track} className="relative touch-pan-y" onPointerDown={scrub} onPointerMove={scrub}>
        <div className="relative h-4">
          {ticks.map((t, k) =>
            k % every === 0 && pct(t.at) < 90 ? (
              <span
                key={t.at}
                className="absolute top-0 pl-0.5 text-[10px] whitespace-nowrap text-subtle tabular-nums"
                style={{ left: `${pct(t.at)}%` }}
              >
                {t.label}
              </span>
            ) : null,
          )}
        </div>
        <div className="text-xs font-semibold">You</div>
        <div className="relative mt-0.5 h-7 overflow-hidden">
          <Grid ticks={ticks} view={view} />
          <Bars
            ivs={model.sittings}
            view={view}
            className="bottom-0 h-[3px] rounded-full bg-border-strong"
          />
          {model.bridges.map((b) =>
            b.to <= view[0] || b.from >= view[1] ? null : (
              <span
                key={b.from}
                className="absolute top-0.5 h-5 rounded-[3px] opacity-60"
                style={{
                  left: `${pct(Math.max(b.from, view[0]))}%`,
                  width: `${pct(Math.min(b.to, view[1])) - pct(Math.max(b.from, view[0]))}%`,
                  background:
                    "repeating-linear-gradient(135deg, var(--pifi-border-strong) 0 1.5px, transparent 1.5px 5px)",
                }}
              />
            ),
          )}
          {visits.map((v) => (
            <span
              key={v.id}
              className={cn("absolute top-0.5 h-5 rounded-[3px]", v.estimated && "opacity-55")}
              style={{
                left: `${pct(Math.max(v.from, view[0]))}%`,
                width: `max(3px, ${pct(Math.min(v.to, view[1])) - pct(Math.max(v.from, view[0]))}%)`,
                background: color(v.projectKey),
              }}
            />
          ))}
        </div>
        <div className="mt-2 flex items-baseline justify-between gap-2 text-xs">
          <span className="font-semibold">Agents</span>
          <span className="truncate text-subtle">
            up to {Math.max(0, ...steps.map((s) => s.running))} running,{" "}
            {Math.max(0, ...steps.map((s) => s.waiting))} waiting
          </span>
        </div>
        <div className="relative mt-0.5 h-12 overflow-hidden">
          <Grid ticks={ticks} view={view} />
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 h-full w-full"
            aria-hidden
          >
            <path d={areaPath(steps, "running", view)} fill={INK.agents} fillOpacity={0.5} />
            <path d={areaPath(steps, "waiting", view)} fill={INK.wait} fillOpacity={0.75} />
          </svg>
          <span className="absolute inset-x-0 top-1/2 h-px bg-border-strong" />
        </div>
        {at !== null ? (
          <span
            className="pointer-events-none absolute inset-y-0 w-px bg-text/50"
            style={{ left: `${pct(at)}%` }}
          />
        ) : null}
      </div>
      <p className="mt-2 min-h-8 text-xs text-muted tabular-nums">
        {now && at !== null ? (
          <>
            <span className="font-semibold text-text">{clock(at)}</span>
            {" \u00b7 "}
            {now.visit
              ? `You: ${lane?.title ?? "a session"}${now.visit.estimated ? " (estimated)" : ""}`
              : now.inSitting
                ? "You: between sessions"
                : "You: away"}
            {" \u00b7 "}
            {now.running} running
            {now.waiting > 0 ? ` \u00b7 ${now.waiting} waiting on you` : ""}
          </>
        ) : (
          "Touch the chart to read a moment of the day."
        )}
      </p>
    </div>
  );
}
