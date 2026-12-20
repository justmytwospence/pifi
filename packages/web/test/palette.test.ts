import { describe, expect, it } from "vitest";
import { toHex8 } from "../src/native/palette";

describe("toHex8", () => {
  it("reads rgb() and rgba()", () => {
    expect(toHex8("rgb(247, 247, 248)")).toBe("#f7f7f8ff");
    expect(toHex8("rgba(15, 23, 42, 0.4)")).toBe("#0f172a66");
    expect(toHex8("rgb(0 0 0 / 55%)")).toBe("#0000008c");
  });
  it("reads color(srgb …)", () => {
    expect(toHex8("color(srgb 1 0.5 0)")).toBe("#ff8000ff");
    expect(toHex8("color(srgb 0 0 0 / 0.5)")).toBe("#00000080");
  });
  it("is null for what it cannot read", () => {
    expect(toHex8("oklch(0.5 0.1 200)")).toBeNull();
    expect(toHex8("")).toBeNull();
  });
});
