import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  backup,
  type CreateCoordinatorOptions,
  createCoordinator,
  dbPath,
  isOriginPattern,
  LATEST_MIGRATION,
  loadConfigSource,
  lockHolder,
  migrate,
  migrationLevel,
  openDb,
  restore,
  secretFilesEnv,
  serverEnv,
  serverHash,
} from "@pifi/coordinator";
import { DEFAULT_PORT, type PifiConfigFile } from "@pifi/protocol";
import { CliError, writeEndpoint } from "../config.js";
import type { Ctx } from "../context.js";
import { defaultDataDir, type Env, resolveWebDist } from "../paths.js";

export interface CoordinatorFlags {
  dataDir?: string;
  listen?: string;
  publicUrl?: string;
  trustedOrigins?: string;
  webDist?: string;
}

/** Parse `host:port`, `:port`, `port` or `[v6]:port`. */
export function parseListen(v: string): { host: string; port: number } {
  const s = v.trim();
  let host = "0.0.0.0";
  let portStr = s;
  const v6 = s.match(/^\[([^\]]+)\]:(\d+)$/);
  if (v6) {
    host = v6[1]!;
    portStr = v6[2]!;
  } else if (s.includes(":")) {
    const i = s.lastIndexOf(":");
    host = s.slice(0, i) || "0.0.0.0";
    portStr = s.slice(i + 1);
  } else if (!/^\d+$/.test(s)) {
    host = s;
    portStr = String(DEFAULT_PORT);
  }
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new CliError(`Invalid listen address "${v}" (expected host:port)`);
  }
  return { host, port };
}

export function parseOrigins(v: string | undefined): string[] | undefined {
  if (!v?.trim()) return undefined;
  return v
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

/** `PIFI_TRUSTED_ORIGINS`: exact origins, or `https://*.example.com` single-label wildcards. */
export function parseTrustedOrigins(v: string | undefined): string[] | undefined {
  const origins = parseOrigins(v);
  for (const o of origins ?? []) {
    if (!isOriginPattern(o)) {
      throw new CliError(
        `Trusted origin "${o}" must be an origin like https://app.example.com, or use * only as its whole first label, as in https://*.example.com`,
      );
    }
  }
  return origins;
}

export const DEFAULT_OIDC_LABEL = "Sign in with single sign-on";
export const DEFAULT_OIDC_SCOPES = "openid profile email groups";

function envValue(env: Env, key: string): string | undefined {
  const v = env[key]?.trim();
  return v ? v : undefined;
}

/**
 * Auth settings from env: the shared host secret, trusted proxies and OIDC (enabled when
 * `PIFI_OIDC_ISSUER` and `PIFI_OIDC_CLIENT_ID` are both set) or pairing-only sign-in
 * (`PIFI_PAIRING_ONLY`). The coordinator
 * validates them (secret length, mandatory owner match) and refuses to start when unsafe.
 */
export function authOptionsFromEnv(
  env: Env,
): Pick<
  CreateCoordinatorOptions,
  "hostEnrollSecret" | "trustedProxies" | "oidc" | "pairingOnly" | "sharedDomain"
> {
  const out: Pick<
    CreateCoordinatorOptions,
    "hostEnrollSecret" | "trustedProxies" | "oidc" | "pairingOnly" | "sharedDomain"
  > = {};
  const shared = envValue(env, "PIFI_SHARED_DOMAIN")?.toLowerCase();
  if (shared) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(shared)) {
      throw new CliError(
        `PIFI_SHARED_DOMAIN must be a domain name like pifi.example.com, got "${shared}"`,
      );
    }
    out.sharedDomain = shared;
  }
  const secret = envValue(env, "PIFI_HOST_ENROLL_SECRET");
  if (secret) out.hostEnrollSecret = secret;
  const proxies = parseOrigins(env.PIFI_TRUSTED_PROXIES);
  if (proxies) out.trustedProxies = proxies;
  const pairingOnly = envValue(env, "PIFI_PAIRING_ONLY");
  if (pairingOnly !== undefined) {
    if (/^(1|true)$/i.test(pairingOnly)) out.pairingOnly = true;
    else if (!/^(0|false)$/i.test(pairingOnly))
      throw new CliError(`PIFI_PAIRING_ONLY must be true or false, got "${pairingOnly}"`);
  }
  const issuer = envValue(env, "PIFI_OIDC_ISSUER");
  const clientId = envValue(env, "PIFI_OIDC_CLIENT_ID");
  if (issuer && clientId) {
    if (!/^https?:\/\//.test(issuer)) {
      throw new CliError(`PIFI_OIDC_ISSUER must be an http(s) URL, got "${issuer}"`);
    }
    out.oidc = {
      issuer,
      clientId,
      clientSecret: envValue(env, "PIFI_OIDC_CLIENT_SECRET") ?? null,
      label: envValue(env, "PIFI_OIDC_LABEL") ?? DEFAULT_OIDC_LABEL,
      scopes: envValue(env, "PIFI_OIDC_SCOPES") ?? DEFAULT_OIDC_SCOPES,
      owner: {
        subject: envValue(env, "PIFI_OIDC_OWNER_SUBJECT") ?? null,
        email: envValue(env, "PIFI_OIDC_OWNER_EMAIL") ?? null,
        group: envValue(env, "PIFI_OIDC_OWNER_GROUP") ?? null,
      },
    };
  } else if (issuer || clientId) {
    throw new CliError("Single sign-on needs both PIFI_OIDC_ISSUER and PIFI_OIDC_CLIENT_ID");
  }
  return out;
}

