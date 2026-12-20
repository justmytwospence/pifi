import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useMemo } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router";
import { useBreakpoint } from "../../app/useBreakpoint";
import { Button, ChipTabs, SegmentedControl, Switch } from "../../components/ui";
import { useSyncStore } from "../../sync/store";
import { ScopeSelect } from "../scopes/ScopeSelect";
import { usePrefetchTime } from "./api";
import { Breakdown } from "./Breakdown";
import { setGroupOrder } from "./colors";
import { Efficiency } from "./Efficiency";
import { useTimeHover } from "./hover";
import { CostMobile } from "./mobile/CostMobile";
import { EfficiencyMobile } from "./mobile/EfficiencyMobile";
import { MobileTimeScreen } from "./mobile/Header";
import { OverviewMobile } from "./mobile/OverviewMobile";
import { TimelineMobile } from "./mobile/TimelineMobile";
import { dayKey, isCurrent, label, RANGES, type RangeKind, shift } from "./range";
import { TimelinePage } from "./TimelinePage";
import { RANGE_LABELS, TABS, type Tab } from "./tabs";
import { ProjectTile } from "./ui";
import { useGroupLabel, useTimeState } from "./useTime";

/** The old Cost page is the Breakdown measured in cost and grouped by model. */
function CostRedirect() {
  const { search } = useLocation();
  const q = new URLSearchParams(search);
  q.set("by", "cost");
  q.set("g", "model");
  return <Navigate to={{ pathname: "/time/breakdown", search: `?${q}` }} replace />;
}

/**
 * Time: where your attention, your agents' time and the model spend went. Three pages on one
 * surface; the range, scope and focused project live in the URL (docs/time.md).
 */
export default function TimeView() {
  const time = useTimeState();
  usePrefetchTime(time);
  const mobile = useBreakpoint() === "mobile";
  const navigate = useNavigate();
  const location = useLocation();
  const projectLabel = useGroupLabel();
  const clearHover = useTimeHover((h) => h.set);
  const projects = useSyncStore((s) => s.projects);
  // Colors follow the order projects were added in, so a new project never recolors the others.
  useMemo(() => {
    setGroupOrder(
      Object.values(projects)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        .map((p) => p.id),
    );
  }, [projects]);
  const tab: Tab =
    TABS.find((t) => location.pathname.startsWith(`/time/${t.value}`))?.value ?? "breakdown";
  // A highlight belongs to the page it was made on.
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear on every page change
  useEffect(() => clearHover(null), [tab, clearHover]);
  const go = (id: Tab) => navigate({ pathname: `/time/${id}`, search: location.search });
  const current = isCurrent(time.kind, time.anchor);
  const to = (pathname: string) => ({ pathname, search: location.search });
  if (mobile)
    return (
      <MobileTimeScreen time={time} tab={tab} onTab={go}>
        <Routes>
          <Route index element={<Navigate to={to("breakdown")} replace />} />
          <Route
            path="breakdown"
            element={
              <>
                <OverviewMobile time={time} />
                <CostMobile time={time} />
              </>
            }
          />
          <Route path="overview" element={<Navigate to={to("/time/breakdown")} replace />} />
          <Route path="timeline" element={<TimelineMobile time={time} />} />
          <Route path="efficiency" element={<EfficiencyMobile time={time} />} />
          <Route path="cost" element={<CostRedirect />} />
          <Route path="*" element={<Navigate to={to("/time/breakdown")} replace />} />
        </Routes>
      </MobileTimeScreen>
    );
  return (
    <div data-testid="time" className="absolute inset-0 flex min-w-0 flex-col">
      <header className="flex min-h-[61px] min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2.5">
        <h1 className="text-lg font-semibold">Time</h1>
        <ChipTabs<Tab> label="Time pages" options={[...TABS]} value={tab} onChange={go} />
        {time.project ? (
          <button
            type="button"
            onClick={() => time.focus(null)}
            title="Stop focusing on this project"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-surface-2 pr-2 pl-2.5 text-[13px] hover:border-border-strong"
          >
            <ProjectTile id={time.project} name={projectLabel(time.project)} />
            {projectLabel(time.project)}
            <X className="size-3.5 text-muted" />
          </button>
        ) : null}
        <div className="flex-1" />
        {tab === "timeline" ? null : (
          <>
            <SegmentedControl<RangeKind>
              label="Range"
              value={time.kind}
              onChange={(r) => time.set({ r, d: null, day: null })}
              options={RANGES.map((r) => ({ value: r, label: RANGE_LABELS[r] }))}
            />
            <div className="inline-flex items-center gap-0.5">
              <Button
                variant="ghost"
                size="sm"
                aria-label="Previous"
                onClick={() =>
                  time.set({ d: dayKey(shift(time.kind, time.anchor, -1)), day: null })
                }
              >
                <ChevronLeft className="size-4" />
              </Button>
              <span className="min-w-28 text-center text-[13px] font-semibold tabular-nums">
                {label(time.kind, time.anchor)}
              </span>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Next"
                disabled={current}
                onClick={() => time.set({ d: dayKey(shift(time.kind, time.anchor, 1)), day: null })}
              >
                <ChevronRight className="size-4" />
              </Button>
            </div>
          </>
        )}
        <ScopeSelect allLabel="All work" />
        {tab === "timeline" ? null : (
          <Switch
            checked={time.estimated}
            onChange={(v) => time.set({ e: v ? null : "0" })}
            label="Count estimated attention"
            onText="With estimates"
            offText="Measured only"
          />
        )}
      </header>

      <Routes>
        <Route index element={<Navigate to={to("breakdown")} replace />} />
        <Route path="breakdown" element={<Breakdown time={time} />} />
        <Route path="overview" element={<Navigate to={to("/time/breakdown")} replace />} />
        <Route path="timeline" element={<TimelinePage time={time} />} />
        <Route path="efficiency" element={<Efficiency time={time} />} />
        <Route path="cost" element={<CostRedirect />} />
        <Route path="*" element={<Navigate to={to("/time/breakdown")} replace />} />
      </Routes>
    </div>
  );
}
