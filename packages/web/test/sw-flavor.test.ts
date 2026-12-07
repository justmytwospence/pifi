import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("never precaches a file Caddy swaps for the dev build's", () => {
  const caddy = readFileSync(new URL("../../../deploy/web.Caddyfile", import.meta.url), "utf8");
  const swapped = /@dev_asset[\s\S]*?path ([^\n]+)/.exec(caddy)![1]!.trim().split(/\s+/);
  const sw = readFileSync(new URL("../src/sw.ts", import.meta.url), "utf8");
  const flavored = /const FLAVORED = new Set\(\[([\s\S]*?)\]\)/.exec(sw)![1]!.match(/"[^"]+"/g)!;
  expect(flavored.map((f) => `/${JSON.parse(f)}`).sort()).toEqual([...swapped].sort());
});
