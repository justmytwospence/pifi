import { describe, expect, it } from "vitest";
import {
  chordId,
  eventChord,
  eventToken,
  formatChord,
  parseChord,
  parseSequence,
} from "../src/features/keymap/keys";

const ev = (over: Partial<KeyboardEvent> & { key: string }) =>
  ({
    code: "",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...over,
  }) as KeyboardEvent;

describe("parseChord", () => {
  it("reads Pi's syntax and its aliases", () => {
    expect(parseChord("ctrl+shift+x", true)).toEqual({
      ctrl: true,
      alt: false,
      shift: true,
      meta: false,
      key: "x",
    });
    expect(chordId(parseChord("mod+k", true)!)).toBe("meta+k");
    expect(chordId(parseChord("mod+k", false)!)).toBe("ctrl+k");
    expect(chordId(parseChord("super+k", false)!)).toBe("meta+k");
    expect(chordId(parseChord("alt+esc", true)!)).toBe("alt+escape");
    expect(chordId(parseChord("ctrl+pageUp", true)!)).toBe("ctrl+pageup");
    expect(chordId(parseChord("?", true)!)).toBe("shift+/");
    expect(chordId(parseChord("alt+]", true)!)).toBe("alt+]");
    expect(chordId(parseChord("alt+,", true)!)).toBe("alt+,");
  });
  it("refuses what is not a key", () => {
    expect(parseChord("ctrl+", true)).toBeNull();
    expect(parseChord("hyper+x", true)).toBeNull();
    expect(parseChord("", true)).toBeNull();
    expect(parseChord("ctrl+nope", true)).toBeNull();
  });
});

describe("eventChord", () => {
  it("uses the physical key so Option on a Mac still reads as the letter", () => {
    expect(chordId(eventChord(ev({ key: "∆", code: "KeyJ", altKey: true })))).toBe("alt+j");
    expect(chordId(eventChord(ev({ key: "¡", code: "Digit1", altKey: true })))).toBe("alt+1");
    expect(chordId(eventChord(ev({ key: "‘", code: "BracketRight", altKey: true })))).toBe("alt+]");
    expect(chordId(eventChord(ev({ key: "Enter", code: "Enter", ctrlKey: true })))).toBe(
      "ctrl+enter",
    );
    expect(chordId(eventChord(ev({ key: "ArrowUp", code: "ArrowUp", ctrlKey: true })))).toBe(
      "ctrl+up",
    );
    expect(chordId(eventChord(ev({ key: " ", code: "Space", altKey: true })))).toBe("alt+space");
  });
  it("orders modifiers ctrl, alt, shift, meta", () => {
    expect(chordId({ ctrl: true, alt: true, shift: true, meta: true, key: "a" })).toBe(
      "ctrl+alt+shift+meta+a",
    );
  });
});

describe("formatChord", () => {
  it("shows symbols on a Mac and words elsewhere", () => {
    const c = parseChord("alt+enter", true)!;
    expect(formatChord(c, true)).toBe("⌥↵");
    expect(formatChord(c, false)).toBe("Alt+Enter");
    expect(formatChord(parseChord("mod+k", true)!, true)).toBe("⌘K");
    expect(formatChord(parseChord("ctrl+k", false)!, false)).toBe("Ctrl+K");
  });
});

describe("normal-mode sequences", () => {
  it("parses tokens case-sensitively", () => {
    expect(parseSequence("g g", false)).toEqual(["g", "g"]);
    expect(parseSequence("G", false)).toEqual(["G"]);
    expect(parseSequence("space", false)).toEqual(["space"]);
    expect(parseSequence("ctrl+d", false)).toEqual(["ctrl+d"]);
    expect(parseSequence("z M", false)).toEqual(["z", "M"]);
    expect(parseSequence("", false)).toBeNull();
    expect(parseSequence("abc", false)).toBeNull();
  });
  it("names the token an event is", () => {
    expect(eventToken(ev({ key: "G", shiftKey: true }))).toBe("G");
    expect(eventToken(ev({ key: " " }))).toBe("space");
    expect(eventToken(ev({ key: "d", code: "KeyD", ctrlKey: true }))).toBe("ctrl+d");
  });
});
