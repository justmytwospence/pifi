// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { inAskPiFi, runAction } from "../src/features/keymap/runAction";
import { useSyncStore } from "../src/sync/store";
import { session } from "./fixtures";

afterEach(() => {
  window.history.pushState({}, "", "/");
  document.body.innerHTML = "";
});

describe("Ctrl+J/K in Ask PiFi", () => {
  it("knows its page, its corner panel and its session's prompt", () => {
    useSyncStore.setState({
      sessions: { ask: session("ask", { role: "overseer" }), s1: session("s1") },
    });
    window.history.pushState({}, "", "/ask");
    expect(inAskPiFi(null)).toBe(true);
    window.history.pushState({}, "", "/board");
    expect(inAskPiFi(null)).toBe(false);
    document.body.innerHTML =
      '<div data-ask-pifi><button id="b"></button></div><textarea data-keyboard-composer="ask" id="c"></textarea><textarea data-keyboard-composer="s1" id="d"></textarea>';
    expect(inAskPiFi(document.getElementById("b"))).toBe(true);
    expect(inAskPiFi(document.getElementById("c"))).toBe(true);
    expect(inAskPiFi(document.getElementById("d"))).toBe(false);
    window.history.pushState({}, "", "/code/ask");
    expect(inAskPiFi(null)).toBe(true);
  });

  it("stays put instead of opening the first session in the sidebar", () => {
    window.history.pushState({}, "", "/ask");
    const navigate = vi.fn();
    expect(runAction("session.nextInList", { navigate, target: null })).toBe(true);
    expect(runAction("session.previousInList", { navigate, target: null })).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
  });
});
