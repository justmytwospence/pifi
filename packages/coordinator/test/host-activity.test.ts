// @module-tag slow
import { readFileSync } from "node:fs";
import {
  HOST_ACTIVITY_FEATURE,
  HOST_ACTIVITY_TTL_MS,
  HOST_QUEUE_ACTIVITY_FEATURE,
  HOST_RESOURCES_FEATURE,
} from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  enrollDevice,
  enrollHost,
  FakeHost,
  NO_REPLY,
  startCoordinator,
  type TestCoordinator,
} from "./helpers.js";

const fixture = JSON.parse(
  readFileSync(new URL("../../protocol/test/fixtures/host-activity.json", import.meta.url), "utf8"),
);
let t: TestCoordinator;
const hosts: FakeHost[] = [];

async function addHost(name: string, features = [HOST_QUEUE_ACTIVITY_FEATURE]) {
  const creds = await enrollHost(t, name);
  const socket = new FakeHost(t.c.localUrl.replace("http", "ws"), creds.hostId, creds.credential);
  hosts.push(socket);
  await socket.open({ features });
  const path = `/api/hosts/${creds.hostId}/activity`;
  return { socket, path, creds };
}

beforeEach(async () => {
  t = await startCoordinator({ schedulerTickMs: 0, dispatcher: { tickMs: 0 } });
});
afterEach(async () => {
  for (const socket of hosts.splice(0)) await socket.close();
  await t.cleanup();
});

describe("host resources", () => {
  const sample = {
    sampledAt: 1,
    cpuPct: 12.5,
    cores: 8,
    totalMem: 100,
    freeMem: 40,
    totalDisk: null,
    availableDisk: null,
  };
  const add = async (features: string[]) => {
    const host = await addHost("NUC", features);
    return { ...host, path: host.path.replace("/activity", "/resources") };
  };

  it("measures when asked, for a device, and keeps nothing", async () => {
    const { socket, path } = await add([HOST_RESOURCES_FEATURE]);
    socket.handler = () => sample;
    const r = await t.admin("GET", path);
    expect(r.body).toEqual(sample);
    expect(r.headers.get("Cache-Control")).toBe("private, no-store");
    expect(socket.commands.map((c) => c.command)).toEqual([{ type: "host.resources" }]);
    expect((await t.api("GET", path)).status).toBe(401);
    socket.handler = () => ({ ...sample, volume: "/home/me" });
    const bad = await t.admin("GET", path);
    expect(bad.status).toBe(500);
    expect(JSON.stringify(bad.body)).not.toContain("/home/me");
  });

  it("asks an older host nothing, and answers no device revoked meanwhile", async () => {
    const old = await add([HOST_QUEUE_ACTIVITY_FEATURE]);
    expect((await t.admin("GET", old.path)).body.error.code).toBe("unsupported_capability");
    expect(old.socket.commands).toEqual([]);
    const { socket, path } = await add([HOST_RESOURCES_FEATURE]);
    socket.handler = () => NO_REPLY;
    const device = await enrollDevice(t);
    const pending = t.api("GET", path, { token: device.credential });
    const { commandId } = await socket.waitForCommand("host.resources");
    await t.admin("POST", `/api/devices/${device.deviceId}/revoke`);
    socket.sendRaw({ type: "receipt", receipt: { commandId, ok: true, result: sample } });
    expect((await pending).status).toBe(403);
  });
});

