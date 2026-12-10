import {
  forwardRef,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "../../../lib/cn";
import { useFlip } from "../flip";
import { fmtHm } from "../format";
import { useTimeHover } from "../hover";
import { INK, ProjectTile } from "../ui";
import {
  atInstant,
  concurrency,
  HOUR,
  type Iv,
  type Lane,
  laneStats,
  type Model,
  type Step,
  type Visit,
} from "./model";

export const GUTTER = 216;

/** Running agents rise from the middle line and agents waiting on you hang below it. */
export function areaPath(steps: Step[], key: "running" | "waiting", view: Iv): string {
  const peak = Math.max(1, ...steps.map((s) => s[key]));
  const span = view[1] - view[0];
  const y = (v: number) => (key === "running" ? 50 - (v / peak) * 46 : 50 + (v / peak) * 46);
  let d = "M0 50";
  let prev = 0;
  for (const s of steps) {
    const x = ((s.at - view[0]) / span) * 100;
    d += `L${x} ${y(prev)}L${x} ${y(s[key])}`;
    prev = s[key];
  }
  return `${d}L100 ${y(prev)}L100 50Z`;
}
const PAD_R = 12;
const MIN_SPAN = 10 * 60_000;

export const clock = (t: number, seconds = false) =>
  new Date(t).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
  });

export function ticksFor([a, b]: Iv, dayFrom: number): { at: number; label: string }[] {
  const span = b - a;
  const step =
    span > 12 * HOUR
      ? 2 * HOUR
      : span > 4 * HOUR
        ? HOUR
        : span > 1.5 * HOUR
          ? HOUR / 2
          : span > 40 * 60_000
            ? 10 * 60_000
            : 5 * 60_000;
  const out: { at: number; label: string }[] = [];
  for (let t = dayFrom + Math.ceil((a - dayFrom) / step) * step; t <= b; t += step) {
    const d = new Date(t);
    out.push({
      at: t,
      label:
        d.getMinutes() === 0
          ? d.toLocaleTimeString("en-US", { hour: "numeric" })
          : d
              .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
              .replace(/ [AP]M/, ""),
    });
  }
  return out;
}

interface CursorHandle {
  show(x: number, y: number, t: number): void;
  hide(): void;
}

/** The readout beside the pointer. It keeps its own state so moving the pointer redraws nothing else. */
const Cursor = forwardRef<
  CursorHandle,
  {
    model: Model;
    lanes: Lane[];
    label: (projectKey: string) => string;
  }
>(function Cursor({ model, lanes, label }, ref) {
  const [at, setAt] = useState<{ x: number; y: number; t: number } | null>(null);
  useImperativeHandle(ref, () => ({
    show: (x, y, t) => setAt({ x, y, t }),
    hide: () => setAt(null),
  }));
  if (!at) return null;
  const i = atInstant(model, lanes, at.t);
  const lane = i.visit ? lanes.find((l) => l.key === i.visit!.laneKey) : null;
  const flip = at.x > window.innerWidth - 300;
  return (
    <div
      role="tooltip"
      className="pointer-events-none fixed z-40 w-60 rounded-lg border border-border bg-surface px-2.5 py-2 text-xs shadow-pop"
      style={{
        top: at.y + 14,
        ...(flip ? { right: window.innerWidth - at.x + 12 } : { left: at.x + 12 }),
      }}
    >
      <div className="mb-1 font-semibold tabular-nums">{clock(at.t, true)}</div>
      <div className="flex items-center gap-1.5">
        {i.visit ? <ProjectTile id={i.visit.projectKey} name={label(i.visit.projectKey)} /> : null}
        <span className="min-w-0 flex-1 truncate">
          {i.visit
            ? `You: ${lane?.title ?? "a session"}${i.visit.estimated ? " (estimated)" : ""}`
            : i.inSitting
              ? "You: between sessions"
              : "You: away"}
        </span>
      </div>
      {i.visit ? (
        <div className="truncate pl-3.5 text-subtle">{label(i.visit.projectKey)}</div>
      ) : null}
      <div className="mt-1 text-muted tabular-nums">
        {i.running} {i.running === 1 ? "agent" : "agents"} running
        {i.waiting > 0 ? ` \u00b7 ${i.waiting} waiting on you` : ""}
      </div>
    </div>
  );
});

export function Bars({
  ivs,
  view,
  className,
  style,
}: {
  ivs: Iv[];
  view: Iv;
  className: string;
  style?: React.CSSProperties;
}) {
  const span = view[1] - view[0];
  return (
    <>
      {ivs.map(([a, b]) => {
        if (b <= view[0] || a >= view[1]) return null;
        const lo = Math.max(a, view[0]);
        const hi = Math.min(b, view[1]);
        return (
          <span
            key={a}
            className={cn("absolute", className)}
            style={{
              left: `${((lo - view[0]) / span) * 100}%`,
              width: `max(2px, ${((hi - lo) / span) * 100}%)`,
              ...style,
            }}
          />
        );
      })}
    </>
  );
}

