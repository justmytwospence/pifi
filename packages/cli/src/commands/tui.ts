import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { delimiter, join, sep } from "node:path";
import type { Session, TerminalViewer } from "@pifi/protocol";
import { runRawTerminal } from "@pifi/terminal";
import { CliError, type ConnectionFlags, localHostId, resolveConnection } from "../config.js";
import { type Ctx, connect } from "../context.js";
import { findLocalHolder } from "../local-holder.js";
import { chooseSession, terminalHostIds } from "../mirror/choose.js";
import { Screen, type TerminalIO } from "../mirror/picker.js";
import { recoverSession } from "../mirror/recover-session.js";
import { loadMirrorState, type MirrorState } from "../mirror/state.js";
import { readKey } from "../mirror/util.js";
import type { Env } from "../paths.js";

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

/** This terminal as a viewer of a session (the client and pane are filled by client modules). */
export function terminalViewer(): TerminalViewer {
  return {
    clientId: null,
    paneId: null,
    machine:
      hostname()
        .replace(/\.local$/, "")
        .slice(0, 200) || null,
    auto: false,
  };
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
async function pickSession(ctx: Ctx, flags: ConnectionFlags, io?: TerminalIO): Promise<string> {
  ctx.err("Connecting to PiFi…");
  const { client, state } = await loadMirrorState(ctx, flags);
  try {
    const st = state();
    const workspaceId = workspaceHere(st, localHostId(ctx.env, client.api.baseUrl), process.cwd());
    const screen = new Screen(
      io ?? { input: process.stdin, output: process.stdout, color: !("NO_COLOR" in ctx.env) },
    );
    try {
      const choice = await chooseSession(st, screen, workspaceId ? { workspaceId } : {});
      screen.leave();
      if (!choice) throw new CliError("", 1, true);
      if ("openSessionId" in choice) return choice.openSessionId;
      const created = await client.api.post<Session>("/api/sessions", { ...choice, prompt: "" });
      ctx.err(`Starting ${created.title}…`);
      return created.id;
    } finally {
      screen.leave();
    }
  } finally {
    client.close();
  }
}

/**
 * `pifi tui [sessionId]`: open a session's Pi terminal (terminal sessions only), resuming a
 * stopped session first. A session whose holder runs on this machine is attached directly over
 * its socket, without the coordinator. Without an id, a picker chooses or starts one. Ctrl+]
 * detaches.
 */
export async function tuiCommand(
  ctx: Ctx,
  sessionId: string | undefined,
  flags: ConnectionFlags,
  run: typeof runRawTerminal = runRawTerminal,
  key: typeof readKey = readKey,
  io?: TerminalIO,
): Promise<void> {
  const id = sessionId ?? (await pickSession(ctx, flags, io));
  const local = await findLocalHolder(id, ctx.env);
  if (local) {
    const argv = resumeArgv(ctx, id, flags);
    const result = await run({
      local: { socketPath: local },
      viewer: terminalViewer(),
      ...(argv ? { resume: { argv, cwd: process.cwd() } } : {}),
    });
    if (result.reason === "detached") {
      ctx.err(DETACHED_MESSAGE);
      return;
    }
    throw new CliError(result.message);
  }
  const { api, conn } = connect(ctx, flags);
  let recovered = false;
  const session = await recoverSession(
    (signal) => api.get<Session>(`/api/sessions/${encodeURIComponent(id)}`, { signal }),
    key,
    ctx.err,
    () => {
      recovered = true;
    },
  );
  if (!session) {
    ctx.err(DETACHED_MESSAGE);
    return;
  }
  if (session.archivedAt !== null) throw new CliError("This session was archived.");
  if (!LIVE.has(session.runtime)) {
    if (recovered)
      throw new CliError(
        `${session.title} is ${session.runtime}; run pifi tui again to resume it.`,
      );
    ctx.err(`Resuming ${session.title}...`);
    await api.post(`/api/sessions/${encodeURIComponent(id)}/resume`);
  } else if (!session.terminal && session.runtime !== "starting") {
    throw new CliError("This session runs without a terminal.");
  }
  // Resume after a terminal restart only when the command alone names this connection.
  const argv =
    conn.source === "client.json" && !ctx.env.PIFI_CLIENT_CONFIG && !flags.dataDir
      ? tuiResumeArgv(id, ctx.env, process.argv[1], process.execPath)
      : null;
  const result = await run({
    coordinatorUrl: conn.url,
    credential: conn.credential,
    sessionId: id,
    viewer: terminalViewer(),
    ...(argv ? { resume: { argv, cwd: process.cwd() } } : {}),
  });
  if (result.reason === "detached") {
    ctx.err(DETACHED_MESSAGE);
    return;
  }
  throw new CliError(result.message);
}
