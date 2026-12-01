import { chmodSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureSpawnHelper, probePty } from "../src/terminal/spawn-helper.js";

/** A `require` that finds a node-pty at `root` whose `spawn` does what the test says. */
function fakeRequire(root: string, spawn: () => { kill(): void }): NodeJS.Require {
  const req = ((id: string) => {
    if (id !== "node-pty") throw new Error(`unexpected require: ${id}`);
    return { spawn };
  }) as unknown as NodeJS.Require;
  req.resolve = ((id: string) => {
    if (id !== "node-pty/package.json") throw new Error(`unexpected resolve: ${id}`);
    return join(root, "package.json");
  }) as NodeJS.RequireResolve;
  return req;
}

function installWithoutModeBits(): { root: string; helper: string } {
  const root = mkdtempSync(join(tmpdir(), "sy-node-pty-"));
  const dir = join(root, "prebuilds", `${process.platform}-${process.arch}`);
  mkdirSync(dir, { recursive: true });
  const helper = join(dir, "spawn-helper");
  writeFileSync(helper, "");
  chmodSync(helper, 0o644);
  return { root, helper };
}

describe("node-pty's spawn-helper", () => {
  it("is made executable when an install left it without its mode bits", () => {
    const { root, helper } = installWithoutModeBits();
    ensureSpawnHelper(fakeRequire(root, () => ({ kill() {} })));
    expect(statSync(helper).mode & 0o111).toBe(0o111);
  });

  it("is left alone when node-pty is not installed", () => {
    const req = (() => {
      throw new Error("no node-pty");
    }) as unknown as NodeJS.Require;
    req.resolve = (() => {
      throw new Error("Cannot find module");
    }) as unknown as NodeJS.RequireResolve;
    expect(() => ensureSpawnHelper(req)).not.toThrow();
  });
});

describe("the pty probe", () => {
  it("repairs the helper, starts a terminal and lets it go", () => {
    const { root, helper } = installWithoutModeBits();
    let killed = 0;
    const reason = probePty(fakeRequire(root, () => ({ kill: () => void killed++ })));
    expect(reason).toBeNull();
    expect(killed).toBe(1);
    expect(statSync(helper).mode & 0o111).toBe(0o111);
  });

  it("says why when node-pty loads but cannot spawn", () => {
    const { root } = installWithoutModeBits();
    const reason = probePty(
      fakeRequire(root, () => {
        throw new Error("posix_spawnp failed.");
      }),
    );
    expect(reason).toBe("node-pty cannot start a terminal: posix_spawnp failed.");
  });

  it("says so when node-pty is missing", () => {
    const req = (() => {
      throw new Error("Cannot find module 'node-pty'");
    }) as unknown as NodeJS.Require;
    req.resolve = (() => {
      throw new Error("Cannot find module");
    }) as unknown as NodeJS.RequireResolve;
    expect(probePty(req)).toBe("node-pty is not available: Cannot find module 'node-pty'");
  });
});