function Row({
  label,
  track,
  className,
  trackClassName,
  ...rest
}: {
  label: ReactNode;
  track: ReactNode;
  className?: string;
  trackClassName?: string;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("relative flex items-stretch", className)}
      style={{ paddingRight: PAD_R }}
      {...rest}
    >
      <div
        className="flex shrink-0 items-center gap-1.5 overflow-hidden pr-3 pl-4"
        style={{ width: GUTTER }}
      >
        {label}
      </div>
      <div className={cn("relative min-w-0 flex-1 overflow-hidden", trackClassName)}>{track}</div>
    </div>
  );
}

export function Grid({ ticks, view }: { ticks: { at: number }[]; view: Iv }) {
  return (
    <>
      {ticks.map((t) => (
        <span
          key={t.at}
          className="absolute inset-y-0 w-px bg-border"
          style={{ left: `${((t.at - view[0]) / (view[1] - view[0])) * 100}%` }}
        />
      ))}
    </>
  );
}

/**
 * One day, zoomable. On top, where your attention was and how many agents were running or waiting;
 * below, a lane per Pi session (or per project). Drag across it to measure a stretch of time.
 */
export function DayChart({
  model,
  lanes,
  sessionLanes,
  day,
  view,
  onView,
  selection,
  onSelection,
  visitId,
  onVisit,
  laneKey,
  onLane,
  color,
  label,
  sub,
}: {
  model: Model;
  lanes: Lane[];
  /** The sessions behind `lanes`, for counting agents and finding visits when lanes are projects. */
  sessionLanes: Lane[];
  day: Iv;
  view: Iv;
  onView: (view: Iv | null) => void;
  selection: Iv | null;
  onSelection: (iv: Iv | null) => void;
  visitId: string | null;
  onVisit: (v: Visit | null) => void;
  laneKey: string | null;
  onLane: (key: string | null) => void;
  color: (projectKey: string) => string;
  label: (projectKey: string) => string;
  sub: (lane: Lane) => string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const cross = useRef<HTMLSpanElement>(null);
  const band = useRef<HTMLSpanElement>(null);
  const cursor = useRef<CursorHandle>(null);
  const drag = useRef<{ t: number; x: number; moved: boolean; target: HTMLElement | null } | null>(
    null,
  );
  const [hot, setHot] = useState<string | null>(null);
  useFlip(root, lanes.map((l) => l.key).join("|"));
  const span = view[1] - view[0];
  const pct = (t: number) => ((t - view[0]) / span) * 100;
  const ticks = useMemo(() => ticksFor(view, day[0]), [view, day]);
  const keep = useMemo(() => new Set(lanes.map((l) => l.key)), [lanes]);
  const projectMode = lanes[0]?.key.startsWith("project:") ?? false;
  const laneOfVisit = (v: Visit) => (projectMode ? `project:${v.projectKey}` : v.laneKey);
  const visits = useMemo(
    () =>
      model.visits.filter(
        (v) =>
          v.to > view[0] &&
          v.from < view[1] &&
          keep.has(projectMode ? `project:${v.projectKey}` : v.laneKey),
      ),
    [model, view, keep, projectMode],
  );
  const steps = useMemo(() => concurrency(sessionLanes, view[0], view[1]), [sessionLanes, view]);
  const active = hot ?? laneKey;
  // A project pointed at in the panel beside the chart lights up its lanes and visits here.
  const hotProject = useTimeHover((h) => h.key);

  const geometry = () => {
    const el = root.current!;
    const r = el.getBoundingClientRect();
    const left = r.left + GUTTER;
    const width = el.clientWidth - GUTTER - PAD_R;
    return { left, width, r };
  };
  const timeAt = (clientX: number) => {
    const g = geometry();
    return view[0] + ((clientX - g.left) / g.width) * span;
  };

  // Pinch or Ctrl/Cmd-scroll zooms around the pointer; a sideways scroll pans.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const zoom = e.ctrlKey || e.metaKey;
      const pan = !zoom && Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (!zoom && !pan) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const width = el.clientWidth - GUTTER - PAD_R;
      const cur = view[1] - view[0];
      if (zoom) {
        const t = view[0] + ((e.clientX - r.left - GUTTER) / width) * cur;
        const next = Math.min(
          day[1] - day[0],
          Math.max(MIN_SPAN, cur * Math.exp(e.deltaY * 0.004)),
        );
        let a = t - ((t - view[0]) * next) / cur;
        a = Math.max(day[0], Math.min(day[1] - next, a));
        onView([a, a + next]);
      } else {
        const d = (e.deltaX / width) * cur;
        const a = Math.max(day[0], Math.min(day[1] - cur, view[0] + d));
        onView([a, a + cur]);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [view, day, onView]);

  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = geometry();
    const x = e.clientX - g.left;
    const inside = x >= 0 && x <= g.width;
    if (cross.current) {
      cross.current.style.display = inside ? "block" : "none";
      cross.current.style.transform = `translateX(${x}px)`;
    }
    if (inside) cursor.current?.show(e.clientX, e.clientY, timeAt(e.clientX));
    else cursor.current?.hide();
    if (drag.current && e.buttons === 0) cancelDrag();
    const d = drag.current;
    if (d && band.current) {
      if (Math.abs(e.clientX - d.x) > 4) d.moved = true;
      if (d.moved) {
        const a = Math.max(0, Math.min(x, d.x - g.left));
        const b = Math.min(g.width, Math.max(x, d.x - g.left));
        band.current.style.display = "block";
        band.current.style.left = `${a}px`;
        band.current.style.width = `${b - a}px`;
      }
    }
  };
  const cancelDrag = () => {
    drag.current = null;
    if (band.current) band.current.style.display = "none";
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const g = geometry();
    if (e.clientX < g.left) return;
    drag.current = {
      t: timeAt(e.clientX),
      x: e.clientX,
      moved: false,
      target: e.target as HTMLElement,
    };
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) {
      const t = Math.max(view[0], Math.min(view[1], timeAt(e.clientX)));
      const a = Math.max(view[0], Math.min(d.t, t));
      const b = Math.max(d.t, t);
      if (band.current) band.current.style.display = "none";
      onVisit(null);
      onSelection(b - a > 1000 ? [a, b] : null);
      return;
    }
    const id = d.target?.closest<HTMLElement>("[data-visit]")?.dataset.visit;
    const v = id ? model.visits.find((x) => x.id === id) : null;
    if (v) {
      onVisit(visitId === v.id ? null : v);
      return;
    }
    onVisit(null);
    onSelection(null);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a chart surface; every action it offers is also in the inspector and toolbar
    <div
      ref={root}
      className="relative h-full touch-pan-y overflow-x-hidden overflow-y-auto overscroll-contain select-none"
      onPointerMove={move}
      onPointerDown={down}
      onPointerUp={up}
      onPointerCancel={cancelDrag}
      onPointerLeave={() => {
        cancelDrag();
        if (cross.current) cross.current.style.display = "none";
        cursor.current?.hide();
        setHot(null);
      }}
      onDoubleClick={() => onView(null)}
    >
      <div
        className="pointer-events-none absolute inset-y-0 z-0"
        style={{ left: GUTTER, right: PAD_R }}
      >
        <Grid ticks={ticks} view={view} />
      </div>
      <div className="sticky top-0 z-20 border-b border-border bg-surface">
        <Row
          label={null}
          className="h-6"
          track={ticks.map((t) => (
            <span
              key={t.at}
              className="absolute top-1 -translate-x-1/2 text-[10px] whitespace-nowrap text-subtle tabular-nums"
              style={{ left: `${pct(t.at)}%` }}
            >
              {t.label}
            </span>
          ))}
        />
        <Row
          className="h-9"
          label={
            <span className="min-w-0">
              <span className="block text-[12.5px] font-semibold">You</span>
            </span>
          }
          track={
            <>
              <Grid ticks={ticks} view={view} />
              <Bars
                ivs={model.sittings}
                view={view}
                className="bottom-0.5 h-[3px] rounded-full bg-border-strong"
              />
              {model.bridges.map((b) =>
                b.to <= view[0] || b.from >= view[1] ? null : (
                  <span
                    key={b.from}
                    title="Bridged: between two visits"
                    className="absolute top-1.5 h-5 rounded-[3px] opacity-60"
                    style={{
                      left: `${pct(Math.max(b.from, view[0]))}%`,
                      width: `${pct(Math.min(b.to, view[1])) - pct(Math.max(b.from, view[0]))}%`,
                      background:
                        "repeating-linear-gradient(135deg, var(--pifi-border-strong) 0 1.5px, transparent 1.5px 5px)",
                    }}
                  />
                ),
              )}
              {visits.map((v) => {
                const lk = laneOfVisit(v);
                return (
                  <span
                    key={v.id}
                    data-visit={v.id}
                    onPointerEnter={() => setHot(lk)}
                    className={cn(
                      "absolute top-1.5 h-5 cursor-pointer rounded-[3px] transition-opacity",
                      (active && active !== lk) || (hotProject && hotProject !== v.projectKey)
                        ? "opacity-20"
                        : v.estimated
                          ? "opacity-55"
                          : "",
                      visitId === v.id && "ring-2 ring-text ring-offset-1 ring-offset-surface",
                    )}
                    style={{
                      left: `${pct(Math.max(v.from, view[0]))}%`,
                      width: `max(3px, ${pct(Math.min(v.to, view[1])) - pct(Math.max(v.from, view[0]))}%)`,
                      background: color(v.projectKey),
                    }}
                  />
                );
              })}
            </>
          }
        />
        <Row
          className="h-12"
          label={
            <span className="min-w-0 leading-tight">
              <span className="block text-[12.5px] font-semibold">Agents</span>
              <span className="block truncate text-[10.5px] text-subtle">
                up to {Math.max(0, ...steps.map((s) => s.running))} running,{" "}
                {Math.max(0, ...steps.map((s) => s.waiting))} waiting
              </span>
            </span>
          }
          track={
            <>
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
            </>
          }
        />
      </div>
      {lanes.map((l) => {
        const st = laneStats(l, view[0], view[1]);
        const c = color(l.projectKey);
        const dim = (active && active !== l.key) || (hotProject && hotProject !== l.projectKey);
        return (
          <Row
            key={l.key}
            data-lane={l.key}
            data-flip={l.key}
            onPointerEnter={() => setHot(l.key)}
            className={cn(
              "z-[1] h-[30px] border-b border-border/60 transition-opacity",
              dim && "opacity-35",
              laneKey === l.key ? "bg-accent-soft" : hot === l.key && "bg-surface-2",
            )}
            label={
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                title={`${l.title} \u00b7 ${sub(l)}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => onLane(laneKey === l.key ? null : l.key)}
              >
                <ProjectTile id={l.projectKey} name={label(l.projectKey)} />
                <span className="min-w-0 flex-1 truncate text-[12px]">{l.title}</span>
                <span className="shrink-0 text-[10.5px] text-subtle tabular-nums">
                  {st.attentionMs > 0 ? fmtHm(st.attentionMs) : ""}
                </span>
              </button>
            }
            track={
              <>
                {l.visits.map((v) =>
                  v.to <= view[0] || v.from >= view[1] ? null : (
                    <span
                      key={v.id}
                      data-visit={v.id}
                      title={v.estimated ? "You were here (estimated)" : "You were here"}
                      className={cn(
                        "absolute inset-y-0.5 cursor-pointer rounded-[3px] border-t-2",
                        v.estimated
                          ? "border-text/35 bg-text/[0.06]"
                          : "border-text bg-text/[0.12]",
                        visitId === v.id && "bg-accent/25 ring-1 ring-accent",
                      )}
                      style={{
                        left: `${pct(Math.max(v.from, view[0]))}%`,
                        width: `max(3px, ${pct(Math.min(v.to, view[1])) - pct(Math.max(v.from, view[0]))}%)`,
                      }}
                    />
                  ),
                )}
                <Bars
                  ivs={l.work}
                  view={view}
                  className="top-[10px] h-3 rounded-[3px]"
                  style={{ background: c, opacity: 0.4 }}
                />
                <Bars
                  ivs={l.runs}
                  view={view}
                  className="top-[10px] h-3 rounded-[3px]"
                  style={{ background: c }}
                />
                <Bars
                  ivs={l.waits}
                  view={view}
                  className="top-[14px] h-1 rounded-full"
                  style={{ background: INK.wait }}
                />
                <Bars
                  ivs={l.blocks}
                  view={view}
                  className="top-[13px] h-1.5 rounded-full"
                  style={{ background: INK.blocked }}
                />
              </>
            }
          />
        );
      })}
      {lanes.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted">Nothing recorded in this stretch.</p>
      ) : null}
      <div
        className="pointer-events-none absolute inset-y-0 z-30"
        style={{ left: GUTTER, right: PAD_R }}
      >
        {selection && selection[1] > view[0] && selection[0] < view[1] ? (
          <span
            className="absolute inset-y-0 border-x border-accent bg-accent/10"
            style={{
              left: `${pct(Math.max(selection[0], view[0]))}%`,
              width: `${pct(Math.min(selection[1], view[1])) - pct(Math.max(selection[0], view[0]))}%`,
            }}
          />
        ) : null}
        <span
          ref={band}
          className="absolute inset-y-0 hidden border-x border-accent bg-accent/10"
        />
        <span ref={cross} className="absolute inset-y-0 left-0 hidden w-px bg-text/50" />
      </div>
      <Cursor ref={cursor} model={model} lanes={sessionLanes} label={label} />
    </div>
  );
}
