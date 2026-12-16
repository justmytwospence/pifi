import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Session } from "@pifi/protocol";
import type { PiFiClient } from "@pifi/terminal";
import { CliError, type ConnectionFlags, localHostId } from "../config.js";
import { type Ctx, connect, table } from "../context.js";
import {
  type HerdrCall,
  herdrCall,
  herdrClientAttached,
  herdrSessionName,
  herdrSocketPath,
  herdrSubscribe,
} from "../herdr/client.js";
import { MirrorDaemon } from "../herdr/daemon.js";
import { claimedSession } from "../herdr/mirror.js";
import { type OpenChannel, type OpenService, startOpenService } from "../herdr/open-once.js";
import {
  herdrStateDir,
  launcherExists,
  sessionStateDir,
  stableLauncherPath,
  writeStableLauncher,
} from "../herdr/util.js";
import { clientId, pickerBinding, syncClient } from "../mirror/binding.js";
import { startFocusPresence } from "../mirror/focus.js";
import { daemonEnv, type PairFlags, pairBinding, writePairFile } from "../mirror/pair.js";
import { loadMirrorState, mirrorStateOf, paneSession } from "../mirror/state.js";
import type { Env } from "../paths.js";

const execFileP = promisify(execFile);

export { herdrNew } from "../herdr/new-session.js";
export { herdrPane } from "../herdr/pane.js";
export { herdrStateDir } from "../herdr/util.js";

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export interface DaemonFlags extends ConnectionFlags {
  ensure?: boolean;
  once?: boolean;
}

export { daemonEnv, type PairFlags, pairBinding, writePairFile };

