import {
  type ConfigKind,
  type ConfigPlan,
  type ConfigPlanRequest,
  ConfigSettings,
  type ConfigStatus,
  EMPTY_CONFIG_STATUS,
  PiFiError,
  type PifiConfigFile,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";
import { exportConfig } from "./export.js";
import {
  type ConfigError,
  loadConfigSource,
  loadConfigTexts,
  serverHash,
  settingsFromEnv,
} from "./load.js";
import { type ApplyResult, applyConfig, checkRules, type Declared } from "./reconcile.js";
import { ConfigProblem } from "./resolve.js";

type Env = Record<string, string | undefined>;

export interface ConfigServiceOptions {
  /** The file or folder in use (`PIFI_CONFIG`); null when there is none. */
  path: string | null;
  /** A fingerprint of the `server:` section the coordinator started with. */
  serverHash: string | null;
  env: Env;
  /** How often the file is looked at (default 5 s; 0: only when told to). */
  pollMs?: number;
  /** How often what waits for a project, host or connection to appear is tried again (default 60 s). */
  retryMs?: number;
}

const STATUS_KEY = "config:status";
/** `kind:id` of what the file itself created: only those are removed when it stops declaring them. */
const CREATED_KEY = "config:created";

interface Saved {
  appliedAt: string | null;
  hash: string | null;
}

/** The setting a setting-level environment variable names, as the API names its fields. */
function apiField(section: string, field: string): string {
  if (section === "askPifi" && field === "host") return "hostId";
  if (section === "askPifi" && field === "profile") return "profileId";
  return field;
}

function mergeInto(target: Record<string, unknown>, over: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(over)) {
    const cur = target[k];
    if (v && typeof v === "object" && !Array.isArray(v) && cur && typeof cur === "object") {
      mergeInto(cur as Record<string, unknown>, v as Record<string, unknown>);
    } else target[k] = v;
  }
}

/**
 * PiFi's configuration as a file (docs/configuration.md): applies what `pifi.yaml` (and the
 * `PIFI_*` settings variables) declare, keeps it applied as the file changes, and tells the API
 * what it may not change.
 */
