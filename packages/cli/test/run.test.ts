import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSpec, withExtension } from "@pifi/pi-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { passThroughReason, type RunDeps, runCommand } from "../src/commands/run.js";

type Child = ReturnType<NonNullable<RunDeps["spawnPi"]>>;

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pifi-run-"));
  dirs.push(dir);
  return dir;
}

/** A state dir with a runtime dir, as a host agent leaves it. */
function stateDir(): string {
  const dir = tempDir();
  mkdirSync(join(dir, "runtime"));
  return dir;
}

/**
 * A context that never reaches this machine's real state: its views, client daemons, sign-in and
 * host agent all live under a temporary directory.
 */
function ctx(env: Record<string, string | undefined>) {
  const home = tempDir();
  const clientConfig = join(home, "client.json");
  writeFileSync(clientConfig, JSON.stringify({ coordinatorUrl: "https://c", credential: "x" }));
  const errors: string[] = [];
  return {
    errors,
    ctx: {
      out: vi.fn(),
      err: (l: string) => errors.push(l),
      env: {
        HOME: home,
        XDG_STATE_HOME: join(home, "state"),
        PIFI_STATE_DIR: join(home, "no-state"),
        ...env,
      },
      fetch: vi.fn(),
      paths: { clientConfig, dataDir: join(home, "data") },
    },
  };
}

/** What every held case stubs unless it tests it: no pane, no daemon, no registry, a host agent. */
const quiet = (): Partial<RunDeps> => ({
  detect: async () => null,
  ensureDaemon: () => {},
  register: () => () => {},
  hostAlive: async () => true,
  tui: vi.fn(async () => {}),
});

