import type { RangeKind } from "./range";

/** Axis labels for the buckets of a range, and how many to skip between labels. */
export function bucketLabels(
  kind: RangeKind,
  buckets: { from: string }[],
): { labels: string[]; every: number; until: number } {
  const now = Date.now();
  const labels = buckets.map((b) => {
    const d = new Date(b.from);
    if (kind === "day") return d.toLocaleTimeString("en-US", { hour: "numeric" });
    if (kind === "week") return d.toLocaleDateString("en-US", { weekday: "short" });
    // A rolling month crosses a month end: name the month where it turns.
    return d.getDate() === 1
      ? d.toLocaleDateString("en-US", { month: "short" })
      : String(d.getDate());
  });
  const future = buckets.findIndex((b) => Date.parse(b.from) > now);
  return {
    labels,
    every: kind === "week" ? 1 : 3,
    until: future < 0 ? buckets.length : future,
  };
}

/** The full name of one bucket, for a tooltip. */
export function bucketTitle(kind: RangeKind, from: string): string {
  const d = new Date(from);
  if (kind === "day") {
    return `${d.toLocaleTimeString("en-US", { hour: "numeric" })} \u2013 ${new Date(d.getTime() + 3_600_000).toLocaleTimeString("en-US", { hour: "numeric" })}`;
  }
  return d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
}
