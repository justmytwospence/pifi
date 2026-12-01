import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { parseHidIdleMs, startActivityReports } from "../src/idle.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("parseHidIdleMs", () => {
  it("reads nanoseconds as milliseconds", () => {
    expect(parseHidIdleMs('    | |   "HIDIdleTime" = 256086083\n')).toBe(256);
    expect(parseHidIdleMs("nothing here")).toBeNull();
  });
});

describe("startActivityReports", () => {
  it("reports on welcome and on the interval, and stops", async () => {
    const sent: number[] = [];
    const events = new EventEmitter();
    const link = {
      events,
      sendActivity: (ms: number) => {
        sent.push(ms);
        return true;
      },
    } as never;
    const r = startActivityReports(link, async () => 42, 20);
    events.emit("welcome");
    await sleep(70);
    expect(sent.length).toBeGreaterThanOrEqual(3);
    expect(new Set(sent)).toEqual(new Set([42]));
    r.stop();
    const n = sent.length;
    events.emit("welcome");
    await sleep(50);
    expect(sent.length).toBe(n);
    expect(events.listenerCount("welcome")).toBe(0);
  });

  it("skips an unknown reading", async () => {
    const sent: number[] = [];
    const events = new EventEmitter();
    const r = startActivityReports(
      { events, sendActivity: (ms: number) => !!sent.push(ms) } as never,
      async () => null,
      10,
    );
    await sleep(40);
    r.stop();
    expect(sent).toEqual([]);
  });
});
