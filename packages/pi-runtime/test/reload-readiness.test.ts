import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { createReloadReadiness } from "../src/bridge/reload-readiness.js";

describe("reload readiness", () => {
  it("waits five seconds after input and cooperates only while reloading", () => {
    let now = 0;
    const events = new EventEmitter();
    const a = createReloadReadiness(events, () => now);
    const b = createReloadReadiness(events, () => now);
    expect(a.held()).toBe(true);
    now = 5000;
    expect(a.held()).toBe(false);
    const end = b.begin();
    expect(a.held()).toBe(true);
    end();
    expect(a.held()).toBe(false);
    a.noteInput();
    now += 4999;
    expect(a.held()).toBe(true);
    now++;
    expect(a.held()).toBe(false);
    a.dispose();
    b.dispose();
    expect(events.listenerCount("pi:reload-readiness:v1")).toBe(0);
  });
  it("ignores late holds and defers when the event bus throws", () => {
    let late = () => {};
    const events = new EventEmitter();
    events.on("pi:reload-readiness:v1", ({ hold }) => {
      late = hold;
    });
    const a = createReloadReadiness(events, () => 5000);
    a.noteInput();
    const b = createReloadReadiness(
      events,
      (() => {
        let n = 0;
        return () => (n += 5000);
      })(),
    );
    expect(b.held()).toBe(false);
    late();
    expect(b.held()).toBe(false);
    events.on("pi:reload-readiness:v1", () => {
      throw new Error("failure");
    });
    expect(b.held()).toBe(true);
    a.dispose();
    b.dispose();
  });
});