/** A holder `spawnHolder` returned, running as this process. */
function holderAt(socketPath: string, kill = vi.fn()) {
  return () => ({ socketPath, logPath: `${socketPath}.log`, pid: process.pid, kill });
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
    await runCommand(c.ctx, ["-c", "fix it"], {
      ...quiet(),
      tty: false,
      spawnPi: pi.spawnPi,
      spawnHolder,
    });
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

  it("a message of -p after -- does not pass through", () => {
    const env = { PIFI_STATE_DIR: stateDir() };
    expect(passThroughReason(["--", "-p"], env, true)).toBeNull();
    expect(passThroughReason(["-c", "--", "--help", "me"], env, true)).toBeNull();
    expect(passThroughReason(["--", "install"], env, true)).toBeNull();
    expect(passThroughReason(["-p", "--", "x"], env, true)).toBe("pi -p");
  });

  it("puts the extension before --", () => {
    expect(withExtension(["-c", "--", "-p"], "/x.js")).toEqual(["-c", "-e", "/x.js", "--", "-p"]);
    expect(withExtension(["--model", "m"], "/x.js")).toEqual(["--model", "m", "-e", "/x.js"]);
    expect(withExtension(["--", "a", "--", "b"], "/x.js")).toEqual([
      "-e",
      "/x.js",
      "--",
      "a",
      "--",
      "b",
    ]);
  });

  it("passes through inside a PiFi session", async () => {
    const state = stateDir();
    expect(passThroughReason([], { PIFI_STATE_DIR: state, PIFI_INSIDE_SESSION: "1" }, true)).toBe(
      "inside a PiFi session",
    );
    const pi = fakePi(0);
    const spawnHolder = vi.fn();
    const c = ctx({ PIFI_STATE_DIR: state, PIFI_INSIDE_SESSION: "1" });
    await runCommand(c.ctx, ["-c"], { ...quiet(), tty: true, spawnPi: pi.spawnPi, spawnHolder });
    expect(pi.spawned).toEqual([{ bin: "pi", args: ["-c"] }]);
    expect(spawnHolder).not.toHaveBeenCalled();
  });

  it("passes through when no host agent runs here", async () => {
    const missing = join(stateDir(), "nowhere");
    const env = { PIFI_STATE_DIR: missing };
    expect(passThroughReason([], env, true)).toBe("no host agent here");
    expect(passThroughReason(["--version"], env, true)).toBe("pi --version");
    expect(passThroughReason(["-p"], env, true)).toBe("pi -p");
    const pi = fakePi(0);
    const spawnHolder = vi.fn();
    const c = ctx(env);
    await runCommand(c.ctx, [], { ...quiet(), tty: true, spawnPi: pi.spawnPi, spawnHolder });
    expect(c.errors).toEqual(["Local Pi only · no host agent here"]);
    expect(pi.spawned).toEqual([{ bin: "pi", args: [] }]);
    expect(spawnHolder).not.toHaveBeenCalled();
  });

  it("passes through when the host agent is not running", async () => {
    const state = stateDir();
    // It ran here once (the runtime directory), but its pid is gone.
    writeFileSync(join(state, "runtime", "host.pid"), String(2 ** 22 + 12345));
    const pi = fakePi(0);
    const spawnHolder = vi.fn();
    const c = ctx({ PIFI_STATE_DIR: state });
    const { hostAlive: _, ...deps } = quiet();
    await runCommand(c.ctx, ["-c"], {
      ...deps,
      tty: true,
      spawnPi: pi.spawnPi,
      spawnHolder,
      hostAlive: async (env) => (await import("../src/local-holder.js")).hostAgentAlive(env, 300),
    });
    expect(c.errors).toEqual(["Local Pi only · PiFi's host agent is not running here"]);
    expect(pi.spawned).toEqual([{ bin: "pi", args: ["-c"] }]);
    expect(spawnHolder).not.toHaveBeenCalled();
    // A live pid in host.pid is a running host agent.
    writeFileSync(join(state, "runtime", "host.pid"), String(process.pid));
    const { hostAgentAlive } = await import("../src/local-holder.js");
    expect(await hostAgentAlive(c.ctx.env, 0)).toBe(true);
  });

  it("starts a holder with the caller's env and arguments", async () => {
    const state = stateDir();
    const socketPath = join(state, "runtime", "term-0000abcd.sock");
    writeFileSync(`${socketPath}.session`, "ses_run");
    const spawnHolder = vi.fn(holderAt(socketPath));
    const run = vi.fn(async () => ({ reason: "detached" as const }));
    const pi = fakePi(0);
    const c = ctx({
      PIFI_STATE_DIR: state,
      PIFI_PI_BIN: "/opt/pi",
      MY_VAR: "kept",
      OSC7577_TOKEN: "secret",
      PIFI_LAUNCH: "terminal",
      PIFI_BRIDGE_SOCKET: "/tmp/other.sock",
    });
    await runCommand(c.ctx, ["-c", "--model", "x"], {
      ...quiet(),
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
        env: c.ctx.env,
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
    // How it was launched, for the host agent to wake it the same way: private to this user, and
    // without the terminal's resume token or PiFi's per-process launch variables.
    const specFile = `${socketPath}.spec.json`;
    expect(statSync(specFile).mode & 0o777).toBe(0o600);
    const spec = readSpec(specFile)!;
    expect(spec).toMatchObject({
      argv: ["-c", "--model", "x"],
      cwd: process.cwd(),
      piBin: "/opt/pi",
    });
    expect(spec.env.MY_VAR).toBe("kept");
    expect(spec.env).not.toHaveProperty("OSC7577_TOKEN");
    expect(spec.env).not.toHaveProperty("PIFI_LAUNCH");
    expect(spec.env).not.toHaveProperty("PIFI_BRIDGE_SOCKET");
  });

  it("registers resume for the session the marker names, again after it changes", async () => {
    vi.useFakeTimers();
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
      ...quiet(),
      tty: true,
      spawnHolder: holderAt(socketPath),
      run,
      accepts: async () => true,
      markerPollMs: 10,
    });
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    // Not adopted yet: nothing to resume.
    await vi.advanceTimersByTimeAsync(50);
    expect(sets).toEqual([]);
    writeFileSync(`${socketPath}.session`, "ses_a");
    await vi.waitFor(() => expect(sets).toHaveLength(1));
    // Never wakes its session by itself, and the id comes after `--`.
    expect(sets[0]).toEqual({
      argv: expect.arrayContaining(["tui", "--no-resume", "--", "ses_a"]),
      cwd: process.cwd(),
    });
    expect(sets[0]!.argv.slice(-3)).toEqual(["--no-resume", "--", "ses_a"]);
    // A `/new` in Pi: the host agent marks the new session.
    writeFileSync(`${socketPath}.session`, "ses_b");
    await vi.waitFor(() => expect(sets).toHaveLength(2));
    expect(sets[1]?.argv.at(-1)).toBe("ses_b");
    finishRun();
    await done;
    expect(c.errors).toEqual(["Detached; the session keeps running. Reattach: pifi tui ses_b"]);
    // Stopped watching once detached.
    writeFileSync(`${socketPath}.session`, "ses_c");
    await vi.advanceTimersByTimeAsync(50);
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
      ...quiet(),
      tty: true,
      spawnHolder: holderAt(socketPath),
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

  it("distinguishes slow adoption from failure, without repeating the warning", async () => {
    const state = stateDir();
    const socketPath = join(state, "runtime", "term-0000cafe.sock");
    const c = ctx({ PIFI_STATE_DIR: state });
    vi.useFakeTimers();
    try {
      await runCommand(c.ctx, [], {
        ...quiet(),
        tty: true,
        spawnHolder: holderAt(socketPath),
        accepts: async () => true,
        run: async (opts) => {
          opts.onResume?.(() => {});
          vi.advanceTimersByTime(4000);
          expect(c.errors).toEqual([]);
          vi.advanceTimersByTime(4000);
          expect(c.errors).toEqual(["Waiting for PiFi on this host"]);
          writeFileSync(`${socketPath}.session`, "ses_adopted");
          vi.advanceTimersByTime(1000);
          return { reason: "detached" };
        },
      });
      expect(c.errors.at(-1)).toContain("Reattach: pifi tui ses_adopted");
    } finally {
      vi.useRealTimers();
    }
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
      ...quiet(),
      tty: true,
      spawnHolder: holderAt(socketPath),
      run,
      accepts: async () => true,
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

  it("follows a redirect to the live session", async () => {
    for (const [reason, line] of [
      ["live", "That session is already running; opening it instead."],
      ["managed", "PiFi manages that session; opening it instead."],
    ] as const) {
      const state = stateDir();
      const socketPath = join(state, "runtime", "term-0000aaaa.sock");
      const kill = vi.fn();
      let closeRun!: () => void;
      const run = vi.fn(async (opts: Parameters<NonNullable<RunDeps["run"]>>[0]) => {
        opts.onResume?.(() => {});
        // The holder's Pi is stopped: the terminal closes.
        await new Promise<void>((r) => {
          closeRun = r;
        });
        return { reason: "closed" as const, message: "Pi exited" };
      });
      const tui = vi.fn(async () => {});
      const c = ctx({ PIFI_STATE_DIR: state });
      const done = runCommand(c.ctx, ["-c"], {
        ...quiet(),
        tty: true,
        spawnHolder: holderAt(socketPath, kill),
        run,
        accepts: async () => true,
        markerPollMs: 10,
        tui,
      });
      await vi.waitFor(() => expect(run).toHaveBeenCalled());
      // The host agent found the session already held instead of adopting this Pi.
      writeFileSync(`${socketPath}.redirect`, JSON.stringify({ sessionId: "ses_live", reason }));
      await vi.waitFor(() => expect(kill).toHaveBeenCalled());
      closeRun();
      await done;
      expect(c.errors).toEqual([line]);
      expect(tui).toHaveBeenCalledExactlyOnceWith(c.ctx, "ses_live");
      expect(existsSync(`${socketPath}.redirect`)).toBe(false);
    }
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
    const done = runCommand(c.ctx, [], { ...quiet(), tty: true, spawnPi });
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

  it("leaves its pane and resets the terminal on SIGTERM and SIGHUP", async () => {
    const state = stateDir();
    const socketPath = join(state, "runtime", "term-0000b0b0.sock");
    writeFileSync(`${socketPath}.session`, "ses_sig");
    const before = (sig: NodeJS.Signals) => new Set(process.listeners(sig));
    const had = { SIGTERM: before("SIGTERM"), SIGHUP: before("SIGHUP") };
    const added = (sig: keyof typeof had) =>
      process.listeners(sig).filter((l) => !had[sig].has(l)) as ((s: NodeJS.Signals) => void)[];
    const onLeave = vi.fn(async () => {});
    const remove = vi.fn();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    let finishRun!: () => void;
    const c = ctx({ PIFI_STATE_DIR: state });
    try {
      const done = runCommand(c.ctx, [], {
        ...quiet(),
        tty: true,
        spawnHolder: holderAt(socketPath),
        run: async (opts) => {
          opts.onResume?.(() => {});
          await new Promise<void>((r) => {
            finishRun = r;
          });
          return { reason: "detached" };
        },
        accepts: async () => true,
        detect: async () =>
          ({
            module: { kind: "herdr", onLeave },
            clientId: "herdr:w1",
            name: "w1",
            paneId: "p1",
          }) as never,
        register: () => remove,
      });
      await vi.waitFor(() => expect(added("SIGTERM")).toHaveLength(1));
      expect(added("SIGHUP")).toHaveLength(1);
      for (const l of added("SIGTERM")) l("SIGTERM");
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
      expect(onLeave).toHaveBeenCalled();
      expect(remove).toHaveBeenCalled();
      expect(write).toHaveBeenCalledWith(expect.stringContaining("\x1b[?1049l"));
      finishRun();
      await done;
      expect(added("SIGTERM")).toEqual([]);
      expect(added("SIGHUP")).toEqual([]);
    } finally {
      exit.mockRestore();
      write.mockRestore();
    }
  });

  it("starts Pi without a holder that never accepts", async () => {
    const state = stateDir();
    const kill = vi.fn();
    const spawnHolder = vi.fn(() => ({
      socketPath: join(state, "runtime", "term-0000dead.sock"),
      logPath: "/tmp/holder.log",
      pid: process.pid,
      kill,
    }));
    const pi = fakePi(0);
    const c = ctx({ PIFI_STATE_DIR: state });
    vi.useFakeTimers();
    try {
      const done = runCommand(c.ctx, ["-c"], {
        ...quiet(),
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
    expect(c.errors).toEqual(["Local Pi only · holder did not start (/tmp/holder.log)"]);
    expect(pi.spawned).toEqual([{ bin: "pi", args: ["-c"] }]);
  });

  it("does not wait for a holder that died", async () => {
    const state = stateDir();
    const kill = vi.fn();
    const pi = fakePi(0);
    const accepts = vi.fn(async () => false);
    const c = ctx({ PIFI_STATE_DIR: state });
    const t0 = Date.now();
    await runCommand(c.ctx, ["-c"], {
      ...quiet(),
      tty: true,
      spawnHolder: () => ({
        socketPath: join(state, "runtime", "term-0000d1ed.sock"),
        logPath: "/tmp/holder.log",
        pid: 2 ** 22 + 12345,
        kill,
      }),
      spawnPi: pi.spawnPi,
      run: vi.fn(),
      accepts,
    });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(accepts).not.toHaveBeenCalled();
    expect(pi.spawned).toEqual([{ bin: "pi", args: ["-c"] }]);
  });

  it("exits with Pi's code", async () => {
    // Passed through: pi's own code.
    const pi = fakePi(3);
    const c = ctx({ PIFI_RUN: "0" });
    await expect(
      runCommand(c.ctx, [], { ...quiet(), tty: true, spawnPi: pi.spawnPi }),
    ).rejects.toMatchObject({ exitCode: 3, silent: true });
    // Held: the code the holder recorded when Pi quit.
    const state = stateDir();
    const socketPath = join(state, "runtime", "term-0000beef.sock");
    const held = ctx({ PIFI_STATE_DIR: state });
    const quit = async (rec: object) => {
      writeFileSync(`${socketPath}.exit.json`, JSON.stringify({ screen: [], ...rec }));
      return runCommand(held.ctx, [], {
        ...quiet(),
        tty: true,
        spawnHolder: holderAt(socketPath),
        run: async () => ({ reason: "closed", message: "Pi exited" }),
        accepts: async () => true,
      });
    };
    await expect(quit({ code: 4, signal: null })).rejects.toMatchObject({
      exitCode: 4,
      silent: true,
    });
    expect(held.errors).toEqual([]);
    await quit({ code: 0, signal: null });
    // Killed by a signal: a failure.
    await expect(quit({ code: null, signal: "SIGKILL" })).rejects.toMatchObject({ exitCode: 1 });
  });

  it("exits 1 when the holder vanished", async () => {
    const state = stateDir();
    const socketPath = join(state, "runtime", "term-0000fade.sock");
    const c = ctx({ PIFI_STATE_DIR: state });
    await expect(
      runCommand(c.ctx, [], {
        ...quiet(),
        tty: true,
        spawnHolder: holderAt(socketPath),
        run: async () => ({ reason: "closed", message: "Terminal closed" }),
        accepts: async () => true,
      }),
    ).rejects.toMatchObject({ exitCode: 1, silent: true });
    expect(c.errors).toEqual(["pifi: Terminal closed"]);
  });

  it("exits at once after a quit and waits for a restart after a signal", async () => {
    const state = stateDir();
    const socketPath = join(state, "runtime", "term-0000c0de.sock");
    writeFileSync(`${socketPath}.session`, "ses_quit");
    const c = ctx({ PIFI_STATE_DIR: state });
    const go = (shutdown: object, wait: number) => {
      writeFileSync(
        `${socketPath}.exit.json`,
        JSON.stringify({ code: 0, signal: null, screen: [], shutdown }),
      );
      const find = vi.fn(async () => null);
      const p = runCommand(c.ctx, [], {
        ...quiet(),
        tty: true,
        spawnHolder: holderAt(socketPath),
        run: async (opts) => {
          opts.onResume?.(() => {});
          return { reason: "closed", message: "Pi exited" };
        },
        accepts: async () => true,
        findLocal: find,
        restartWaitMs: wait,
      });
      return { find, p };
    };
    // exits at once after a quit
    for (const reason of ["quit", "new", "resume", "fork"]) {
      const q = go({ reason, signal: null }, 300);
      await q.p;
      expect(q.find).not.toHaveBeenCalled();
    }
    // waits for a restart after a signal
    const s = go({ reason: "quit", signal: "SIGTERM" }, 300);
    await s.p;
    expect(s.find).toHaveBeenCalled();
  });

  it("continues in the restarted holder", async () => {
    const state = stateDir();
    const socketPath = join(state, "runtime", "term-0000aced.sock");
    writeFileSync(`${socketPath}.session`, "ses_restart");
    writeFileSync(`${socketPath}.exit.json`, JSON.stringify({ code: 0, signal: null, screen: [] }));
    const restarted = join(state, "runtime", "term-0000bead.sock");
    let found = 0;
    // The old holder is still there for a moment; then PiFi's new one shows up.
    const findLocal = vi.fn(async () => (++found < 3 ? socketPath : restarted));
    const tui = vi.fn(async () => {});
    const c = ctx({ PIFI_STATE_DIR: state });
    await runCommand(c.ctx, [], {
      ...quiet(),
      tty: true,
      spawnHolder: holderAt(socketPath),
      run: async (opts) => {
        opts.onResume?.(() => {});
        return { reason: "closed", message: "Pi exited" };
      },
      accepts: async () => true,
      findLocal,
      tui,
    });
    expect(findLocal).toHaveBeenCalledWith("ses_restart", c.ctx.env);
    expect(tui).toHaveBeenCalledExactlyOnceWith(c.ctx, "ses_restart");
    // Nothing restarted: Pi's code after the wait.
    const none = vi.fn(async () => null);
    const tui2 = vi.fn(async () => {});
    await runCommand(c.ctx, [], {
      ...quiet(),
      tty: true,
      spawnHolder: holderAt(socketPath),
      run: async (opts) => {
        opts.onResume?.(() => {});
        return { reason: "closed", message: "Pi exited" };
      },
      accepts: async () => true,
      findLocal: none,
      tui: tui2,
      restartWaitMs: 300,
    });
    expect(none).toHaveBeenCalled();
    expect(tui2).not.toHaveBeenCalled();
  });
});
