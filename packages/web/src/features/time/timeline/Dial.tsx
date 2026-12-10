import { memo, type PointerEvent as ReactPointerEvent, useMemo, useRef, useState } from "react";
import { cn } from "../../../lib/cn";
import { Sized } from "../charts/Sized";
import { fmtHm } from "../format";
import { useTimeHover } from "../hover";
import { INK } from "../ui";
import { clock } from "./DayChart";
import { angleOf, arcPath, hitDial, polar } from "./dialGeometry";
import { atInstant, type Iv, type Lane, type Model, mergeIvs } from "./model";

const HOURS = [0, 3, 6, 9, 12, 15, 18, 21];
const LABELS: Record<number, string> = { 0: "12a", 6: "6a", 12: "12p", 18: "6p" };
const dayName = (t: number) =>
  new Date(t).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

interface DialProps {
  model: Model;
  lanes: Lane[];
  /** The days to draw, oldest first; one ring each. */
  days: Iv[];
  /** Index in `days` of the selected day. */
  selected: number;
  /** Draw only the selected day, as one thick ring with agent running and waiting bands. */
  single?: boolean;
  color: (projectKey: string) => string;
  label: (projectKey: string) => string;
  onPick: (day: number) => void;
}

/**
 * The days on a 24-hour clock face: midnight at the top, a ring per day with the newest
 * outermost, your visits as arcs in project colors and agent waiting as an amber edge. With
 * `single`, the selected day alone, with agents running inside and waiting outside your visits.
 */
export const Dial = memo(function Dial(props: DialProps) {
  return <Sized>{(W, H) => <Face {...props} W={W} H={H} />}</Sized>;
});

