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

  it("PiFi's own Pi and its children are ignored", async () => {
    const d = dir();
    // A stand-in for Pi that runs a tool in the worktree.
    const pi = await start(
      process.execPath,
      [
        "-e",
        "require('node:child_process').spawn('sleep', ['30'], { stdio: 'ignore' }); setTimeout(() => {}, 30000)",
      ],
      d,
    );
    const other = await start("sleep", ["30"], d);
    const users = (await cwdUsers(d))?.map((u) => u.pid) ?? [];
    expect(users).toContain(pi.pid);
    expect(users.length).toBeGreaterThanOrEqual(3);
    expect(await cwdUsers(d, {}, { ignoreTrees: [pi.pid!] })).toEqual([
      { pid: other.pid, name: expect.stringContaining("sleep") },
    ]);
  });
});

it("returns null when processes cannot be listed", async () => {
  vi.stubEnv("PATH", "/nonexistent");
  // macOS needs lsof and ps.
  expect(await cwdUsers(dir(), { platform: "darwin" })).toBeNull();
  expect(await inUseBy(dir(), { platform: "darwin" })).toBe("a program PiFi could not identify");
});

describe("cwdUsers on Linux", () => {
  /**
   * A stub /proc: pid -> [comm, cwd, ppid] (cwd null: no cwd link, as for a zombie; "denied": a
   * cwd that cannot be read while the rest of the entry can, as for a process the kernel shields
   * from this user; ppid default 1).
   */
  function proc(procs: Record<number, [string, string | null, number?]>): {
    root: string;
    work: string;
    source: { platform: "linux"; procRoot: string };
  } {
    const base = dir();
    const root = join(base, "proc");
    const work = join(base, "work");
    mkdirSync(join(work, "sub"), { recursive: true });
    for (const [pid, [comm, cwd, ppid]] of Object.entries(procs)) {
      mkdirSync(join(root, pid), { recursive: true });
      writeFileSync(join(root, pid, "comm"), `${comm}\n`);
      writeFileSync(
        join(root, pid, "stat"),
        `${pid} (${comm} x) S ${ppid ?? (pid === "1" ? 0 : 1)} ${pid} 0\n`,
      );
      // readlink fails on a file that is not a link, as it does on a cwd the kernel withholds.
      if (cwd === "denied") writeFileSync(join(root, pid, "cwd"), "");
      else if (cwd !== null) symlinkSync(cwd.replace("$WORK", work), join(root, pid, "cwd"));
    }
    writeFileSync(join(root, "uptime"), "1 1\n");
    return {
      root,
      work,
      source: { platform: "linux", procRoot: root },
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

  it("PiFi's own Pi and its children are ignored", async () => {
    const p = proc({
      1: ["systemd", "/"],
      40: ["tmux", "$WORK", 1],
      200: ["node", "$WORK", 40], // the holder: Pi's direct parent
      201: ["pi", "$WORK", 200],
      202: ["node", "/elsewhere", 201], // an MCP server outside the worktree
      203: ["make", "$WORK/sub", 202], // its child, in the worktree
      300: ["vim", "$WORK", 40],
    });
    expect((await cwdUsers(p.work, p.source))?.map((u) => u.pid)).toEqual([40, 200, 201, 203, 300]);
    expect(await cwdUsers(p.work, p.source, { ignoreTrees: [201] })).toEqual([
      { pid: 40, name: "tmux" },
      { pid: 300, name: "vim" },
    ]);
    expect(await inUseBy(p.work, p.source, { ignoreTrees: [201, 999] })).toBe("tmux (pid 40)");
  });

  it("unknown when pid 1 is not the host's init (a container's own pid namespace)", async () => {
    const p = proc({ 1: ["node", "/app"] });
    expect(await cwdUsers(p.work, p.source)).toBeNull();
    const q = proc({ 1: ["docker-init", "/"] });
    expect(await cwdUsers(q.work, q.source)).toBeNull();
    expect(await inUseBy(q.work, q.source)).toBe("a program PiFi could not identify");
  });

  it("unknown when pid 1 cannot be read", async () => {
    const p = proc({ 100: ["vim", "/elsewhere"] });
    expect(await cwdUsers(p.work, p.source)).toBeNull();
  });

  it.skipIf(process.getuid?.() === 0)("an unreadable process is skipped", async () => {
    const p = proc({ 1: ["systemd", "/"], 100: ["sshd", "$WORK"], 101: ["vim", "$WORK"] });
    chmodSync(join(p.root, "100"), 0o000);
    try {
      const counts: number[] = [];
      expect(await cwdUsers(p.work, p.source, { onUnreadable: (n) => counts.push(n) })).toEqual([
        { pid: 101, name: "vim" },
      ]);
      expect(counts).toEqual([1]);
    } finally {
      chmodSync(join(p.root, "100"), 0o700);
    }
  });

  it("a non-dumpable process of this user's is skipped; its children still count", async () => {
    // As `systemd --user`, its `(sd-pam)` or ssh-agent: listed, but its cwd is withheld.
    const p = proc({
      1: ["systemd", "/"],
      50: ["systemd", "denied"],
      51: ["(sd-pam)", "denied", 50],
      60: ["ssh-agent", "denied"],
      70: ["make", "$WORK/sub", 50],
    });
    const counts: number[] = [];
    expect(await cwdUsers(p.work, p.source, { onUnreadable: (n) => counts.push(n) })).toEqual([
      { pid: 70, name: "make" },
    ]);
    expect(counts).toEqual([3]);
    const q = proc({ 1: ["systemd", "/"], 50: ["systemd", "denied"], 60: ["ssh-agent", "denied"] });
    expect(await inUseBy(q.work, q.source)).toBeNull();
  });

  it.skipIf(process.getuid?.() === 0)("unknown when /proc cannot be listed", async () => {
    const p = proc({ 1: ["systemd", "/"] });
    // Pid 1 can be read, but not the list of processes.
    chmodSync(p.root, 0o100);
    try {
      expect(await cwdUsers(p.work, p.source)).toBeNull();
    } finally {
      chmodSync(p.root, 0o700);
    }
  });
});
