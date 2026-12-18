import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EnrollMeta } from "@pifi/pi-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExternalSessionWatcher, launchedHolders } from "../src/external-sessions.js";
import { silentLogger } from "../src/logger.js";

let dir: string;
/** Sockets something listens on (the watcher's probe is replaced). */
let live: Set<string>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sy-ext-w-"));
  mkdirSync(join(dir, "runtime"));
  live = new Set();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An enrolment socket; `listen` makes it a live one, else nothing listens on it. */
async function enrol(name: string, meta: Partial<EnrollMeta> | null, listen = true) {
  const sock = join(dir, "runtime", name);
  writeFileSync(sock, "");
  if (listen) live.add(sock);
  if (meta)
    writeFileSync(
      `${sock}.json`,
      JSON.stringify({
        pid: process.pid,
        cwd: "/repo",
        client: "herdr:default@mac",
        sessionId: "s1",
        sessionFile: "/s1.jsonl",
        startedAt: "2026-01-01T00:00:00.000Z",
        ...meta,
      }),
    );
  return sock;
}

function watcher(inUse = new Set<string>()) {
  const supervisor = {
    usesSocket: vi.fn((p: string) => inUse.has(p)),
    adoptExternal: vi.fn(async (p: string) => {
      inUse.add(p);
      return "adopted" as const;
    }),
    adoptLaunched: vi.fn(async (p: string) => {
      inUse.add(p);
      return "adopted" as const;
    }),
  };
  const w = new ExternalSessionWatcher({
    supervisor,
    runtimeDir: join(dir, "runtime"),
    log: silentLogger(),
    listening: async (p) => live.has(p),
  });
  return { w, supervisor };
}

describe("ExternalSessionWatcher", () => {
  it("adopts an enrolled Pi once", async () => {
    const sock = await enrol("ext-0000abcd.sock", {});
    const { w, supervisor } = watcher();
    await w.scan();
    await w.scan();
    expect(supervisor.adoptExternal).toHaveBeenCalledExactlyOnceWith(
      sock,
      expect.objectContaining({ pid: process.pid, sessionFile: "/s1.jsonl" }),
    );
  });

  it("ignores other files", async () => {
    await enrol("ext-nothex!.sock", {});
    await enrol("term-nothex!.sock", {});
    await enrol("bridge-0000abcd.sock", {});
    const { w, supervisor } = watcher();
    await w.scan();
    expect(supervisor.adoptExternal).not.toHaveBeenCalled();
    expect(supervisor.adoptLaunched).not.toHaveBeenCalled();
  });

  it("adopts a launched holder with a meta file", async () => {
    const sock = await enrol("term-0000abcd.sock", { client: null });
    const { w, supervisor } = watcher();
    await w.scan();
    await w.scan();
    expect(supervisor.adoptLaunched).toHaveBeenCalledExactlyOnceWith(
      sock,
      expect.objectContaining({ pid: process.pid, sessionFile: "/s1.jsonl" }),
    );
    expect(supervisor.adoptExternal).not.toHaveBeenCalled();
  });

  it("leaves a holder without a meta file alone", async () => {
    const bare = await enrol("term-0000beef.sock", null, false);
    const old = new Date(Date.now() - 120_000);
    utimesSync(bare, old, old);
    const dead = await enrol("term-0000dead.sock", { pid: 2 ** 22 + 12345 }, false);
    const { w, supervisor } = watcher();
    await w.scan();
    expect(supervisor.adoptLaunched).not.toHaveBeenCalled();
    // The holder owns its socket and the startup sweep the rest: nothing is removed here.
    expect(existsSync(bare)).toBe(true);
    expect(existsSync(dead)).toBe(true);
    expect(existsSync(`${dead}.json`)).toBe(true);
  });

  it("offers a Pi it could not adopt again only later or with a new session", async () => {
    const sock = await enrol("term-0000c0de.sock", {});
    const { w, supervisor } = watcher();
    supervisor.adoptLaunched.mockResolvedValue("skipped" as never);
    const t = Date.now();
    await w.scan(t);
    await w.scan(t + 1000);
    expect(supervisor.adoptLaunched).toHaveBeenCalledTimes(1);
    await w.scan(t + 31_000);
    expect(supervisor.adoptLaunched).toHaveBeenCalledTimes(2);
    // A `/new` in that Pi rewrites the meta: offered at once.
    writeFileSync(
      `${sock}.json`,
      JSON.stringify({
        pid: process.pid,
        cwd: "/repo",
        client: null,
        sessionId: "s2",
        sessionFile: "/s2.jsonl",
        startedAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    await w.scan(t + 32_000);
    expect(supervisor.adoptLaunched).toHaveBeenCalledTimes(3);
  });

  it("removes the socket of a Pi that is gone, and stale sockets without meta", async () => {
    const dead = await enrol("ext-0000dead.sock", { pid: 2 ** 22 + 12345 });
    const bare = await enrol("ext-0000beef.sock", null, false);
    const fresh = await enrol("ext-0000f00d.sock", null, false);
    const old = new Date(Date.now() - 120_000);
    utimesSync(bare, old, old);
    const { w, supervisor } = watcher();
    await w.scan();
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(`${dead}.json`)).toBe(false);
    expect(existsSync(bare)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(supervisor.adoptExternal).not.toHaveBeenCalled();
  });

  it("removes a socket nothing listens on, even while its Pi still runs", async () => {
    // A socket left behind: its Pi still runs, but nothing listens on it.
    const stale = await enrol("ext-0000c0de.sock", {}, false);
    const { w, supervisor } = watcher();
    await w.scan();
    await w.scan();
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(`${stale}.json`)).toBe(false);
    expect(supervisor.adoptExternal).not.toHaveBeenCalled();
  });
});

describe("launchedHolders", () => {
  it("keeps holders whose Pi or, before the meta, holder still runs", async () => {
    const withMeta = await enrol("term-0000abcd.sock", {});
    await enrol("term-0000dead.sock", { pid: 2 ** 22 + 12345 });
    const early = await enrol("term-0000beef.sock", null);
    writeFileSync(`${early}.launch`, String(process.pid));
    const gone = await enrol("term-0000f00d.sock", null);
    writeFileSync(`${gone}.launch`, String(2 ** 22 + 12345));
    await enrol("term-0000c0de.sock", null);
    expect(launchedHolders([join(dir, "runtime")]).sort()).toEqual([early, withMeta].sort());
  });
});