export class ConfigService {
  private managed = new Map<string, Declared>();
  /** `section.field` (as the API names it) to the variable that sets it. */
  private envByField = new Map<string, string>();
  private current: ConfigStatus = EMPTY_CONFIG_STATUS;
  private saved: Saved = { appliedAt: null, hash: null };
  private poller: NodeJS.Timeout | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** What was last tried (the files' hash, or the error they gave): only a change is tried again. */
  private attempted: string | null = null;
  private lastApplyAt = 0;
  /** `server:` settings in the file differ from those PiFi started with. */
  private restartNeeded = false;
  private stopped = false;
  /**
   * What an earlier file declared beyond settings, kept as it was while no file is in use: it is
   * neither locked nor removed, and a file that comes back finds it again.
   */
  private dormant: Declared[] = [];

  constructor(
    readonly ctx: CoordinatorContext,
    readonly options: ConfigServiceOptions,
  ) {
    this.loadManaged();
    if (options.path === null) {
      this.dormant = [...this.managed.values()].filter((d) => d.kind !== "settings");
      for (const d of this.dormant) this.managed.delete(`${d.kind}:${d.id}`);
    }
    this.saved = ctx.store.getSetting<Saved>(STATUS_KEY, this.saved);
    this.envFields(settingsFromEnv(options.env).byPath);
    this.current = this.build(null, []);
  }

  // ---- lifecycle -------------------------------------------------------------------------

  async start(): Promise<void> {
    if (this.options.path === null && this.envByField.size === 0) return;
    await this.reload();
    const pollMs = this.options.pollMs ?? 5_000;
    if (pollMs > 0 && this.options.path !== null) {
      this.poller = setInterval(() => void this.poll(), pollMs);
      this.poller.unref();
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.poller) clearInterval(this.poller);
    this.poller = null;
  }

  /** Look at the file; apply it only when it differs from what was last tried. */
  private async poll(): Promise<void> {
    const { path, env } = this.options;
    if (this.stopped || path === null) return;
    try {
      const loaded = loadConfigSource(path, env);
      const key = loaded.ok ? loaded.source.hash : `error:${JSON.stringify(loaded.error)}`;
      // Applying again helps what waits for something to appear (warnings) and a file that read
      // fine but could not be applied (a name that may resolve later); a file that cannot be read
      // is only tried again when it changes.
      const appliedBadly = this.current.state === "error" && !this.attempted?.startsWith("error:");
      const retry =
        (this.current.warnings.length > 0 || appliedBadly) &&
        Date.now() - this.lastApplyAt >= (this.options.retryMs ?? 60_000);
      if (key !== this.attempted || retry) await this.reload();
    } catch (err) {
      this.ctx.log.error({ err }, "pifi.yaml could not be read");
    }
  }

  /** Read the file again and apply it now. Never throws: a problem is in the status. */
  reload(): Promise<ConfigStatus> {
    const run = this.queue.then(() => this.run());
    this.queue = run.catch(() => undefined);
    return run;
  }

  // ---- applying --------------------------------------------------------------------------

  private async run(): Promise<ConfigStatus> {
    const { ctx, options } = this;
    const { path, env } = options;
    let doc: PifiConfigFile | null = null;
    let hash: string | null = null;
    if (path !== null) {
      const loaded = loadConfigSource(path, env);
      if (!loaded.ok) {
        this.attempted = `error:${JSON.stringify(loaded.error)}`;
        return this.fail(loaded.error);
      }
      doc = loaded.source.doc;
      hash = loaded.source.hash;
      this.attempted = hash;
    }
    const prepared = this.prepare(doc);
    if ("error" in prepared) return this.fail(prepared.error);
    const applied = prepared.applied;
    let result: ApplyResult;
    try {
      await checkRules(ctx, doc?.policies?.rules ?? {});
      result = applyConfig(ctx, applied, [...this.managed.values()], (declared) =>
        this.saveManaged(declared),
      );
    } catch (err) {
      const message =
        err instanceof ConfigProblem || err instanceof PiFiError ? err.message : String(err);
      if (!(err instanceof ConfigProblem || err instanceof PiFiError)) {
        ctx.log.error({ err }, "pifi.yaml could not be applied");
      }
      return this.fail({
        message,
        ...(path ? { file: path } : {}),
        ...(err instanceof ConfigProblem && err.path ? { path: err.path } : {}),
      });
    }
    this.lastApplyAt = Date.now();
    if (options.serverHash !== null) this.restartNeeded = serverHash(doc) !== options.serverHash;
    this.saved = { appliedAt: ctx.store.nowIso(), hash };
    ctx.store.setSetting(STATUS_KEY, this.saved);
    this.current = this.build(null, result.warnings);
    for (const w of result.warnings) ctx.log.warn(`pifi.yaml: ${w}`);
    ctx.log.info(
      {
        source: path,
        declared: result.declared.length,
        warnings: result.warnings.length,
      },
      "configuration applied",
    );
    for (const after of result.after) after();
    return this.current;
  }

  /** The file with the settings variables laid over its settings, checked. */
  private prepare(
    doc: PifiConfigFile | null,
  ):
    | { applied: Omit<PifiConfigFile, "settings"> & { settings?: ConfigSettings } }
    | { error: ConfigError } {
    const { path, env } = this.options;
    const fromEnv = settingsFromEnv(env);
    if (fromEnv.error) return { error: fromEnv.error };
    this.envFields(fromEnv.byPath);
    const merged: Record<string, unknown> = JSON.parse(JSON.stringify(doc?.settings ?? {}));
    mergeInto(merged, fromEnv.values);
    const settings = ConfigSettings.safeParse(merged);
    if (!settings.success) {
      const issue = settings.error.issues[0]!;
      return {
        error: {
          message: `settings.${issue.path.join(".")}: ${issue.message}`,
          ...(path ? { file: path } : {}),
        },
      };
    }
    return { applied: { ...(doc ?? { version: 1 }), settings: settings.data } };
  }

  /**
   * What applying these files would change, found out in a transaction that is rolled back. Used
   * to check a file against the real data before it is mounted (`pifi config plan`).
   */
  plan(request: ConfigPlanRequest): Promise<ConfigPlan> {
    const run = this.queue.then(() => this.planNow(request));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async planNow(request: ConfigPlanRequest): Promise<ConfigPlan> {
    const failed = (error: ConfigError): ConfigPlan => ({
      ok: false,
      error,
      changes: [],
      warnings: [],
    });
    const loaded = loadConfigTexts(request.files, this.options.env);
    if (!loaded.ok) return this.redact(failed(loaded.error));
    const prepared = this.prepare(loaded.source.doc);
    if ("error" in prepared) return this.redact(failed(prepared.error));
    try {
      await checkRules(this.ctx, loaded.source.doc.policies?.rules ?? {});
      const result = applyConfig(
        this.ctx,
        prepared.applied,
        [...this.managed.values()],
        undefined,
        true,
      );
      return this.redact({
        ok: true,
        error: null,
        changes: result.changes,
        warnings: result.warnings,
      });
    } catch (err) {
      if (err instanceof ConfigProblem || err instanceof PiFiError) {
        return this.redact(
          failed({
            message: err.message,
            ...(err instanceof ConfigProblem && err.path ? { path: err.path } : {}),
          }),
        );
      }
      throw err;
    }
  }
  /**
   * A plan names what the coordinator's environment filled in: it never says a value, so a client
   * cannot read the coordinator's variables through `${NAME}` in a file it sends.
   */
  private redact(plan: ConfigPlan): ConfigPlan {
    const secrets = Object.entries(this.options.env)
      .filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length >= 8)
      .sort((a, b) => b[1].length - a[1].length);
    const clean = (text: string) =>
      secrets.reduce((t, [name, value]) => t.split(value).join(`\${${name}}`), text);
    return {
      ...plan,
      changes: plan.changes.map(clean),
      warnings: plan.warnings.map(clean),
      error: plan.error ? { ...plan.error, message: clean(plan.error.message) } : null,
    };
  }

  private fail(error: ConfigError): ConfigStatus {
    this.lastApplyAt = Date.now();
    this.ctx.log.error(
      { file: error.file, line: error.line, path: error.path },
      `pifi.yaml: ${error.message} (the last good configuration stays in force)`,
    );
    this.current = this.build(error, this.current.warnings);
    return this.current;
  }

  // ---- state -----------------------------------------------------------------------------

  private loadManaged(): void {
    this.managed.clear();
    const rows = this.ctx.store.db
      .prepare("SELECT kind, entity_id, key, fields FROM config_managed")
      .all() as Array<{ kind: ConfigKind; entity_id: string; key: string; fields: string | null }>;
    const created = new Set(this.ctx.store.getSetting<string[]>(CREATED_KEY, []));
    for (const r of rows) {
      const id = `${r.kind}:${r.entity_id}`;
      this.managed.set(id, {
        kind: r.kind,
        id: r.entity_id,
        key: r.key,
        fields: r.fields === null ? null : (JSON.parse(r.fields) as string[]),
        ...(created.has(id) ? { created: true } : {}),
      });
    }
  }

  private saveManaged(declared: Declared[]): void {
    const { db } = this.ctx.store;
    db.exec("DELETE FROM config_managed");
    const insert = db.prepare(
      "INSERT INTO config_managed(kind, entity_id, key, fields) VALUES (?,?,?,?)",
    );
    this.managed.clear();
    const seen = new Set<string>();
    for (const d of [...declared, ...this.dormant]) {
      const id = `${d.kind}:${d.id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      insert.run(d.kind, d.id, d.key, d.fields === null ? null : JSON.stringify(d.fields));
    }
    for (const d of declared) this.managed.set(`${d.kind}:${d.id}`, d);
    this.ctx.store.setSetting(
      CREATED_KEY,
      [...declared, ...this.dormant].filter((d) => d.created).map((d) => `${d.kind}:${d.id}`),
    );
  }

  private envFields(byPath: Record<string, string>): void {
    this.envByField.clear();
    for (const [path, name] of Object.entries(byPath)) {
      const [section, field] = path.split(".") as [string, string];
      const key = `${section}.${apiField(section, field)}`;
      if (!this.envByField.has(key)) this.envByField.set(key, name);
    }
  }

  private build(error: ConfigError | null, warnings: string[]): ConfigStatus {
    const { path } = this.options;
    const used = path !== null || this.envByField.size > 0;
    if (!used) return EMPTY_CONFIG_STATUS;
    const managed: ConfigStatus["managed"] = {
      automations: [],
      scopes: [],
      profiles: [],
      rules: [],
      projects: {},
      hosts: {},
      settings: {},
    };
    for (const d of this.managed.values()) {
      switch (d.kind) {
        case "automation":
          managed.automations.push(d.id);
          break;
        case "scope":
          managed.scopes.push(d.id);
          break;
        case "profile":
          managed.profiles.push(d.id);
          break;
        case "rule":
          managed.rules.push(d.id);
          break;
        case "project":
          managed.projects[d.id] = d.fields ?? [];
          break;
        case "host":
          managed.hosts[d.id] = d.fields ?? [];
          break;
        case "settings":
          managed.settings[d.id] = d.fields ?? [];
          break;
      }
    }
    for (const key of this.envByField.keys()) {
      const [section, field] = key.split(".") as [string, string];
      const fields = managed.settings[section] ?? [];
      if (!fields.includes(field)) fields.push(field);
      managed.settings[section] = fields;
    }
    return {
      source: path,
      state: error ? "error" : "ok",
      appliedAt: this.saved.appliedAt,
      hash: this.saved.hash,
      error,
      warnings,
      restartNeeded: this.restartNeeded,
      managed,
      env: Object.fromEntries(this.envByField),
    };
  }

  status(): ConfigStatus {
    return this.current;
  }

  // ---- locks -----------------------------------------------------------------------------

  /**
   * Refuse a change to what the file declares (a 409): the whole thing, or the `fields` of it the
   * change sets. A setting an environment variable sets is refused by name.
   */
  guard(kind: ConfigKind, id: string, fields?: readonly string[]): void {
    if (this.current.state === "off") return;
    if (kind === "settings") {
      for (const f of fields ?? []) {
        const variable = this.envByField.get(`${id}.${f}`);
        if (variable) throw new PiFiError("conflict", `Set by ${variable}; change it there.`);
      }
    }
    const m = this.managed.get(`${kind}:${id}`);
    if (!m) return;
    if (m.fields === null) {
      throw new PiFiError("conflict", `Set in pifi.yaml (${m.key}); change it there.`);
    }
    const hit = (fields ?? []).filter((f) => m.fields!.includes(f));
    if (hit.length > 0) {
      throw new PiFiError(
        "conflict",
        `Set in pifi.yaml (${m.key}: ${hit.join(", ")}); change it there.`,
      );
    }
  }

  /** The configuration (or one thing of it) as YAML, in the file's own terms. */
  exportYaml(kind?: ConfigKind, id?: string): string {
    return exportConfig(this.ctx, kind, id);
  }
}
