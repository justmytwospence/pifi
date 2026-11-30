import { describe, expect, it } from "vitest";
import { parseDays } from "../src/features/settings/SessionsSection";

describe("parseDays", () => {
  it("accepts whole days from 0 to 365", () => {
    expect(parseDays("0")).toBe(0);
    expect(parseDays(" 7 ")).toBe(7);
    expect(parseDays("365")).toBe(365);
    for (const bad of ["", "-1", "366", "1.5", "x"]) expect(parseDays(bad)).toBeNull();
  });
});
