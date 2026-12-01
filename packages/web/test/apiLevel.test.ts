import { describe, expect, it } from "vitest";
import { apiMismatch } from "../src/sync/apiLevel";

describe("apiMismatch", () => {
  it("is null when the levels agree", () => {
    expect(apiMismatch(3, 1, 3)).toBeNull();
  });

  it("is null when the backend is newer but still serves this web app", () => {
    expect(apiMismatch(5, 2, 3)).toBeNull();
  });

  it("flags a web app older than the backend's minimum", () => {
    expect(apiMismatch(5, 4, 3)).toBe("web_too_old");
  });

  it("flags a backend older than the web app, and one that reports no level", () => {
    expect(apiMismatch(2, 1, 3)).toBe("backend_too_old");
    expect(apiMismatch(undefined, undefined, 1)).toBe("backend_too_old");
  });
});
