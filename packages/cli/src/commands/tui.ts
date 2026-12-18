import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { delimiter, join, sep } from "node:path";
import type { Host, Session, TerminalViewer } from "@pifi/protocol";
import { ApiRequestError, type RawTerminalResult, runRawTerminal } from "@pifi/terminal";
import type { AttachInfo } from "../clients/driver.js";
import { launcherExists, stableLauncherPath } from "../clients/paths.js";
import { detectPane, type PaneHere } from "../clients/registry.js";
import { registerView } from "../clients/views.js";
import { CliError, type ConnectionFlags, localHostId, resolveConnection } from "../config.js";
import { type Ctx, connect } from "../context.js";
import { findLocalHolder } from "../local-holder.js";
import { pinNote, recordedBinding } from "../mirror/binding.js";
import { chooseSession, terminalHostIds } from "../mirror/choose.js";
import { Screen, type TerminalIO } from "../mirror/picker.js";
import { recoverSession } from "../mirror/recover-session.js";
import { loadMirrorState, type MirrorState } from "../mirror/state.js";
import { readKey } from "../mirror/util.js";
import type { Env } from "../paths.js";
import { ensureClientDaemon } from "./client.js";

const LIVE = new Set(["starting", "idle", "running", "waiting_input"]);

export const DETACHED_MESSAGE = "Detached; the session keeps running.";