/** Coordinator options from flags with env fallbacks (`PIFI_*`). */
export function coordinatorOptions(flags: CoordinatorFlags, env: Env): CreateCoordinatorOptions {
  const dataDir = flags.dataDir ? resolve(flags.dataDir) : defaultDataDir(env);
  const listen = parseListen(flags.listen ?? env.PIFI_LISTEN ?? `0.0.0.0:${DEFAULT_PORT}`);
  const publicUrl = (flags.publicUrl ?? env.PIFI_PUBLIC_URL)?.trim() || undefined;
  if (publicUrl && !/^https?:\/\//.test(publicUrl)) {
    throw new CliError(`Public URL must start with http:// or https://, got "${publicUrl}"`);
  }
  const trustedOrigins = parseTrustedOrigins(flags.trustedOrigins ?? env.PIFI_TRUSTED_ORIGINS);
  return {
    dataDir,
    listen,
    publicUrl,
    trustedOrigins,
    webDist: resolveWebDist(flags.webDist, env),
    ...authOptionsFromEnv(env),
  };
}

/** Resolve when SIGINT/SIGTERM arrives. */
export function waitForSignal(): Promise<NodeJS.Signals> {
  return new Promise((res) => {
    const on = (sig: NodeJS.Signals) => {
      process.off("SIGINT", on);
      process.off("SIGTERM", on);
      res(sig);
    };
    process.on("SIGINT", on);
    process.on("SIGTERM", on);
  });
}

