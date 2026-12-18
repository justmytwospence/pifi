import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { passThroughReason, type RunDeps, runCommand } from "../src/commands/run.js";

type Child = ReturnType<NonNullable<RunDeps["spawnPi"]>>;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A state dir with a runtime dir, as a host agent leaves it. */
function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pifi-run-"));
  dirs.push(dir);
  mkdirSync(join(dir, "runtime"));
  return dir;
}

function ctx(env: Record<string, string | undefined>) {
  const errors: string[] = [];
  return { errors, ctx: { out: vi.fn(), err: (l: string) => errors.push(l), env, fetch: vi.fn() } };
}

/** A `pi` that exits with `code` once spawned. */
function fakePi(code: number) {
  const spawned: { bin: string; args: string[] }[] = [];
  const spawnPi = (bin: string, args: string[]) => {
    spawned.push({ bin, args });
    const child = new EventEmitter() as Child;
    child.kill = vi.fn(() => true);
    setImmediate(() => child.emit("exit", code, null));
    return child;
  };
  return { spawned, spawnPi };
}

describe("pifi run", () => {
  it("passes through without a TTY", async () => {
    const pi = fakePi(0);
    const spawnHolder = vi.fn();
    const c = ctx({ PIFI_STATE_DIR: stateDir(), PIFI_PI_BIN: "/opt/pi" });
    await runCommand(c.ctx, ["-c", "fix it"], { tty: false, spawnPi: pi.spawnPi, spawnHolder });
    expect(pi.spawned).toEqual([{ bin: "/opt/pi", args: ["-c", "fix it"] }]);
    expect(spawnHolder).not.toHaveBeenCalled();
  });

  it("passes through for --print, --mode, --help and subcommands", () => {
    const env = { PIFI_STATE_DIR: stateDir() };
    for (const args of [
      ["-p", "hi"],
      ["--print", "hi"],
      ["--mode", "json"],
      ["--mode=rpc"],
      ["--help"],
      ["-v"],
      ["--no-session"],
      ["--list-models"],
      ["install", "npm:x"],
      ["update"],
      ["config"],
    ]) {
      expect(passThroughReason(args, env, true), args.join(" ")).not.toBeNull();
    }
    for (const args of [[], ["-c"], ["--model", "x", "explain install"], ["-r"]]) {
      expect(passThroughReason(args, env, true), args.join(" ")).toBeNull();
    }
    expect(passThroughReason([], { ...env, PIFI_RUN: "0" }, true)).toBe("PIFI_RUN=0");
  });

  it("passes through when no host agent runs here", async () => {
    const missing = join(stateDir(), "nowhere");
    expect(passThroughReason([], { PIFI_STATE_DIR: missing }, true)).toBe("no host agent here");
    const pi = fakePi(0);
    const spawnHolder = vi.fn();
    const c = ctx({ PIFI_STATE_DIR: missing });
    await runCommand(c.ctx, [], { tty: true, spawnPi: pi.spawnPi, spawnHolder });
    expect(pi.spawned).toEqual([{ bin: "pi", args: [] }]);
    expect(spawnHolder).not.toHaveBeenCalled();
  });

  it("starts a holder with the caller's env and arguments", async () => {
    const state = stateDir();
    const socketPath = join(state, "runtime", "term-0000abcd.sock");
    writeFileSync(`${socketPath}.session`, "ses_run");
    const spawnHolder = vi.fn(() => ({
      socketPath,
      logPath: `${socketPath}.log`,
      pid: 123,
      kill: vi.fn(),
    }));
    const run = vi.fn(async () => ({ reason: "detached" as const }));
    const pi = fakePi(0);
    const env = { PIFI_STATE_DIR: state, PIFI_PI_BIN: "/opt/pi", MY_VAR: "kept" };
    const c = ctx(env);
    await runCommand(c.ctx, ["-c", "--model", "x"], {
      tty: true,
      spawnHolder,
      spawnPi: pi.spawnPi,
      run,
      accepts: async () => true,
    });
    expect(spawnHolder).toHaveBeenCalledWith(
      expect.objectContaining({
        piBin: "/opt/pi",
        cwd: process.cwd(),
        args: ["-c", "--model", "x"],
        env,
        runtimeDir: join(state, "runtime"),
        launch: "terminal",
      }),
    );
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        local: { socketPath },
        viewer: expect.objectContaining({ clientId: null, auto: false }),
        onResume: expect.any(Function),
      }),
    );
    expect(pi.spawned).toEqual([]);
    expect(c.errors).toEqual(["Detached; the session keeps running. Reattach: pifi tui ses_run"]);
  });

  it("registers resume for the session the marker names, again after it changes", async () => {
    const state = stateDir();
    const socketPath = join(state, "runtime", "term-0000f00d.sock");
    const sets: ({ argv: string[]; cwd: string } | null)[] = [];
    let finishRun!: () => void;
    const run = vi.fn(async (opts: Parameters<NonNullable<RunDeps["run"]>>[0]) => {
      opts.onResume?.((r) => sets.push(r));
      await new Promise<void>((r) => {
        finishRun = r;
      });
      return { reason: "detached" as const };
    });
    const c = ctx({ PIFI_STATE_DIR: state });
    const done = runCommand(c.ctx, [], {
      tty: true,
      spawnHolder: () => ({ socketPath, logPath: "", pid: 1, kill: vi.fn() }),
      run,
      accepts: async () => true,
      markerPollMs: 10,
    });
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    // Not adopted yet: nothing to resume.
    await new Promise((r) => setTimeout(r, 50));
    expect(sets).toEqual([]);
    writeFileSync(`${socketPath}.session`, "ses_a");
    await vi.waitFor(() => expect(sets).toHaveLength(1));
    expect(sets[0]).toEqual({ argv: expect.arrayContaining(["tui", "ses_a"]), cwd: process.cwd() });
    // A `/new` in Pi: the host agent marks the new session.
    writeFileSync(`${socketPath}.session`, "ses_b");
    await vi.waitFor(() => expect(sets).toHaveLength(2));
    expect(sets[1]?.argv.at(-1)).toBe("ses_b");
    finishRun();
    await done;
    expect(c.errors).toEqual(["Detached; the session keeps running. Reattach: pifi tui ses_b"]);
    // Stopped watching once detached.
    writeFileSync(`${socketPath}.session`, "ses_c");
    await new Promise((r) => setTimeout(r, 50));
    expect(sets).toHaveLength(2);
  });

  it("registers itself as a view of its session", async () => {
    const state = stateDir();
    const socketPath = join(state, "runtime", "term-0000beef.sock");
    writeFileSync(`${socketPath}.session`, "ses_view");
    const remove = vi.fn();
    const register = vi.fn(() => remove);
    const ensureDaemon = vi.fn();
    const onAttach = vi.fn(async () => {});
    const onLeave = vi.fn(async () => {});
    const module = { kind: "herdr", onAttach, onLeave } as never;
    const pane = { module, clientId: "herdr:w1", name: "w1", paneId: "p1" };
    const run = vi.fn(async (opts: Parameters<NonNullable<RunDeps["run"]>>[0]) => {
      opts.onResume?.(() => {});
      await vi.waitFor(() => expect(register).toHaveBeenCalled());
      expect(remove).not.toHaveBeenCalled();
      return { reason: "detached" as const };
    });
    const c = ctx({ PIFI_STATE_DIR: state });
    await runCommand(c.ctx, [], {
      tty: true,
      spawnHolder: () => ({ socketPath, logPath: "", pid: 1, kill: vi.fn() }),
      run,
      accepts: async () => true,
      detect: async () => pane,
      ensureDaemon,
      register,
    });
    expect(ensureDaemon).toHaveBeenCalledWith("herdr", "w1", c.ctx.env);
    expect(register).toHaveBeenCalledWith(
      { sessionId: "ses_view", clientId: "herdr:w1", paneId: "p1", auto: false },
      c.ctx.env,
    );
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        viewer: expect.objectContaining({ clientId: "herdr:w1", paneId: "p1", auto: false }),
      }),
    );
    expect(onAttach).toHaveBeenCalledWith(
      c.ctx.env,
      expect.objectContaining({ sessionId: "ses_view" }),
    );
    expect(remove).toHaveBeenCalledTimes(1);
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it("re-registers after the session changes", async () => {
    const state = stateDir();
    const socketPath = join(state, "runtime", "term-0000cafe.sock");
    const removers: ReturnType<typeof vi.fn>[] = [];
    const register = vi.fn(() => {
      const r = vi.fn();
      removers.push(r);
      return r;
    });
    let finishRun!: () => void;
    const run = vi.fn(async (opts: Parameters<NonNullable<RunDeps["run"]>>[0]) => {
      opts.onResume?.(() => {});
      await new Promise<void>((r) => {
        finishRun = r;
      });
      return { reason: "detached" as const };
    });
    const c = ctx({ PIFI_STATE_DIR: state });
    const done = runCommand(c.ctx, [], {
      tty: true,
      spawnHolder: () => ({ socketPath, logPath: "", pid: 1, kill: vi.fn() }),
      run,
      accepts: async () => true,
      detect: async () => null,
      register,
      markerPollMs: 10,
    });
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    expect(register).not.toHaveBeenCalled();
    writeFileSync(`${socketPath}.session`, "ses_a");
    await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    writeFileSync(`${socketPath}.session`, "ses_b");
    await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(2));
    expect(removers[0]).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[1]?.[0]).toEqual(expect.objectContaining({ sessionId: "ses_b" }));
    finishRun();
    await done;
    expect(removers[1]).toHaveBeenCalledTimes(1);
  });

  it("passes Ctrl+C through to plain pi once, and forwards SIGTERM and SIGHUP", async () => {
    let exit!: (code: number) => void;
    const kill = vi.fn(() => true);
    const spawnPi = () => {
      const child = new EventEmitter() as Child;
      child.kill = kill;
      exit = (code) => child.emit("exit", code, null);
      return child;
    };
    const before = (sig: NodeJS.Signals) => new Set(process.listeners(sig));
    const had = { SIGINT: before("SIGINT"), SIGTERM: before("SIGTERM"), SIGHUP: before("SIGHUP") };
    const added = (sig: keyof typeof had) =>
      process.listeners(sig).filter((l) => !had[sig].has(l)) as ((s: NodeJS.Signals) => void)[];
    const c = ctx({ PIFI_RUN: "0" });
    const done = runCommand(c.ctx, [], { tty: true, spawnPi });
    // The child is in the terminal's foreground group and gets SIGINT itself: this process only
    // survives it.
    expect(added("SIGINT")).toHaveLength(1);
    for (const l of added("SIGINT")) l("SIGINT");
    expect(kill).not.toHaveBeenCalled();
    for (const sig of ["SIGTERM", "SIGHUP"] as const) {
      expect(added(sig)).toHaveLength(1);
      for (const l of added(sig)) l(sig);
      expect(kill).toHaveBeenLastCalledWith(sig);
    }
    exit(0);
    await done;
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) expect(added(sig)).toEqual([]);
  });

  it("starts Pi without a holder that never accepts", async () => {
    const state = stateDir();
    const kill = vi.fn();
    const spawnHolder = vi.fn(() => ({
      socketPath: join(state, "runtime", "term-0000dead.sock"),
      logPath: "/tmp/holder.log",
      pid: 1,
      kill,
    }));
    const pi = fakePi(0);
    const c = ctx({ PIFI_STATE_DIR: state });
    vi.useFakeTimers();
    try {
      const done = runCommand(c.ctx, ["-c"], {
        tty: true,
        spawnHolder,
        spawnPi: pi.spawnPi,
        run: vi.fn(),
        accepts: async () => false,
      });
      await vi.advanceTimersByTimeAsync(10_500);
      vi.useRealTimers();
      await done;
    } finally {
      vi.useRealTimers();
    }
    expect(kill).toHaveBeenCalled();
    expect(c.errors).toEqual([
      "PiFi could not start a holder (/tmp/holder.log); starting Pi without it.",
    ]);
    expect(pi.spawned).toEqual([{ bin: "pi", args: ["-c"] }]);
  });

  it("exits with Pi's code", async () => {
    // Passed through: pi's own code.
    const pi = fakePi(3);
    const c = ctx({ PIFI_RUN: "0" });
    await expect(runCommand(c.ctx, [], { tty: true, spawnPi: pi.spawnPi })).rejects.toMatchObject({
      exitCode: 3,
      silent: true,
    });
    // Held: the code the holder recorded when Pi quit.
    const state = stateDir();
    const socketPath = join(state, "runtime", "term-0000beef.sock");
    writeFileSync(`${socketPath}.exit.json`, JSON.stringify({ code: 4, signal: null, screen: [] }));
    const held = ctx({ PIFI_STATE_DIR: state });
    await expect(
      runCommand(held.ctx, [], {
        tty: true,
        spawnHolder: () => ({ socketPath, logPath: "", pid: 1, kill: vi.fn() }),
        run: async () => ({ reason: "closed", message: "Pi exited" }),
        accepts: async () => true,
      }),
    ).rejects.toMatchObject({ exitCode: 4, silent: true });
    expect(held.errors).toEqual([]);
    rmSync(`${socketPath}.exit.json`);
    writeFileSync(`${socketPath}.exit.json`, JSON.stringify({ code: 0, signal: null, screen: [] }));
    await runCommand(held.ctx, [], {
      tty: true,
      spawnHolder: () => ({ socketPath, logPath: "", pid: 1, kill: vi.fn() }),
      run: async () => ({ reason: "closed", message: "Pi exited" }),
      accepts: async () => true,
    });
  });
});
