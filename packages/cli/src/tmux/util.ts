import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { stableNodePath } from "../commands/service.js";
import { CliError } from "../config.js";
import type { Env } from "../paths.js";

/** `${XDG_STATE_HOME:-~/.local/state}/pifi-tmux` */
export function tmuxStateDir(env: Env = process.env, home = homedir()): string {
  const xdg = env.XDG_STATE_HOME?.trim();
  return join(xdg || join(home, ".local", "state"), "pifi-tmux");
}

/** State of the mirror for one tmux session: `<state>/<session>`. */
export function tmuxSessionStateDir(session: string, env: Env = process.env): string {
  const dir = join(tmuxStateDir(env), session);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function stableTmuxLauncherPath(env: Env = process.env): string {
  return env.PIFI_TMUX_LAUNCHER || join(tmuxStateDir(env), "pifi-tmux");
}

/** Write `<stateRoot>/pifi-tmux`, which runs the plugin's launcher. */
export function writeStableTmuxLauncher(
  stateRoot: string,
  pluginRoot: string,
  execPath = process.execPath,
): string {
  if (pluginRoot.includes("'") || stateRoot.includes("'")) {
    throw new CliError("Plugin path contains an apostrophe");
  }
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  const path = join(stateRoot, "pifi-tmux");
  // Not Homebrew's versioned Cellar directory: it is gone after the next `brew upgrade node`.
  const nodeDir = dirname(stableNodePath(execPath));
  if (nodeDir.includes("'")) throw new CliError("Node path contains an apostrophe");
  writeFileSync(
    path,
    `#!/bin/sh\n# Panes run under the user's shell rc, which may put another node first.\nPATH='${nodeDir}':"$PATH"\nexport PATH\nexec sh '${pluginRoot}/pifi-tmux.sh' "$@"\n`,
    {
      mode: 0o755,
    },
  );
  chmodSync(path, 0o755);
  return path;
}

export function tmuxLauncherExists(env: Env = process.env): boolean {
  return existsSync(stableTmuxLauncherPath(env));
}
