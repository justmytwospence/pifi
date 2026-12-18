import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { delimiter, join } from "node:path";
import type { Session } from "@pifi/protocol";
import { runRawTerminal } from "@pifi/terminal";
import { CliError, type ConnectionFlags } from "../config.js";
import { type Ctx, connect } from "../context.js";
import { recoverSession } from "../mirror/recover-session.js";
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

/**
 * `pifi tui <sessionId>`: open the session's Pi terminal (terminal sessions only), resuming
 * a stopped session first. Ctrl+] detaches.
 */
export async function tuiCommand(
  ctx: Ctx,
  sessionId: string,
  flags: ConnectionFlags,
  run: typeof runRawTerminal = runRawTerminal,
  key: typeof readKey = readKey,
): Promise<void> {
  const { api, conn } = connect(ctx, flags);
  let recovered = false;
  const session = await recoverSession(
    (signal) => api.get<Session>(`/api/sessions/${encodeURIComponent(sessionId)}`, { signal }),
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
    await api.post(`/api/sessions/${encodeURIComponent(sessionId)}/resume`);
  } else if (!session.terminal && session.runtime !== "starting") {
    throw new CliError("This session runs without a terminal.");
  }
  // Resume after a terminal restart only when the command alone names this connection.
  const argv =
    conn.source === "client.json" && !ctx.env.PIFI_CLIENT_CONFIG && !flags.dataDir
      ? tuiResumeArgv(sessionId, ctx.env, process.argv[1], process.execPath)
      : null;
  const result = await run({
    coordinatorUrl: conn.url,
    credential: conn.credential,
    sessionId,
    viewer: {
      clientId: null,
      paneId: null,
      machine:
        hostname()
          .replace(/\.local$/, "")
          .slice(0, 200) || null,
      auto: false,
    },
    ...(argv ? { resume: { argv, cwd: process.cwd() } } : {}),
  });
  if (result.reason === "detached") {
    ctx.err(DETACHED_MESSAGE);
    return;
  }
  throw new CliError(result.message);
}
