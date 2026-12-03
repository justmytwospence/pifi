import { describe, expect, it } from "vitest";
import { RESUME_RELOAD_WINDOW_MS, shouldReloadForUpdate } from "../src/app/appUpdate";

describe("shouldReloadForUpdate", () => {
  it("reloads while the app is hidden", () => {
    expect(shouldReloadForUpdate(true, null, 1_000)).toBe(true);
  });

  it("reloads just after the app returns to the foreground", () => {
    expect(shouldReloadForUpdate(false, 1_000, 1_000 + RESUME_RELOAD_WINDOW_MS - 1)).toBe(true);
  });

  it("waits while the app is in use", () => {
    expect(shouldReloadForUpdate(false, 1_000, 1_000 + RESUME_RELOAD_WINDOW_MS)).toBe(false);
    expect(shouldReloadForUpdate(false, null, 1_000)).toBe(false);
  });
});
