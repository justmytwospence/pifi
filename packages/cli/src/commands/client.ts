import { execFileSync, spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { Session } from "@pifi/protocol";
import { ClientDaemon } from "../clients/daemon.js";
import type { DriverModule } from "../clients/driver.js";
import {
  OPEN_API_LEVEL,
  type OpenService,
  openChannel,
  startOpenService,
} from "../clients/open.js";
import {
  kindEnv,
  launcherArgv,
  launcherExists,
  sessionStateDir,
  stableLauncherPath,
  stateDir,
  writeStableLauncher,
} from "../clients/paths.js";
import { driverFor } from "../clients/registry.js";
import { listViews } from "../clients/views.js";
import { CliError, type ConnectionFlags, localHostId } from "../config.js";
import { type Ctx, connect, table } from "../context.js";
import { clientId, pickerBinding, syncClient } from "../mirror/binding.js";
import { startFocusPresence } from "../mirror/focus.js";
import { daemonEnv, type PairFlags, pairBinding, writePairFile } from "../mirror/pair.js";
import { loadMirrorState, mirrorStateOf } from "../mirror/state.js";
import type { Env } from "../paths.js";

export { OPEN_API_LEVEL };

export interface ClientDaemonFlags extends ConnectionFlags {
  kind: string;
  session?: string;
  ensure?: boolean;
  once?: boolean;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** What the daemon lock asks of processes. Injectable for tests. */
export interface ProcessHelpers {
  alive(pid: number): boolean;
  /** `ps -o args= -p <pid>`; null when it does not run. */
  args(pid: number): string | null;
}

export const processHelpers: ProcessHelpers = {
  alive: pidAlive,
  args(pid) {
    try {
      return execFileSync("ps", ["-o", "args=", "-p", String(pid)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return null;
    }
  },
};

function readPid(file: string): number | null {
  try {
    const pid = Number(readFileSync(file, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Whether `pid` runs a client daemon of `kind` (`pifi clients daemon`, the older `pifi client
 * daemon`, or `pifi <kind> daemon`).
 */
function isDaemon(pid: number | null, kind: string, proc: ProcessHelpers): boolean {
  if (pid === null || !proc.alive(pid)) return false;
  const args = proc.args(pid);
  return !!args && new RegExp(`(^|\\s)(clients?|${kind}) daemon(\\s|$)`).test(args);
}

/** The lock a client's daemon holds: `<state>/<session>/daemon.lock`, naming its pid. */
export function daemonLockFile(kind: string, name: string, env: Env): string {
  return join(stateDir(kind, env), name, "daemon.lock");
}

/** The daemon that holds `lock`, or null when none does (no lock, or a stale one). */
export function lockHolder(lock: string, kind: string, proc = processHelpers): number | null {
  const pid = readPid(lock);
  return isDaemon(pid, kind, proc) ? pid : null;
}

/**
 * Take `lock` for daemon `pid` (exclusive create). A lock whose pid is gone or runs something other
 * than a client daemon is stale and replaced. False when another daemon holds it.
 */
export function acquireDaemonLock(
  lock: string,
  kind: string,
  pid = process.pid,
  proc = processHelpers,
): boolean {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      try {
        writeSync(fd, String(pid));
      } finally {
        closeSync(fd);
      }
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    const holder = readPid(lock);
    if (holder === pid) return true;
    if (isDaemon(holder, kind, proc)) return false;
    rmSync(lock, { force: true });
  }
  return false;
}

function moduleFor(kind: string): DriverModule {
  const m = driverFor(kind);
  if (!m) throw new CliError(`No client module for "${kind}" in this CLI`);
  return m;
}

/** The multiplexer session a command serves: `--session`, else the one this process runs in. */
async function sessionOf(m: DriverModule, env: Env, session?: string): Promise<string> {
  return session?.trim() || (await m.sessionName(env));
}

/** The pid file of a client's daemon. */
export function daemonPidFile(kind: string, name: string, env: Env): string {
  return join(stateDir(kind, env), name, "daemon.pid");
}

/**
 * Whether the daemon of this client runs: its lock names a live client daemon, or (a daemon of an
 * older CLI, which takes no lock) its pid file does.
 */
export function daemonRunning(
  kind: string,
  name: string,
  env: Env,
  proc: ProcessHelpers = processHelpers,
): boolean {
  return (
    lockHolder(daemonLockFile(kind, name, env), kind, proc) !== null ||
    isDaemon(readPid(daemonPidFile(kind, name, env)), kind, proc)
  );
}

/**
 * `pifi clients daemon --kind <kind>`: keep a multiplexer session showing what its client mirrors,
 * report it to PiFi, report the focused session as viewed, and offer Open in….
 */
export async function clientDaemon(ctx: Ctx, flags: ClientDaemonFlags): Promise<void> {
  const env = ctx.env;
  const m = moduleFor(flags.kind);
  const kind = m.kind;
  const root = env[kindEnv(kind, "ROOT")];
  if (root) writeStableLauncher(kind, stateDir(kind, env), root);
  const name = await sessionOf(m, env, flags.session);
  const dir = sessionStateDir(kind, name, env);
  const pidFile = join(dir, "daemon.pid");
  const lockFile = join(dir, "daemon.lock");
  const logFile = join(dir, "daemon.log");
  const machine = hostname();
  const id = clientId(kind, name, machine);
  const launcher = launcherArgv(kind, env);
  const driver = m.create(name, env);

  if (flags.once) {
    const { client, state } = await loadMirrorState(ctx, flags);
    try {
      const daemon = new ClientDaemon({
        driver,
        module: m,
        clientId: id,
        state,
        onStateChange: () => () => {},
        binding: () => pickerBinding(state(), env, id),
        stateDir: dir,
        launcher,
        log: () => {},
        env,
        hostId: localHostId(env, client.api.baseUrl),
        intervalMs: 0,
      });
      const done = await daemon.reconcile();
      for (const l of done) ctx.out(l);
      if (done.length === 0) ctx.out("Nothing to change");
    } finally {
      client.close();
    }
    return;
  }

  if (flags.ensure) {
    if (daemonRunning(kind, name, env)) return;
    let environment: Env;
    try {
      environment = {
        ...daemonEnv(
          ctx,
          flags,
          launcherExists(kind, env) ? stableLauncherPath(kind, env) : null,
          kind,
        ),
        [kindEnv(kind, "SESSION")]: name,
      };
    } catch {
      return; // not signed in: stay quiet in every multiplexer session
    }
    const fd = openSync(logFile, "a", 0o600);
    try {
      const child = spawn(
        process.execPath,
        [process.argv[1]!, "clients", "daemon", "--kind", kind, "--session", name],
        { detached: true, stdio: ["ignore", fd, fd], env: environment },
      );
      child.unref();
    } finally {
      closeSync(fd);
    }
    return;
  }
  // A daemon of an older CLI holds no lock: it keeps the session until it is stopped.
  const older = readPid(pidFile);
  if (older !== process.pid && older !== readPid(lockFile) && isDaemon(older, kind, processHelpers))
    return;
  if (!acquireDaemonLock(lockFile, kind)) return;
  writeFileSync(pidFile, String(process.pid));
  const owns = () => readPid(lockFile) === process.pid;
  const log = (line: string) => ctx.out(`${new Date().toISOString()} ${line}`);
  log(`daemon started (pid ${process.pid}, ${kind} session ${name})`);
  const { client } = await loadMirrorState(ctx, flags, 24 * 60 * 60_000);
  client.onLogout((reason) => {
    log(`signed out: ${reason}`);
    process.exit(1);
  });
  const hostId = localHostId(env, client.api.baseUrl);
  const state = () => (client.store.getState().synced ? mirrorStateOf(client) : null);
  let shows: string[] | undefined;
  // Open in… is offered by this long-lived daemon only, after its report succeeded.
  let openService: OpenService | null = null;
  let reported = false;
  const sync = syncClient({
    api: client.api,
    info: { id, kind, name, machine, hostId },
    state,
    subscribe: (fn) => client.store.subscribe(fn),
    env,
    shows: () => shows,
    // The by-name seed of 0.19 mirrors ended: a client mirrors only what is recorded for it.
    wasMirroring: false,
    onReported: () => {
      reported = true;
      openService?.reported();
    },
    log,
  });
  let daemon: ClientDaemon | null = null;
  const focus = startFocusPresence({
    clientId: id,
    send: (presence) => client.send({ type: "presence", presence }),
    // Without focus events, a pane switch shows within one check (5 s).
    ...(driver.watch ? {} : { pollMs: 5_000 }),
    focused: async () => (daemon ? daemon.focusedSession() : null),
    log,
  });
  daemon = new ClientDaemon({
    driver,
    module: m,
    clientId: id,
    state,
    onStateChange: (fn) => client.store.subscribe(fn),
    binding: () => sync.binding(),
    onShows: (ids) => {
      shows = ids;
      sync.report();
    },
    onFocus: () => focus.check(),
    owns,
    onLost: () => leave(),
    name,
    onGone: () => leave(),
    stateDir: dir,
    launcher,
    log,
    env,
    hostId,
  });
  daemon.start();
  const d = daemon;
  openService = startOpenService({
    channel: openChannel(client),
    clientId: id,
    layout: driver.layout,
    handle: (phase, ids, signal, deadline) => d.openOnce(phase, ids, signal, deadline),
    log,
  });
  // The first report may have succeeded while the daemon started.
  if (reported) openService.reported();
  let leaving = false;
  function leave() {
    if (leaving) return;
    leaving = true;
    openService?.stop();
    focus.stop();
    d.stop();
    if (owns()) rmSync(lockFile, { force: true });
    void sync.stop().finally(() => process.exit(0));
  }
  process.once("SIGTERM", leave);
  process.once("SIGINT", leave);
  await new Promise(() => {});
}

/** `pifi clients status --kind <kind>`: which pane shows which session. */
export async function clientStatus(
  ctx: Ctx,
  flags: ConnectionFlags & { kind: string; session?: string },
): Promise<void> {
  const m = moduleFor(flags.kind);
  const name = await sessionOf(m, ctx.env, flags.session);
  const id = clientId(m.kind, name, hostname());
  const views = listViews(id, ctx.env);
  if (views.length === 0) {
    ctx.out(`No session ${m.noun}s`);
    return;
  }
  let sessions: Session[] = [];
  try {
    sessions = await connect(ctx, flags).api.get<Session[]>("/api/sessions");
  } catch {
    // Runtimes are a nicety: list the views without them.
  }
  const rows = views.map((v) => [
    v.sessionId,
    v.paneId ?? "-",
    v.auto ? "yes" : "no",
    sessions.find((s) => s.id === v.sessionId)?.runtime ?? "-",
  ]);
  for (const l of table(["SESSION", "PANE", "AUTO", "RUNTIME"], rows)) ctx.out(l);
}

/** `pifi clients pair --kind <kind>`: write a session's env file and record what it mirrors. */
export async function clientPair(ctx: Ctx, kind: string, flags: PairFlags): Promise<void> {
  const m = moduleFor(kind);
  const session = flags.session ?? m.defaultSession;
  const path = writePairFile(ctx, m.kind, session, flags);
  ctx.out(`Wrote ${path}`);
  await pairBinding(ctx, m.kind, session, flags);
  for (const l of m.pairHint?.(session) ?? []) ctx.out(l);
}

/**
 * Start this client's daemon in the background unless it runs (`pifi tui` in a multiplexer pane):
 * `pifi clients daemon --kind <kind> --session <name> --ensure`, detached.
 */
export function ensureClientDaemon(
  kind: string,
  name: string,
  env: Env,
  deps: { proc?: ProcessHelpers; spawn?: typeof spawn; script?: string } = {},
): void {
  const script = deps.script ?? process.argv[1];
  if (!script || daemonRunning(kind, name, env, deps.proc)) return;
  try {
    const child = (deps.spawn ?? spawn)(
      process.execPath,
      [script, "clients", "daemon", "--kind", kind, "--session", name, "--ensure"],
      { detached: true, stdio: "ignore", env },
    );
    child.on("error", () => {});
    child.unref();
  } catch {
    // best effort: the module's own hooks start it too
  }
}
