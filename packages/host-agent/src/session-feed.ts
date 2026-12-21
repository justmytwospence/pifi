/**
 * Forwards another runtime's session snapshot (a Pi Roam server's, written by its `pifi.sessions` plugin) to the
 * coordinator, read-only. Opt-in twice: the owner enables the provider, and `<state dir>/session-feed.json` names the
 * enrollment and source here. Nothing of a snapshot is logged, kept on disk or put in the outbox: only the latest
 * fresh one travels, as an ephemeral frame, and a missing, stale or unsafe file clears it.
 */
import { constants } from "node:fs";
import { lstat, open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type HostSessionFeed,
  SESSION_FEED_MAX_BYTES,
  SessionFeed,
  SessionFeedOrigin,
  SessionFeedPrefix,
  SessionFeedSourceId,
} from "@pifi/protocol";
import { z } from "zod";
import type { CoordinatorLink } from "./link.js";
import { allowsPrivateCommand } from "./link.js";

/** A snapshot older than this (by its own time) is stale. */
export const FEED_MAX_AGE_MS = 35_000;
/** A snapshot more than this ahead of this machine's clock is refused. */
export const FEED_MAX_SKEW_MS = 5_000;
export const FEED_POLL_MS = 5_000;

export const SessionFeedConfig = z.strictObject({
  hostId: z.string().min(1),
  coordinatorUrl: z.string().min(1),
  sourceId: SessionFeedSourceId,
  label: z.string().min(1).max(48),
  origin: SessionFeedOrigin,
  arrivalPrefix: SessionFeedPrefix,
});
export type SessionFeedConfig = z.infer<typeof SessionFeedConfig>;

/**
 * The opt-in config, read once at start: only for the enrollment it names (this host on this coordinator) and only
 * over a link that may carry private data (https, or literal loopback). Missing or not matching: null (no feed).
 */
export async function readFeedConfig(
  root: string,
  coordinatorUrl: string,
  hostId: string,
): Promise<SessionFeedConfig | null> {
  let raw: string;
  try {
    raw = await readFile(join(root, "session-feed.json"), "utf8");
  } catch {
    return null;
  }
  let parsed: SessionFeedConfig;
  try {
    parsed = SessionFeedConfig.parse(JSON.parse(raw));
  } catch {
    throw new Error("session-feed.json is not a valid session feed config");
  }
  if (parsed.hostId !== hostId || parsed.coordinatorUrl !== coordinatorUrl) return null;
  if (!allowsPrivateCommand(coordinatorUrl)) return null;
  return parsed;
}

/** `~/.local/state/pifi-feeds`, where providers write. */
export function feedDir(home = homedir()): string {
  return join(home, ".local", "state", "pifi-feeds");
}

const uid = () => process.getuid?.();

/** A private regular file of this user (no link), or a private folder. */
async function privateEntry(path: string, kind: "file" | "dir"): Promise<boolean> {
  try {
    const st = await lstat(path);
    if (kind === "file" ? !st.isFile() : !st.isDirectory()) return false;
    return st.uid === uid() && (st.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

/**
 * The provider's current snapshot as the host sends it, or null: no marker (export off), a file that is missing,
 * unsafe (a link, another user's, readable by others, too big), malformed, of another source or label, stale, or from
 * the future.
 */
export async function readFeed(
  config: SessionFeedConfig,
  dir = feedDir(),
  now = Date.now(),
): Promise<HostSessionFeed | null> {
  if (!(await privateEntry(dir, "dir"))) return null;
  // The owner's switch: removing it stops the feed at once, whatever the provider last wrote.
  if (!(await privateEntry(join(dir, `${config.sourceId}.enabled`), "file"))) return null;
  const path = join(dir, `${config.sourceId}.json`);
  let text: string;
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const st = await handle.stat();
      if (!st.isFile() || st.uid !== uid() || (st.mode & 0o077) !== 0) return null;
      if (st.size > SESSION_FEED_MAX_BYTES) return null;
      const buf = Buffer.alloc(st.size);
      const { bytesRead } = await handle.read(buf, 0, st.size, 0);
      text = buf.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
  let snap: SessionFeed;
  try {
    snap = SessionFeed.parse(JSON.parse(text));
  } catch {
    return null;
  }
  if (snap.sourceId !== config.sourceId || snap.label !== config.label) return null;
  if (snap.generatedAt > now + FEED_MAX_SKEW_MS || now - snap.generatedAt > FEED_MAX_AGE_MS)
    return null;
  return {
    sourceId: snap.sourceId,
    label: snap.label,
    origin: config.origin,
    arrivalPrefix: config.arrivalPrefix,
    generatedAt: snap.generatedAt,
    partial: snap.partial,
    rows: snap.rows,
  };
}

/**
 * Sends the latest fresh snapshot after each welcome and whenever it changes (checked every 5 s), and a clear when it
 * goes away. One read at a time; a reconnect sends the latest again.
 */
export function startSessionFeed(
  link: Pick<CoordinatorLink, "sendSessionFeed" | "events">,
  config: SessionFeedConfig,
  opts: { dir?: string; everyMs?: number; now?: () => number } = {},
): { stop(): void } {
  let sent: string | null = null;
  let reading = false;
  let stopped = false;
  const tick = async () => {
    if (reading || stopped) return;
    reading = true;
    try {
      const feed = await readFeed(config, opts.dir, (opts.now ?? Date.now)());
      if (stopped) return;
      const key = feed === null ? "null" : JSON.stringify(feed);
      if (key === sent) return;
      // Sent only once the coordinator took the feature; a refused send is tried again next time.
      if (link.sendSessionFeed(feed)) sent = key;
    } finally {
      reading = false;
    }
  };
  const onWelcome = () => {
    sent = null;
    void tick();
  };
  const onDisconnected = () => {
    sent = null;
  };
  link.events.on("welcome", onWelcome);
  link.events.on("disconnected", onDisconnected);
  const timer = setInterval(() => void tick(), opts.everyMs ?? FEED_POLL_MS);
  timer.unref?.();
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
      link.events.off("welcome", onWelcome);
      link.events.off("disconnected", onDisconnected);
    },
  };
}
