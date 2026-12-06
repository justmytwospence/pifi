// @module-tag slow
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  enrollHost,
  FakeHost,
  hostSession,
  startCoordinator,
  type TestCoordinator,
  until,
} from "./helpers.js";

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4,
  0, 0, 0, 3,
]);
const SHA = createHash("sha256").update(PNG).digest("hex");
const ref = { sha256: SHA, mimeType: "image/png", bytes: PNG.length, width: 4, height: 3 };

let t: TestCoordinator | undefined;
const hosts: FakeHost[] = [];
afterEach(async () => {
  for (const h of hosts.splice(0)) await h.close();
  await t?.cleanup();
  t = undefined;
});

async function setup(opts: { features?: string[]; body?: () => Buffer } = {}) {
  t = await startCoordinator();
  const creds = await enrollHost(t);
  const host = new FakeHost(t.c.localUrl.replace("http", "ws"), creds.hostId, creds.credential);
  hosts.push(host);
  host.handler = (cmd) =>
    cmd.type === "media.read"
      ? { mimeType: "image/png", data: (opts.body?.() ?? PNG).toString("base64") }
      : null;
  await host.open({ features: opts.features ?? ["media.v1"] });
  await host.event("session.updated", hostSession("ses_m"), { eventId: "s1" });
  return { host, creds };
}
const item = (id = "itm_1") => ({
  id,
  sessionId: "ses_m",
  order: 0,
  at: new Date().toISOString(),
  kind: "user",
  data: { text: "look", images: 1, media: [ref] },
});
const reads = (h: FakeHost) => h.commands.filter((c) => c.command.type === "media.read");
async function get(path: string) {
  return fetch(`${t!.c.localUrl}${path}`, {
    headers: { authorization: `Bearer ${t!.c.adminToken}` },
  });
}

describe("transcript images", () => {
  it("fetches an item's images once and serves them", async () => {
    const { host } = await setup();
    await host.event("transcript.item", item(), { eventId: "i1" });
    await until(() => reads(host).length === 1);
    const res = await (async () => {
      for (let i = 0; i < 50; i++) {
        const r = await get(`/api/sessions/ses_m/media/${SHA}`);
        if (r.status === 200) return r;
        await new Promise((r2) => setTimeout(r2, 40));
      }
      return get(`/api/sessions/ses_m/media/${SHA}`);
    })();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
    await get(`/api/sessions/ses_m/media/${SHA}`);
    expect(reads(host)).toHaveLength(1);
  });

  it("answers errors without caching them", async () => {
    await setup();
    expect((await get(`/api/sessions/ses_nope/media/${SHA}`)).status).toBe(404);
    expect((await get("/api/sessions/ses_m/media/xyz")).status).toBe(400);
  });

  it("refuses a host that sends another image", async () => {
    await setup({ body: () => Buffer.concat([PNG.subarray(0, 23), Buffer.from([9])]) });
    expect((await get(`/api/sessions/ses_m/media/${SHA}`)).status).toBe(500);
  });

  it("says so when the host is offline and the image is not cached", async () => {
    const { host } = await setup();
    await host.close();
    await until(() => !t!.c.hostHub.isConnected(host.hostId));
    const res = await get(`/api/sessions/ses_m/media/${SHA}`);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("does not ask a host without media.v1", async () => {
    const { host } = await setup({ features: [] });
    const res = await get(`/api/sessions/ses_m/media/${SHA}`);
    expect(res.status).toBe(409);
    expect(reads(host)).toHaveLength(0);
  });
});
