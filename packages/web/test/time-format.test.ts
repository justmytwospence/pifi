import { describe, expect, it } from "vitest";
import {
  fmtDelta,
  fmtHm,
  fmtLeverage,
  fmtPct,
  fmtTokens,
  fmtUsd,
  fmtX,
  ratio,
} from "../src/features/time/format";

describe("time formatters", () => {
  it("formats durations", () => {
    expect(fmtHm(0)).toBe("0m");
    expect(fmtHm(12_000)).toBe("12s");
    expect(fmtHm(285_000)).toBe("4m 45s");
    expect(fmtHm(45 * 60_000)).toBe("45m");
    expect(fmtHm((21 * 60 + 40) * 60_000)).toBe("21h 40m");
    expect(fmtHm((2 * 60 + 5) * 60_000)).toBe("2h 05m");
  });
  it("formats money", () => {
    expect(fmtUsd(412.3)).toBe("$412");
    expect(fmtUsd(6.1)).toBe("$6.10");
    expect(fmtUsd(0)).toBe("$0.00");
  });
  it("formats tokens, ratios and percentages", () => {
    expect(fmtTokens(1_840_000_000)).toBe("1.84B");
    expect(fmtTokens(62_400_000)).toBe("62.4M");
    expect(fmtTokens(12_300)).toBe("12.3k");
    expect(fmtTokens(850)).toBe("850");
    expect(fmtX(4.44)).toBe("4.4\u00d7");
    expect(fmtPct(0.376)).toBe("38%");
    expect(ratio(1, 0)).toBe(0);
  });
  it("signs a delta", () => {
    expect(fmtDelta(3_600_000, 0)).toBe("+1h 00m");
    expect(fmtDelta(0, 3_600_000)).toBe("\u22121h 00m");
    expect(fmtDelta(0, 0)).toBeNull();
  });

  it("shows no leverage when there was no attention to divide by", () => {
    expect(fmtLeverage(3_600_000, 0)).toBe("\u2013");
    expect(fmtLeverage(9_000_000, 3_600_000)).toBe("2.5\u00d7");
  });
});
