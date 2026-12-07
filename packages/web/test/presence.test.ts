// @vitest-environment happy-dom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { currentPresence, setViewing, useViewingOver } from "../src/presence";

const viewing = () => currentPresence().viewing?.sessionId ?? null;

beforeEach(() => {
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  setViewing(null);
});
afterEach(cleanup);

describe("useViewingOver", () => {
  it("shows a session over a page, then puts the page's session back", () => {
    setViewing("page");
    const { unmount } = renderHook(() => useViewingOver("ask"));
    expect(viewing()).toBe("ask");
    unmount();
    expect(viewing()).toBe("page");
  });

  it("leaves things alone when something else took over meanwhile", () => {
    setViewing("page");
    const { unmount } = renderHook(() => useViewingOver("ask"));
    setViewing("other");
    unmount();
    expect(viewing()).toBe("other");
  });

  it("does nothing without a session", () => {
    setViewing("page");
    renderHook(() => useViewingOver(null));
    expect(viewing()).toBe("page");
  });
});
