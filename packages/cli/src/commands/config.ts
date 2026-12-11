import { loadConfigSource, serverEnv, settingsFromEnv } from "@pifi/coordinator";
import type { ConfigStatus } from "@pifi/protocol";
import { CliError, type ConnectionFlags } from "../config.js";
import { type Ctx, connect } from "../context.js";

interface Where {
  message: string;
  file?: string;
  line?: number;
  path?: string;
}

function describe(e: Where): string {
  const at = e.file ? `${e.file}${e.line !== undefined ? `:${e.line}` : ""}: ` : "";
  return `${at}${e.message}${e.path ? ` (${e.path})` : ""}`;
}

/** Validate a configuration offline: no coordinator, no name resolution. */
export function configCheck(ctx: Ctx, path: string | undefined): void {
  const target = path?.trim() || ctx.env.PIFI_CONFIG?.trim();
  if (!target) throw new CliError("No configuration given: pass a path or set PIFI_CONFIG");
  const fail = (e: Where): never => {
    ctx.err(describe(e));
    throw new CliError(describe(e), 1, true);
  };
  const loaded = loadConfigSource(target, ctx.env);
  if (!loaded.ok) fail(loaded.error);
  if (!loaded.ok) return;
  const server = serverEnv(loaded.source.doc, ctx.env);
  if (server.error) fail(server.error);
  const settings = settingsFromEnv(ctx.env);
  if (settings.error) fail(settings.error);
  const n = loaded.source.files.length;
  ctx.out(`OK (${n} file${n === 1 ? "" : "s"})`);
}

function printStatus(ctx: Ctx, s: ConfigStatus): void {
  ctx.out(`Source: ${s.source ?? "none"}`);
  ctx.out(`State: ${s.state}`);
  ctx.out(`Applied at: ${s.appliedAt ?? "never"}`);
  ctx.out(`Hash: ${s.hash ?? "none"}`);
  ctx.out(`Restart needed: ${s.restartNeeded ? "yes" : "no"}`);
  if (s.error) ctx.out(`Error: ${describe(s.error)}`);
  for (const w of s.warnings) ctx.out(`Warning: ${w}`);
  const m = s.managed;
  ctx.out(
    `Managed: ${m.automations.length} automations, ${m.scopes.length} scopes, ${m.profiles.length} profiles, ${m.rules.length} rules, ${Object.keys(m.projects).length} projects, ${Object.keys(m.hosts).length} hosts, ${Object.keys(m.settings).length} settings sections`,
  );
}

export async function configStatus(ctx: Ctx, flags: ConnectionFlags): Promise<void> {
  const { api } = connect(ctx, flags);
  printStatus(ctx, await api.get<ConfigStatus>("/api/config"));
}

export async function configReload(ctx: Ctx, flags: ConnectionFlags): Promise<void> {
  const { api } = connect(ctx, flags);
  printStatus(ctx, await api.post<ConfigStatus>("/api/config/reload"));
}

export async function configExport(
  ctx: Ctx,
  flags: ConnectionFlags & { kind?: string; id?: string },
): Promise<void> {
  const { conn } = connect(ctx, flags);
  const q = new URLSearchParams();
  if (flags.kind) q.set("kind", flags.kind);
  if (flags.id) q.set("id", flags.id);
  const qs = q.size ? `?${q}` : "";
  const res = await ctx
    .fetch(`${conn.url.replace(/\/+$/, "")}/api/config/export${qs}`, {
      method: "GET",
      headers: conn.credential ? { authorization: `Bearer ${conn.credential}` } : {},
    })
    .catch((e: Error) => {
      throw new CliError(`Cannot reach coordinator ${conn.url}: ${e.message}`);
    });
  const text = await res.text();
  if (!res.ok) {
    let message = `HTTP ${res.status} for GET /api/config/export`;
    try {
      message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
    } catch {}
    throw new CliError(message);
  }
  ctx.out(text.endsWith("\n") ? text.slice(0, -1) : text);
}
