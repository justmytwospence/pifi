import { describe, expect, it } from "vitest";
import { parseDays, parseMinutes } from "../src/features/settings/SessionsSection";

describe("parseDays", () => {
  it("accepts whole days from 0 to 365", () => {
    expect(parseDays("0")).toBe(0);
    expect(parseDays(" 7 ")).toBe(7);
    expect(parseDays("365")).toBe(365);
    for (const bad of ["", "-1", "366", "1.5", "x"]) expect(parseDays(bad)).toBeNull();
  });
});

describe("parseMinutes", () => {
  it("accepts whole minutes from 0 to a week", () => {
    expect(parseMinutes("0")).toBe(0);
    expect(parseMinutes(" 60 ")).toBe(60);
    expect(parseMinutes("10080")).toBe(10080);
    for (const bad of ["", "-1", "10081", "1.5", "x"]) expect(parseMinutes(bad)).toBeNull();
  });
});
