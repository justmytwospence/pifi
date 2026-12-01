import { chmodSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** The part of node-pty a probe needs. */
interface PtyProbeModule {
  spawn(
    file: string,
    args: string[],
    opts: { name: string; cols: number; rows: number; cwd: string; env: NodeJS.ProcessEnv },
  ): { kill(signal?: string): void };
}

/**
 * node-pty's prebuilt `spawn-helper` must be executable. An install that does not run node-pty's
 * install script (npm's default since it started asking before running them) leaves it without
 * its mode bits, and every spawn then fails with `posix_spawnp failed`.
 */
export function ensureSpawnHelper(req: NodeJS.Require): void {
  try {
    const root = dirname(req.resolve("node-pty/package.json"));
    for (const p of [
      join(root, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"),
      join(root, "build", "Release", "spawn-helper"),
    ]) {
      if (existsSync(p) && (statSync(p).mode & 0o111) === 0) chmodSync(p, 0o755);
    }
  } catch {
    // node-pty reports its own error on spawn
  }
}

/**
 * Start a real pseudo-terminal and let it go: that node-pty loads does not mean it can spawn
 * (a helper that is not executable, a native build for another runtime). Returns why it cannot,
 * or null when it can.
 */
export function probePty(req: NodeJS.Require): string | null {
  ensureSpawnHelper(req);
  let pty: PtyProbeModule;
  try {
    pty = req("node-pty") as PtyProbeModule;
  } catch (err) {
    return `node-pty is not available: ${(err as Error).message}`;
  }
  const win = process.platform === "win32";
  try {
    const child = pty.spawn(win ? "cmd.exe" : "/bin/sh", win ? ["/c", "exit"] : ["-c", "exit 0"], {
      name: "xterm-256color",
      cols: 80,
      rows: 24,
      cwd: tmpdir(),
      env: process.env,
    });
    try {
      child.kill();
    } catch {
      // already gone
    }
    return null;
  } catch (err) {
    return `node-pty cannot start a terminal: ${(err as Error).message}`;
  }
}
