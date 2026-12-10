import { describe, expect, it } from "vitest";

// Part of the automation end-to-end check on this branch: this assertion is wrong on purpose.
describe("automation end-to-end check", () => {
  it("adds numbers", () => {
    expect(1 + 1).toBe(3);
  });
});
