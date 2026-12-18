import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireDaemonLock,
  daemonLockFile,
  ensureClientDaemon,
  lockHolder,
  type ProcessHelpers,
} from "../src/commands/client.js";

let state: string;
let env: Record<string, string>;
beforeEach(() => {
  state = mkdtempSync(join(tmpdir(), "pifi-client-lock-"));
  env = { XDG_STATE_HOME: state };
  mkdirSync(join(state, "pifi-tmux", "work"), { recursive: true });
});
afterEach(() => rmSync(state, { recursive: true, force: true }));

/** Processes by pid: their command lines. */
function procs(table: Record<number, string>): ProcessHelpers {
  return { alive: (pid) => pid in table, args: (pid) => table[pid] ?? null };
}

const DAEMON = "node /pifi.js clients daemon --kind tmux --session work";

describe("the daemon lock", () => {
  it("is exclusive while its daemon runs, and a stale one is replaced", () => {
    const lock = daemonLockFile("tmux", "work", env);
    const p = procs({ 100: DAEMON, 200: DAEMON, 300: "/usr/bin/vim" });
    expect(acquireDaemonLock(lock, "tmux", 100, p)).toBe(true);
    expect(readFileSync(lock, "utf8")).toBe("100");
    expect(acquireDaemonLock(lock, "tmux", 100, p)).toBe(true);
    expect(acquireDaemonLock(lock, "tmux", 200, p)).toBe(false);
    expect(lockHolder(lock, "tmux", p)).toBe(100);
    // Its daemon is gone.
    expect(acquireDaemonLock(lock, "tmux", 200, procs({ 200: DAEMON }))).toBe(true);
    expect(readFileSync(lock, "utf8")).toBe("200");
    // Its pid now runs something else.
    writeFileSync(lock, "300");
    expect(lockHolder(lock, "tmux", p)).toBeNull();
    expect(acquireDaemonLock(lock, "tmux", 100, p)).toBe(true);
    expect(readFileSync(lock, "utf8")).toBe("100");
    // `pifi tmux daemon` (an older plugin script) and `pifi client daemon` (an older CLI) count
    // as a daemon too.
    writeFileSync(lock, "400");
    expect(lockHolder(lock, "tmux", procs({ 400: "pifi tmux daemon" }))).toBe(400);
    expect(
      lockHolder(lock, "tmux", procs({ 400: "node /pifi.js client daemon --kind tmux" })),
    ).toBe(400);
  });

  it("ensure starts a daemon only when no live daemon holds the lock or the pid file", () => {
    const fakeSpawn = vi.fn(() => ({ on: vi.fn(), unref: vi.fn() }));
    const ensure = (p: ProcessHelpers) =>
      ensureClientDaemon("tmux", "work", env, {
        proc: p,
        spawn: fakeSpawn as any,
        script: "/pifi.js",
      });
    const lock = daemonLockFile("tmux", "work", env);
    writeFileSync(lock, "100");
    ensure(procs({ 100: DAEMON }));
    expect(fakeSpawn).not.toHaveBeenCalled();
    // A daemon of an older CLI, which writes only daemon.pid.
    rmSync(lock);
    writeFileSync(join(state, "pifi-tmux", "work", "daemon.pid"), "100");
    ensure(procs({ 100: DAEMON }));
    expect(fakeSpawn).not.toHaveBeenCalled();
    // Pid reused by something else.
    ensure(procs({ 100: "/usr/bin/vim" }));
    expect(fakeSpawn).toHaveBeenCalledTimes(1);
    expect((fakeSpawn.mock.calls[0] as unknown[])[1]).toEqual([
      "/pifi.js",
      "clients",
      "daemon",
      "--kind",
      "tmux",
      "--session",
      "work",
      "--ensure",
    ]);
  });
});
