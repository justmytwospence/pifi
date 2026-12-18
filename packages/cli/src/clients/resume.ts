import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { type ConnectionFlags, resolveConnection } from "../config.js";
import type { Ctx } from "../context.js";
import type { Env } from "../paths.js";
import { launcherExists, stableLauncherPath } from "./paths.js";

/*
 * The commands that bring a view of a session back: what a terminal runs for OSC 7577 and what a
 * multiplexer pane runs after a restart. Options always come before `--` and the session id after
 * it, so an id can never be read as an option.
 */

export function real(path: string): string | null {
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
 * The command that runs `pifi tui [extra...] -- <id>` again: bare `pifi` when that is this CLI on
 * PATH, else node and the script's real path. Null when the script is unknown.
 */
export function tuiResumeArgv(
  sessionId: string,
  env: Env,
  argv1: string | undefined,
  execPath: string,
  extra: string[] = [],
): string[] | null {
  if (!argv1) return null;
  const self = real(argv1);
  if (!self) return null;
  if (onPath("pifi", self, env)) return ["pifi", "tui", ...extra, "--", sessionId];
  const node = onPath("node", real(execPath), env) ? "node" : execPath;
  return [node, self, "tui", ...extra, "--", sessionId];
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
    ? ["sh", stableLauncherPath(module.kind, env), "tui", ...extra, "--", id]
    : (tuiResumeArgv(id, env, process.argv[1], process.execPath, extra) ?? [
        "pifi",
        "tui",
        ...extra,
        "--",
        id,
      ]);
}

/**
 * The OSC 7577 resume command for a view of `sessionId`, which never wakes the session by itself
 * (`--no-resume`): `pifi tui` when the command alone names the connection (the default sign-in,
 * `client.json`), else the pane's module launcher, which reads its sign-in from its env file.
 * Null when neither names it.
 */
export function resumeArgv(
  ctx: Ctx,
  sessionId: string,
  flags: ConnectionFlags,
  module: { kind: string } | null,
  extra: string[] = [],
): string[] | null {
  const options = [...extra, "--no-resume"];
  let source: string;
  try {
    source = resolveConnection(flags, ctx.env, ctx.paths).source;
  } catch {
    return null;
  }
  if (source === "client.json" && !ctx.env.PIFI_CLIENT_CONFIG && !flags.dataDir)
    return tuiResumeArgv(sessionId, ctx.env, process.argv[1], process.execPath, options);
  return module && launcherExists(module.kind, ctx.env)
    ? paneViewArgv(module, sessionId, ctx.env, options)
    : null;
}
