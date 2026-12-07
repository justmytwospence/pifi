import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bridgeFingerprint,
  freshBridgeCopy,
  tryBridgeFingerprint,
} from "../src/bridge/fingerprint.js";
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

describe("freshBridgeCopy", () => {
  it("copies a changed build where Node loads it afresh, once per fingerprint", async () => {
    writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
    const entry = join(dir, "entry.js");
    const root = join(dir, "copies");
    const loaded = bridgeFingerprint(entry);
    expect(freshBridgeCopy(entry, loaded, root)).toBeNull();
    const first = await import(pathToFileURL(entry).href);
    expect(first.b).toBe(2);
    writeFileSync(join(dir, "b.js"), "export const b = 4;\n");
    const copy = freshBridgeCopy(entry, loaded, root);
    expect(copy).toBe(join(root, bridgeFingerprint(entry), "entry.js"));
    // The copy fingerprints as the build it came from, so the host sees it as current.
    expect(bridgeFingerprint(copy!)).toBe(bridgeFingerprint(entry));
    expect((await import(pathToFileURL(copy!).href)).b).toBe(4);
    expect((await import(pathToFileURL(entry).href)).b).toBe(2);
    expect(freshBridgeCopy(entry, loaded, root)).toBe(copy);
  });

  it("throws when the build cannot be read", () => {
    rmSync(join(dir, "a.js"));
    expect(() => freshBridgeCopy(join(dir, "entry.js"), "x", join(dir, "copies"))).toThrow();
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
