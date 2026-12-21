import { EventEmitter } from "node:events";
import { chmod, mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostSessionFeed } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  FEED_MAX_AGE_MS,
  readFeed,
  readFeedConfig,
  type SessionFeedConfig,
  startSessionFeed,
} from "../src/session-feed.js";

const config: SessionFeedConfig = {
  hostId: "hst_1",
  coordinatorUrl: "https://pifi.example.com",
  sourceId: "roam",
  label: "Pi Roam",
  origin: null,
  arrivalPrefix: "/at/w/",
};
const snapshot = (generatedAt: number, over: Record<string, unknown> = {}) => ({
  v: 1,
  sourceId: "roam",
  label: "Pi Roam",
  generatedAt,
  partial: false,
  rows: [{ id: "ws_1", title: "Fix login", status: "idle", touchedAt: 1, waiting: 0 }],
  ...over,
});

async function feedDir(opts: { marker?: boolean; snap?: unknown } = {}) {
  const dir = join(await mkdtemp(join(tmpdir(), "feeds-")), "pifi-feeds");
  await mkdir(dir, { mode: 0o700 });
  if (opts.marker !== false) await writeFile(join(dir, "roam.enabled"), "/data\n", { mode: 0o600 });
  if (opts.snap !== undefined)
    await writeFile(join(dir, "roam.json"), JSON.stringify(opts.snap), { mode: 0o600 });
  return dir;
}

describe("readFeedConfig", () => {
  it("is for the enrollment it names, over a private link only", async () => {
    const root = await mkdtemp(join(tmpdir(), "state-"));
    expect(await readFeedConfig(root, config.coordinatorUrl, config.hostId)).toBeNull();
    await writeFile(join(root, "session-feed.json"), JSON.stringify(config));
    expect(await readFeedConfig(root, config.coordinatorUrl, config.hostId)).toEqual(config);
    expect(await readFeedConfig(root, config.coordinatorUrl, "hst_preview")).toBeNull();
    expect(await readFeedConfig(root, "https://other.example.com", config.hostId)).toBeNull();
    const insecure = { ...config, coordinatorUrl: "http://pifi:7400" };
    await writeFile(join(root, "session-feed.json"), JSON.stringify(insecure));
    expect(await readFeedConfig(root, insecure.coordinatorUrl, config.hostId)).toBeNull();
    await writeFile(
      join(root, "session-feed.json"),
      JSON.stringify({ ...config, origin: "http://x" }),
    );
    await expect(readFeedConfig(root, config.coordinatorUrl, config.hostId)).rejects.toThrow();
  });
});

describe("readFeed", () => {
  const now = 100_000;

  it("forwards a fresh snapshot with the owner's origin and prefix", async () => {
    const dir = await feedDir({ snap: snapshot(now - 1000) });
    const feed = await readFeed({ ...config, origin: "https://pi.example.com" }, dir, now);
    expect(feed).toEqual({
      sourceId: "roam",
      label: "Pi Roam",
      origin: "https://pi.example.com",
      arrivalPrefix: "/at/w/",
      generatedAt: now - 1000,
      partial: false,
      rows: snapshot(0).rows,
    });
  });

  it("clears when export is off, stale, from the future, malformed or of another source", async () => {
    expect(await readFeed(config, await feedDir({ marker: false, snap: snapshot(now) }), now)).toBe(
      null,
    );
    expect(await readFeed(config, await feedDir(), now)).toBeNull();
    for (const snap of [
      snapshot(now - FEED_MAX_AGE_MS - 1),
      snapshot(now + 60_000),
      snapshot(now, { sourceId: "other" }),
      snapshot(now, { label: "Not Roam" }),
      snapshot(now, { rows: [{ id: "..", title: "x" }] }),
      { nope: true },
    ])
      expect(await readFeed(config, await feedDir({ snap }), now), JSON.stringify(snap)).toBeNull();
  });

  it("refuses unsafe files and folders", async () => {
    const open = await feedDir({ snap: snapshot(now) });
    await chmod(join(open, "roam.json"), 0o644);
    expect(await readFeed(config, open, now)).toBeNull();
    const wide = await feedDir({ snap: snapshot(now) });
    await chmod(wide, 0o755);
    expect(await readFeed(config, wide, now)).toBeNull();
    const linked = await feedDir();
    const elsewhere = await mkdtemp(join(tmpdir(), "elsewhere-"));
    await writeFile(join(elsewhere, "real.json"), JSON.stringify(snapshot(now)), { mode: 0o600 });
    await symlink(join(elsewhere, "real.json"), join(linked, "roam.json"));
    expect(await readFeed(config, linked, now)).toBeNull();
  });
});

describe("startSessionFeed", () => {
  const until = async (done: () => boolean) => {
    const end = Date.now() + 5000;
    while (!done()) {
      if (Date.now() > end) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("sends distinct snapshots, clears, resends after a reconnect, and stops", async () => {
    const dir = await feedDir({ snap: snapshot(1000) });
    const sent: (HostSessionFeed | null)[] = [];
    const events = new EventEmitter();
    let negotiated = true;
    const link = {
      events,
      sendSessionFeed: (f: HostSessionFeed | null) => {
        if (!negotiated) return false;
        sent.push(f);
        return true;
      },
    } as never;
    let clock = 2000;
    const feed = startSessionFeed(link, config, { dir, everyMs: 20, now: () => clock });
    events.emit("welcome", {});
    await until(() => sent.length === 1);
    // Unchanged: nothing more.
    await pause(100);
    expect(sent).toHaveLength(1);
    // Gone stale: a clear, once.
    clock = 1000 + FEED_MAX_AGE_MS + 1;
    await until(() => sent.length === 2);
    expect(sent.at(-1)).toBeNull();
    await pause(100);
    expect(sent).toHaveLength(2);
    // A reconnect sends the latest again.
    clock = 2000;
    negotiated = false;
    events.emit("disconnected", {});
    await pause(60);
    expect(sent).toHaveLength(2);
    negotiated = true;
    events.emit("welcome", {});
    await until(() => sent.length === 3);
    expect(sent.at(-1)?.rows).toHaveLength(1);
    feed.stop();
    clock = 999_999;
    await pause(100);
    expect(sent).toHaveLength(3);
  });
});
