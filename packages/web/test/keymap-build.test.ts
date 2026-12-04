import { describe, expect, it } from "vitest";
import { buildKeymap, validateOverrides } from "../src/features/keymap/keymap";

const build = (over: Partial<Parameters<typeof buildKeymap>[0]> = {}) =>
  buildKeymap({
    mac: true,
    platform: "mac",
    vim: true,
    overrides: {},
    piHost: null,
    ...over,
  });

describe("buildKeymap", () => {
  it("gives the prompt box Pi's stock keys without a host", () => {
    const k = build();
    expect(k.composer.get("alt+enter")).toBe("composer.followUp");
    expect(k.composer.get("shift+tab")).toBe("composer.cycleThinking");
    expect(k.composer.get("ctrl+c")).toBe("session.stop");
    expect(k.piSource.fromHost).toBe(false);
  });

  it("follows the host's keybindings.json and lets PiFi's own chords win", () => {
    const k = build({
      piHost: {
        name: "mac",
        piKeybindings: {
          "app.message.followUp": ["alt+enter", "ctrl+enter"],
          "app.thinking.cycle": ["ctrl+t"],
        },
      },
    });
    expect(k.piSource).toEqual({ hostName: "mac", fromHost: true });
    expect(k.composer.get("ctrl+t")).toBe("composer.cycleThinking");
    expect(k.composer.get("shift+tab")).toBeUndefined();
    expect(k.composer.get("alt+enter")).toBe("composer.followUp");
    expect(k.global.get("ctrl+enter")).toBe("session.nextAttention");
    expect(k.composer.has("ctrl+enter")).toBe(false);
    expect(k.shadowed).toContainEqual(
      expect.objectContaining({
        context: "composer",
        action: "composer.followUp",
        key: "ctrl+enter",
        by: "session.nextAttention",
        source: "pi",
      }),
    );
  });

  it("reserves its own chords and the list keys for extensions", () => {
    const k = build();
    for (const key of ["meta+k", "ctrl+enter", "alt+j", "alt+1", "ctrl+j", "ctrl+p", "shift+tab"])
      expect(k.reservedChords.has(key)).toBe(true);
    expect(k.reservedChords.has("ctrl+s")).toBe(false);
  });

  it("lets an override replace an action's keys, and an empty list disable it", () => {
    const k = build({
      overrides: {
        global: { "session.back": ["alt+b"], "pane.left": [] },
        leader: { "session.new": ["N"] },
      },
    });
    expect(k.global.get("alt+b")).toBe("session.back");
    expect(k.global.has("alt+k")).toBe(false);
    expect(k.global.has("alt+h")).toBe(false);
    expect(k.leader.get("N")).toBe("session.new");
    expect(k.leader.has("n")).toBe(false);
  });

  it("drops the vim preset when it is off", () => {
    const k = build({ vim: false });
    expect(k.normal.size).toBe(0);
    expect(k.leader.size).toBe(0);
    expect(k.composer.has("ctrl+u")).toBe(false);
    expect(build().composer.get("ctrl+u")).toBe("transcript.previousCheckpoint");
    expect(k.global.get("alt+j")).toBe("session.nextAttention");
  });

  it("builds normal sequences, prefixes and marks", () => {
    const k = build();
    expect(k.normal.get("g g")).toBe("nav.first");
    expect(k.normalPrefixes.has("g")).toBe(true);
    expect(k.normalPrefixes.has("d")).toBe(true);
    expect(k.normal.get("m")).toEqual({ prefix: "marks.set" });
    expect(k.normal.get("'")).toEqual({ prefix: "marks.jump" });
    expect(k.normal.get("ctrl+d")).toBe("transcript.nextCheckpoint");
  });

  it("gives Ctrl+K to the palette off a Mac and reports the clash", () => {
    const k = build({ mac: false, platform: "other" });
    expect(k.global.get("ctrl+k")).toBe("app.palette");
    expect(k.shadowed).toContainEqual(
      expect.objectContaining({ action: "session.previousInList", by: "app.palette" }),
    );
  });
});

describe("validateOverrides", () => {
  it("accepts a valid object and an empty text", () => {
    expect(validateOverrides("")).toEqual({ ok: true, value: {} });
    expect(validateOverrides('{"global":{"session.back":["alt+b"]}}')).toMatchObject({ ok: true });
  });
  it("names the first problem", () => {
    expect(validateOverrides("{")).toMatchObject({ ok: false });
    expect(validateOverrides('{"nope":{}}')).toEqual({
      ok: false,
      error: 'Unknown context "nope" (use global, normal, composer or leader)',
    });
    expect(validateOverrides('{"global":{"session.sing":["alt+b"]}}')).toEqual({
      ok: false,
      error: 'global: unknown action "session.sing"',
    });
    expect(validateOverrides('{"normal":{"session.back":["ctrl+"]}}')).toEqual({
      ok: false,
      error: 'normal › session.back: "ctrl+" is not a key',
    });
    expect(validateOverrides('{"leader":{"session.new":["nn"]}}')).toMatchObject({ ok: false });
  });
});
