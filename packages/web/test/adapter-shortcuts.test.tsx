// @vitest-environment happy-dom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("../src/components/ui/Toast", () => ({ toast: toasts }));

const slot = vi.hoisted(() => ({ panels: [] as unknown[] }));
vi.mock("../src/features/code/AdapterSlots", () => ({ useAdapterSlot: () => slot.panels }));

import { registerKeyboardLayer } from "../src/components/ui/keyboardLayers";
import { toastOutcome } from "../src/features/code/adapterActions";
import { allowedKeys, useAdapterShortcuts } from "../src/features/code/useAdapterShortcuts";
import { buildKeymap, keymapStore } from "../src/features/keymap/keymap";

/** The keymap of a host whose Pi moves effort off Shift+Tab (as Spencer's does). */
const keymapFor = (piKeybindings?: Record<string, string[]>) =>
  buildKeymap({
    mac: true,
    platform: "mac",
    vim: true,
    overrides: {},
    piHost: piKeybindings ? { name: "mac", piKeybindings } : null,
  });

const panel = (keys: string, id = "workflow:cycle") => ({
  adapterId: "tool-gate",
  title: "Cycle workflow",
  contribution: { id: "cycle", placement: "keyboard.shortcut", keys },
  node: { t: "actions", actions: [{ id }] },
});
const ctx = { session: { id: "s1", readOnly: false, archivedAt: null } } as never;

function press(init: KeyboardEventInit & { code?: string }) {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(e);
  return e;
}

beforeEach(() => {
  slot.panels = [];
  vi.clearAllMocks();
  keymapStore.setState({ keymap: keymapFor({ "app.thinking.cycle": ["ctrl+t"] }) });
});
afterEach(cleanup);

describe("adapter shortcuts", () => {
  it("runs the action on shift+tab and refuses PiFi's own keys", () => {
    const run = vi.fn();
    slot.panels = [panel("shift+tab"), panel("ctrl+k", "bad")];
    vi.spyOn(console, "warn").mockImplementation(() => {});
    renderHook(() => useAdapterShortcuts(ctx, { run } as never));
    const e = press({ key: "Tab", code: "Tab", shiftKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(run).toHaveBeenCalledWith(expect.anything(), "workflow:cycle", {});
    run.mockClear();
    press({ key: "k", code: "KeyK", ctrlKey: true });
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses the keys that switch sessions", () => {
    expect(allowedKeys("alt+j")).toBe(false);
    expect(allowedKeys("ctrl+enter")).toBe(false);
    expect(allowedKeys("alt+3")).toBe(false);
    expect(allowedKeys("alt+p")).toBe(true);
  });

  it("refuses shift+tab while stock Pi binds it to effort", () => {
    keymapStore.setState({ keymap: keymapFor() });
    expect(allowedKeys("shift+tab")).toBe(false);
  });

  it("matches the physical key for Option combinations on a Mac", () => {
    const run = vi.fn();
    slot.panels = [panel("alt+a", "approvals:toggle")];
    renderHook(() => useAdapterShortcuts(ctx, { run } as never));
    press({ key: "å", code: "KeyA", altKey: true });
    expect(run).toHaveBeenCalledWith(expect.anything(), "approvals:toggle", {});
  });

  it("is ignored while a keyboard layer is open", () => {
    const run = vi.fn();
    slot.panels = [panel("shift+tab")];
    renderHook(() => useAdapterShortcuts(ctx, { run } as never));
    const off = registerKeyboardLayer({
      root: { current: null },
      onEscape() {},
      trapsFocus: false,
    });
    press({ key: "Tab", code: "Tab", shiftKey: true });
    expect(run).not.toHaveBeenCalled();
    off();
  });

  it("allows only modified keys, except shift+tab", () => {
    expect(allowedKeys("shift+tab")).toBe(true);
    expect(allowedKeys("ctrl+s")).toBe(true);
    expect(allowedKeys("s")).toBe(false);
    expect(allowedKeys("alt+t")).toBe(false);
    expect(allowedKeys("ctrl+j")).toBe(false);
    expect(allowedKeys("meta+k")).toBe(false);
  });
});

describe("toastOutcome", () => {
  const result = (outcome?: object) => ({ ok: true, result: { ok: true as const, outcome } });
  it("picks the toast by tone and reports an error", () => {
    expect(toastOutcome(result({ message: "Done", tone: "success" }) as never)).toBeNull();
    expect(toasts.success).toHaveBeenCalledWith("Done");
    expect(toastOutcome(result({ message: "Hm" }) as never)).toBeNull();
    expect(toasts.info).toHaveBeenCalledWith("Hm");
    expect(toastOutcome(result({ message: "No", tone: "error" }) as never)).toMatchObject({
      tone: "error",
    });
    expect(toasts.error).toHaveBeenCalledWith("No");
    expect(toastOutcome(null)).toBeNull();
  });
});
