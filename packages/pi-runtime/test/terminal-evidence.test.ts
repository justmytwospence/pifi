import { describe, expect, it } from "vitest";
import { classify, terminalEvidence } from "../src/bridge/terminal-evidence.js";

function setup() {
  let t = 1_000_000;
  const frames: { events: any[] }[] = [];
  let tick: (() => void) | null = null;
  const ev = terminalEvidence({
    send: (f) => frames.push(f as never),
    now: () => t,
    every: (fn) => {
      tick = fn;
      return { stop() {} };
    },
  });
  return {
    ev,
    frames,
    advance: (ms: number) => {
      t += ms;
      tick?.();
    },
    at: (ms: number) => {
      t += ms;
    },
    all: () => frames.flatMap((f) => f.events),
  };
}

describe("classify", () => {
  it("reads focus reports and treats them as no input", () => {
    expect(classify("\x1b[I", { inPaste: false })).toEqual({
      focus: "in",
      input: false,
      wheelOnly: false,
    });
    expect(classify("\x1b[O", { inPaste: false }).focus).toBe("out");
  });
  it("ignores paste bodies, OSC replies and mouse hover", () => {
    const s = { inPaste: false };
    expect(classify("\x1b[200~secret", s).input).toBe(false);
    expect(s.inPaste).toBe(true);
    expect(classify("more\x1b[201~a", s).input).toBe(true);
    expect(classify("\x1b]11;rgb:0000/0000/0000\x07", { inPaste: false }).input).toBe(false);
    expect(classify("\x1b[<35;10;10M", { inPaste: false }).input).toBe(false);
  });
  it("recognises wheel-only input", () => {
    expect(classify("\x1b[<64;10;10M", { inPaste: false })).toMatchObject({
      input: true,
      wheelOnly: true,
    });
    expect(classify("a\x1b[<64;10;10M", { inPaste: false }).wheelOnly).toBe(false);
  });
});

describe("terminalEvidence", () => {
  it("sends focus events at once", () => {
    const s = setup();
    s.ev.onData("\x1b[I");
    s.at(500);
    s.ev.onData("\x1b[O");
    expect(s.all()).toEqual([
      { k: "focus", at: 1_000_000, focused: true },
      { k: "focus", at: 1_000_500, focused: false },
    ]);
  });
  it("keeps typing within 15 s in one burst and splits after a pause", () => {
    const s = setup();
    s.ev.onData("a");
    s.at(5000);
    s.ev.onData("b");
    s.advance(16_000);
    expect(s.all()).toEqual([
      { k: "active", from: 1_000_000, to: 1_005_000, inputs: 2, scrolls: 0 },
    ]);
    s.ev.onData("c");
    s.advance(16_000);
    expect(s.all()).toHaveLength(2);
  });
  it("splits a burst older than 60 s", () => {
    const s = setup();
    for (let i = 0; i < 14; i++) {
      s.ev.onData("x");
      s.advance(5000);
    }
    const act = s.all().filter((e) => e.k === "active");
    expect(act.length).toBeGreaterThanOrEqual(1);
    expect(act[0].to - act[0].from).toBeGreaterThanOrEqual(55_000);
  });
  it("ends a focused stretch when reporting stops, and only a focused one", () => {
    const s = setup();
    s.ev.onData("\x1b[I");
    s.at(2000);
    s.ev.stop();
    expect(s.all()).toEqual([
      { k: "focus", at: 1_000_000, focused: true },
      { k: "focus", at: 1_002_000, focused: false },
    ]);
    const u = setup();
    u.ev.onData("\x1b[I");
    u.ev.onData("\x1b[O");
    u.ev.stop();
    expect(u.all()).toHaveLength(2);
  });
  it("counts wheel chunks as scrolls and flush sends the open burst", () => {
    const s = setup();
    s.ev.onData("\x1b[<64;1;1M");
    s.ev.flush();
    expect(s.all()).toEqual([
      { k: "active", from: 1_000_000, to: 1_000_000, inputs: 1, scrolls: 1 },
    ]);
  });
});
