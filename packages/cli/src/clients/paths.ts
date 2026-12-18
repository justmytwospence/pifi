import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { stableNodePath } from "../commands/service.js";
import { CliError } from "../config.js";
import type { Env } from "../paths.js";

/** `PIFI_<KIND>_<suffix>`: the per-kind variables the module scripts export. */
export function kindEnv(kind: string, suffix: string): string {
  return `PIFI_${kind.toUpperCase().replaceAll("-", "_")}_${suffix}`;
}

/** `${XDG_STATE_HOME:-~/.local/state}/pifi-<kind>` (the names herdr and tmux setups know). */
export function stateDir(kind: string, env: Env = process.env, home = homedir()): string {
  const xdg = env.XDG_STATE_HOME?.trim();
  return join(xdg || join(home, ".local", "state"), `pifi-${kind}`);
}

/** State of one multiplexer session's client: `<state>/<session>`, created on demand. */
export function sessionStateDir(kind: string, name: string, env: Env = process.env): string {
  const dir = join(stateDir(kind, env), name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/**
 * The stable launcher typed commands and resume commands run: `PIFI_<KIND>_LAUNCHER`, else
 * `<state>/pifi-<kind>`.
 */
export function stableLauncherPath(kind: string, env: Env = process.env): string {
  return env[kindEnv(kind, "LAUNCHER")] || join(stateDir(kind, env), `pifi-${kind}`);
}

export function launcherExists(kind: string, env: Env = process.env): boolean {
  return existsSync(stableLauncherPath(kind, env));
}

/**
 * Write `<stateRoot>/pifi-<kind>`, which runs the current module's `pifi-<kind>.sh`. Resume
 * commands must start with a plain command name, and plugin directories change on update, so
 * panes always go through this file.
 */
export function writeStableLauncher(
  kind: string,
  stateRoot: string,
  pluginRoot: string,
  execPath = process.execPath,
): string {
  if (pluginRoot.includes("'") || stateRoot.includes("'")) {
    throw new CliError("Plugin path contains an apostrophe");
  }
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  const path = join(stateRoot, `pifi-${kind}`);
  // Not Homebrew's versioned Cellar directory: it is gone after the next `brew upgrade node`.
  const nodeDir = dirname(stableNodePath(execPath));
  if (nodeDir.includes("'")) throw new CliError("Node path contains an apostrophe");
  writeFileSync(
    path,
    `#!/bin/sh\n# Panes run under the user's shell rc, which may put another node first.\nPATH='${nodeDir}':"$PATH"\nexport PATH\nexec sh '${pluginRoot}/pifi-${kind}.sh' "$@"\n`,
    { mode: 0o755 },
  );
  chmodSync(path, 0o755);
  return path;
}

/**
 * How a command runs this CLI for a kind: `sh <launcher>` when the module wrote one (it reads the
 * session's env file; a daemon gets it as `PIFI_LAUNCHER`), else this CLI itself.
 */
export function launcherArgv(
  kind: string,
  env: Env = process.env,
  argv1: string | undefined = process.argv[1],
  execPath = process.execPath,
): string[] {
  const given = env.PIFI_LAUNCHER?.trim();
  if (given && existsSync(given)) return ["sh", given];
  if (launcherExists(kind, env)) return ["sh", stableLauncherPath(kind, env)];
  return argv1 ? [execPath, argv1] : ["pifi"];
}

/**
 * Whether a 0.19 mirror in this state directory created spaces or windows (it was mirroring a
 * scope): seeds the binding once.
 */
export function wasMirroring(dir: string): boolean {
  const read = (file: string): Record<string, unknown> => {
    try {
      return JSON.parse(readFileSync(join(dir, file), "utf8"));
    } catch {
      return {};
    }
  };
  const spaces = read("spaces.json").spaces;
  const windows = read("windows.json").ownWindows;
  return (
    (!!spaces && Object.keys(spaces).length > 0) || (!!windows && Object.keys(windows).length > 0)
  );
}