function real(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** Whether a `name` on PATH resolves to `target`. */
function onPath(name: string, target: string | null, env: Env): boolean {
  if (!target || env.PATH === undefined) return false;
  for (const dir of env.PATH.split(delimiter)) {
    const candidate = join(dir, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
    } catch {
      continue;
    }
    return real(candidate) === target;
  }
  return false;
}

/**
 * The command a terminal runs to bring this `pifi tui` back (OSC 7577): bare `pifi` when that is
 * this CLI on PATH, else node and the script's real path. Null when the script is unknown.
 */
export function tuiResumeArgv(
  sessionId: string,
  env: Env,
  argv1: string | undefined,
  execPath: string,
): string[] | null {
  if (!argv1) return null;
  const self = real(argv1);
  if (!self) return null;
  if (onPath("pifi", self, env)) return ["pifi", "tui", sessionId];
  const node = onPath("node", real(execPath), env) ? "node" : execPath;
  return [node, self, "tui", sessionId];
}

/** This machine's name as viewers report it. */
function machineName(): string | null {
  return (
    hostname()
      .replace(/\.local$/, "")
      .slice(0, 200) || null
  );
}

/** This terminal as a viewer of a session: in a client's pane when one was detected. */
export function terminalViewer(pane: PaneHere | null = null, auto = false): TerminalViewer {
  return {
    clientId: pane?.clientId ?? null,
    paneId: pane?.paneId ?? null,
    machine: machineName(),
    auto,
  };
}

/**
 * What a pane runs to show a session again (after a multiplexer restart): the module's launcher
 * reads its env file, else `pifi tui <id>`; `extra` keeps the view from waking its session.
 */
export function paneViewArgv(
  module: { kind: string } | null,
  id: string,
  env: Env,
  extra: string[],
): string[] {
  return module && launcherExists(module.kind, env)
    ? ["sh", stableLauncherPath(module.kind, env), "tui", id, ...extra]
    : [
        ...(tuiResumeArgv(id, env, process.argv[1], process.execPath) ?? ["pifi", "tui", id]),
        ...extra,
      ];
}

/**
 * The OSC 7577 resume command for `pifi tui <id>`, only when the command alone names the
 * connection (the default sign-in, `client.json`); null otherwise, or when there is none.
 */
function resumeArgv(ctx: Ctx, sessionId: string, flags: ConnectionFlags): string[] | null {
  let source: string;
  try {
    source = resolveConnection(flags, ctx.env, ctx.paths).source;
  } catch {
    return null;
  }
  return source === "client.json" && !ctx.env.PIFI_CLIENT_CONFIG && !flags.dataDir
    ? tuiResumeArgv(sessionId, ctx.env, process.argv[1], process.execPath)
    : null;
}

/**
 * The unarchived workspace on this machine's host (`hostId`) with the longest path containing
 * `cwd`, when its host runs terminal sessions; null when there is none.
 */
export function workspaceHere(st: MirrorState, hostId: string | null, cwd: string): string | null {
  if (!hostId) return null;
  const terminals = terminalHostIds(st);
  const dirs = [cwd, real(cwd)].filter((d): d is string => !!d);
  const inside = (path: string) => dirs.some((d) => d === path || d.startsWith(path + sep));
  const best = st.workspaces
    .filter((w) => w.archivedAt === null && w.hostId === hostId && terminals.has(w.hostId))
    .filter((w) => inside(w.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  return best?.id ?? null;
}

/**
 * `pifi tui` without an id: the picker. Offers the workspace this directory is in first, then
 * opens an existing session or starts a new one; the chosen session's id, or a silent exit 1 when
 * the picker is left.
 */
async function pickSession(
  ctx: Ctx,
  flags: TuiFlags,
  pane: PaneHere | null,
  io?: TerminalIO,
): Promise<string> {
  ctx.err("Connecting to PiFi…");
  const { client, state } = await loadMirrorState(ctx, flags);
  try {
    const st = state();
    const given =
      flags.workspace &&
      st.workspaces.some((w) => w.id === flags.workspace && w.archivedAt === null)
        ? flags.workspace
        : null;
    const workspaceId =
      given ?? workspaceHere(st, localHostId(ctx.env, client.api.baseUrl), process.cwd());
    const screen = new Screen(
      io ?? { input: process.stdin, output: process.stdout, color: !("NO_COLOR" in ctx.env) },
    );
    try {
      const choice = await chooseSession(st, screen, workspaceId ? { workspaceId } : {});
      screen.leave();
      if (!choice) throw new CliError("", 1, true);
      if ("openSessionId" in choice) return choice.openSessionId;
      // In a client that mirrors a scope, a new session is pinned to it when the scope would not
      // show it otherwise.
      const bound = pane ? recordedBinding(st, pane.clientId) : "off";
      const scope = bound !== null && bound !== "off" ? bound : null;
      const created = await client.api.post<Session>("/api/sessions", {
        ...choice,
        prompt: "",
        ...(scope ? { scopeId: scope.id } : {}),
      });
      ctx.err(`Starting ${created.title}…`);
      if (scope) {
        const note = await pinNote(client.api, scope, created.id);
        if (note) ctx.err(note);
      }
      return created.id;
    } finally {
      screen.leave();
    }
  } finally {
    client.close();
  }
}

export interface TuiFlags extends ConnectionFlags {
  /** The client this view belongs to (`<kind>:<session>@<machine>`), as the daemon that opened it says. */
  client?: string;
  /** A view a client daemon opened: the daemon may close it, and it never resumes by itself. */
  auto?: boolean;
  /** Never resume a stopped session by itself (a view a multiplexer brought back). */
  noResume?: boolean;
  /** The picker offers this workspace first (the herdr `new` action). */
  workspace?: string;
}

/** What `pifi tui` reaches outside its arguments, injectable for tests. */
export interface TuiDeps {
  detect?: (env: Env, opts: { client?: string | null }) => Promise<PaneHere | null>;
  ensureDaemon?: (kind: string, name: string, env: Env) => void;
  register?: typeof registerView;
  findLocal?: typeof findLocalHolder;
}

type MenuChoice = "again" | "archive" | "close";

/**
 * `pifi tui [sessionId]`: show a session's Pi terminal (terminal sessions only). A session whose
 * holder runs on this machine is attached directly over its socket, without the coordinator.
 * Without an id, a picker chooses or starts one. Ctrl+] detaches to a menu: reattach, archive, or
 * close the view; closing a view never ends its session.
 *
 * In a multiplexer pane with a PiFi client module, it registers itself as that client's view,
 * reports to the pane through the module, and starts the client's daemon if it is not running.
 * With `--auto` (a view the daemon opened), a stopped session is offered, never resumed by itself.
 */
export async function tuiCommand(
  ctx: Ctx,
  sessionId: string | undefined,
  flags: TuiFlags,
  run: typeof runRawTerminal = runRawTerminal,
  key: typeof readKey = readKey,
  io?: TerminalIO,
  deps: TuiDeps = {},
): Promise<void> {
  const env = ctx.env;
  const auto = flags.auto === true;
  const pane = await (deps.detect ?? detectPane)(env, { client: flags.client }).catch(() => null);
  const id = sessionId ?? (await pickSession(ctx, flags, pane, io));
  if (pane?.module) (deps.ensureDaemon ?? ensureClientDaemon)(pane.module.kind, pane.name, env);
  const viewer = terminalViewer(pane, auto);
  const unregister = (deps.register ?? registerView)(
    { sessionId: id, clientId: viewer.clientId, paneId: viewer.paneId, auto },
    env,
  );
  // The pane is going away (closed, or a daemon closing its view): leave the registry and go.
  const onSignal = () => {
    unregister();
    process.exit(0);
  };
  process.once("SIGTERM", onSignal);
  process.once("SIGHUP", onSignal);
  try {
    await viewSession(ctx, id, flags, pane, viewer, run, key, deps);
  } finally {
    process.off("SIGTERM", onSignal);
    process.off("SIGHUP", onSignal);
    unregister();
    await pane?.module?.onLeave?.(env).catch(() => {});
  }
}

async function viewSession(
  ctx: Ctx,
  id: string,
  flags: TuiFlags,
  pane: PaneHere | null,
  viewer: TerminalViewer,
  run: typeof runRawTerminal,
  key: typeof readKey,
  deps: TuiDeps,
): Promise<void> {
  const env = ctx.env;
  const auto = flags.auto === true;
  const autoArg = auto ? ["--auto"] : [];
  // Only a view you open now wakes a stopped session, and ends with an error when it cannot
  // show it; a view the daemon opened or a multiplexer brought back offers a menu instead.
  const wake = !auto && flags.noResume !== true;
  const module = pane?.module ?? null;
  // OSC 7577: only when the command alone names this connection.
  const osc = resumeArgv(ctx, id, flags);
  const resume = osc ? { argv: [...osc, ...autoArg], cwd: process.cwd() } : null;
  // What the pane runs after a multiplexer restart (the module's launcher reads its env file):
  // the same view, which does not wake its session by itself.
  const paneArgv = paneViewArgv(module, id, env, [
    ...(auto ? ["--auto"] : ["--no-resume"]),
    ...(flags.client ? ["--client", flags.client] : []),
  ]);
  let title = "session";
  let host: string | null = null;
  const info = (): AttachInfo => ({
    sessionId: id,
    title,
    argv: paneArgv,
    cwd: process.cwd(),
    host,
  });
  const status = (s: { state: string; msg?: string } | null) => {
    void module?.onStatus?.(env, info(), s).catch(() => {});
  };

  let api: ReturnType<typeof connect>["api"] | null = null;
  let conn: ReturnType<typeof connect>["conn"] | null = null;
  const coordinator = () => {
    if (!api) ({ api, conn } = connect(ctx, flags));
    return { api: api!, conn: conn! };
  };
  const path = `/api/sessions/${encodeURIComponent(id)}`;

  const menu = async (line: string, archive = true): Promise<MenuChoice> => {
    ctx.err(line);
    for (;;) {
      const k = await key();
      if (k === "\r" || k === "\n") return "again";
      if (archive && (k === "a" || k === "A")) return "archive";
      if (k === "q" || k === "Q" || k === "\u0003") return "close";
    }
  };
  /** Archive from the menu: true when it is archived (the view ends). */
  const archive = async (): Promise<boolean> => {
    try {
      await coordinator().api.post(`${path}/archive`);
      ctx.err(`Archived ${title}.`);
      return true;
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "conflict")
        ctx.err("Stop the session first.");
      else ctx.err(`Could not archive: ${(err as Error).message}`);
      return false;
    }
  };
  /** A menu that can archive: "again", "close", or "archived" once it is archived. */
  const ask = async (line: string): Promise<"again" | "close" | "archived"> => {
    for (;;) {
      const c = await menu(line);
      if (c !== "archive") return c;
      if (await archive()) return "archived";
    }
  };
  const detachedMenu = async (): Promise<"again" | "close"> => {
    const c = await ask(`Detached from ${title}. Enter: reattach   a: archive   q: close`);
    if (c === "close") ctx.err(DETACHED_MESSAGE);
    return c === "again" ? "again" : "close";
  };
  const hostName = async (s: Session): Promise<string | null> => {
    try {
      const hosts = await coordinator().api.get<Host[]>("/api/hosts");
      return hosts.find((h) => h.id === s.hostId)?.name ?? null;
    } catch {
      return null;
    }
  };
  const attach = async (
    target: { local: { socketPath: string } } | { sessionId: string },
  ): Promise<RawTerminalResult> => {
    await module?.onAttach?.(env, info()).catch(() => {});
    try {
      return await run({
        ...("local" in target
          ? target
          : {
              coordinatorUrl: coordinator().conn.url,
              credential: coordinator().conn.credential,
              sessionId: target.sessionId,
            }),
        viewer,
        ...(resume ? { resume } : {}),
        onStatus: status,
      });
    } finally {
      status(null);
    }
  };

  let first = true;
  let announced = false;
  for (;;) {
    let result: RawTerminalResult;
    const local = await (deps.findLocal ?? findLocalHolder)(id, env);
    if (local) {
      host ??= machineName();
      result = await attach({ local: { socketPath: local } });
    } else {
      let recovered = false;
      let session: Session | null;
      try {
        const { api } = coordinator();
        session = await recoverSession(
          (signal) => api.get<Session>(path, { signal }),
          key,
          ctx.err,
          () => {
            recovered = true;
          },
        );
      } catch (err) {
        if (err instanceof ApiRequestError && err.code === "not_found") {
          ctx.err("This session was archived.");
          return;
        }
        if (first && wake) throw err;
        if ((await menu(`${(err as Error).message}. Enter: retry   q: close`, false)) === "close")
          return;
        continue;
      }
      if (!session) {
        if ((await detachedMenu()) === "close") return;
        continue;
      }
      title = session.title;
      if (session.archivedAt !== null) {
        ctx.err("This session was archived.");
        return;
      }
      if (session.runtime === "starting" && !wake) {
        // Wait until the host says whether it is a terminal session.
        if (!announced) ctx.err(`Starting ${session.title}…`);
        announced = true;
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      if (!LIVE.has(session.runtime)) {
        if (first && wake) {
          if (recovered)
            throw new CliError(
              `${session.title} is ${session.runtime}; run pifi tui again to resume it.`,
            );
          ctx.err(`Resuming ${session.title}...`);
        } else {
          // A view never wakes a session by itself.
          const c = await ask(
            `${session.title} is ${session.runtime}. Enter: resume   a: archive   q: close`,
          );
          if (c !== "again") return;
        }
        first = false;
        try {
          await coordinator().api.post(`${path}/resume`);
        } catch (err) {
          ctx.err(`Could not resume: ${(err as Error).message}`);
          if (wake) throw err;
        }
        continue;
      }
      // A starting session's terminal flag is set once it has started.
      if (!session.terminal && session.runtime !== "starting") {
        if (wake) throw new CliError("This session runs without a terminal.");
        const c = await menu(
          `This session runs without a terminal. Open it in the web app: ${coordinator().conn.url}/code/${id}\nEnter: retry   q: close`,
          false,
        );
        if (c === "close") return;
        continue;
      }
      host ??= await hostName(session);
      result = await attach({ sessionId: id });
    }
    first = false;
    if (result.reason === "detached") {
      if ((await detachedMenu()) === "close") return;
      continue;
    }
    // The terminal closed: Pi quit, or the connection gave up.
    if (wake) throw new CliError(result.message);
    let current: Session | null = null;
    try {
      current = await coordinator().api.get<Session>(path);
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "not_found") {
        ctx.err("This session was archived.");
        return;
      }
    }
    if (current?.archivedAt) {
      ctx.err("This session was archived.");
      return;
    }
    if (current && !LIVE.has(current.runtime)) continue;
    if ((await ask(`${result.message}. Enter: retry   a: archive   q: close`)) !== "again") return;
  }
}
