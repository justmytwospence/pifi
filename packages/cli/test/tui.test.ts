import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tuiResumeArgv } from "../src/commands/tui.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "pifi-tui-"));
  dirs.push(dir);
  const script = join(dir, "pifi.mjs");
  writeFileSync(script, "");
  const bin = join(dir, "bin");
  return { dir, script, bin };
}

describe("tuiResumeArgv", () => {
  it("uses bare pifi when it is this CLI on PATH", () => {
    const f = fixture();
    mkdirSync(f.bin);
    symlinkSync(f.script, join(f.bin, "pifi"));
    expect(tuiResumeArgv("ses_1", { PATH: f.bin }, f.script, process.execPath)).toEqual([
      "pifi",
      "tui",
      "ses_1",
    ]);
  });

  it("names node and the script's real path otherwise", () => {
    const f = fixture();
    const argv = tuiResumeArgv("ses_1", { PATH: "" }, f.script, process.execPath);
    expect(argv?.slice(2)).toEqual(["tui", "ses_1"]);
    expect(argv?.[0]).toBe(process.execPath);
    expect(argv?.[1]).toMatch(/pifi\.mjs$/);
    expect(argv?.[1]?.startsWith("/")).toBe(true);
  });

  it("gives nothing without a script", () => {
    expect(tuiResumeArgv("ses_1", {}, undefined, process.execPath)).toBeNull();
  });
});
