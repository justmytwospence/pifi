import { describe, expect, it } from "vitest";
import { imageOf } from "../src/features/code/imageRoute";

const ref = {
  sha256: "a".repeat(64),
  mimeType: "image/png",
  bytes: 10,
  width: 4,
  height: 3,
};

describe("imageOf", () => {
  it("reads a valid ref", () => {
    expect(imageOf({ syImage: ref })).toEqual(ref);
  });
  it("is null for anything else", () => {
    expect(imageOf(null)).toBeNull();
    expect(imageOf("x")).toBeNull();
    expect(imageOf({})).toBeNull();
    expect(imageOf({ syImage: { ...ref, sha256: "nope" } })).toBeNull();
  });
});
