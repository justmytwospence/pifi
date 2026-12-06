import { existsSync, mkdirSync, readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CommandRouter } from "../src/commands.js";
import { openHostDb } from "../src/db/index.js";
import { silentLogger } from "../src/logger.js";
import { HostMediaStore } from "../src/media.js";
import { tempDir } from "./helpers.js";

const PNG = Buffer.from(
  Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4,
    0, 0, 0, 3,
  ]),
);
const SHA = "ab".repeat(32);

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
function store() {
  const dir = tempDir();
  cleanups.push(dir.cleanup);
  return { dir, store: new HostMediaStore(join(dir.path, "media")) };
}

describe("HostMediaStore", () => {
  it("round-trips and keeps one file", async () => {
    const { dir, store: s } = store();
    s.put(SHA, PNG);
    s.put(SHA, PNG);
    expect(readdirSync(join(dir.path, "media", "ab"))).toEqual([SHA]);
    const r = await s.read(SHA);
    expect(r.mimeType).toBe("image/png");
    expect(Buffer.from(r.data, "base64")).toEqual(PNG);
  });
  it("rejects bad and missing hashes", async () => {
    const { store: s } = store();
    await expect(s.read("c".repeat(64))).rejects.toMatchObject({ code: "not_found" });
    await expect(s.read("nope")).rejects.toMatchObject({ code: "invalid_request" });
    expect(() => s.put("../x", PNG)).toThrow();
  });
  it("prunes old files only", () => {
    const { dir, store: s } = store();
    s.put(SHA, PNG);
    const fresh = "cd".repeat(32);
    s.put(fresh, PNG);
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(dir.path, "media", "ab", SHA), old, old);
    mkdirSync(join(dir.path, "media", "zz"));
    expect(s.prune(30_000)).toBe(1);
    expect(existsSync(join(dir.path, "media", "ab"))).toBe(false);
    expect(readdirSync(join(dir.path, "media", "cd"))).toEqual([fresh]);
  });
});

describe("media.read", () => {
  function router(media?: HostMediaStore) {
    const dir = tempDir();
    const db = openHostDb(join(dir.path, "host.db"));
    cleanups.push(() => {
      db.close();
      dir.cleanup();
    });
    return {
      db,
      r: new CommandRouter({
        db,
        supervisor: {} as any,
        dispatcher: {} as any,
        workspaces: {} as any,
        log: silentLogger(),
        sendReceipt: () => {},
        media,
      }),
    };
  }
  it("answers from the store without keeping a receipt", async () => {
    const { store: s } = store();
    s.put(SHA, PNG);
    const { r, db } = router(s);
    const receipt = await r.handle("c1", { type: "media.read", sha256: SHA });
    expect(receipt).toMatchObject({ ok: true, result: { mimeType: "image/png" } });
    expect(db.all("SELECT * FROM receipts WHERE command_id = 'c1'")).toHaveLength(0);
  });
  it("is unsupported without a store", async () => {
    const { r } = router();
    expect(await r.handle("c2", { type: "media.read", sha256: SHA })).toMatchObject({
      ok: false,
      error: { code: "unsupported_capability" },
    });
  });
});
