import { describe, expect, it } from "vitest";
import {
  boundsFor,
  dayKey,
  dayRange,
  isCurrent,
  label,
  parseDay,
  shift,
  stripFor,
} from "../src/features/time/range";

describe("time ranges", () => {
  it("rolls a week: the seven days ending on the anchor", () => {
    const b = boundsFor("week", new Date(2026, 11, 8, 15)); // Tue Dec 8 2026, mid-afternoon
    expect(b).toHaveLength(8);
    expect(dayKey(b[0]!)).toBe("2026-12-02");
    expect(dayKey(b[6]!)).toBe("2026-12-08");
    expect(dayKey(b[7]!)).toBe("2026-12-09");
  });

  it("rolls a month: the thirty days ending on the anchor", () => {
    const b = boundsFor("month", new Date(2026, 11, 8));
    expect(b).toHaveLength(31);
    expect(dayKey(b[0]!)).toBe("2026-11-09");
    expect(dayKey(b[30]!)).toBe("2026-12-09");
  });

  it("has hourly bounds for a day, one fewer or more on a DST change", () => {
    expect(boundsFor("day", new Date(2026, 5, 10))).toHaveLength(25);
    expect([24, 25, 26]).toContain(boundsFor("day", new Date(2026, 2, 8)).length);
  });

  it("steps by the range's length and never past today", () => {
    const now = new Date(2026, 11, 8, 10);
    expect(dayKey(shift("day", new Date(2026, 0, 1), -1, now))).toBe("2025-12-31");
    expect(dayKey(shift("week", new Date(2026, 11, 8), -1, now))).toBe("2026-12-01");
    expect(dayKey(shift("month", new Date(2026, 11, 8), -1, now))).toBe("2026-11-08");
    expect(dayKey(shift("week", new Date(2026, 11, 5), 1, now))).toBe("2026-12-08");
    expect(dayKey(shift("week", new Date(2026, 10, 1), 1, now))).toBe("2026-11-08");
    expect(isCurrent("week", new Date(2026, 11, 8), now)).toBe(true);
    expect(isCurrent("week", new Date(2026, 11, 1), now)).toBe(false);
  });

  it("keeps the Timeline's strip still while the day is inside it, and slides it otherwise", () => {
    const anchor = new Date(2026, 11, 8);
    expect(dayKey(stripFor(new Date(2026, 11, 4), anchor)[7]!)).toBe("2026-12-09");
    expect(dayKey(stripFor(new Date(2026, 11, 2), anchor)[0]!)).toBe("2026-12-02");
    const slid = stripFor(new Date(2026, 11, 1), anchor);
    expect(dayKey(slid[0]!)).toBe("2026-11-25");
    expect(dayKey(slid[6]!)).toBe("2026-12-01");
  });

  it("parses and labels", () => {
    expect(parseDay("2026-12-04")?.getDate()).toBe(4);
    expect(parseDay("nope")).toBeNull();
    expect(label("week", new Date(2026, 11, 8))).toBe("Dec 2 \u2013 8");
    expect(label("week", new Date(2026, 11, 3))).toBe("Nov 27 \u2013 Dec 3");
    expect(label("month", new Date(2026, 11, 8))).toBe("Nov 9 \u2013 Dec 8");
    const [a, b] = dayRange(new Date(2026, 11, 4, 15));
    expect(b.getTime() - a.getTime()).toBe(86_400_000);
  });
});
