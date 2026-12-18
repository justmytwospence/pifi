import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import {
  defaultStateDir,
  hostPidPath,
  redirectPath,
  sessionMarkerPath,
  socketDirs,
} from "@pifi/pi-runtime";
import { SAFE_ID } from "@pifi/protocol";
import type { Env } from "./paths.js";

/*
 * Terminal holders on this machine, found through the host agent's runtime directory: a view of a
 * local session attaches to its holder directly, without the coordinator.
 */

/**
 * The local host agent's runtime directory (`<state dir>/runtime`, the state dir being
 * `PIFI_STATE_DIR` or the platform default), or null when no host agent has run here.
 */
export function runtimeDir(env: Env): string | null {
  const dir = join(env.PIFI_STATE_DIR?.trim() || defaultStateDir(env), "runtime");
  return existsSync(dir) ? dir : null;
}

/** The session id the host agent recorded beside a holder's socket, or null. */
export function markedSession(socketPath: string): string | null {
  try {
    const id = readFileSync(sessionMarkerPath(socketPath), "utf8").trim();
    return id || null;
  } catch {
    return null;
  }
}

/**
 * Whether the host agent runs here: the pid in `<runtime>/host.pid` is a live process. Waits up
 * to `waitMs` (polling every 250 ms) for one that is starting.
 */
export async function hostAgentAlive(env: Env, waitMs = 5000): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const dir = runtimeDir(env);
    if (dir && pidAlive(dir)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
}

function pidAlive(dir: string): boolean {
  try {
    const pid = Number(readFileSync(hostPidPath(dir), "utf8").trim());
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it runs, under another user.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Where the host agent sent a holder `pifi run` started instead of adopting it (see `redirectPath`). */
export interface Redirect {
  sessionId: string;
  reason: "live" | "managed";
}

/** The redirect file beside a holder's socket, or null when there is none (or it is not one). */
export function readRedirect(socketPath: string): Redirect | null {
  try {
    const raw = JSON.parse(readFileSync(redirectPath(socketPath), "utf8"));
    if (typeof raw?.sessionId !== "string" || !SAFE_ID.test(raw.sessionId)) return null;
    return { sessionId: raw.sessionId, reason: raw.reason === "live" ? "live" : "managed" };
  } catch {
    return null;
  }
}

/** Whether something accepts a connection on a Unix socket within `timeoutMs`. */
export function accepts(socketPath: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createConnection(socketPath);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      s.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

/** A terminal holder's socket name (`shortSocketPath(dir, "term")`). */
const HOLDER_SOCKET = /^term-[0-9a-f]{8}\.sock$/;

/**
 * The socket of the holder running `sessionId` on this machine: a `term-*.sock` in the runtime
 * directory whose session marker names it and that accepts a connection within 500 ms. Null
 * when there is none (another machine's session, a stopped one, or no host agent here).
 */
export async function findLocalHolder(sessionId: string, env: Env): Promise<string | null> {
  const dir = runtimeDir(env);
  if (!dir) return null;
  for (const d of socketDirs(dir)) {
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!HOLDER_SOCKET.test(name)) continue;
      const path = join(d, name);
      if (markedSession(path) !== sessionId) continue;
      if (await accepts(path, 500)) return path;
    }
  }
  return null;
}