/** Whether the configuration's files have a top-level `server:` section, read as plain text. */
function declaresServer(path: string): boolean {
  try {
    const files = statSync(path).isDirectory()
      ? readdirSync(path)
          .filter((n) => !n.startsWith(".") && /\.ya?ml$/i.test(n))
          .map((n) => join(path, n))
      : [path];
    return files.some((f) => {
      try {
        return /^server\s*:/m.test(readFileSync(f, "utf8"));
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

export async function coordinatorStart(ctx: Ctx, flags: CoordinatorFlags): Promise<void> {
  const configPath = ctx.env.PIFI_CONFIG?.trim() || null;
  let doc: PifiConfigFile | null = null;
  if (configPath) {
    const loaded = loadConfigSource(configPath, ctx.env);
    if (loaded.ok) doc = loaded.source.doc;
    else {
      const e = loaded.error;
      const at = e.file ? `${e.file}${e.line !== undefined ? `:${e.line}` : ""}: ` : "";
      // Server settings are read only now: starting without them could listen where it must not,
      // or drop single sign-on. Everything else waits safely for the file to be fixed.
      if (declaresServer(configPath)) {
        throw new CliError(
          `pifi.yaml: ${at}${e.message}. It has server settings, which are read only at start: fix it, then start again.`,
        );
      }
      ctx.err(`pifi.yaml: ${at}${e.message} (starting without it)`);
    }
  }
  const { overlay, error } = doc || configPath ? serverEnv(doc, ctx.env) : secretFilesEnv(ctx.env);
  if (error) throw new CliError(error.message);
  const opts = coordinatorOptions(flags, { ...ctx.env, ...overlay });
  const { CatalogBridge } = await import("@pifi/catalog-github");
  const repositoryProvider = new CatalogBridge(opts.dataDir);
  const c = createCoordinator({
    ...opts,
    repositoryProvider,
    configFile: { path: configPath, serverHash: serverHash(doc), env: ctx.env },
  });
  // A reload signal during startup must not end the process.
  const onHup = () => {
    c.reloadConfig().catch((error) => {
      ctx.err(`pifi.yaml: reload failed: ${error instanceof Error ? error.message : error}`);
    });
  };
  process.on("SIGHUP", onHup);
  try {
    await c.start();
  } catch (error) {
    process.off("SIGHUP", onHup);
    repositoryProvider.stop();
    throw error;
  }
  writeEndpoint(opts.dataDir, {
    localUrl: localUrlFor(opts.listen!, c.port),
    publicUrl: c.config.publicUrl,
  });
  ctx.err(
    `PiFi coordinator listening on ${opts.listen!.host}:${c.port} (public URL ${c.config.publicUrl}; data ${opts.dataDir}${
      opts.webDist ? "" : "; web app not found, API only"
    })`,
  );
  const sig = await waitForSignal();
  ctx.err(`${sig}: stopping coordinator`);
  process.off("SIGHUP", onHup);
  try {
    await c.stop();
  } finally {
    repositoryProvider.stop();
  }
}

/** A URL this machine can use to reach a coordinator bound to `listen`. */
export function localUrlFor(listen: { host?: string; port?: number }, port: number): string {
  const h = listen.host ?? "0.0.0.0";
  const host =
    h === "0.0.0.0" || h === "::" || h === "" ? "127.0.0.1" : h.includes(":") ? `[${h}]` : h;
  return `http://${host}:${port}`;
}

function dataDirOf(flags: { dataDir?: string }, env: Env): string {
  return flags.dataDir ? resolve(flags.dataDir) : defaultDataDir(env);
}

export function coordinatorBackup(ctx: Ctx, out: string, flags: { dataDir?: string }): void {
  const r = backup(dataDirOf(flags, ctx.env), out);
  ctx.out(`Backed up to ${r.file} (schema ${r.migrationLevel})`);
}

export function coordinatorRestore(ctx: Ctx, file: string, flags: { dataDir?: string }): void {
  const r = restore(dataDirOf(flags, ctx.env), file);
  ctx.out(`Restored ${r.restoredFrom} (schema ${r.migrationLevel}).`);
  if (r.previous) ctx.out(`The previous database was kept as ${r.previous}`);
  if (r.migrationLevel < LATEST_MIGRATION) {
    ctx.out("Migrations to the current schema run when the coordinator next starts.");
  }
}

export function coordinatorMigrate(ctx: Ctx, flags: { dataDir?: string }): void {
  const dataDir = dataDirOf(flags, ctx.env);
  const holder = lockHolder(dataDir);
  if (holder !== null) {
    throw new CliError(
      `Coordinator (pid ${holder}) is running on ${dataDir}; it migrated at start`,
    );
  }
  const path = dbPath(dataDir);
  const existed = existsSync(path);
  mkdirSync(dataDir, { recursive: true });
  const db = openDb(path);
  try {
    const before = existed ? migrationLevel(db) : 0;
    migrate(db);
    const after = migrationLevel(db);
    ctx.out(
      before === after
        ? `Schema is current (level ${after}) at ${path}`
        : `Migrated ${path} from level ${before} to ${after}`,
    );
  } finally {
    db.close();
  }
}
