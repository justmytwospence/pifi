/** Date ranges of the Time page, in the browser's time zone. The coordinator only sees instants. */
export type RangeKind = "day" | "week" | "month";

export const RANGES: RangeKind[] = ["day", "week", "month"];
const HOUR = 3_600_000;

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** `YYYY-MM-DD` of a local date. */
export function dayKey(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** A local date from `YYYY-MM-DD`, or null when malformed. */
export function parseDay(s: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? "");
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** How many days a rolling range covers. */
export const RANGE_DAYS: Record<RangeKind, number> = { day: 1, week: 7, month: 30 };

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/**
 * Boundaries of the range's buckets. Ranges roll: a week is the seven days that end on `anchor`
 * and a month the thirty, so the current one is never mostly empty. A day's buckets are its hours.
 */
export function boundsFor(kind: RangeKind, anchor: Date): Date[] {
  const last = startOfDay(anchor);
  if (kind === "day") {
    const end = addDays(last, 1);
    const out: Date[] = [];
    for (let t = last.getTime(); t < end.getTime(); t += HOUR) out.push(new Date(t));
    out.push(end);
    return out;
  }
  const days = RANGE_DAYS[kind];
  return Array.from({ length: days + 1 }, (_, i) => addDays(last, i - days + 1));
}

/** The range one step earlier or later; a later one never ends after today. */
export function shift(kind: RangeKind, anchor: Date, by: 1 | -1, now = new Date()): Date {
  const next = addDays(startOfDay(anchor), by * RANGE_DAYS[kind]);
  const today = startOfDay(now);
  return next.getTime() > today.getTime() ? today : next;
}

/**
 * The seven days the Timeline's strip shows: those ending on `anchor` while `day` is among them,
 * else those ending on `day`, so stepping back past the strip slides it.
 */
export function stripFor(day: Date, anchor: Date): Date[] {
  const d = startOfDay(day).getTime();
  const end = startOfDay(anchor);
  const inside = d <= end.getTime() && d > addDays(end, -7).getTime();
  return boundsFor("week", inside ? end : day);
}

const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-US", o);

export function label(kind: RangeKind, anchor: Date): string {
  if (kind === "day") return fmt(anchor, { weekday: "short", month: "short", day: "numeric" });
  const b = boundsFor(kind, anchor);
  const a = b[0]!;
  const z = startOfDay(anchor);
  return a.getMonth() === z.getMonth()
    ? `${fmt(a, { month: "short", day: "numeric" })} \u2013 ${z.getDate()}`
    : `${fmt(a, { month: "short", day: "numeric" })} \u2013 ${fmt(z, { month: "short", day: "numeric" })}`;
}

/** The [start, end) instants of a local day. */
export function dayRange(day: Date): [Date, Date] {
  const s = startOfDay(day);
  return [s, new Date(s.getFullYear(), s.getMonth(), s.getDate() + 1)];
}

/** Whether the range holds today (or later), so a next step would show nothing yet. */
export function isCurrent(kind: RangeKind, anchor: Date, now = new Date()): boolean {
  const b = boundsFor(kind, anchor);
  return now.getTime() < b[b.length - 1]!.getTime();
}
