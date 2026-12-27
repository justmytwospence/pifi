// @vitest-environment happy-dom
import type { Panel } from "@pifi/protocol";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalView } from "../src/features/code/TerminalView";
import { fromBase64, offerSignals, shellCommandOf } from "../src/features/code/terminalKeys";
import { useSyncStore } from "../src/sync/store";
import { session } from "./fixtures";

/** Type into the terminal on screen. */
let typed: (data: string) => void = () => {};

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options = {};
    cols = 80;
    rows = 24;
    loadAddon() {}
    open() {}
    write() {}
    resize() {}
    dispose() {}
    onData(fn: (data: string) => void) {
      typed = fn;
      return { dispose() {} };
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
    proposeDimensions() {
      return { cols: 80, rows: 24 };
    }
  },
}));
vi.mock("../src/app/theme", () => ({ useSchemeTheme: () => ({}) }));

class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 1;
  sent: { t: string; d?: string }[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    Socket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {}
}

let updates = 0;
const offer = (
  sessionId: string,
  signals: { accept?: string; submit?: string } = {},
  text = "!i make",
): Panel =>
  ({
    sessionId,
    adapterId: "next",
    slot: "@slot/next",
    title: "Suggested command",
    node: { t: "code", text: text },
    webRenderer: false,
    mobileFallback: text,
    updatedAt: `2026-01-01T00:00:00.${String(++updates).padStart(3, "0")}Z`,
    contribution: {
      id: "suggestion",
      placement: "composer.suggestion",
      suggestion: { text, kind: "command", ...signals },
    },
  }) as Panel;

const keys = (ws: Socket) =>
  ws.sent.filter((m) => m.t === "in").map((m) => new TextDecoder().decode(fromBase64(m.d!)));
const socket = () => Socket.all.at(-1)!;
const attach = () =>
  act(() => {
    socket().onmessage?.({
      data: JSON.stringify({ t: "size", cols: 80, rows: 24, owner: false }),
    });
  });
const show = (panel?: Panel) =>
  act(() => useSyncStore.setState({ panels: panel ? { a: panel } : {} }));
/** A new signal, as the plugin makes one for each step of each offer. */
let signals = 0;
const signal = () => `\x1b[>7733;${++signals}~`;
const open = (id: string, patch: Parameters<typeof session>[1] = {}) =>
  render(<TerminalView session={session(id, { terminal: true, ...patch })} />);
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

