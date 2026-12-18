import {
  type Automation,
  AutomationInput,
  CONFIG_DAYS,
  CONFIG_SCHEMA_URL,
  CONFIG_VERSION,
  type ConfigKind,
  deliveryOf,
  type Hours,
  type PolicyRule,
  type Profile,
  ProfileInput,
  type Project,
  type Scope,
} from "@pifi/protocol";
import { stringify } from "yaml";
import type { CoordinatorContext } from "../context.js";
import { withDefaults } from "../projects.js";
import { requireService } from "../services.js";
import { sessionLifecycleSettings } from "../session-retention.js";
import { canon } from "./reconcile.js";
import { Names } from "./resolve.js";

type Json = Record<string, unknown>;

const isDefault = (value: unknown, fallback: unknown) => canon(value) === canon(fallback);

/** Hours as the file writes them: day names. */
export function hoursToConfig(h: Hours): Json {
  return {
    timezone: h.timezone,
    spans: h.spans.map((s) => ({
      ...(s.days ? { days: s.days.map((d) => CONFIG_DAYS[d]) } : {}),
      start: s.start,
      end: s.end,
    })),
  };
}

function nameOfProject(p: Project): string {
  return p.catalog?.fullName ?? p.name;
}

function projectToConfig(ctx: CoordinatorContext, names: Names, p: Project): Json {
  const cur = withDefaults(p);
  const blank = withDefaults({
    ...p,
    defaultHostId: null,
    defaultProfileId: null,
    maxConcurrentRuns: 1,
    automationEnabled: true,
    setupCommand: null,
    checks: [],
    workspaceSharing: "single_writer",
    worktreeDir: undefined as never,
    ensureSessions: false,
    removeLanded: false,
    keepLanded: false,
    delivery: undefined,
  });
  const out: Json = {};
  if (cur.defaultHostId) {
    out.defaultHost = ctx.store.hosts.get(cur.defaultHostId)?.name ?? cur.defaultHostId;
  }
  if (cur.defaultProfileId) {
    out.defaultProfile = ctx.store.profiles.get(cur.defaultProfileId)?.name ?? cur.defaultProfileId;
  }
  for (const k of [
    "maxConcurrentRuns",
    "automationEnabled",
    "setupCommand",
    "checks",
    "workspaceSharing",
    "worktreeDir",
    "ensureSessions",
    "removeLanded",
    "keepLanded",
  ] as const) {
    if (!isDefault(cur[k], blank[k])) out[k] = cur[k];
  }
  const base = deliveryOf({});
  const delivery: Json = {};
  for (const [k, v] of Object.entries(deliveryOf(p))) {
    if (isDefault(v, (base as Record<string, unknown>)[k])) continue;
    delivery[k] = k === "publishHours" && v ? hoursToConfig(v as Hours) : v;
  }
  if (Object.keys(delivery).length > 0) out.delivery = delivery;
  void names;
  return out;
}

function scopeToConfig(ctx: CoordinatorContext, names: Names, s: Scope): Json {
  const out: Json = {};
  if (s.mode !== "all") out.mode = s.mode;
  if (s.source) {
    const {
      connectionId,
      hostId: _h,
      login: _l,
      lastSyncedAt: _s,
      lastError: _e,
      kind: _k,
      ...rest
    } = s.source as unknown as Json & { connectionId?: string | null };
    out.source = { connection: names.connectionRef(connectionId) ?? "pat:unknown", ...rest };
  } else if (s.projectIds) {
    out.projects = s.projectIds.map((id) => {
      const p = ctx.store.projects.get(id);
      return p ? nameOfProject(p) : id;
    });
  }
  if (s.hostIds) {
    out.hosts = s.hostIds.map((id) => ctx.store.hosts.get(id)?.name ?? id);
  }
  return out;
}

