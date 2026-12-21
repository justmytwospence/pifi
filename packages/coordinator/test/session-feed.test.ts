// @module-tag slow
import { SESSION_FEED_FEATURE, SESSION_FEED_TTL_MS } from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  enrollDevice,
  enrollHost,
  FakeHost,
  startCoordinator,
  type TestCoordinator,
} from "./helpers.js";

let t: TestCoordinator;
const hosts: FakeHost[] = [];

const feed = (generatedAt = 10, over: Record<string, unknown> = {}) => ({
  sourceId: "roam",
  label: "Pi Roam",
  origin: null,
  arrivalPrefix: "/at/w/",
  generatedAt,
  partial: false,
  rows: [{ id: "ws_1", title: "Fix login", status: "idle", touchedAt: 1, waiting: 1 }],
  ...over,
});

async function addHost(name: string, features: string[] = [SESSION_FEED_FEATURE]) {
  const creds = await enrollHost(t, name);
  const socket = new FakeHost(t.c.localUrl.replace("http", "ws"), creds.hostId, creds.credential);
  hosts.push(socket);
  const welcome = await socket.open({ features });
  return { socket, creds, welcome };
}

async function feedsFor(cookie: string) {
  return t.api("GET", "/api/session-feeds", { cookie });
}

/** Wait until a frame sent on the socket was handled (the next read sees it). */
const settle = () => new Promise((r) => setTimeout(r, 50));

beforeEach(async () => {
  t = await startCoordinator({ schedulerTickMs: 0, dispatcher: { tickMs: 0 } });
});
afterEach(async () => {
  vi.useRealTimers();
  for (const socket of hosts.splice(0)) await socket.close();
  await t.cleanup();
});

describe("session feeds", () => {
  it("negotiates the feature and serves the latest snapshot with the link's host id", async () => {
    const { socket, creds, welcome } = await addHost("Mac");
    expect(welcome).toMatchObject({ type: "welcome", features: [SESSION_FEED_FEATURE] });
    const owner = await enrollDevice(t, "browser");
    const events = () => t.c.store.db.prepare("SELECT COUNT(*) AS n FROM events").get();
    const before = events();
    socket.sendRaw({ type: "sessionFeed", feed: feed(10) });
    await settle();
    const res = await feedsFor(owner.cookie!);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.body).toEqual({ feeds: [{ ...feed(10), hostId: creds.hostId }] });
    // An older snapshot never replaces a newer one; a clear removes it.
    socket.sendRaw({ type: "sessionFeed", feed: feed(5, { rows: [] }) });
    await settle();
    expect((await feedsFor(owner.cookie!)).body.feeds[0].generatedAt).toBe(10);
    socket.sendRaw({ type: "sessionFeed", feed: null });
    await settle();
    expect((await feedsFor(owner.cookie!)).body).toEqual({ feeds: [] });
    // Nothing durable: no events, no sessions.
    expect(events()).toEqual(before);
    expect(t.c.store.db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
  });

  it("ignores frames from a host that did not negotiate, and malformed ones", async () => {
    const { socket } = await addHost("Old", []);
    const owner = await enrollDevice(t, "browser");
    socket.sendRaw({ type: "sessionFeed", feed: feed() });
    socket.sendRaw({ type: "sessionFeed", feed: { ...feed(), hostId: "hst_spoof" } });
    await settle();
    expect((await feedsFor(owner.cookie!)).body).toEqual({ feeds: [] });
    const { socket: other } = await addHost("New");
    other.sendRaw({ type: "sessionFeed", feed: feed(1, { rows: [{ id: "..", title: "x" }] }) });
    await settle();
    expect((await feedsFor(owner.cookie!)).body).toEqual({ feeds: [] });
  });

  it("drops a snapshot when it ages out, the host disconnects or is revoked", async () => {
    const owner = await enrollDevice(t, "browser");
    const a = await addHost("A");
    a.socket.sendRaw({ type: "sessionFeed", feed: feed() });
    await settle();
    const now = performance.now();
    expect(t.c.hostHub.sessionFeeds(now)).toHaveLength(1);
    expect(t.c.hostHub.sessionFeeds(now + SESSION_FEED_TTL_MS + 1)).toEqual([]);
    await a.socket.close();
    await settle();
    expect((await feedsFor(owner.cookie!)).body).toEqual({ feeds: [] });
    const b = await addHost("B");
    b.socket.sendRaw({ type: "sessionFeed", feed: feed() });
    await settle();
    expect((await feedsFor(owner.cookie!)).body.feeds).toHaveLength(1);
    await t.admin("POST", `/api/hosts/${b.creds.hostId}/revoke`);
    await settle();
    expect((await feedsFor(owner.cookie!)).body).toEqual({ feeds: [] });
  });

  it("serves only active devices, never a host credential", async () => {
    const { creds } = await addHost("Mac");
    const device = await enrollDevice(t);
    const request = (token?: string) => t.api("GET", "/api/session-feeds", { token });
    expect((await request()).status).toBe(401);
    expect((await request(creds.credential)).status).toBe(401);
    expect((await request(device.credential)).status).toBe(200);
    await t.admin("POST", `/api/devices/${device.deviceId}/revoke`);
    expect((await request(device.credential)).status).toBe(401);
  });
});
