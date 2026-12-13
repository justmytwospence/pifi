import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { ApiRequestError } from "@pifi/terminal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tuiCommand, tuiResumeArgv } from "../src/commands/tui.js";

const connection = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn() },
  conn: { url: "http://coordinator", credential: null },
}));
vi.mock("../src/context.js", () => ({ connect: () => connection }));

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

describe("tui recovery", () => {
  it("does not resume a stopped session after a failed read", async () => {
    vi.useFakeTimers();
    try {
      connection.api.get
        .mockReset()
        .mockRejectedValueOnce(new ApiRequestError(503, "internal", "offline"))
        .mockResolvedValue({
          title: "Test",
          runtime: "stopped",
          terminal: false,
          archivedAt: null,
        });
      connection.api.post.mockClear();
      const key = (signal?: AbortSignal) =>
        new Promise<string>((_resolve, reject) =>
          signal?.addEventListener("abort", () => reject(signal.reason)),
        );
      const run = vi.fn();
      const result = tuiCommand({ err: vi.fn(), env: {} } as any, "s", {}, run, key);
      const assertion = expect(result).rejects.toThrow("run pifi tui again");
      await vi.advanceTimersByTimeAsync(500);
      await assertion;
      expect(connection.api.post).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resumes a stopped session even though it has no current terminal", async () => {
    connection.api.get
      .mockReset()
      .mockResolvedValue({ title: "Test", runtime: "stopped", terminal: false, archivedAt: null });
    connection.api.post.mockReset().mockResolvedValue({});
    const run = vi.fn().mockResolvedValue({ reason: "detached" });
    const key = (signal?: AbortSignal) =>
      new Promise<string>((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason)),
      );
    await tuiCommand({ err: vi.fn(), env: {} } as any, "s", {}, run, key);
    expect(connection.api.post).toHaveBeenCalledWith("/api/sessions/s/resume");
    expect(run).toHaveBeenCalledOnce();
  });

  it("rejects archived and headless sessions", async () => {
    const run = vi.fn();
    const ctx = { err: vi.fn(), env: {} } as any;
    connection.api.get.mockResolvedValueOnce({
      archivedAt: "now",
      runtime: "idle",
      terminal: true,
    });
    await expect(tuiCommand(ctx, "s", {}, run)).rejects.toThrow("archived");
    connection.api.get.mockResolvedValueOnce({
      archivedAt: null,
      runtime: "idle",
      terminal: false,
    });
    await expect(tuiCommand(ctx, "s", {}, run)).rejects.toThrow("without a terminal");
    expect(run).not.toHaveBeenCalled();
  });
});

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
