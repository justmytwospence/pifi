import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { defaultStateDir, sessionMarkerPath, socketDirs } from "@pifi/pi-runtime";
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

/**
 * The socket of the holder running `sessionId` on this machine: a `*.sock` in the runtime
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
      if (!name.endsWith(".sock")) continue;
      const path = join(d, name);
      if (markedSession(path) !== sessionId) continue;
      if (await accepts(path, 500)) return path;
    }
  }
  return null;
}
