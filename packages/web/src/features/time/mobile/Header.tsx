import { ChevronLeft, ChevronRight, SlidersHorizontal, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  ChipTabs,
  IconButton,
  Screen,
  SegmentedControl,
  Sheet,
  SwitchRow,
} from "../../../components/ui";
import { ScopeSelect } from "../../scopes/ScopeSelect";
import { dayKey, isCurrent, label, RANGES, type RangeKind, shift } from "../range";
import { RANGE_LABELS, RANGE_SHORT, TABS, type Tab } from "../tabs";
import { ProjectTile } from "../ui";
import { type TimeState, useGroupLabel } from "../useTime";

/** The Time page's controls on a phone: the views, the range, and the rest behind View options. */
export function MobileTimeScreen({
  time,
  tab,
  onTab,
  children,
}: {
  children: ReactNode;
  time: TimeState;
  tab: Tab;
  onTab: (tab: Tab) => void;
}) {
  const [options, setOptions] = useState(false);
  const projectLabel = useGroupLabel();
  const timeline = tab === "timeline";
  const set = (time.scopeId ? 1 : 0) + (!timeline && !time.estimated ? 1 : 0);
  const atEnd = timeline
    ? dayKey(new Date()) === dayKey(time.day)
    : isCurrent(time.kind, time.anchor);
  const text = timeline
    ? time.day.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })
    : label(time.kind, time.anchor);
  const step = (by: 1 | -1) =>
    timeline
      ? time.set({
          day: dayKey(
            new Date(time.day.getFullYear(), time.day.getMonth(), time.day.getDate() + by),
          ),
        })
      : time.set({ d: dayKey(shift(time.kind, time.anchor, by)), day: null });
  return (
    <>
      <Screen
        largeTitle
        testId="time"
        title="Time"
        actions={[
          ...(time.project
            ? [
                {
                  id: "project",
                  label: `Stop focusing on ${projectLabel(time.project)}`,
                  node: (
                    <button
                      type="button"
                      onClick={() => time.focus(null)}
                      aria-label={`Stop focusing on ${projectLabel(time.project)}`}
                      className="pifi-glass inline-flex h-control max-w-44 min-w-0 items-center gap-1.5 rounded-full pr-2.5 pl-2.5 text-[13px]"
                    >
                      <ProjectTile id={time.project} name={projectLabel(time.project)} />
                      <span className="truncate">{projectLabel(time.project)}</span>
                      <X className="size-3.5 shrink-0 text-muted" />
                    </button>
                  ),
                },
              ]
            : []),
          {
            id: "view",
            label: set ? `View options, ${set} set` : "View options",
            icon: <SlidersHorizontal />,
            symbol: "slider.horizontal.3",
            badge: set > 0,
            onPress: () => setOptions(true),
          },
        ]}
        subheader={
          <div className="px-screen">
            <ChipTabs<Tab>
              label="Time pages"
              options={[...TABS]}
              value={tab}
              onChange={onTab}
              className="pb-1"
            />
            <div className="flex min-h-11 min-w-0 items-center gap-2 pt-1 pb-1">
              {timeline ? null : (
                <SegmentedControl<RangeKind>
                  label="Range"
                  value={time.kind}
                  onChange={(r) => time.set({ r, d: null, day: null })}
                  options={RANGES.map((r) => ({
                    value: r,
                    label: RANGE_SHORT[r],
                    title: RANGE_LABELS[r],
                  }))}
                />
              )}
              <div className="flex min-w-0 flex-1 items-center">
                <IconButton
                  label={timeline ? "Previous day" : "Previous"}
                  icon={<ChevronLeft className="size-4" />}
                  onClick={() => step(-1)}
                />
                <span className="min-w-0 flex-1 truncate text-center text-[13px] font-semibold tabular-nums">
                  {text}
                </span>
                <IconButton
                  label={timeline ? "Next day" : "Next"}
                  disabled={atEnd}
                  icon={<ChevronRight className="size-4" />}
                  onClick={() => step(1)}
                />
              </div>
            </div>
          </div>
        }
      >
        {children}
      </Screen>
      <Sheet open={options} onClose={() => setOptions(false)} title="View options">
        <div className="flex flex-col gap-4 pb-2">
          <ScopeSelect allLabel="All work" labelVisible />
          {timeline ? null : (
            <SwitchRow
              checked={time.estimated}
              onChange={(v) => time.set({ e: v ? null : "0" })}
              label="Count estimated attention"
              description="A prompt with no measured visit just before it is credited up to 5 minutes of attention."
            />
          )}
        </div>
      </Sheet>
    </>
  );
}
