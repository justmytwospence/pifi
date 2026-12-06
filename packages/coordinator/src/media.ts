import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  type EventEnvelope,
  imageInfo,
  MEDIA_MAX_BYTES,
  type MediaMime,
  MediaReadResult,
  PiFiError,
  SHA256_RE,
  type TranscriptItem,
} from "@pifi/protocol";
import type { Logger } from "pino";
import type { EventHub } from "./event-hub.js";
import type { HostHub } from "./host-hub.js";
import type { Store } from "./store.js";

export const MEDIA_CACHE_MAX_BYTES = 2 * 1024 ** 3;
const PREFETCH_QUEUE_MAX = 500;
const PREFETCH_CONCURRENCY = 2;
const HOST_READ_TIMEOUT_MS = 30_000;

export interface CachedMedia {
  bytes: Buffer;
  mimeType: MediaMime;
}

interface IndexEntry {
  size: number;
  mtimeMs: number;
}

/** Image bytes by content hash on disk: `<dir>/<sha[0..2]>/<sha>`, least recently used out first. */
export class MediaCache {
  private readonly dir: string;
  private readonly maxBytes: number;
  private readonly index = new Map<string, IndexEntry>();
  totalBytes = 0;

  constructor(opts: { dir: string; maxBytes?: number }) {
    this.dir = opts.dir;
    this.maxBytes = opts.maxBytes ?? MEDIA_CACHE_MAX_BYTES;
  }

  private path(sha: string): string {
    return join(this.dir, sha.slice(0, 2), sha);
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    this.index.clear();
    this.totalBytes = 0;
    for (const shard of await readdir(this.dir).catch(() => [] as string[])) {
      const shardDir = join(this.dir, shard);
      for (const name of await readdir(shardDir).catch(() => [] as string[])) {
        const file = join(shardDir, name);
        if (name.endsWith(".tmp")) {
          await unlink(file).catch(() => {});
          continue;
        }
        if (!SHA256_RE.test(name)) continue;
        const st = await stat(file).catch(() => null);
        if (!st?.isFile()) continue;
        this.index.set(name, { size: st.size, mtimeMs: st.mtimeMs });
        this.totalBytes += st.size;
      }
    }
  }

  has(sha: string): boolean {
    return this.index.has(sha);
  }

  async get(sha: string): Promise<CachedMedia | null> {
    if (!SHA256_RE.test(sha) || !this.index.has(sha)) return null;
    let bytes: Buffer;
    try {
      bytes = await readFile(this.path(sha));
    } catch {
      this.drop(sha);
      return null;
    }
    const info = imageInfo(bytes);
    if (!info) {
      this.drop(sha);
      return null;
    }
    const now = new Date();
    const entry = this.index.get(sha);
    if (entry) entry.mtimeMs = now.getTime();
    void utimes(this.path(sha), now, now).catch(() => {});
    return { bytes, mimeType: info.mimeType };
  }

