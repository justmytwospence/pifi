import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { MediaSink } from "@pifi/pi-runtime";
import { imageInfo, type MediaReadResult, PiFiError, SHA256_RE } from "@pifi/protocol";

export const HOST_MEDIA_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const TMP_MAX_AGE_MS = 60 * 60 * 1000;

const invalid = () => new PiFiError("invalid_request", "Invalid image hash");
const gone = () => new PiFiError("not_found", "This image is no longer on the host");

/** Transcript images the host has seen, by content hash: `<dir>/<sha[0..2]>/<sha>`. */
export class HostMediaStore implements MediaSink {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  private path(sha256: string): string {
    if (!SHA256_RE.test(sha256)) throw invalid();
    return join(this.dir, sha256.slice(0, 2), sha256);
  }

  put(sha256: string, bytes: Uint8Array): void {
    const file = this.path(sha256);
    if (existsSync(file)) {
      const now = new Date();
      utimesSync(file, now, now);
      return;
    }
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, bytes, { mode: 0o600 });
    renameSync(tmp, file);
  }

  async read(sha256: string): Promise<MediaReadResult> {
    const file = this.path(sha256);
    let bytes: Buffer;
    try {
      bytes = await readFile(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw gone();
      throw err;
    }
    const info = imageInfo(bytes);
    if (!info) throw gone();
    return { mimeType: info.mimeType, data: bytes.toString("base64") };
  }

  /** Remove images not seen for `maxAgeMs` and stale temporary files; returns files removed. */
  prune(maxAgeMs = HOST_MEDIA_RETENTION_MS): number {
    let removed = 0;
    const now = Date.now();
    let shards: string[] = [];
    try {
      shards = readdirSync(this.dir);
    } catch {
      return 0;
    }
    for (const shard of shards) {
      const shardDir = join(this.dir, shard);
      try {
        for (const name of readdirSync(shardDir)) {
          const file = join(shardDir, name);
          try {
            const age = now - statSync(file).mtimeMs;
            const limit = name.endsWith(".tmp") ? TMP_MAX_AGE_MS : maxAgeMs;
            if (age > limit) {
              unlinkSync(file);
              removed++;
            }
          } catch {
            // per-file errors never stop a prune
          }
        }
        if (readdirSync(shardDir).length === 0) rmdirSync(shardDir);
      } catch {
        // not a shard directory
      }
    }
    return removed;
  }
}
