/**
 * The variables a host sets to connect one Pi process to its session. They belong to that process
 * alone: read once, kept for this process's reloads, and removed from `process.env`, so nothing it
 * starts (a subagent's Pi, a `pi` run from a shell tool) inherits them and binds to the same
 * session, which would take the session's binding from its own Pi.
 */

const KEY = Symbol.for("pifi.launchEnv");

const NAMES = [
  "PIFI_BRIDGE_SOCKET",
  "PIFI_CONTROL_SOCKET",
  "PIFI_TERMINAL_EXTENSION",
  "PIFI_POLICY_REQUIRED",
  "PIFI_BRIDGE_TOOLSET",
  /** `terminal`: started from a terminal with `pifi run` (see pifi-terminal.ts). */
  "PIFI_LAUNCH",
] as const;

/** The launch variables, so what records a process's environment can leave them out. */
export const LAUNCH_ENV_NAMES: readonly string[] = NAMES;

export type LaunchEnv = Readonly<Partial<Record<(typeof NAMES)[number], string>>>;

export function launchEnv(env: NodeJS.ProcessEnv = process.env): LaunchEnv {
  const g = globalThis as Record<symbol, LaunchEnv | undefined>;
  const cached = g[KEY];
  if (cached) return cached;
  const taken: Partial<Record<(typeof NAMES)[number], string>> = {};
  for (const name of NAMES) {
    const value = env[name];
    if (value !== undefined) taken[name] = value;
    delete env[name];
  }
  const frozen = Object.freeze(taken);
  g[KEY] = frozen;
  return frozen;
}
