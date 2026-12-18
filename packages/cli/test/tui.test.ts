import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { ApiRequestError } from "@pifi/terminal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tuiCommand, tuiResumeArgv, workspaceHere } from "../src/commands/tui.js";
import type { MirrorState } from "../src/mirror/state.js";

const connection = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn() },
  conn: { url: "http://coordinator", credential: null },
}));
vi.mock("../src/context.js", () => ({ connect: () => connection }));

const mirror = vi.hoisted(() => ({
  state: null as unknown,
  post: vi.fn(),
  close: vi.fn(),
  choose: vi.fn(),
}));
vi.mock("../src/mirror/state.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/mirror/state.js")>()),
  loadMirrorState: async () => ({
    client: { api: { baseUrl: "http://coordinator", post: mirror.post }, close: mirror.close },
    state: () => mirror.state,
  }),
}));
vi.mock("../src/mirror/choose.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/mirror/choose.js")>()),
  chooseSession: (...args: unknown[]) => mirror.choose(...args),
}));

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

describe("tui without an id", () => {
  it("without an id offers the picker and attaches to the choice", async () => {
    const f = fixture();
    const hostConfig = join(f.dir, "host.json");
    writeFileSync(
      hostConfig,
      JSON.stringify({ coordinatorUrl: "http://coordinator/", hostId: "host_mac" }),
    );
    const env = { PIFI_HOST_CONFIG: hostConfig, PIFI_STATE_DIR: f.dir };
    const ws = (id: string, path: string, hostId = "host_mac") =>
      ({ id, path, hostId, archivedAt: null, projectId: "prj_1" }) as any;
    mirror.state = {
      sessions: [],
      workspaces: [
        ws("wks_root", "/"),
        ws("wks_here", process.cwd()),
        ws("wks_nuc", process.cwd(), "host_nuc"),
      ],
      projects: [],
      hosts: [
        { id: "host_mac", capabilities: { terminal: true } },
        { id: "host_nuc", capabilities: { terminal: true } },
      ],
      checkouts: [],
      scopes: [],
    } as unknown as MirrorState;
    mirror.choose.mockReset().mockResolvedValue({
      projectId: "prj_1",
      workspace: { existingId: "wks_here" },
    });
    mirror.post.mockReset().mockResolvedValue({ id: "ses_new", title: "New" });
    connection.api.get
      .mockReset()
      .mockResolvedValue({ title: "New", runtime: "starting", terminal: false, archivedAt: null });
    const run = vi.fn().mockResolvedValue({ reason: "detached" });
    await tuiCommand({ err: vi.fn(), env } as any, undefined, {}, run);
    expect(mirror.choose).toHaveBeenCalledWith(mirror.state, expect.anything(), {
      workspaceId: "wks_here",
    });
    expect(mirror.post).toHaveBeenCalledWith("/api/sessions", {
      projectId: "prj_1",
      workspace: { existingId: "wks_here" },
      prompt: "",
    });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "ses_new" }));
    expect(mirror.close).toHaveBeenCalled();

    // Leaving the picker ends quietly with exit code 1.
    mirror.choose.mockResolvedValueOnce(null);
    run.mockClear();
    await expect(
      tuiCommand({ err: vi.fn(), env } as any, undefined, {}, run),
    ).rejects.toMatchObject({ exitCode: 1, silent: true });
    expect(run).not.toHaveBeenCalled();
  });

  it("offers the deepest workspace of this host only", () => {
    const st = {
      workspaces: [
        { id: "a", path: "/r", hostId: "h", archivedAt: null },
        { id: "b", path: "/r/wt", hostId: "h", archivedAt: null },
        { id: "c", path: "/r/wt/deeper", hostId: "other", archivedAt: null },
        { id: "d", path: "/r/wt/deep", hostId: "h", archivedAt: "2026-01-01T00:00:00Z" },
        { id: "e", path: "/r/w", hostId: "h", archivedAt: null },
      ],
      hosts: [
        { id: "h", capabilities: { terminal: true } },
        { id: "other", capabilities: { terminal: true } },
      ],
    } as unknown as MirrorState;
    expect(workspaceHere(st, "h", "/r/wt/deep/src")).toBe("b");
    expect(workspaceHere(st, "h", "/elsewhere")).toBeNull();
    expect(workspaceHere(st, null, "/r")).toBeNull();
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
