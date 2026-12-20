// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { haptic } from "../src/lib/haptics";

afterEach(() => {
  delete document.documentElement.dataset.platform;
  delete (window as unknown as { webkit?: unknown }).webkit;
  vi.restoreAllMocks();
});

describe("haptic", () => {
  it("asks the app for its own feedback", () => {
    document.documentElement.dataset.platform = "ios";
    const postMessage = vi.fn(async () => null);
    (window as unknown as { webkit: unknown }).webkit = {
      messageHandlers: { pifi: { postMessage } },
    };
    haptic("success");
    expect(postMessage).toHaveBeenCalledWith({ type: "haptic", kind: "success" });
  });

  it("vibrates in a browser that can", () => {
    document.documentElement.dataset.platform = "web";
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { value: vibrate, configurable: true });
    haptic("warning");
    haptic();
    expect(vibrate).toHaveBeenNthCalledWith(1, [20, 60, 20]);
    expect(vibrate).toHaveBeenNthCalledWith(2, 8);
  });
});