  async put(sha: string, bytes: Buffer): Promise<MediaMime> {
    if (bytes.length > MEDIA_MAX_BYTES) throw new PiFiError("too_large", "The image is too large");
    if (!SHA256_RE.test(sha) || createHash("sha256").update(bytes).digest("hex") !== sha) {
      throw new PiFiError("internal", "The host sent a different image");
    }
    const info = imageInfo(bytes);
    if (!info) throw new PiFiError("internal", "The host sent something that is not an image");
    if (!this.index.has(sha)) {
      const file = this.path(sha);
      await mkdir(join(this.dir, sha.slice(0, 2)), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
      await writeFile(tmp, bytes, { mode: 0o600 });
      await rename(tmp, file);
      this.index.set(sha, { size: bytes.length, mtimeMs: Date.now() });
      this.totalBytes += bytes.length;
      await this.evict(sha);
    }
    return info.mimeType;
  }

  private drop(sha: string): void {
    const e = this.index.get(sha);
    if (!e) return;
    this.index.delete(sha);
    this.totalBytes -= e.size;
  }

  private async evict(keep: string): Promise<void> {
    if (this.totalBytes <= this.maxBytes) return;
    const target = this.maxBytes * 0.9;
    const oldest = [...this.index.entries()]
      .filter(([sha]) => sha !== keep)
      .sort((a, b) => a[1].mtimeMs - b[1].mtimeMs);
    for (const [sha] of oldest) {
      if (this.totalBytes <= target) break;
      this.drop(sha);
      await unlink(this.path(sha)).catch(() => {});
    }
  }
}

interface MediaDeps {
  store: Store;
  hostHub: HostHub;
  hub: EventHub;
  log: Logger;
}

/** Brings transcript images from hosts into the cache, ahead of time and on demand. */
export class MediaService {
  private readonly inflight = new Map<string, Promise<CachedMedia>>();
  private queue: { sessionId: string; sha: string }[] = [];
  private queued = new Set<string>();
  private active = 0;
  private stopped = false;
  private readonly onEvent = (ev: EventEnvelope) => {
    if (ev.type !== "transcript.item") return;
    const item = ev.data as TranscriptItem;
    if (item.kind !== "tool" && item.kind !== "user") return;
    for (const m of item.data.media ?? []) {
      if (this.cache.has(m.sha256) || this.queued.has(m.sha256)) continue;
      if (this.queue.length >= PREFETCH_QUEUE_MAX) return;
      this.queued.add(m.sha256);
      this.queue.push({ sessionId: item.sessionId, sha: m.sha256 });
    }
    this.pump();
  };

  constructor(
    private readonly deps: MediaDeps,
    private readonly cache: MediaCache,
  ) {}

  async start(): Promise<void> {
    await this.cache.init();
    this.deps.hub.on("event", this.onEvent);
  }

  stop(): void {
    this.stopped = true;
    this.deps.hub.off("event", this.onEvent);
    this.queue = [];
    this.queued.clear();
  }

  async load(sessionId: string, sha: string): Promise<CachedMedia> {
    if (!SHA256_RE.test(sha)) throw new PiFiError("invalid_request", "Invalid image hash");
    const session = this.deps.store.sessions.require(sessionId);
    const cached = await this.cache.get(sha);
    if (cached) return cached;
    return this.fetch(session.hostId, sha);
  }

  private fetch(hostId: string, sha: string): Promise<CachedMedia> {
    const known = this.inflight.get(sha);
    if (known) return known;
    const p = (async () => {
      const { hostHub, store } = this.deps;
      if (!hostHub.isConnected(hostId)) {
        const name = store.hosts.get(hostId)?.name ?? hostId;
        throw new PiFiError(
          "host_unreachable",
          `Host ${name} is offline; the image loads when it reconnects`,
          { hostId },
        );
      }
      const raw = await hostHub.request(
        hostId,
        { type: "media.read", sha256: sha },
        { timeoutMs: HOST_READ_TIMEOUT_MS },
      );
      const result = MediaReadResult.parse(raw);
      const bytes = Buffer.from(result.data, "base64");
      const mimeType = await this.cache.put(sha, bytes);
      return { bytes, mimeType };
    })();
    this.inflight.set(sha, p);
    const done = () => this.inflight.delete(sha);
    p.then(done, done);
    return p;
  }

  private pump(): void {
    while (!this.stopped && this.active < PREFETCH_CONCURRENCY && this.queue.length > 0) {
      const next = this.queue.shift()!;
      this.queued.delete(next.sha);
      const session = this.deps.store.sessions.get(next.sessionId);
      if (!session || this.cache.has(next.sha) || !this.deps.hostHub.supportsMedia(session.hostId))
        continue;
      this.active++;
      this.fetch(session.hostId, next.sha)
        .catch((err) =>
          this.deps.log.debug(
            { err: (err as Error).message, sha: next.sha },
            "image prefetch failed",
          ),
        )
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }
}
