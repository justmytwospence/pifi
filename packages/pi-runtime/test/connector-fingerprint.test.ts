import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bridgeFingerprint, tryBridgeFingerprint } from "../src/bridge/fingerprint.js";
import { isStaleConnector } from "../src/terminal-process.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pifi-fingerprint-"));
  writeFileSync(join(dir, "entry.js"), 'import { a } from "./a.js";\nexport * from "./b.js";\n');
  writeFileSync(join(dir, "a.js"), 'import { b } from "./b.js";\nexport const a = 1;\n');
  writeFileSync(join(dir, "b.js"), "export const b = 2;\n");
  writeFileSync(join(dir, "unrelated.js"), "export const u = 3;\n");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("bridgeFingerprint", () => {
  it("changes with any module the entry imports, transitively", () => {
    const before = bridgeFingerprint(join(dir, "entry.js"));
    expect(before).toMatch(/^[0-9a-f]{16}$/);
    expect(bridgeFingerprint(join(dir, "entry.js"))).toBe(before);
    writeFileSync(join(dir, "b.js"), "export const b = 4;\n");
    expect(bridgeFingerprint(join(dir, "entry.js"))).not.toBe(before);
  });

  it("ignores modules the entry does not import", () => {
    const before = bridgeFingerprint(join(dir, "entry.js"));
    writeFileSync(join(dir, "unrelated.js"), "export const u = 5;\n");
    expect(bridgeFingerprint(join(dir, "entry.js"))).toBe(before);
  });

  it("is null when a module is missing", () => {
    rmSync(join(dir, "a.js"));
    expect(tryBridgeFingerprint(join(dir, "entry.js"))).toBeNull();
  });
});

describe("isStaleConnector", () => {
  it("flags a different or missing fingerprint, never an unknown current build", () => {
    expect(isStaleConnector("abc", "abc")).toBe(false);
    expect(isStaleConnector("abc", "def")).toBe(true);
    // An extension from before fingerprints.
    expect(isStaleConnector(null, "def")).toBe(true);
    expect(isStaleConnector("abc", null)).toBe(false);
    expect(isStaleConnector(null, null)).toBe(false);
  });
});
