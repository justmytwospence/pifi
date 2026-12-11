/**
 * Variables only the host agent reads (and, under `pifi up`, the coordinator in the same
 * process): the shared enrollment secret, the path of host.json with the host credential, and
 * the coordinator's sign-in secret. No Pi, tool or setup command the host starts may inherit them:
 * any agent could read the secret with `env` and enroll a host of its own.
 */
export const HOST_ONLY_ENV = [
  "PIFI_HOST_ENROLL_SECRET",
  "PIFI_HOST_CONFIG",
  "PIFI_OIDC_CLIENT_SECRET",
] as const;

/**
 * The environment of a process the host starts: `base` with `extra` over it, without host-only
 * variables or `undefined` values (an `undefined` in `extra` removes a variable).
 */
export function childEnv(
  extra: Record<string, string | undefined> = {},
  base: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...base, ...extra })) {
    if (v !== undefined) env[k] = v;
  }
  for (const name of HOST_ONLY_ENV) delete env[name];
  return env;
}