beforeEach(() => {
  Socket.all = [];
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  useSyncStore.setState({
    panels: {},
    transcripts: {},
    hosts: {},
    connection: { state: "live", attempts: 0 },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("terminal handoff", () => {
  it("separates shell offers from messages and slash commands", () => {
    expect(shellCommandOf("command", "!i make")).toBe("make");
    expect(shellCommandOf("command", "!!i make")).toBe("make");
    expect(shellCommandOf("command", "/reload")).toBeNull();
    expect(shellCommandOf("prompt", "make it so")).toBeNull();
  });

  it("takes one signal of the exact form from an offer, or nothing", () => {
    const ok = signal();
    expect(offerSignals({ accept: ok })).toEqual({ accept: ok });
    expect(offerSignals({ submit: ok })).toEqual({ submit: ok });
    for (const bad of ["\t", "\r", "make\r", `${ok}\r`, `${ok}\n`, `${ok}${ok}`, ` ${ok}`, "", 1]) {
      expect(offerSignals({ accept: bad })).toEqual({});
      expect(offerSignals({ submit: bad })).toEqual({});
    }
    expect(offerSignals({ accept: ok, submit: ok })).toEqual({});
  });

  it("sends the offer's own signals, one per press, once attached", () => {
    const [accept, submit] = [signal(), signal()];
    show(offer("t1", { accept }));
    const view = open("t1");
    expect(button("Accept draft").disabled).toBe(true);
    attach();
    expect(keys(socket())).toEqual([]);
    expect(button("Submit").disabled).toBe(true);
    fireEvent.click(button("Accept draft"));
    fireEvent.click(button("Accept draft"));
    expect(keys(socket())).toEqual([accept]);
    expect(button("Submit").disabled).toBe(true);
    // Pi withdraws the offer, then publishes what is left to submit. Neither sends anything.
    show();
    expect(view.queryByTestId("terminal-handoff")).toBeNull();
    show(offer("t1", { submit }));
    expect(keys(socket())).toEqual([accept]);
    expect(button("Accept draft").disabled).toBe(true);
    fireEvent.click(button("Submit"));
    expect(keys(socket())).toEqual([accept, submit]);
    expect(view.queryByTestId("terminal-handoff")).toBeNull();
    // The same step published again is still used up.
    show(offer("t1", { submit }));
    expect(button("Submit").disabled).toBe(true);
  });

  it("only offers to copy a command without a valid signal", () => {
    show(offer("t5"));
    open("t5");
    attach();
    for (const panel of [
      offer("t5"),
      offer("t5", { accept: "\t" }),
      offer("t5", { submit: "\r" }),
    ]) {
      show(panel);
      expect(screen.queryByRole("button", { name: "Accept draft" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
      expect(button("Copy").disabled).toBe(false);
    }
    expect(keys(socket())).toEqual([]);
  });

  it("submits only what was accepted here", () => {
    show(offer("t6", { submit: signal() }));
    open("t6");
    attach();
    expect(button("Submit").disabled).toBe(true);
    // Another command than the one accepted.
    show(offer("t6", { accept: signal() }));
    fireEvent.click(button("Accept draft"));
    show(offer("t6", { submit: signal() }, "!i rm -r build"));
    expect(button("Submit").disabled).toBe(true);
    // A later signal for the same command, after the accepted one ended.
    show(offer("t6", { accept: signal() }, "!i a\tb"));
    fireEvent.click(button("Accept draft"));
    show(offer("t6", { submit: signal() }, "!i a   b"));
    expect(button("Submit").disabled).toBe(false);
    show();
    show(offer("t6", { submit: signal() }, "!i a   b"));
    expect(button("Submit").disabled).toBe(true);
    expect(keys(socket())).toHaveLength(2);
  });

  it("disarms Submit once the command is submitted from the keyboard", () => {
    show(offer("t7", { accept: signal() }));
    open("t7");
    attach();
    fireEvent.click(button("Accept draft"));
    show(offer("t7", { submit: signal() }));
    expect(button("Submit").disabled).toBe(false);
    act(() => typed("\r"));
    expect(button("Submit").disabled).toBe(true);
  });

  it("sends a signal as it is, whatever modifiers are held", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const accept = signal();
    show(offer("t8", { accept }));
    open("t8");
    attach();
    fireEvent.click(button("Alt"));
    fireEvent.click(button("Accept draft"));
    expect(keys(socket())).toEqual([accept]);
  });

  it("drops a stale offer without sending anything", () => {
    show(offer("t2", { accept: signal() }));
    open("t2");
    attach();
    show();
    expect(screen.queryByTestId("terminal-handoff")).toBeNull();
    show({ ...offer("t2", { accept: signal() }), adapterGeneration: "old" });
    cleanup();
    open("t2", { adapterGeneration: "new" });
    attach();
    expect(screen.queryByTestId("terminal-handoff")).toBeNull();
    expect(keys(socket())).toEqual([]);
  });

  it("does nothing in a session that cannot be typed in", () => {
    show(offer("t9", { accept: signal() }));
    for (const patch of [
      { readOnly: true },
      { archivedAt: "2026-01-01T00:00:00Z" },
      { runtime: "stopped" as const },
      { connectivity: "unreachable" as const },
    ]) {
      open("t9", patch);
      attach();
      expect(screen.queryByTestId("terminal-handoff")).toBeNull();
      expect(keys(socket())).toEqual([]);
      cleanup();
    }
  });

  it("needs a live link and a visible page", () => {
    show(offer("t10", { accept: signal() }));
    open("t10");
    attach();
    const link = (state: "live" | "reconnecting") =>
      act(() => useSyncStore.setState({ connection: { state, attempts: 0 } }));
    link("reconnecting");
    expect(button("Accept draft").disabled).toBe(true);
    link("live");
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent.click(button("Accept draft"));
    expect(keys(socket())).toEqual([]);
    visible.mockRestore();
    fireEvent.click(button("Accept draft"));
    show(offer("t10", { submit: signal() }));
    expect(button("Submit").disabled).toBe(false);
    link("reconnecting");
    link("live");
    expect(button("Submit").disabled).toBe(true);
    expect(keys(socket())).toHaveLength(1);
  });

  it("disarms Submit when leaving the foreground", () => {
    show(offer("t4", { accept: signal() }));
    open("t4");
    attach();
    fireEvent.click(button("Accept draft"));
    show(offer("t4", { submit: signal() }));
    expect(button("Submit").disabled).toBe(false);
    fireEvent(window, new Event("blur"));
    expect(button("Submit").disabled).toBe(true);
    expect(keys(socket())).toHaveLength(1);
  });

  it("forgets an accepted draft when the connection is replaced", () => {
    show(offer("t3", { accept: signal() }));
    open("t3");
    attach();
    fireEvent.click(button("Accept draft"));
    act(() => socket().onclose?.());
    fireEvent.click(button("Reconnect"));
    attach();
    // Never sent again, not even by another press.
    fireEvent.click(button("Accept draft"));
    show(offer("t3", { submit: signal() }));
    expect(button("Submit").disabled).toBe(true);
    expect(keys(socket())).toEqual([]);
  });
});
