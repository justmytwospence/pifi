import { homedir } from "node:os";
import { join } from "node:path";

type Env = Record<string, string | undefined>;

/**
 * The host agent's state directory: `PIFI_STATE_DIR`, else
 * `~/Library/Application Support/pifi` on macOS and
 * `${XDG_STATE_HOME:-~/.local/state}/pifi` elsewhere.
 */
export function defaultStateDir(
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
): string {
  const fromEnv = env.PIFI_STATE_DIR?.trim();
  if (fromEnv) return fromEnv;
  if (platform === "darwin") return join(home, "Library", "Application Support", "pifi");
  const xdg = env.XDG_STATE_HOME?.trim();
  return join(xdg || join(home, ".local", "state"), "pifi");
}
