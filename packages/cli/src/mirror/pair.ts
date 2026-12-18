import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { ClientKind, type Scope } from "@pifi/protocol";
import { kindEnv } from "../clients/paths.js";
import { bindClient, mirrorText } from "../commands/clients.js";
import { CliError, type ConnectionFlags, resolveConnection } from "../config.js";
import { type Ctx, connect } from "../context.js";
import type { Env } from "../paths.js";
import { clientId } from "./binding.js";

/**
 * Environment for a background client daemon: the caller's env plus the resolved connection and
 * the launcher it runs commands through (`PIFI_LAUNCHER`, and `PIFI_<KIND>_LAUNCHER`, which older
 * herdr setups read as `PIFI_HERDR_LAUNCHER`). The credential travels in the environment, never in
 * argv (argv is visible to every user).
 */
export function daemonEnv(
  ctx: Ctx,
  flags: ConnectionFlags,
  launcherPath: string | null,
  kind = "herdr",
): Env {
  const conn = resolveConnection(flags, ctx.env, ctx.paths);
  return {
    ...ctx.env,
    ...(launcherPath
      ? {
          PIFI_LAUNCHER: launcherPath,
          [kindEnv(kind, "LAUNCHER")]: launcherPath,
        }
      : {}),
    PIFI_URL: conn.url,
    PIFI_TOKEN: conn.credential,
  };
}

export interface PairFlags extends ConnectionFlags {
  session?: string;
  scope?: string;
  all?: boolean;
  none?: boolean;
  project?: string;
  ifUnbound?: boolean;
  cli?: string;
  clientConfig?: string;
  force?: boolean;
}

/**
 * Write `<config>/pifi-<kind>/<session>.env`: how this multiplexer session runs pifi
 * and which client.json it signs in with. What it mirrors is recorded with the coordinator.
 */
export function writePairFile(ctx: Ctx, kind: string, session: string, flags: PairFlags): string {
  const validKind = ClientKind.parse(kind);
  const base = ctx.env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  const path = join(base, `pifi-${validKind}`, `${session}.env`);
  if (existsSync(path) && !flags.force) {
    throw new CliError(`${path} exists; pass --force to replace it`);
  }
  const q = (v: string) => `"${v.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  const lines = [
    flags.cli ? `PIFI_CLI=${q(flags.cli)}` : null,
    flags.clientConfig ? `PIFI_CLIENT_CONFIG=${q(flags.clientConfig)}` : null,
  ].filter(Boolean);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${lines.join("\n")}${lines.length ? "\n" : ""}`, { mode: 0o600 });
  return path;
}

/**
 * Record what a paired session mirrors when `--scope`, `--project`, `--all` or `--none` is given, signed in
 * with the client.json the pairing names.
 */
export async function pairBinding(
  ctx: Ctx,
  kind: string,
  session: string,
  flags: PairFlags,
): Promise<void> {
  const validKind = ClientKind.parse(kind);
  if (flags.scope === undefined && flags.project === undefined && !flags.all && !flags.none) {
    ctx.out(
      `It mirrors nothing until you choose: pifi clients bind ${validKind}:${session} --all (or --scope <name>, --project <name>)`,
    );
    return;
  }
  const c: Ctx = flags.clientConfig
    ? { ...ctx, paths: { ...ctx.paths, clientConfig: flags.clientConfig } }
    : ctx;
  const { api } = connect(c, flags);
  const id = clientId(validKind, session, hostname());
  const t = await bindClient(api, id, flags);
  if (!t) {
    ctx.out(`${id} already has a binding; left as it is`);
    return;
  }
  const scopes = await api.get<Scope[]>("/api/scopes");
  ctx.out(`${t.id} mirrors ${mirrorText(t, scopes)}`);
}
