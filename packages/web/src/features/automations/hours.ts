import type { Hours } from "@pifi/protocol";

/**
 * Hours as an editor holds them: stretches of the day, each on some days of the week, in one time
 * zone. The same model edits an automation's allowed hours and a project's publish hours.
 */
export interface DraftSpan {
  /** HH:MM. */
  start: string;
  /** HH:MM, or 24:00 for the end of the day. */
  end: string;
  /** 0 = Sunday to 6 = Saturday; empty (or all seven) for every day. */
  days: number[];
}

export const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export const defaultSpan = (): DraftSpan => ({ start: "23:00", end: "06:00", days: [] });

/** The editor's spans for stored hours (one default span when there are none). */
export function spansFromHours(hours: Hours | null | undefined): DraftSpan[] {
  if (!hours) return [defaultSpan()];
  return hours.spans.map((s) => ({ start: s.start, end: s.end, days: s.days ? [...s.days] : [] }));
}

/** The stored hours for a draft. */
export function hoursFromDraft(spans: readonly DraftSpan[], timezone: string): Hours {
  return {
    timezone: timezone.trim(),
    spans: spans.map((s) => {
      const days = [...new Set(s.days)].sort((a, b) => a - b);
      return {
        ...(days.length > 0 && days.length < 7 ? { days } : {}),
        start: s.start,
        end: s.end,
      };
    }),
  };
}

/** What is wrong with each span, keyed `<index>.start` or `<index>.end`. */
export function spanProblems(spans: readonly DraftSpan[]): Record<string, string> {
  const out: Record<string, string> = {};
  spans.forEach((s, i) => {
    if (!HHMM.test(s.start)) out[`${i}.start`] = "Choose a start time";
    if (!HHMM.test(s.end) && s.end !== "24:00") out[`${i}.end`] = "Choose an end time";
    else if (s.start === s.end) out[`${i}.end`] = "Start and end must differ";
  });
  return out;
}

/** Monday first: [day number (0 = Sunday), short label, full name]. */
export const WEEKDAYS: [number, string, string][] = [
  [1, "Mon", "Monday"],
  [2, "Tue", "Tuesday"],
  [3, "Wed", "Wednesday"],
  [4, "Thu", "Thursday"],
  [5, "Fri", "Friday"],
  [6, "Sat", "Saturday"],
  [0, "Sun", "Sunday"],
];
