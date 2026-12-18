import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  defaultProbe,
  listViews,
  type ProcessProbe,
  registerView,
  viewProcessMatches,
  viewsDir,
} from "../src/clients/views.js";

const NOW = Date.parse("2026-11-03T12:00:00Z");
/** Booted an hour ago. */
const UPTIME_S = 3600;

let state: string;
let env: Record<string, string>;
beforeEach(() => {
  state = mkdtempSync(join(tmpdir(), "pifi-views-"));
  env = { XDG_STATE_HOME: state };
});
afterEach(() => rmSync(state, { recursive: true, force: true }));

/** Processes by pid: their command lines. */
function probe(procs: Record<number, string>, calls: number[][] = []): ProcessProbe {
  return {
    alive: (pid) => pid in procs,
    args: (pids) => {
      calls.push(pids);
      return new Map(pids.filter((p) => p in procs).map((p) => [p, procs[p]!]));
    },
    uptime: () => UPTIME_S,
    now: () => NOW,
  };
}

function write(pid: number, body: Record<string, unknown>): string {
  const dir = viewsDir(env);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${pid}.json`);
  writeFileSync(file, JSON.stringify({ sessionId: `ses_${pid}`, clientId: "tmux:w@m", ...body }));
  return file;
}

describe("views", () => {
  it("registers atomically with when and what it shows, and unregisters", () => {
    const p = probe({ 4242: "node /pifi.js tui" });
    const remove = registerView(
      { sessionId: "ses_1", clientId: "tmux:w@m", paneId: "%3", auto: true },
      env,
      4242,
      p,
    );
    expect(readdirSync(viewsDir(env))).toEqual(["4242.json"]);
    expect(listViews(undefined, env, p)).toEqual([
      {
        pid: 4242,
        sessionId: "ses_1",
        clientId: "tmux:w@m",
        paneId: "%3",
        auto: true,
        startedAt: NOW,
        // Its command line does not name the session: kept to check it later.
        args: "node /pifi.js tui",
      },
    ]);
    remove();
    remove();
    expect(readdirSync(viewsDir(env))).toEqual([]);
  });

  it("never throws when the registry cannot be written", () => {
    writeFileSync(join(state, "pifi-views"), "a file, not a directory");
    const remove = registerView(
      { sessionId: "ses_1", clientId: null, paneId: null, auto: false },
      env,
      4242,
      probe({}),
    );
    expect(() => remove()).not.toThrow();
  });

  it("drops dead pids, entries from before boot and reused pids, with one ps call", () => {
    const calls: number[][] = [];
    const p = probe(
      {
        10: "node /pifi.js tui ses_10 --auto",
        11: "node /pifi.js run",
        12: "/usr/bin/vim notes.txt", // pid reused
        13: "node /pifi.js tui ses_13",
        15: "node /pifi.js tui ses_15",
      },
      calls,
    );
    write(10, { startedAt: NOW - 1000 });
    write(11, { startedAt: NOW - 1000, args: "node /pifi.js run" });
    const reused = write(12, { startedAt: NOW - 1000 });
    const beforeBoot = write(13, { startedAt: NOW - (UPTIME_S + 3600) * 1000 });
    const dead = write(14, { startedAt: NOW - 1000 });
    // An older entry (ISO startedAt) within the boot slack is kept.
    write(15, { startedAt: new Date(NOW - UPTIME_S * 1000 - 30_000).toISOString() });
    expect(listViews(undefined, env, p).map((v) => v.pid)).toEqual([10, 11, 15]);
    expect(calls).toEqual([[10, 11, 12, 15]]);
    for (const f of [reused, beforeBoot, dead]) expect(existsSync(f)).toBe(false);
  });

  // Another user's process (pid 1) answers EPERM: for the registry, the view is gone.
  it.skipIf(process.getuid?.() === 0)("treats EPERM as dead", () => {
    expect(defaultProbe.alive(process.pid)).toBe(true);
    expect(defaultProbe.alive(1)).toBe(false);
  });

  it("filters by client and keeps entries when ps cannot run", () => {
    write(30, { startedAt: NOW, clientId: "herdr:default@m" });
    write(31, { startedAt: NOW });
    const p = { ...probe({ 30: "", 31: "" }), args: () => null };
    expect(listViews("tmux:w@m", env, p).map((v) => v.pid)).toEqual([31]);
  });

  it("checks a pid's command line before it is closed", () => {
    const p = probe({ 40: "node /pifi.js tui ses_40 --auto", 41: "sleep 100" });
    expect(viewProcessMatches({ pid: 40, sessionId: "ses_40", args: null }, p)).toBe(true);
    expect(viewProcessMatches({ pid: 41, sessionId: "ses_41", args: null }, p)).toBe(false);
    expect(viewProcessMatches({ pid: 42, sessionId: "ses_42", args: null }, p)).toBe(false);
    expect(viewProcessMatches({ pid: 41, sessionId: "ses_41", args: "sleep 100" }, p)).toBe(true);
  });

  it("a substring of the command line is not a match", () => {
    const p = probe({
      50: "node /pifi.js tui -- ses_500",
      51: "vim /tmp/notes-ses_51.txt",
      52: "node /pifi.js tui -- ses_52",
      53: "sh -c pifi tui s",
    });
    expect(viewProcessMatches({ pid: 50, sessionId: "ses_50", args: null }, p)).toBe(false);
    expect(viewProcessMatches({ pid: 51, sessionId: "ses_51", args: null }, p)).toBe(false);
    expect(viewProcessMatches({ pid: 52, sessionId: "ses_52", args: null }, p)).toBe(true);
    // An id that is not one cannot be matched by its command line.
    expect(viewProcessMatches({ pid: 53, sessionId: "pifi tui", args: null }, p)).toBe(false);
  });
});