function automationToConfig(ctx: CoordinatorContext, a: Automation): Json {
  const {
    id: _i,
    nextAt: _n,
    lastEvaluatedAt: _l,
    lastOutcome: _o,
    failureCount: _f,
    webhookTokenSet: _w,
    createdAt: _c,
    updatedAt: _u,
    name,
    projectId,
    hostId,
    profileId,
    target: storedTarget,
    limits,
    ...rest
  } = a;
  const target = storedTarget ?? { kind: "project" as const };
  const defaults = AutomationInput.parse({
    name,
    projectId,
    trigger: a.trigger,
    template: a.template,
  }) as unknown as Json;
  const out: Json = {};
  if (target.kind === "project") {
    const p = ctx.store.projects.get(projectId);
    out.project = p ? nameOfProject(p) : projectId;
  } else if (target.kind === "scope") {
    out.target = { scope: ctx.store.scopes.get(target.scopeId)?.name ?? target.scopeId };
  } else {
    out.target = {
      projects: target.projectIds.map((id) => {
        const p = ctx.store.projects.get(id);
        return p ? nameOfProject(p) : id;
      }),
    };
  }
  if (hostId) out.host = ctx.store.hosts.get(hostId)?.name ?? hostId;
  if (profileId) out.profile = ctx.store.profiles.get(profileId)?.name ?? profileId;
  for (const [k, v] of Object.entries(rest)) {
    if (k === "trigger" || k === "template" || !isDefault(v, defaults[k])) out[k] = v;
  }
  const lim: Json = {};
  for (const [k, v] of Object.entries(limits ?? {})) {
    if (v === null || v === undefined) continue;
    lim[k] = k === "activeHours" ? hoursToConfig(v as Hours) : v;
  }
  if (Object.keys(lim).length > 0) out.limits = lim;
  return out;
}

/** A profile as the file writes it: only what differs from a new profile's defaults. */
function profileToConfig(p: Profile): Json {
  const { id: _id, name, ...rest } = p;
  const blank = ProfileInput.parse({ name }) as unknown as Json;
  return Object.fromEntries(Object.entries(rest).filter(([k, v]) => !isDefault(v, blank[k])));
}

function ruleToConfig(ctx: CoordinatorContext, r: PolicyRule): Json {
  return {
    scope: r.scope,
    ...(r.scope === "profile" && r.scopeId
      ? { profile: ctx.store.profiles.get(r.scopeId)?.name ?? r.scopeId }
      : {}),
    phases: r.phases,
    priority: r.priority,
    enabled: r.enabled,
    expression: r.expression,
  };
}

function settingsToConfig(ctx: CoordinatorContext): Json {
  const overseer = requireService(ctx, "overseer").settings();
  const { hostId, profileId, ...askRest } = overseer;
  return {
    automations: { ...requireService(ctx, "automationEngine").settings() },
    sessions: sessionLifecycleSettings(ctx.store),
    askPifi: {
      ...askRest,
      host: hostId ? (ctx.store.hosts.get(hostId)?.name ?? hostId) : null,
      profile: profileId ? (ctx.store.profiles.get(profileId)?.name ?? profileId) : null,
    },
    time: { planFees: ctx.ledger.rows.getPlanFees() },
    policies: {
      modelClassifications: requireService(ctx, "policies").settings().modelClassifications,
    },
  };
}

const sorted = <T>(items: T[], nameOf: (t: T) => string) =>
  [...items].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));

