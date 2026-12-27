// @vitest-environment happy-dom
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ran = vi.hoisted(() => ({ calls: [] as { action: string; arg?: string }[] }));
vi.mock("../src/features/keymap/runAction", () => ({
  runAction: (action: string, ctx: { arg?: string }) => {
    ran.calls.push({ action, arg: ctx.arg });
    return true;
  },
  currentSessionId: () => null,
}));

import { isMac } from "../src/features/keymap/platform";
import { useKeymapRuntime } from "../src/features/keymap/useKeymapRuntime";
import { usePrefs } from "../src/prefs";

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;

function key(
  target: Element,
  k: string,
  init: KeyboardEventInit & { code?: string } = {},
): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
}
const actions = () => ran.calls.map((c) => c.action);

let main: HTMLElement;
beforeEach(() => {
  ran.calls = [];
  usePrefs.setState({ vimNavigation: true, keymapOverrides: {} });
  document.body.innerHTML = "<main tabindex=-1></main>";
  main = document.querySelector("main") as HTMLElement;
  renderHook(() => useKeymapRuntime(), { wrapper });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("normal-mode keys", () => {
  it("runs g g, and lets the prefix expire after 800 ms", () => {
    vi.useFakeTimers();
    key(main, "g");
    key(main, "g");
    expect(actions()).toEqual(["nav.first"]);
    key(main, "g");
    vi.advanceTimersByTime(900);
    key(main, "g");
    expect(actions()).toEqual(["nav.first"]);
  });

  it("runs d d to archive and u to reopen", () => {
    key(main, "d");
    expect(actions()).toEqual([]);
    key(main, "d");
    key(main, "u");
    expect(actions()).toEqual(["session.archive", "session.reopenArchived"]);
  });

  it("takes a letter after m and after an apostrophe", () => {
    key(main, "m");
    key(main, "a");
    key(main, "'");
    key(main, "a");
    expect(ran.calls).toEqual([
      { action: "marks.set", arg: "a" },
      { action: "marks.jump", arg: "a" },
    ]);
  });

  it("opens the leader on Space, but leaves Space on a button alone", () => {
    key(main, " ", { code: "Space" });
    expect(actions()).toEqual(["app.leader"]);
    const button = document.createElement("button");
    main.append(button);
    key(button, " ", { code: "Space" });
    expect(actions()).toEqual(["app.leader"]);
  });

  it("does nothing in text fields or when the vim preset is off", () => {
    const area = document.createElement("textarea");
    main.append(area);
    key(area, "j");
    expect(actions()).toEqual([]);
    usePrefs.setState({ vimNavigation: false });
    key(main, "j");
    expect(actions()).toEqual([]);
  });
});

describe("chords", () => {
  it("takes Ctrl+J in the prompt box and the sidebar search, not in other fields", () => {
    const composer = document.createElement("textarea");
    composer.setAttribute("data-keyboard-composer", "s1");
    const other = document.createElement("textarea");
    main.append(composer, other);
    key(composer, "j", { code: "KeyJ", ctrlKey: true });
    expect(actions()).toEqual(["session.nextInList"]);
    key(other, "j", { code: "KeyJ", ctrlKey: true });
    expect(actions()).toEqual(["session.nextInList"]);
  });

  it("goes back from the prompt box with Alt+K, and with Ctrl+K only on a Mac", () => {
    const composer = document.createElement("textarea");
    composer.setAttribute("data-keyboard-composer", "s1");
    main.append(composer);
    key(composer, "k", { code: "KeyK", ctrlKey: true });
    key(composer, "k", { code: "KeyK", altKey: true });
    expect(actions()).toEqual([isMac() ? "session.previousInList" : "app.palette", "session.back"]);
  });

  it("leaves Ctrl+J to an open completion list", () => {
    const composer = document.createElement("textarea");
    composer.setAttribute("data-keyboard-composer", "s1");
    composer.setAttribute("data-keyboard-list-open", "");
    main.append(composer);
    key(composer, "j", { code: "KeyJ", ctrlKey: true });
    expect(actions()).toEqual([]);
  });

  it("gives a terminal Alt chords and the palette only", () => {
    const term = document.createElement("div");
    term.className = "xterm";
    main.append(term);
    key(term, "j", { code: "KeyJ", ctrlKey: true });
    expect(actions()).toEqual([]);
    key(term, "∆", { code: "KeyJ", altKey: true });
    key(term, "k", { code: "KeyK", metaKey: isMac(), ctrlKey: !isMac() });
    expect(actions()).toEqual(["session.nextAttention", "app.palette"]);
  });

  it("takes Ctrl+Enter and Alt+3 anywhere", () => {
    key(main, "Enter", { code: "Enter", ctrlKey: true });
    key(main, "£", { code: "Digit3", altKey: true });
    expect(actions()).toEqual(["session.nextAttention", "session.goto.3"]);
  });
});
