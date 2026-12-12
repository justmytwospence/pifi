import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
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
  writeFileSync(script, "", { mode: 0o755 });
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

  it("does not register bare pifi or node when an earlier executable shadows them", () => {
    const f = fixture();
    mkdirSync(f.bin);
    const shadow = join(f.dir, "shadow");
    mkdirSync(shadow);
    for (const [name, target] of [
      ["pifi", f.script],
      ["node", process.execPath],
    ] as const) {
      writeFileSync(join(shadow, name), "", { mode: 0o755 });
      symlinkSync(target, join(f.bin, name));
    }
    expect(
      tuiResumeArgv("ses_1", { PATH: [shadow, f.bin].join(delimiter) }, f.script, process.execPath),
    ).toEqual([process.execPath, expect.stringMatching(/\/pifi\.mjs$/), "tui", "ses_1"]);
  });

  it("skips non-executable files and directories before the real executable", () => {
    const f = fixture();
    mkdirSync(f.bin);
    const nonexecutable = join(f.dir, "nonexecutable");
    mkdirSync(nonexecutable);
    writeFileSync(join(nonexecutable, "pifi"), "", { mode: 0o644 });
    mkdirSync(join(f.dir, "pifi"));
    symlinkSync(f.script, join(f.bin, "pifi"));
    const env = { PATH: [nonexecutable, f.dir, f.bin].join(delimiter) };
    expect(tuiResumeArgv("ses_1", env, f.script, process.execPath)).toEqual([
      "pifi",
      "tui",
      "ses_1",
    ]);
  });

  it("gives nothing without a script", () => {
    expect(tuiResumeArgv("ses_1", {}, undefined, process.execPath)).toBeNull();
  });
});
