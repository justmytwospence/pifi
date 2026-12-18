// @module-tag slow
import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cwdUsers, inUseBy } from "../src/cwd-users.js";

const children: ChildProcess[] = [];
const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const c of children.splice(0)) c.kill("SIGKILL");
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function dir(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "pifi-cwd-users-")));
  dirs.push(d);
  return d;
}

/** Start `cmd` in `cwd` and wait until it is running. */
async function start(cmd: string, args: string[], cwd: string): Promise<ChildProcess> {
  const c = spawn(cmd, args, { cwd, stdio: "ignore" });
  children.push(c);
  await new Promise((r) => setTimeout(r, 300));
  return c;
}

// On Linux a user other than root cannot read every process's cwd, so real processes are only
// listed on macOS here; the Linux reading is tested on a stub /proc below.
describe.runIf(process.platform === "darwin")("cwdUsers on this Mac", () => {
  it("lists a process working in a directory", async () => {
    const d = dir();
    const c = await start("sleep", ["30"], d);
    const users = await cwdUsers(d);
    expect(users).toContainEqual({ pid: c.pid, name: expect.stringContaining("sleep") });
    expect(await inUseBy(d)).toMatch(/sleep \(pid \d+\)/);
  });

  it("a process in a subdirectory counts", async () => {
    const d = dir();
    const sub = join(d, "x");
    mkdirSync(sub);
    const inner = await start("sleep", ["30"], sub);
    expect((await cwdUsers(d))?.map((u) => u.pid)).toContain(inner.pid);
  });

  it("an idle shell does not count", async () => {
    const d = dir();
    const sh = await start("sh", ["-c", "read x"], d);
    expect((await cwdUsers(d))?.map((u) => u.pid)).not.toContain(sh.pid);
    expect(await inUseBy(d)).toBeNull();
  });
});

it("returns null when processes cannot be listed", async () => {
  vi.stubEnv("PATH", "/nonexistent");
  // macOS needs lsof and ps.
  expect(await cwdUsers(dir(), { platform: "darwin" })).toBeNull();
  expect(await inUseBy(dir(), { platform: "darwin" })).toBe("a program PiFi could not identify");
});

describe("cwdUsers on Linux", () => {
  /** A stub /proc: pid -> [comm, cwd] (cwd null: no cwd link, as for a zombie). */
  function proc(procs: Record<number, [string, string | null]>): {
    root: string;
    work: string;
    source: { platform: "linux"; procRoot: string; dockerenv: string };
  } {
    const base = dir();
    const root = join(base, "proc");
    const work = join(base, "work");
    mkdirSync(join(work, "sub"), { recursive: true });
    for (const [pid, [comm, cwd]] of Object.entries(procs)) {
      mkdirSync(join(root, pid), { recursive: true });
      writeFileSync(join(root, pid, "comm"), `${comm}\n`);
      if (cwd !== null) symlinkSync(cwd.replace("$WORK", work), join(root, pid, "cwd"));
    }
    writeFileSync(join(root, "uptime"), "1 1\n");
    return {
      root,
      work,
      source: { platform: "linux", procRoot: root, dockerenv: join(base, "dockerenv") },
    };
  }

  it("reads names and working directories from /proc", async () => {
    const p = proc({
      1: ["systemd", "/"],
      100: ["vim", "$WORK"],
      101: ["zsh", "$WORK"],
      102: ["node", "/elsewhere"],
      103: ["make", "$WORK/sub"],
      104: ["defunct", null],
    });
    expect(await cwdUsers(p.work, p.source)).toEqual([
      { pid: 100, name: "vim" },
      { pid: 103, name: "make" },
    ]);
    expect(await inUseBy(p.work, p.source)).toBe("vim (pid 100)");
  });

  it("nobody: null", async () => {
    const p = proc({ 1: ["init", "/"], 101: ["bash", "$WORK"] });
    expect(await cwdUsers(p.work, p.source)).toEqual([]);
    expect(await inUseBy(p.work, p.source)).toBeNull();
  });

  it("unknown in a Docker container", async () => {
    const p = proc({ 1: ["systemd", "/"] });
    writeFileSync(p.source.dockerenv, "");
    expect(await cwdUsers(p.work, p.source)).toBeNull();
    expect(await inUseBy(p.work, p.source)).toBe("a program PiFi could not identify");
  });

  it("unknown when pid 1 is not the host's init", async () => {
    const p = proc({ 1: ["node", "/app"] });
    expect(await cwdUsers(p.work, p.source)).toBeNull();
  });

  it("unknown when pid 1 cannot be read", async () => {
    const p = proc({ 100: ["vim", "/elsewhere"] });
    expect(await cwdUsers(p.work, p.source)).toBeNull();
  });

  it.skipIf(process.getuid?.() === 0)(
    "unknown when another process's cwd may not be read",
    async () => {
      const p = proc({ 1: ["systemd", "/"], 100: ["sshd", "/"] });
      chmodSync(join(p.root, "100"), 0o000);
      try {
        expect(await cwdUsers(p.work, p.source)).toBeNull();
      } finally {
        chmodSync(join(p.root, "100"), 0o700);
      }
    },
  );
});
