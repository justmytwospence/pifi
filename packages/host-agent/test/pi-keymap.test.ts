import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPiKeybindings, startPiKeymapReports } from "../src/piKeymap.js";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pi-keymap-"));
  file = join(dir, "keybindings.json");
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe("readPiKeybindings", () => {
  it("reads string and list values, skips $schema and junk", () => {
    writeFileSync(
      file,
      JSON.stringify({
        $schema: "https://pi.dev/schemas/keybindings.schema.json",
        "app.thinking.cycle": "ctrl+t",
        "app.message.followUp": ["alt+enter", 7, "ctrl+enter"],
        "tui.editor.yank": [],
        "bad id!": "x",
        "app.exit": 4,
      }),
    );
    expect(readPiKeybindings(file)).toEqual({
      "app.thinking.cycle": ["ctrl+t"],
      "app.message.followUp": ["alt+enter", "ctrl+enter"],
      "tui.editor.yank": [],
    });
  });

  it("returns null for a missing or invalid file", () => {
    expect(readPiKeybindings(file)).toBeNull();
    writeFileSync(file, "{ nope");
    expect(readPiKeybindings(file)).toBeNull();
    writeFileSync(file, "[]");
    expect(readPiKeybindings(file)).toBeNull();
  });
});

describe("startPiKeymapReports", () => {
  it("sends after welcome and again when the file changes", () => {
    vi.useFakeTimers();
    writeFileSync(file, JSON.stringify({ "app.thinking.cycle": "ctrl+t" }));
    const events = new EventEmitter();
    const sendPiKeymap = vi.fn(() => true);
    const reports = startPiKeymapReports({ sendPiKeymap, events } as never, file, 1000);
    events.emit("welcome");
    expect(sendPiKeymap).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3000);
    expect(sendPiKeymap).toHaveBeenCalledTimes(1);
    writeFileSync(file, JSON.stringify({ "app.thinking.cycle": "alt+t" }));
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    vi.advanceTimersByTime(1000);
    expect(sendPiKeymap).toHaveBeenCalledTimes(2);
    expect(sendPiKeymap).toHaveBeenLastCalledWith({ "app.thinking.cycle": ["alt+t"] });
    reports.stop();
    expect(events.listenerCount("welcome")).toBe(0);
  });
});