/** `pifi herdr daemon`: mirror PiFi into this (paired) herdr session. */
export async function herdrDaemon(ctx: Ctx, flags: DaemonFlags): Promise<void> {
  const env = ctx.env;
  if (env.PIFI_HERDR_ROOT) {
    writeStableLauncher(herdrStateDir(env), env.PIFI_HERDR_ROOT);
  } else if (!launcherExists(env)) {
    throw new CliError("Run this through the herdr plugin once, so it can write its launcher");
  }
  const launcherPath = stableLauncherPath(env);
  const dir = sessionStateDir(env);
  const pidFile = join(dir, "daemon.pid");
  const logFile = join(dir, "daemon.log");
  const socket = herdrSocketPath(env);
  const call: HerdrCall = (method, params) => herdrCall(method, params, socket);
  const name = herdrSessionName(env);
  const machine = hostname();
  const id = clientId("herdr", name, machine);

  if (flags.once) {
    const { client, state } = await loadMirrorState(ctx, flags);
    try {
      const daemon = new MirrorDaemon({
        call,
        subscribe: () => ({ close() {} }),
        api: client.api,
        state,
        onStateChange: () => () => {},
        scope: () => pickerBinding(state(), env, id),
        stateDir: dir,
        launcherPath,
        log: () => {},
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

  const running = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").trim()) : 0;
  if (flags.ensure) {
    if (running && pidAlive(running)) return;
    let daemonEnvironment: Env;
    try {
      daemonEnvironment = daemonEnv(ctx, flags, launcherPath);
    } catch {
      return; // not signed in: stay quiet in every herdr session
    }
    const fd = openSync(logFile, "a", 0o600);
    try {
      const child = spawn(process.execPath, [process.argv[1]!, "herdr", "daemon"], {
        detached: true,
        stdio: ["ignore", fd, fd],
        env: daemonEnvironment,
      });
      child.unref();
    } finally {
      closeSync(fd);
    }
    return;
  }
  if (running && running !== process.pid && pidAlive(running)) return;
  writeFileSync(pidFile, String(process.pid));
  const log = (line: string) => ctx.out(`${new Date().toISOString()} ${line}`);
  log(`daemon started (pid ${process.pid}, herdr session ${name})`);
  const { client } = await loadMirrorState(ctx, flags, 24 * 60 * 60_000);
  client.onLogout((reason) => {
    log(`signed out: ${reason}`);
    process.exit(1);
  });
  let shows: string[] | undefined;
  // Open once is offered by this long-lived daemon only, after its report succeeded.
  let openService: OpenService | null = null;
  let reported = false;
  const sync = syncClient({
    api: client.api,
    info: {
      id,
      kind: "herdr",
      name,
      machine,
      hostId: localHostId(env, client.api.baseUrl),
    },
    state: () => (client.store.getState().synced ? mirrorStateOf(client) : null),
    subscribe: (fn) => client.store.subscribe(fn),
    env,
    shows: () => shows,
    wasMirroring: ownsSpaces(dir),
    onReported: () => {
      reported = true;
      openService?.reported();
    },
    log,
  });
  const focus = startFocusPresence({
    clientId: id,
    send: (presence) => client.send({ type: "presence", presence }),
    focused: async () => {
      if (!herdrClientAttached(await psLines(), name)) return null;
      const snap = (await call("session.snapshot", {}))?.snapshot ?? {};
      const pane = (snap.panes ?? []).find((p: any) => p.pane_id === snap.focused_pane_id);
      if (!pane) return null;
      return claimedSession(pane) ?? paneSession(mirrorStateOf(client), id, pane.pane_id);
    },
    log,
  });
  const daemon = new MirrorDaemon({
    call,
    // Focus events only update what this client reports as viewed.
    subscribe: (types, onEvent, onEnd) =>
      herdrSubscribe(
        [...types, ...FOCUS_EVENTS],
        (data) => (data.type.endsWith("_focused") ? focus.check() : onEvent(data)),
        onEnd,
        socket,
      ),
    api: client.api,
    state: () => (client.store.getState().synced ? mirrorStateOf(client) : null),
    onStateChange: (fn) => client.store.subscribe(fn),
    scope: () => sync.binding(),
    clientId: id,
    onShows: (ids) => {
      shows = ids;
      sync.report();
    },
    stateDir: dir,
    launcherPath,
    log,
  });
  await daemon.start();
  openService = startOpenService({
    channel: openChannel(client),
    clientId: id,
    handle: (phase, ids, signal, deadline) => daemon.openOnce(phase, ids, signal, deadline),
    log,
  });
  // The first report may have succeeded while the daemon started.
  if (reported) openService.reported();
  const leave = () => {
    openService?.stop();
    focus.stop();
    void sync.stop().finally(() => process.exit(0));
  };
  process.once("SIGTERM", leave);
  process.once("SIGINT", leave);
  await new Promise(() => {});
}

const FOCUS_EVENTS = ["pane.focused", "tab.focused", "workspace.focused"];

/** The daemon's live connection as Open once's channel. */
export function openChannel(client: PiFiClient): OpenChannel {
  return {
    apiLevel: () => client.apiLevel,
    send: (frame) => {
      if (frame.type === "client.open.register") {
        return client.registerOpen(frame.clientId, frame.layout);
      }
      if (frame.type === "client.open.result") {
        const { type: _type, ...result } = frame;
        return client.sendOpenResult(result);
      }
      return client.send(frame);
    },
    onOpenRequest: (fn) => client.onOpenRequest(fn),
    onLive: (fn) => client.onLive(fn),
    onDisconnect: (fn) => {
      let live = client.store.getState().connection.state === "live";
      return client.store.subscribe(() => {
        const now = client.store.getState().connection.state === "live";
        if (live && !now) fn();
        live = now;
      });
    },
  };
}

/** `ps -axo args=`: every process's command line. */
export async function psLines(): Promise<string[]> {
  const { stdout } = await execFileP("ps", ["-axo", "args="], { maxBuffer: 8 * 1024 * 1024 });
  return stdout.split("\n");
}

/** Whether the mirror in this state directory created spaces (it was mirroring a scope). */
export function ownsSpaces(dir: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(join(dir, "spaces.json"), "utf8"));
    return Object.keys(raw.spaces ?? {}).length > 0;
  } catch {
    return false;
  }
}

/** `pifi herdr pair`: pair a herdr session (default: the unnamed one) with PiFi. */
export async function herdrPair(ctx: Ctx, flags: PairFlags): Promise<void> {
  const session = flags.session ?? "default";
  const path = writePairFile(ctx, "herdr", session, flags);
  ctx.out(`Wrote ${path}`);
  await pairBinding(ctx, "herdr", session, flags);
  ctx.out(`Start it with: ${session === "default" ? "herdr" : `herdr --session ${session}`}`);
}

/** `pifi herdr status`: which tab shows which session. */
export async function herdrStatus(ctx: Ctx, flags: ConnectionFlags): Promise<void> {
  const { api } = connect(ctx, flags);
  const sessions = await api.get<Session[]>("/api/sessions");
  let snap: any;
  try {
    snap = (await herdrCall("session.snapshot", {}, herdrSocketPath(ctx.env)))?.snapshot ?? {};
  } catch (err) {
    throw new CliError(`herdr is not reachable: ${(err as Error).message}`);
  }
  const labelOf = (id: string) =>
    (snap.workspaces ?? []).find((w: any) => w.workspace_id === id)?.label ?? id;
  const rows: string[][] = [];
  for (const p of snap.panes ?? []) {
    const id = claimedSession(p);
    if (!id) continue;
    const s = sessions.find((x) => x.id === id);
    rows.push([id, p.tab_id, labelOf(p.workspace_id), s?.runtime ?? "-"]);
  }
  if (rows.length === 0) {
    ctx.out("No session tabs");
    return;
  }
  for (const l of table(["SESSION", "TAB", "SPACE", "RUNTIME"], rows)) ctx.out(l);
}