describe("device-authorized host activity", () => {
  it("reads the selected host with no open session, no events and no cache", async () => {
    const mac = await addHost("Mac");
    const nuc = await addHost("NUC");
    const owner = await enrollDevice(t, "browser");
    const macView = { state: "available", ageMs: 5, view: fixture };
    const nucView = { state: "available", ageMs: 5, view: { ...fixture, jobs: [] } };
    mac.socket.handler = () => macView;
    nuc.socket.handler = () => nucView;
    const events = () => t.c.store.db.prepare("SELECT COUNT(*) AS n FROM events").get();
    const before = events();
    for (const [host, data] of [
      [mac, macView],
      [nuc, nucView],
    ] as const) {
      const result = await t.api("GET", host.path, { cookie: owner.cookie! });
      expect(result.status).toBe(200);
      expect(result.headers.get("Cache-Control")).toBe("private, no-store");
      expect(result.body).toEqual({ ...data, ageMs: expect.any(Number) });
      expect(result.body.ageMs).toBeGreaterThan(data.ageMs);
      expect(result.body.ageMs).toBeLessThan(HOST_ACTIVITY_TTL_MS);
      expect(host.socket.commands.map((c) => c.command)).toEqual([{ type: "host.activity" }]);
    }
    expect(events()).toEqual(before);
  });

  it("rejects missing, enrolled-host and revoked-device credentials", async () => {
    const { socket, path, creds } = await addHost("Mac");
    const device = await enrollDevice(t);
    const request = (token?: string) => t.api("GET", path, { token });
    expect((await request()).status).toBe(401);
    expect((await request(creds.credential)).status).toBe(401);
    await t.admin("POST", `/api/devices/${device.deviceId}/revoke`);
    expect((await request(device.credential)).status).toBe(401);
    expect(socket.commands).toEqual([]);
  });

  it("denies a read if the device is revoked while awaiting the receipt", async () => {
    const { socket, path } = await addHost("Mac");
    const device = await enrollDevice(t);
    socket.handler = () => NO_REPLY;
    const pending = t.api("GET", path, { token: device.credential });
    const { commandId } = await socket.waitForCommand("host.activity");
    await t.admin("POST", `/api/devices/${device.deviceId}/revoke`);
    socket.sendRaw({
      type: "receipt",
      receipt: { commandId, ok: true, result: { state: "available", ageMs: 0, view: fixture } },
    });
    const result = await pending;
    expect(result.status).toBe(403);
    expect(result.body).not.toHaveProperty("view");
  });

  it("distinguishes idle-only legacy hosts, disconnected hosts and revoked hosts", async () => {
    const old = await addHost("Old", [HOST_ACTIVITY_FEATURE]);
    const { socket, path, creds } = await addHost("Mac");
    expect((await t.admin("GET", old.path)).body.error.code).toBe("unsupported_capability");
    expect(old.socket.commands).toEqual([]);
    socket.handler = () => NO_REPLY;
    const pending = t.admin("GET", path);
    await socket.waitForCommand("host.activity");
    await socket.close();
    expect((await pending).body.error.code).toBe("host_unreachable");
    expect((await t.admin("GET", path)).body.error.code).toBe("host_unreachable");
    await t.admin("POST", `/api/hosts/${creds.hostId}/revoke`);
    expect((await t.admin("GET", path)).status).toBe(403);
  });

  it("drops the rows when a snapshot expires during the request", async () => {
    const { socket, path } = await addHost("Mac");
    socket.handler = () => ({ state: "available", ageMs: HOST_ACTIVITY_TTL_MS - 1, view: fixture });
    expect((await t.admin("GET", path)).body).toEqual({ state: "stale" });
  });

  it("redacts invalid receipts and passes through only the row-free stale and unavailable states", async () => {
    const { socket, path } = await addHost("Mac");
    for (const state of ["stale", "unavailable"]) {
      socket.handler = () => ({ state });
      const result = await t.admin("GET", path);
      expect(result.status).toBe(200);
      expect(result.body).toEqual({ state });
    }
    for (const reply of [
      { state: "available", ageMs: 0, view: { ...fixture, secret: "private value" } },
      { __error: { code: "internal", message: "private value" } },
    ]) {
      socket.handler = () => reply;
      const result = await t.admin("GET", path);
      expect(result.status).toBe(500);
      expect(result.headers.get("Cache-Control")).toBe("private, no-store");
      expect(result.body).toEqual({
        error: { code: "internal", message: "Invalid host activity response" },
      });
    }
  });
});
