import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { isAbsolute, join, parse, resolve, sep } from "node:path";
import {
  HOST_ACTIVITY_MAX_BYTES,
  HOST_ACTIVITY_TTL_MS,
  type HostActivityResult,
  HostActivityV1,
} from "@pifi/protocol";

function safeDirectory(stat: Stats, uid: number, privateMode: boolean): boolean {
  if (!stat.isDirectory()) return false;
  const mode = stat.mode & 0o7777;
  if (privateMode) return stat.uid === uid && mode === 0o700;
  // Root-owned sticky directories do not let another user replace our entries.
  return (
    (stat.uid === uid || stat.uid === 0) &&
    (!(mode & 0o022) || (stat.uid === 0 && !!(mode & 0o1000)))
  );
}

function safeFile(stat: Stats, uid: number): boolean {
  return stat.isFile() && stat.uid === uid && stat.nlink === 1 && (stat.mode & 0o7777) === 0o600;
}

/** Read only the portable display file; never discover producers, projects or session files. */
async function readView(): Promise<HostActivityV1 | undefined> {
  try {
    const uid = process.getuid?.();
    const home = homedir();
    if (uid === undefined || !isAbsolute(home)) return undefined;
    const cache = join(resolve(home), ".cache");
    const key = createHash("sha256").update(hostname()).digest("hex").slice(0, 16);
    const root = parse(cache).root;
    const ancestors = cache.slice(root.length).split(sep).filter(Boolean);
    let dir = root;
    if (!safeDirectory(await lstat(dir), uid, false)) return undefined;
    for (const part of ancestors) {
      dir = join(dir, part);
      if (!safeDirectory(await lstat(dir), uid, false)) return undefined;
    }
    for (const part of ["pi-host-activity", "v1", key]) {
      dir = join(dir, part);
      if (!safeDirectory(await lstat(dir), uid, true)) return undefined;
    }
    const path = join(dir, "current.json");
    for (let attempt = 0; attempt < 2; attempt++) {
      const file = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await file.stat();
        if (stat.nlink === 0 && attempt === 0) continue; // concurrent atomic replacement
        if (!safeFile(stat, uid) || stat.size > HOST_ACTIVITY_MAX_BYTES) return undefined;
        const buffer = Buffer.alloc(HOST_ACTIVITY_MAX_BYTES + 1);
        let size = 0;
        while (size < buffer.length) {
          const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
          if (!bytesRead) break;
          size += bytesRead;
        }
        const after = await file.stat();
        if (after.nlink === 0 && attempt === 0) continue;
        if (!safeFile(after, uid) || size > HOST_ACTIVITY_MAX_BYTES || size !== after.size)
          return undefined;
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size));
        const view = HostActivityV1.safeParse(JSON.parse(decoded));
        return view.success ? view.data : undefined;
      } finally {
        await file.close();
      }
    }
  } catch {
    // Unavailable, unsafe and malformed files reveal neither the path nor the contents.
  }
  return undefined;
}

let inFlight: Promise<HostActivityV1 | undefined> | undefined;

export async function readHostActivity(now?: number): Promise<HostActivityResult> {
  if (!inFlight) {
    const io = readView();
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), 3000);
    });
    inFlight = Promise.race([io, deadline]);
    // Keep the I/O lock even after the response deadline expires.
    void io.finally(() => {
      clearTimeout(timer);
      inFlight = undefined;
    });
  }
  const view = await inFlight;
  if (!view) return { state: "unavailable" };
  const clock = now ?? Date.now();
  if (view.sampledAt > clock + 2000 || clock - view.sampledAt > HOST_ACTIVITY_TTL_MS)
    return { state: "stale" };
  return { state: "available", view, ageMs: Math.max(0, clock - view.sampledAt) };
}
