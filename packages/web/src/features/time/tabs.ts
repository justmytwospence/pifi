import type { RangeKind } from "./range";

export const TABS = [
  { value: "overview", label: "Overview" },
  { value: "timeline", label: "Timeline" },
  { value: "efficiency", label: "Efficiency" },
  { value: "cost", label: "Cost" },
] as const;
export type Tab = (typeof TABS)[number]["value"];
export const RANGE_LABELS: Record<RangeKind, string> = {
  day: "Day",
  week: "7 days",
  month: "30 days",
};
/** The same ranges where there is no room for the words. */
export const RANGE_SHORT: Record<RangeKind, string> = { day: "Day", week: "7d", month: "30d" };
