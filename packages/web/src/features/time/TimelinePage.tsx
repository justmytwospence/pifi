import type { LedgerTimeline } from "@pifi/protocol";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { Button, SegmentedControl, Select, Switch } from "../../components/ui";
import { useTimeline } from "./api";
import { groupColor } from "./colors";
import { Gate } from "./Gate";
import { useTimeHover } from "./hover";
import { dayKey, dayRange } from "./range";
import { clock, DayChart } from "./timeline/DayChart";
import { Dial } from "./timeline/Dial";
import { Inspector } from "./timeline/Inspector";
import {
  activeWindow,
  buildModel,
  type Iv,
  type Lane,
  lanesIn,
  projectLanes,
  type SortBy,
  sortLanes,
  type Visit,
  windowStats,
} from "./timeline/model";
import { WeekStrip } from "./timeline/WeekStrip";
import { INK, Key } from "./ui";
import { type TimeState, useGroupLabel, useHostName } from "./useTime";

type Mode = "sessions" | "projects";

/**
 * Timeline: the week as a strip of days, and one day in full. Everything on it is computed in the
 * browser from one request, so regrouping, filtering, zooming and measuring a stretch are instant.
 */
export function TimelinePage({ time }: { time: TimeState }) {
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
  const hoverProject = useTimeHover((h) => h.key);
  const setHoverProject = useTimeHover((h) => h.set);
  const color = useCallback((key: string) => groupColor(key, label(key)), [label]);
  const [mode, setMode] = useState<Mode>("sessions");
  const [sort, setSort] = useState<SortBy>("time");
  const [subagents, setSubagents] = useState(false);
  const [onlyVisited, setOnlyVisited] = useState(false);
  const key = dayKey(time.day);
  // Zoom, selection and picks belong to one day; a new day starts clean.
  const [ui, setUi] = useState<{
    day: string;
    view: Iv | null;
    selection: Iv | null;
    visit: string | null;
    lane: string | null;
  }>({ day: key, view: null, selection: null, visit: null, lane: null });
  const st =
    ui.day === key ? ui : { day: key, view: null, selection: null, visit: null, lane: null };
  const patch = (p: Partial<typeof st>) => setUi({ ...st, ...p });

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
    () => ({ project: time.project, subagents, onlyVisited }),
    [time.project, subagents, onlyVisited],
  );
  const weekLanes = useMemo(() => lanesIn(model, model.from, model.to, slice), [model, slice]);
  const dayLanes = useMemo(() => lanesIn(model, day[0], day[1], slice), [model, day, slice]);
  const fit = useMemo(() => activeWindow(model, dayLanes, day[0], day[1]), [model, dayLanes, day]);
  const view = st.view ?? fit;
  const shown = useMemo(() => {
    const inView = lanesIn(model, view[0], view[1], slice);
    const lanes = mode === "projects" ? projectLanes(inView, label) : inView;
    return sortLanes(lanes, sort, view[0], view[1]);
  }, [model, view, slice, mode, sort, label]);
  // Stats always count sessions, whatever the lanes are grouped by.
  const sessionLanes = useMemo(() => lanesIn(model, view[0], view[1], slice), [model, view, slice]);
  const visit: Visit | null = st.visit
    ? (model.visits.find((v) => v.id === st.visit) ?? null)
    : null;
  const win: Iv = st.selection ?? (visit ? [visit.from, visit.to] : view);
  const stats = useMemo(
    () => windowStats(model, sessionLanes, win[0], win[1]),
    [model, sessionLanes, win],
  );
  const lane: Lane | null = st.lane ? (shown.find((l) => l.key === st.lane) ?? null) : null;
  const selectedDay = days.findIndex(([a]) => a === day[0]);
  const setParams = time.set;
  const pickDay = useCallback(
    (i: number, window?: Iv) => {
      const k = dayKey(new Date(days[i]![0]));
      setParams({ day: k });
      setUi({ day: k, view: window ?? null, selection: null, visit: null, lane: null });
    },
    [days, setParams],
  );
  const today = dayKey(new Date()) === key;
  const step = (by: number) =>
    time.set({
      day: dayKey(new Date(time.day.getFullYear(), time.day.getMonth(), time.day.getDate() + by)),
    });
  const title = st.selection
    ? "Selected stretch"
    : visit
      ? "Visit"
      : time.day.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });

  return (
    <div className="flex min-h-0 flex-1 flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2">
          <div className="inline-flex items-center gap-1">
            <Button variant="ghost" size="sm" aria-label="Previous day" onClick={() => step(-1)}>
              <ChevronLeft className="size-4" />
            </Button>
            <span className="min-w-32 text-center text-[13px] font-semibold">
              {time.day.toLocaleDateString("en-US", {
                weekday: "short",
                month: "short",
                day: "numeric",
              })}
            </span>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Next day"
              disabled={today}
              onClick={() => step(1)}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
          <SegmentedControl<Mode>
            label="Lanes"
            value={mode}
            onChange={(m) => {
              setMode(m);
              patch({ lane: null });
            }}
            options={[
              { value: "sessions", label: "Sessions" },
              { value: "projects", label: "Projects" },
            ]}
          />
          <Select
            chip="Sort"
            width="auto"
            aria-label="Sort lanes"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortBy)}
          >
            <option value="time">First active</option>
            <option value="attention">Your attention</option>
            <option value="agents">Agent time</option>
            <option value="waiting">Waiting on you</option>
          </Select>
          <Switch
            checked={onlyVisited}
            onChange={setOnlyVisited}
            label="Only sessions you visited"
            onText="Visited only"
            offText="Visited only"
          />
          <Switch
            checked={subagents}
            onChange={setSubagents}
            label="Show subagents"
            onText="Subagents"
            offText="Subagents"
          />
          {st.view ? (
            <Button
              variant="secondary"
              size="sm"
              className="ml-auto"
              onClick={() => patch({ view: null })}
            >
              Fit day
            </Button>
          ) : null}
        </div>
        <WeekStrip
          model={model}
          lanes={weekLanes}
          days={days}
          selected={selectedDay}
          view={view}
          color={color}
          onPick={pickDay}
        />
        <div className="min-h-0 flex-1">
          <DayChart
            model={model}
            lanes={shown}
            sessionLanes={sessionLanes}
            day={day}
            view={view}
            onView={(v) => patch({ view: v })}
            selection={st.selection}
            onSelection={(selection) => patch({ selection, visit: null })}
            visitId={st.visit}
            onVisit={(v) => patch({ visit: v?.id ?? null, selection: null })}
            laneKey={st.lane}
            onLane={(k) => patch({ lane: k })}
            color={color}
            label={label}
            sub={(l) =>
              l.sessions > 1 ? `${l.sessions} sessions` : l.hostId ? hostName(l.hostId) : ""
            }
          />
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-1.5 text-[11.5px] text-subtle">
          <Key color={INK.agents}>Agent running</Key>
          <Key color={INK.wait}>Waiting on you</Key>
          <Key color={INK.blocked}>Blocked on a dialog</Key>
          <Key color="color-mix(in oklab, var(--pifi-text) 22%, transparent)">You were there</Key>
          <span className="ml-auto">
            Drag to measure a stretch · pinch or Ctrl/Cmd-scroll to zoom · double-click to fit ·{" "}
            {clock(view[0])} to {clock(view[1])}
          </span>
        </div>
      </div>
      <aside
        aria-label="Details"
        className="flex min-h-0 w-[320px] shrink-0 flex-col border-l border-border"
      >
        <div className="relative h-[300px] shrink-0 border-b border-border p-2">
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
          <Dial
            model={model}
            lanes={weekLanes}
            days={days}
            selected={selectedDay}
            single={time.dialDay}
            color={color}
            label={label}
            onPick={pickDay}
          />
        </div>
        <div className="min-h-0 flex-1">
          <Inspector
            title={title}
            window={win}
            stats={stats}
            visit={
              visit
                ? { v: visit, lane: model.lanes.find((l) => l.key === visit.laneKey) ?? null }
                : null
            }
            lane={lane}
            selection={st.selection !== null || visit !== null}
            color={color}
            label={label}
            hostName={hostName}
            project={time.project}
            onProject={time.focus}
            hoveredProject={hoverProject}
            onHoverProject={setHoverProject}
            onClear={() => patch({ selection: null, visit: null })}
            onZoom={() => {
              const pad = Math.max(60_000, (win[1] - win[0]) * 0.15);
              patch({ view: [Math.max(day[0], win[0] - pad), Math.min(day[1], win[1] + pad)] });
            }}
          />
        </div>
      </aside>
    </div>
  );
}
