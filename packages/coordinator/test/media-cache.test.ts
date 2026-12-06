import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MediaCache } from "../src/media.js";
import { tempDir } from "./helpers.js";

function png(n: number): Buffer {
  // a valid PNG header whose height varies, so each image has its own hash
  return Buffer.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    0,
    0,
    0,
    13,
    0x49,
    0x48,
    0x44,
    0x52,
    0,
    0,
    0,
    4,
    0,
    0,
    0,
    n,
  ]);
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function cache(maxBytes?: number) {
  const dir = tempDir();
  dirs.push(dir);
  const c = new MediaCache({ dir: join(dir, "media"), maxBytes });
  return { dir, c };
}

describe("MediaCache", () => {
  it("round-trips", async () => {
    const { c } = cache();
    await c.init();
    const a = png(1);
    expect(await c.put(sha(a), a)).toBe("image/png");
    expect(c.has(sha(a))).toBe(true);
    const got = await c.get(sha(a));
    expect(got?.mimeType).toBe("image/png");
    expect(got?.bytes).toEqual(a);
    expect(await c.get(sha(png(9)))).toBeNull();
  });
  it("rejects a different or non-image body", async () => {
    const { c } = cache();
    await c.init();
    await expect(c.put(sha(png(1)), png(2))).rejects.toMatchObject({ code: "internal" });
    const text = Buffer.from("not an image");
    await expect(c.put(sha(text), text)).rejects.toMatchObject({ code: "internal" });
  });
  it("evicts the oldest past its cap", async () => {
    const { c } = cache(60);
    await c.init();
    const [a, b, d] = [png(1), png(2), png(3)];
    await c.put(sha(a), a);
    await new Promise((r) => setTimeout(r, 10));
    await c.put(sha(b), b);
    await new Promise((r) => setTimeout(r, 10));
    await c.put(sha(d), d);
    expect(c.has(sha(a))).toBe(false);
    expect(c.has(sha(d))).toBe(true);
  });
  it("finds files after a restart and clears temporary ones", async () => {
    const { dir, c } = cache();
    await c.init();
    const a = png(1);
    await c.put(sha(a), a);
    const shard = join(dir, "media", sha(a).slice(0, 2));
    mkdirSync(join(dir, "media", "zz"), { recursive: true });
    writeFileSync(join(shard, `${sha(a)}.1.tmp`), "x");
    const again = new MediaCache({ dir: join(dir, "media") });
    await again.init();
    expect(again.has(sha(a))).toBe(true);
    expect(again.totalBytes).toBe(a.length);
  });
});