/** The whole configuration, as the file would say it. */
function wholeConfig(ctx: CoordinatorContext): Json {
  const names = new Names(ctx);
  const policies = requireService(ctx, "policies");
  const out: Json = { version: CONFIG_VERSION };
  out.settings = settingsToConfig(ctx);
  const hosts = sorted(
    ctx.store.hosts.list().filter((h) => !h.revokedAt && h.checkoutRoot),
    (h) => h.name,
  );
  if (hosts.length > 0) {
    out.hosts = Object.fromEntries(hosts.map((h) => [h.name, { checkoutRoot: h.checkoutRoot }]));
  }
  out.profiles = Object.fromEntries(
    sorted(ctx.store.profiles.list(), (p) => p.name).map((p) => [p.name, profileToConfig(p)]),
  );
  const rules = policies.listRules();
  const custom = sorted(
    rules.filter((r) => !r.builtIn),
    (r) => r.name,
  );
  out.policies = {
    builtIns: Object.fromEntries(
      rules
        .filter((r) => r.builtIn)
        .map((r) => [r.id, { enabled: r.enabled, priority: r.priority }]),
    ),
    rules: Object.fromEntries(custom.map((r) => [r.name, ruleToConfig(ctx, r)])),
  };
  const projects: Json = {};
  for (const p of sorted(ctx.store.projects.list(), nameOfProject)) {
    const cfg = projectToConfig(ctx, names, p);
    if (Object.keys(cfg).length > 0) projects[nameOfProject(p)] = cfg;
  }
  if (Object.keys(projects).length > 0) out.projects = projects;
  const scopes = sorted(ctx.store.scopes.list(), (s) => s.name);
  if (scopes.length > 0) {
    out.scopes = Object.fromEntries(scopes.map((s) => [s.name, scopeToConfig(ctx, names, s)]));
  }
  const automations = sorted(ctx.store.automations.list(), (a) => a.name);
  if (automations.length > 0) {
    out.automations = Object.fromEntries(
      automations.map((a) => [a.name, automationToConfig(ctx, a)]),
    );
  }
  return out;
}

/** One thing of the configuration, under the section it belongs to. */
function oneConfig(ctx: CoordinatorContext, kind: ConfigKind, id: string): Json {
  const names = new Names(ctx);
  const missing = () => new Error(`There is no ${kind} ${id}`);
  switch (kind) {
    case "automation": {
      const a = ctx.store.automations.get(id);
      if (!a) throw missing();
      return { automations: { [a.name]: automationToConfig(ctx, a) } };
    }
    case "scope": {
      const s = ctx.store.scopes.get(id);
      if (!s) throw missing();
      return { scopes: { [s.name]: scopeToConfig(ctx, names, s) } };
    }
    case "profile": {
      const p = ctx.store.profiles.get(id);
      if (!p) throw missing();
      return { profiles: { [p.name]: profileToConfig(p) } };
    }
    case "rule": {
      const r = requireService(ctx, "policies").getRule(id);
      if (!r) throw missing();
      return r.builtIn
        ? { policies: { builtIns: { [r.id]: { enabled: r.enabled, priority: r.priority } } } }
        : { policies: { rules: { [r.name]: ruleToConfig(ctx, r) } } };
    }
    case "project": {
      const p = ctx.store.projects.get(id);
      if (!p) throw missing();
      return { projects: { [nameOfProject(p)]: projectToConfig(ctx, names, p) } };
    }
    case "host": {
      const h = ctx.store.hosts.get(id);
      if (!h) throw missing();
      return { hosts: { [h.name]: { checkoutRoot: h.checkoutRoot } } };
    }
    case "settings": {
      const all = settingsToConfig(ctx);
      if (!(id in all)) throw missing();
      return { settings: { [id]: all[id] } };
    }
  }
}

/** `$` in a value is written `$$`, so the file reads back as the same value, not as `${VAR}`. */
function escapeDollars<T>(value: T): T {
  if (typeof value === "string") return value.replaceAll("$", "$$$$") as T;
  if (Array.isArray(value)) return value.map(escapeDollars) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, escapeDollars(v)])) as T;
  }
  return value;
}

/** YAML for the whole configuration (with its schema line), or for one thing to paste into it. */
export function exportConfig(ctx: CoordinatorContext, kind?: ConfigKind, id?: string): string {
  if (kind && id) return stringify(escapeDollars(oneConfig(ctx, kind, id)), { lineWidth: 100 });
  const header = `# yaml-language-server: $schema=${CONFIG_SCHEMA_URL}\n`;
  return header + stringify(escapeDollars(wholeConfig(ctx)), { lineWidth: 100 });
}