function Face({
  W,
  H,
  model,
  lanes,
  days,
  selected,
  single,
  color,
  label,
  onPick,
}: DialProps & { W: number; H: number }) {
  const sel = selected < 0 ? days.length - 1 : selected;
  const keep = useMemo(() => new Set(lanes.map((l) => l.key)), [lanes]);
  const visits = useMemo(() => model.visits.filter((v) => keep.has(v.laneKey)), [model, keep]);
  const waits = useMemo(() => mergeIvs(lanes.flatMap((l) => [...l.waits, ...l.blocks])), [lanes]);
  const runs = useMemo(() => mergeIvs(lanes.flatMap((l) => [...l.runs, ...l.work])), [lanes]);
  const rings = useMemo(() => (single ? [days[sel]!] : days), [single, days, sel]);
  const hotProject = useTimeHover((h) => h.key);
  const [at, setAt] = useState<{ ring: number; t: number } | null>(null);
  const downAt = useRef<[number, number] | null>(null);
  const now = Date.now();
  const attentionOn = ([from, to]: Iv) =>
    visits.reduce(
      (n, v) => n + Math.max(0, Math.min(v.to, to) - Math.max(v.from, from)) * v.attentionShare,
      0,
    );
  const S = Math.min(W, H);
  const cx = W / 2;
  const cy = H / 2;
  const R = S / 2 - 16;
  const inner = single ? R * 0.58 : R * 0.42;
  const band = (R - inner) / rings.length;
  const w = band - 2.5;
  const read = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const h = hitDial(e.clientX - r.left, e.clientY - r.top, cx, cy, inner, band, rings.length);
    if (!h) return null;
    const [from, to] = rings[h.ring]!;
    return { ring: h.ring, t: from + h.frac * (to - from) };
  };
  const arcs = (
    ivs: Iv[],
    [from, to]: Iv,
    r: number,
    key: string,
    props: React.SVGProps<SVGPathElement>,
  ) =>
    ivs.map(([x, y]) =>
      y <= from || x >= to ? null : (
        <path
          key={`${key}:${x}`}
          d={arcPath(
            cx,
            cy,
            r,
            angleOf(x, from, to - from),
            Math.max(angleOf(y, from, to - from), angleOf(x, from, to - from) + 0.012),
          )}
          fill="none"
          {...props}
        />
      ),
    );
  const visitArcs = ([from, to]: Iv, r: number, width: number, key: string) =>
    visits.map((v) => {
      if (v.to <= from || v.from >= to) return null;
      const dim = hotProject !== null && hotProject !== v.projectKey;
      const a0 = angleOf(v.from, from, to - from);
      return (
        <path
          key={`${key}:${v.id}`}
          d={arcPath(cx, cy, r, a0, Math.max(angleOf(v.to, from, to - from), a0 + 0.012))}
          fill="none"
          stroke={color(v.projectKey)}
          strokeWidth={width}
          opacity={dim ? 0.2 : v.estimated ? 0.55 : 1}
        />
      );
    });
  // The rings are a thousand paths: drawn once, not on every pointer move.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the helpers close over exactly these
  const marks = useMemo(
    () => (
      <>
        {HOURS.map((h) => {
          const a = (h / 24) * Math.PI * 2;
          const [x0, y0] = polar(cx, cy, inner - 3, a);
          const [x1, y1] = polar(cx, cy, R + 3, a);
          const [lx, ly] = polar(cx, cy, R + 10, a);
          return (
            <g key={h}>
              <line x1={x0} y1={y0} x2={x1} y2={y1} className="stroke-border" />
              {LABELS[h] ? (
                <text
                  x={lx}
                  y={ly}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  className="fill-subtle text-[9.5px]"
                >
                  {LABELS[h]}
                </text>
              ) : null}
            </g>
          );
        })}
        {rings.map((day, i) => {
          const mid = inner + (i + 0.5) * band;
          const isSel = single || i === sel;
          return (
            <g key={day[0]} opacity={day[0] > now ? 0.4 : 1}>
              <circle
                cx={cx}
                cy={cy}
                r={mid}
                fill="none"
                strokeWidth={w}
                className={isSel ? "stroke-border-strong" : "stroke-surface-2"}
              />
              {single ? (
                <>
                  {arcs(runs, day, mid - w * 0.38, `${i}:r`, {
                    stroke: INK.agents,
                    strokeWidth: w * 0.18,
                    opacity: 0.6,
                  })}
                  {visitArcs(day, mid, w * 0.5, `${i}`)}
                  {arcs(waits, day, mid + w * 0.4, `${i}:w`, {
                    stroke: INK.wait,
                    strokeWidth: w * 0.14,
                  })}
                </>
              ) : (
                <>
                  {visitArcs(day, mid, w, `${i}`)}
                  {arcs(waits, day, mid + w / 2 - 1, `${i}:w`, {
                    stroke: INK.wait,
                    strokeWidth: 2,
                  })}
                </>
              )}
            </g>
          );
        })}
      </>
    ),
    [W, H, rings, visits, waits, runs, hotProject, single, sel, color],
  );
  const shown = at ? rings[at.ring]! : rings[single ? 0 : sel]!;
  const inst = at ? atInstant(model, lanes, at.t) : null;
  return (
    <div
      className={cn("relative h-full w-full touch-pan-y select-none", !single && "cursor-pointer")}
      onPointerMove={(e) => setAt(read(e))}
      onPointerDown={(e) => {
        downAt.current = [e.clientX, e.clientY];
        setAt(read(e));
      }}
      onPointerLeave={() => setAt(null)}
      onPointerUp={(e) => {
        const h = read(e);
        const [x, y] = downAt.current ?? [e.clientX, e.clientY];
        downAt.current = null;
        // A finger that scrubbed round the dial was reading it, not picking a day.
        if (h && !single && Math.hypot(e.clientX - x, e.clientY - y) < 8) onPick(h.ring);
      }}
    >
      <svg width={W} height={H} role="img" aria-label="Your attention round the clock">
        {marks}
        {at
          ? (() => {
              const [from, to] = rings[at.ring]!;
              const a = angleOf(at.t, from, to - from);
              const [x0, y0] = polar(cx, cy, inner, a);
              const [x1, y1] = polar(cx, cy, R, a);
              return <line x1={x0} y1={y0} x2={x1} y2={y1} className="stroke-text/50" />;
            })()
          : null}
      </svg>
      <div
        className="pointer-events-none absolute flex flex-col items-center justify-center text-center"
        style={{
          left: cx - inner * 0.82,
          top: cy - inner * 0.82,
          width: inner * 1.64,
          height: inner * 1.64,
        }}
      >
        <span className="text-[11px] text-muted">{dayName(shown[0])}</span>
        {at && inst ? (
          <>
            <span className="text-lg leading-tight font-semibold tabular-nums">{clock(at.t)}</span>
            <span className="w-full truncate text-[10.5px] text-subtle">
              {inst.visit
                ? label(inst.visit.projectKey)
                : inst.inSitting
                  ? "between sessions"
                  : "away"}
              {inst.waiting > 0 ? ` \u00b7 ${inst.waiting} waiting` : ""}
            </span>
          </>
        ) : (
          <>
            <span className="text-lg leading-tight font-semibold tabular-nums">
              {fmtHm(attentionOn(shown))}
            </span>
            <span className="text-[10.5px] text-subtle">attention</span>
          </>
        )}
      </div>
    </div>
  );
}
