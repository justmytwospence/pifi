import { memo, useRef } from "react";
import { cn } from "../../../lib/cn";
import { fmtHm } from "../format";
import { INK } from "../ui";
import { GUTTER } from "./DayChart";
import { type Iv, type Lane, type Model, mergeIvs } from "./model";

const HOURS = [0, 3, 6, 9, 12, 15, 18, 21];

/**
 * The week at a glance: a row per day, a tick per visit in its project's color, and a faint line
 * wherever an agent was running. Pick a day, or drag across part of one to open just those hours.
 */
export const WeekStrip = memo(function WeekStrip({
  model,
  lanes,
  days,
  selected,
  view,
  color,
  onPick,
}: {
  model: Model;
  lanes: Lane[];
  days: Iv[];
  selected: number;
  view: Iv;
  color: (projectKey: string) => string;
  onPick: (day: number, window?: Iv) => void;
}) {
  const keep = new Set(lanes.map((l) => l.key));
  const runs = mergeIvs(lanes.flatMap((l) => [...l.runs, ...l.work]));
  const drag = useRef<{ day: number; x: number; el: HTMLElement } | null>(null);
  const now = Date.now();
  return (
    <div className="shrink-0 border-b border-border py-1.5 select-none">
      <div className="flex h-4" style={{ paddingRight: 12 }}>
        <div style={{ width: GUTTER }} className="shrink-0" />
        <div className="relative min-w-0 flex-1">
          {HOURS.map((h) => (
            <span
              key={h}
              className="absolute -translate-x-1/2 text-[10px] text-subtle tabular-nums first:translate-x-0"
              style={{ left: `${(h / 24) * 100}%` }}
            >
              {h === 0 ? "12 AM" : h === 12 ? "12 PM" : h < 12 ? `${h}` : `${h - 12}`}
            </span>
          ))}
        </div>
      </div>
      {days.map(([from, to], i) => {
        const span = to - from;
        const pct = (t: number) => ((Math.max(from, Math.min(to, t)) - from) / span) * 100;
        const visits = model.visits.filter(
          (v) => keep.has(v.laneKey) && v.to > from && v.from < to,
        );
        const attention = visits.reduce(
          (n, v) => n + (Math.min(v.to, to) - Math.max(v.from, from)) * v.attentionShare,
          0,
        );
        const future = from > now;
        return (
          <button
            type="button"
            key={from}
            disabled={future}
            className={cn(
              "flex h-[22px] w-full items-center text-left",
              i === selected ? "bg-accent-soft" : "hover:bg-surface-2",
              future && "opacity-40",
            )}
            style={{ paddingRight: 12 }}
            // A key press arrives as a click with no pointer behind it.
            onClick={(e) => {
              if (e.detail === 0) onPick(i);
            }}
            onPointerDown={(e) => {
              drag.current = {
                day: i,
                x: e.clientX,
                el: e.currentTarget.lastElementChild as HTMLElement,
              };
            }}
            onPointerUp={(e) => {
              const d = drag.current;
              drag.current = null;
              if (!d || d.day !== i) return;
              const r = d.el.getBoundingClientRect();
              const t = (x: number) =>
                from + (Math.max(0, Math.min(r.width, x - r.left)) / r.width) * span;
              if (Math.abs(e.clientX - d.x) > 6) {
                const a = Math.min(t(d.x), t(e.clientX));
                const b = Math.max(t(d.x), t(e.clientX));
                onPick(i, [a, Math.max(b, a + 10 * 60_000)]);
              } else onPick(i);
            }}
          >
            <span
              className="flex shrink-0 items-baseline gap-2 pr-3 pl-4"
              style={{ width: GUTTER }}
            >
              <span className={cn("text-[12px]", i === selected ? "font-semibold" : "text-muted")}>
                {new Date(from).toLocaleDateString("en-US", { weekday: "short", day: "numeric" })}
              </span>
              <span className="ml-auto text-[10.5px] text-subtle tabular-nums">
                {attention > 0 ? fmtHm(attention) : ""}
              </span>
            </span>
            <span className="relative h-full min-w-0 flex-1 overflow-hidden">
              {HOURS.map((h) => (
                <span
                  key={h}
                  className="absolute inset-y-0 w-px bg-border"
                  style={{ left: `${(h / 24) * 100}%` }}
                />
              ))}
              {runs.map(([a, b]) =>
                b <= from || a >= to ? null : (
                  <span
                    key={a}
                    className="absolute bottom-[3px] h-[2px] rounded-full"
                    style={{
                      left: `${pct(a)}%`,
                      width: `max(1px, ${pct(b) - pct(a)}%)`,
                      background: INK.agents,
                      opacity: 0.45,
                    }}
                  />
                ),
              )}
              {visits.map((v) => (
                <span
                  key={v.id}
                  className={cn(
                    "absolute top-[4px] h-[10px] rounded-[2px]",
                    v.estimated && "opacity-60",
                  )}
                  style={{
                    left: `${pct(v.from)}%`,
                    width: `max(2px, ${pct(v.to) - pct(v.from)}%)`,
                    background: color(v.projectKey),
                  }}
                />
              ))}
              {i === selected ? (
                <span
                  className="absolute inset-y-0 rounded-[3px] border border-text/60"
                  style={{ left: `${pct(view[0])}%`, width: `${pct(view[1]) - pct(view[0])}%` }}
                />
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
});
