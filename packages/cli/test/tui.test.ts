import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { ApiRequestError } from "@pifi/terminal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listViews } from "../src/clients/views.js";
import { paneViewArgv, tuiCommand, tuiResumeArgv, workspaceHere } from "../src/commands/tui.js";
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

/** A context whose views directory, home and host agent state are temporary ones. */
function ctxOf(env: Record<string, string> = {}) {
  const f = fixture();
  return {
    err: vi.fn(),
    env: { XDG_STATE_HOME: f.dir, HOME: f.dir, PIFI_STATE_DIR: join(f.dir, "state"), ...env },
    paths: { clientConfig: join(f.dir, "client.json"), dataDir: join(f.dir, "data") },
  } as any;
}

/**
 * Keys typed at the menus, in order; a reader with a signal (Ctrl+] while reading the session)
 * waits until it is aborted.
 */
function keys(...typed: string[]) {
  return (signal?: AbortSignal) =>
    signal
      ? new Promise<string>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        )
      : Promise.resolve(typed.shift() ?? "q");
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
      const result = tuiCommand(ctxOf(), "s", {}, run, key, undefined, { tty: true });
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
    const ctx = ctxOf();
    let calls = 0;
    connection.api.get.mockImplementation(async () => ({
      title: "Test",
      runtime: calls++ === 0 ? "stopped" : "idle",
      terminal: calls > 1,
      archivedAt: null,
    }));
    await tuiCommand(ctx, "s", {}, run, keys("q"));
    expect(connection.api.post).toHaveBeenCalledWith("/api/sessions/s/resume");
    expect(run).toHaveBeenCalledOnce();
    expect(ctx.err).toHaveBeenCalledWith(
      "Detached from Test. Enter: reattach   a: archive   q: close",
    );
    expect(ctx.err).toHaveBeenLastCalledWith("Detached; the session keeps running.");
  });

  it("--auto does not resume a stopped session", async () => {
    connection.api.get
      .mockReset()
      .mockResolvedValue({ title: "Test", runtime: "stopped", terminal: false, archivedAt: null });
    connection.api.post.mockReset().mockResolvedValue({});
    const run = vi.fn();
    const ctx = ctxOf();
    await tuiCommand(ctx, "s", { auto: true }, run, keys("q"));
    expect(connection.api.post).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(ctx.err).toHaveBeenCalledWith("Test is stopped. Enter: resume   a: archive   q: close");
    // Nor does a view a multiplexer brought back.
    await tuiCommand(ctxOf(), "s", { noResume: true }, run, keys("q"));
    expect(connection.api.post).not.toHaveBeenCalled();
    // Enter resumes it.
    connection.api.get
      .mockReset()
      .mockResolvedValueOnce({
        title: "Test",
        runtime: "stopped",
        terminal: false,
        archivedAt: null,
      })
      .mockResolvedValue({ title: "Test", runtime: "idle", terminal: true, archivedAt: null });
    run.mockResolvedValue({ reason: "detached" });
    await tuiCommand(ctxOf(), "s", { auto: true }, run, keys("\r", "q"));
    expect(connection.api.post).toHaveBeenCalledWith("/api/sessions/s/resume");
    expect(run).toHaveBeenCalledOnce();
  });

  it("a archives from the menu", async () => {
    connection.api.get
      .mockReset()
      .mockResolvedValue({ title: "Test", runtime: "idle", terminal: true, archivedAt: null });
    connection.api.post
      .mockReset()
      .mockRejectedValueOnce(new ApiRequestError(409, "conflict", "running"))
      .mockResolvedValue({});
    const run = vi.fn().mockResolvedValue({ reason: "detached" });
    const ctx = ctxOf();
    await tuiCommand(ctx, "s", {}, run, keys("a", "a"));
    expect(connection.api.post.mock.calls).toEqual([
      ["/api/sessions/s/archive"],
      ["/api/sessions/s/archive"],
    ]);
    expect(ctx.err).toHaveBeenCalledWith(
      "It is still running: stop the run first (Esc in Pi, or Stop in the web app).",
    );
    expect(ctx.err).toHaveBeenLastCalledWith("Archived Test.");
    expect(run).toHaveBeenCalledOnce();
  });

  it("registers and removes its view, and reports to its pane", async () => {
    connection.api.get
      .mockReset()
      .mockImplementation(async (path: string) =>
        path === "/api/hosts"
          ? [{ id: "hst_mac", name: "mac" }]
          : { title: "Test", runtime: "idle", terminal: true, archivedAt: null, hostId: "hst_mac" },
      );
    const ctx = ctxOf();
    const hooks: unknown[][] = [];
    const module = {
      kind: "herdr",
      noun: "tab",
      onAttach: async (_env: unknown, info: unknown) => void hooks.push(["attach", info]),
      onStatus: async (_env: unknown, _info: unknown, st: unknown) =>
        void hooks.push(["status", st]),
      onLeave: async () => void hooks.push(["leave"]),
    };
    const ensureDaemon = vi.fn();
    const seen: unknown[] = [];
    const run = vi.fn(async (opts: any) => {
      seen.push(listViews(undefined, ctx.env));
      opts.onStatus({ state: "working" });
      return { reason: "detached" };
    });
    await tuiCommand(ctx, "s", { auto: true }, run, keys("q"), undefined, {
      detect: async () =>
        ({ module, clientId: "herdr:work@mac", name: "work", paneId: "w1:p1" }) as any,
      ensureDaemon,
    });
    expect(ensureDaemon).toHaveBeenCalledWith("herdr", "work", ctx.env);
    expect(seen).toEqual([
      [
        expect.objectContaining({
          pid: process.pid,
          sessionId: "s",
          clientId: "herdr:work@mac",
          paneId: "w1:p1",
          auto: true,
        }),
      ],
    ]);
    expect(run.mock.calls[0]![0].viewer).toMatchObject({
      clientId: "herdr:work@mac",
      paneId: "w1:p1",
      auto: true,
    });
    expect(listViews(undefined, ctx.env)).toEqual([]);
    expect(hooks.map((h) => h[0])).toEqual(["attach", "status", "status", "leave"]);
    expect(hooks[0]![1]).toMatchObject({ sessionId: "s", title: "Test", host: "mac" });
    expect((hooks[0]![1] as { argv: string[] }).argv.slice(-4)).toEqual([
      "tui",
      "--auto",
      "--",
      "s",
    ]);
    expect(hooks[1]![1]).toEqual({ state: "working" });
    expect(hooks[2]![1]).toBeNull();
  });

  it("registers under the client --client names, whatever the environment looks like", async () => {
    connection.api.get
      .mockReset()
      .mockImplementation(async (path: string) =>
        path === "/api/hosts"
          ? []
          : { title: "Test", runtime: "idle", terminal: true, archivedAt: null, hostId: "h" },
      );
    // A tmux inside a herdr pane: herdr would be detected first.
    const ctx = ctxOf({
      HERDR_ENV: "1",
      HERDR_PANE_ID: "w1:p1",
      TMUX: "/tmp/tmux-501/default,1,0",
      TMUX_PANE: "%5",
      PIFI_TMUX_SESSION: "work",
    });
    const ensureDaemon = vi.fn();
    const seen: unknown[] = [];
    const run = vi.fn(async () => {
      seen.push(...listViews(undefined, ctx.env));
      return { reason: "detached" };
    });
    await tuiCommand(
      ctx,
      "s",
      { auto: true, client: "tmux:work@mac" },
      run as any,
      keys("q"),
      undefined,
      { ensureDaemon },
    );
    expect(ensureDaemon).toHaveBeenCalledWith("tmux", "work", ctx.env);
    expect(seen).toEqual([
      expect.objectContaining({ sessionId: "s", clientId: "tmux:work@mac", paneId: "%5" }),
    ]);
  });

  it("brings a view back after a restart under the same client", async () => {
    connection.api.get
      .mockReset()
      .mockImplementation(async (path: string) =>
        path === "/api/hosts"
          ? []
          : { title: "Test", runtime: "idle", terminal: true, archivedAt: null, hostId: "h" },
      );
    const attached: { argv: string[] }[] = [];
    const module = {
      kind: "herdr",
      noun: "tab",
      onAttach: async (_env: unknown, info: { argv: string[] }) => void attached.push(info),
    };
    await tuiCommand(
      ctxOf(),
      "s",
      { auto: true, client: "herdr:default@mac" },
      vi.fn(async () => ({ reason: "detached" })) as any,
      keys("q"),
      undefined,
      {
        detect: async () =>
          ({ module, clientId: "herdr:default@mac", name: "default", paneId: "w1:p1" }) as any,
        ensureDaemon: vi.fn(),
      },
    );
    expect(attached[0]!.argv.slice(-6)).toEqual([
      "tui",
      "--auto",
      "--client",
      "herdr:default@mac",
      "--",
      "s",
    ]);
  });

  it("rejects an unsafe session id", async () => {
    const run = vi.fn();
    connection.api.get.mockReset();
    for (const id of ["../x", "ses_1; rm -rf ~", "a b", "ses\n", "", "x".repeat(65)]) {
      await expect(tuiCommand(ctxOf(), id, {}, run), id).rejects.toThrow("Not a session id.");
    }
    expect(connection.api.get).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("an unknown id exits 1", async () => {
    connection.api.get
      .mockReset()
      .mockRejectedValue(new ApiRequestError(404, "not_found", "Session not found"));
    const run = vi.fn();
    await expect(tuiCommand(ctxOf(), "ses_gone", {}, run)).rejects.toMatchObject({
      message: "No session ses_gone.",
      exitCode: 1,
    });
    // Also once a view had shown it.
    connection.api.get
      .mockReset()
      .mockResolvedValueOnce({ title: "T", runtime: "idle", terminal: true, archivedAt: null })
      .mockRejectedValue(new ApiRequestError(404, "not_found", "Session not found"));
    run.mockResolvedValue({ reason: "closed", message: "Terminal closed" });
    await expect(tuiCommand(ctxOf(), "ses_gone", { auto: true }, run)).rejects.toMatchObject({
      message: "No session ses_gone.",
      exitCode: 1,
    });
  });

  it("a normal quit exits 0", async () => {
    connection.api.get
      .mockReset()
      .mockResolvedValue({ title: "T", runtime: "idle", terminal: true, archivedAt: null });
    const ctx = ctxOf();
    const run = vi.fn().mockResolvedValue({ reason: "closed", message: "Pi exited" });
    await expect(tuiCommand(ctx, "ses_1", {}, run)).resolves.toBeUndefined();
    expect(ctx.err).not.toHaveBeenCalled();
    // Anything else that closes the terminal is still an error.
    run.mockResolvedValue({ reason: "closed", message: "Terminal closed" });
    await expect(tuiCommand(ctxOf(), "ses_1", {}, run)).rejects.toThrow("Terminal closed");
  });

  it("gives up on an unreachable coordinator without a terminal", async () => {
    connection.api.get
      .mockReset()
      .mockRejectedValue(new ApiRequestError(503, "internal", "offline"));
    const run = vi.fn();
    await expect(
      tuiCommand(ctxOf(), "ses_1", {}, run, keys(), undefined, { tty: false }),
    ).rejects.toMatchObject({ message: "Cannot reach PiFi.", exitCode: 1 });
    expect(connection.api.get).toHaveBeenCalledOnce();
  });

  it("gives up on an unreachable coordinator after 30 s before any menu", async () => {
    vi.useFakeTimers();
    try {
      connection.api.get
        .mockReset()
        .mockRejectedValue(new ApiRequestError(503, "internal", "offline"));
      const result = tuiCommand(ctxOf(), "ses_1", {}, vi.fn(), keys(), undefined, { tty: true });
      const assertion = expect(result).rejects.toMatchObject({ message: "Cannot reach PiFi." });
      await vi.advanceTimersByTimeAsync(29_000);
      expect(connection.api.get.mock.calls.length).toBeGreaterThan(1);
      await vi.advanceTimersByTimeAsync(10_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends at archived sessions and rejects headless ones", async () => {
    const run = vi.fn();
    const ctx = ctxOf();
    connection.api.get.mockReset().mockResolvedValueOnce({
      archivedAt: "now",
      runtime: "idle",
      terminal: true,
    });
    await tuiCommand(ctx, "s", {}, run);
    expect(ctx.err).toHaveBeenCalledWith("This session was archived.");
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
    const env = { PIFI_HOST_CONFIG: hostConfig, PIFI_STATE_DIR: f.dir, XDG_STATE_HOME: f.dir };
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
    await tuiCommand({ err: vi.fn(), env } as any, undefined, {}, run, keys("q"));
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
      tuiCommand({ err: vi.fn(), env } as any, undefined, {}, run, keys("q")),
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
      "--",
      "ses_1",
    ]);
  });

  it("names node and the script's real path otherwise", () => {
    const f = fixture();
    const argv = tuiResumeArgv("ses_1", { PATH: "" }, f.script, process.execPath);
    expect(argv?.slice(2)).toEqual(["tui", "--", "ses_1"]);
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
    ).toEqual([process.execPath, expect.stringMatching(/\/pifi\.mjs$/), "tui", "--", "ses_1"]);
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
      "--",
      "ses_1",
    ]);
  });

  it("gives nothing without a script", () => {
    expect(tuiResumeArgv("ses_1", {}, undefined, process.execPath)).toBeNull();
  });

  it("resume argv puts the id after --", () => {
    const f = fixture();
    mkdirSync(f.bin);
    symlinkSync(f.script, join(f.bin, "pifi"));
    expect(
      tuiResumeArgv("-n", { PATH: f.bin }, f.script, process.execPath, ["--auto", "--no-resume"]),
    ).toEqual(["pifi", "tui", "--auto", "--no-resume", "--", "-n"]);
    // A pane's launcher form too, with the options before `--`.
    const launcher = join(f.dir, "pifi-herdr");
    writeFileSync(launcher, "");
    expect(
      paneViewArgv({ kind: "herdr" }, "ses_1", { PIFI_HERDR_LAUNCHER: launcher }, ["--no-resume"]),
    ).toEqual(["sh", launcher, "tui", "--no-resume", "--", "ses_1"]);
  });
});
