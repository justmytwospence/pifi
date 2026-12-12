import { randomUUID } from "node:crypto";
import {
  type Automation,
  AutomationInput,
  type ConfigKind,
  type ConfigSettings,
  GitHubSourceInput,
  type Host,
  PiFiError,
  type PifiConfigFile,
  PolicyRule,
  ProfileInput,
  type Scope,
  ScopeInput,
  type UpdateProjectRequest,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";
import { updateProject, withDefaults } from "../projects.js";
import { setCheckoutRoot } from "../routes/hosts.js";
import { createProfile, deleteProfile, updateProfile } from "../routes/profiles.js";
import { createScope, deleteScope, patchScope, syncScopeSoon } from "../scopes/service.js";
import { requireService } from "../services.js";
import { sessionLifecycleSettings, updateSessionLifecycleSettings } from "../session-retention.js";
import { ConfigProblem, Names } from "./resolve.js";

/** One thing the file declares: its id, where, and which of its fields (null: all of it). */
export interface Declared {
  kind: ConfigKind;
  id: string;
  key: string;
  fields: string[] | null;
  /** The file created it (rather than taking over one made in the web app, or a built-in one):
   * only then does taking it out of the file delete it. */
  created?: boolean;
}

export interface ApplyResult {
  declared: Declared[];
  warnings: string[];
  /** What was (or, in a plan, would be) written: one line each. */
  changes: string[];
  /** Work that follows the commit (a scope's first sync). */
  after: Array<() => void>;
}

class PlanOnly extends Error {}

/** Stable JSON: keys sorted, undefined dropped. Two values that mean the same compare equal. */
export function canon(value: unknown): string {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([, x]) => x !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, x]) => [k, walk(x)]),
      );
    }
    return v;
  };
  return JSON.stringify(walk(value));
}

const differs = (a: unknown, b: unknown) => canon(a) !== canon(b);

/** Fields of `desired` whose value is not what `current` has. */
function changed(current: object, desired: Record<string, unknown>): string[] {
  return Object.keys(desired).filter((k) =>
    differs((current as Record<string, unknown>)[k], desired[k]),
  );
}

const at = (...parts: string[]) => parts.join(".");

function note(env: Env, what: string, fields?: string[]): void {
  env.out.changes.push(fields && fields.length > 0 ? `${what} (${fields.join(", ")})` : what);
}

interface Env {
  ctx: CoordinatorContext;
  names: Names;
  /** What the file declared before, by kind: ids. */
  before: Map<string, Set<string>>;
  out: ApplyResult;
  /** Only work out what would change: leave out what acts outside the transaction. */
  dry: boolean;
  /** `kind:id` of what the file itself created on an earlier apply. */
  createdBefore: Set<string>;
}

function declare(env: Env, d: Declared): void {
  const created = d.created ?? env.createdBefore.has(`${d.kind}:${d.id}`);
  env.out.declared.push(created ? { ...d, created } : d);
}

// ---- settings -------------------------------------------------------------------------------

function applySettings(env: Env, s: ConfigSettings): void {
  const { ctx } = env;
  if (s.automations && Object.keys(s.automations).length > 0) {
    const engine = requireService(ctx, "automationEngine");
    const diff = changed(engine.settings(), s.automations);
    if (diff.length > 0) {
      engine.updateSettings(s.automations);
      note(env, "update settings.automations", diff);
    }
    declare(env, {
      kind: "settings",
      id: "automations",
      key: "settings.automations",
      fields: Object.keys(s.automations),
    });
  }
  if (s.sessions && Object.keys(s.sessions).length > 0) {
    const diff = changed(sessionLifecycleSettings(ctx.store), s.sessions);
    if (diff.length > 0) {
      updateSessionLifecycleSettings(ctx.store, s.sessions);
      note(env, "update settings.sessions", diff);
    }
    declare(env, {
      kind: "settings",
      id: "sessions",
      key: "settings.sessions",
      fields: Object.keys(s.sessions),
    });
  }
  if (s.askPifi && Object.keys(s.askPifi).length > 0) {
    const overseer = requireService(ctx, "overseer");
    const { host, profile, wakeOn, ...rest } = s.askPifi;
    const patch: Record<string, unknown> = { ...rest };
    const fields = Object.keys(rest);
    if (host !== undefined) {
      patch.hostId = host === null ? null : env.names.host(host, "settings.askPifi.host").id;
      fields.push("hostId");
    }
    if (profile !== undefined) {
      patch.profileId =
        profile === null ? null : env.names.profile(profile, "settings.askPifi.profile").id;
      fields.push("profileId");
    }
    if (wakeOn !== undefined) {
      patch.wakeOn = { ...overseer.settings().wakeOn, ...wakeOn };
      fields.push("wakeOn");
    }
    const diff = changed(overseer.settings(), patch);
    if (diff.length > 0) {
      overseer.updateSettings({ ...patch, expectedRevision: overseer.state().revision });
      note(env, "update settings.askPifi", diff);
    }
    declare(env, { kind: "settings", id: "askPifi", key: "settings.askPifi", fields });
  }
  if (s.time?.planFees !== undefined) {
    if (differs(ctx.ledger.rows.getPlanFees(), s.time.planFees)) {
      ctx.ledger.rows.setPlanFees(s.time.planFees);
      note(env, "update settings.time", ["planFees"]);
    }
    declare(env, { kind: "settings", id: "time", key: "settings.time", fields: ["planFees"] });
  }
  if (s.policies?.modelClassifications !== undefined) {
    const policies = requireService(ctx, "policies");
    const cur = policies.settings();
    if (differs(cur.modelClassifications, s.policies.modelClassifications)) {
      if (!env.dry) {
        policies.updateSettings({
          expectedRevision: cur.revision,
          modelClassifications: s.policies.modelClassifications,
        });
      }
      note(env, "update settings.policies", ["modelClassifications"]);
    }
    declare(env, {
      kind: "settings",
      id: "policies",
      key: "settings.policies",
      fields: ["modelClassifications"],
    });
  }
}

// ---- hosts, profiles ------------------------------------------------------------------------

function applyHosts(env: Env, hosts: NonNullable<PifiConfigFile["hosts"]>): void {
  for (const [name, cfg] of Object.entries(hosts)) {
    if (cfg.checkoutRoot === undefined) continue;
    const host: Host | undefined = env.names.hostIfAny(name);
    if (!host) {
      env.out.warnings.push(`Host "${name}" is not enrolled (yet); its settings wait for it`);
      continue;
    }
    if (cfg.checkoutRoot !== host.checkoutRoot) {
      setCheckoutRoot(env.ctx, host.id, cfg.checkoutRoot);
      note(env, `update host "${name}"`, ["checkoutRoot"]);
    }
    declare(env, {
      kind: "host",
      id: host.id,
      key: at("hosts", name),
      fields: ["checkoutRoot"],
    });
  }
}

function applyProfiles(env: Env, profiles: NonNullable<PifiConfigFile["profiles"]>): void {
  for (const [name, cfg] of Object.entries(profiles)) {
    const path = at("profiles", name);
    const input = ProfileInput.parse({ name, ...cfg });
    const cur = env.names.profileIfAny(name);
    let id: string;
    let created = false;
    if (!cur) {
      id = createProfile(env.ctx, input).id;
      created = true;
      note(env, `create profile "${name}"`);
    } else {
      id = cur.id;
      const { id: _id, ...rest } = cur;
      // Only what the file says: a profile it takes over (a built-in one, say) keeps the rest.
      const declared = Object.fromEntries(
        Object.keys(cfg).map((k) => [k, (input as Record<string, unknown>)[k]]),
      );
      // As a new profile would read it: a stored one may lack fields added since.
      const diff = changed(ProfileInput.parse({ ...rest, name: cur.name }), declared);
      if (diff.length > 0) {
        updateProfile(env.ctx, id, declared);
        note(env, `update profile "${name}"`, diff);
      }
    }
    declare(env, { kind: "profile", id, key: path, fields: null, ...(created ? { created } : {}) });
  }
}

// ---- policies -------------------------------------------------------------------------------

/** Expressions are checked before the transaction: that is the one asynchronous step. */
export async function checkRules(
  ctx: CoordinatorContext,
  rules: NonNullable<NonNullable<PifiConfigFile["policies"]>["rules"]>,
): Promise<void> {
  const policies = requireService(ctx, "policies");
  const now = ctx.store.nowIso();
  for (const [name, rule] of Object.entries(rules)) {
    const candidate = PolicyRule.parse({
      id: "pol_check",
      scope: rule.scope,
      scopeId: rule.scope === "profile" ? "prf_check" : null,
      priority: rule.priority,
      enabled: rule.enabled,
      phases: rule.phases,
      name,
      expression: rule.expression,
      revision: 1,
      builtIn: false,
      createdAt: now,
      updatedAt: now,
    });
    try {
      await policies.checkDeclared(candidate);
    } catch (err) {
      throw new ConfigProblem(
        err instanceof PiFiError ? err.message : String(err),
        at("policies", "rules", name, "expression"),
      );
    }
  }
}

function applyPolicies(env: Env, cfg: NonNullable<PifiConfigFile["policies"]>): void {
  const { ctx } = env;
  const policies = requireService(ctx, "policies");
  const now = ctx.store.nowIso();
  for (const [id, want] of Object.entries(cfg.builtIns ?? {})) {
    const rule = policies.getRule(id);
    const path = at("policies", "builtIns", id);
    if (!rule?.builtIn) {
      const known = policies
        .listRules()
        .filter((r) => r.builtIn)
        .map((r) => r.id)
        .join(", ");
      throw new ConfigProblem(`There is no built-in rule "${id}" (built-in rules: ${known})`, path);
    }
    const diff = changed(rule, want);
    if (diff.length > 0) {
      if (!env.dry) {
        policies.writeDeclared({ ...rule, ...want, revision: rule.revision + 1, updatedAt: now });
      }
      note(env, `update built-in rule "${id}"`, diff);
    }
    declare(env, { kind: "rule", id, key: path, fields: null });
  }
  const custom = policies.listRules().filter((r) => !r.builtIn);
  for (const [name, want] of Object.entries(cfg.rules ?? {})) {
    const path = at("policies", "rules", name);
    const scopeId = want.profile ? env.names.profile(want.profile, `${path}.profile`).id : null;
    const prefer = env.before.get("rule") ?? new Set<string>();
    const same = custom.filter((r) => r.name === name);
    if (same.length > 1 && same.filter((r) => prefer.has(r.id)).length !== 1) {
      throw new ConfigProblem(`There is more than one rule named "${name}"; rename one`, path);
    }
    const cur = same.length > 1 ? same.find((r) => prefer.has(r.id)) : same[0];
    const desired = {
      scope: want.scope,
      scopeId,
      priority: want.priority,
      enabled: want.enabled,
      phases: want.phases,
      expression: want.expression,
    };
    let id: string;
    if (cur && cur.scope === desired.scope && cur.scopeId === desired.scopeId) {
      id = cur.id;
      const diff = changed(cur, desired);
      if (diff.length > 0) {
        if (!env.dry) {
          policies.writeDeclared(
            PolicyRule.parse({ ...cur, ...desired, revision: cur.revision + 1, updatedAt: now }),
          );
        }
        note(env, `update rule "${name}"`, diff);
      }
    } else {
      // A rule's scope never changes in place: the old one goes, a new one takes its name.
      id = `pol_${randomUUID()}`;
      if (!env.dry) {
        if (cur) policies.deleteDeclared(cur.id);
        policies.writeDeclared(
          PolicyRule.parse({
            ...desired,
            id,
            name,
            revision: 1,
            builtIn: false,
            createdAt: now,
            updatedAt: now,
          }),
        );
      }
      note(env, `${cur ? "replace" : "create"} rule "${name}"`);
    }
    const createdRule = !cur || id !== cur.id;
    declare(env, {
      kind: "rule",
      id,
      key: path,
      fields: null,
      ...(createdRule && !cur ? { created: true } : {}),
      ...(cur && id !== cur.id && env.createdBefore.has(`rule:${cur.id}`) ? { created: true } : {}),
    });
  }
}

// ---- projects -------------------------------------------------------------------------------

function applyProjects(env: Env, projects: NonNullable<PifiConfigFile["projects"]>): void {
  for (const [fullName, cfg] of Object.entries(projects)) {
    const path = at("projects", fullName);
    const project = env.names.projectIfAny(fullName);
    if (!project) {
      env.out.warnings.push(`Project ${fullName} is not listed (yet); its settings wait for it`);
      continue;
    }
    const { defaultHost, defaultProfile, delivery, ...plain } = cfg;
    const patch: Record<string, unknown> = { ...plain };
    if (defaultHost !== undefined) {
      patch.defaultHostId =
        defaultHost === null ? null : env.names.host(defaultHost, at(path, "defaultHost")).id;
    }
    if (defaultProfile !== undefined) {
      patch.defaultProfileId =
        defaultProfile === null
          ? null
          : env.names.profile(defaultProfile, at(path, "defaultProfile")).id;
    }
    const cur = withDefaults(project);
    const fields = Object.keys(patch);
    const diff: Record<string, unknown> = {};
    for (const k of changed(cur, patch)) diff[k] = patch[k];
    const deliveryDiff: Record<string, unknown> = {};
    for (const k of changed(cur.delivery ?? {}, delivery ?? {})) {
      deliveryDiff[k] = (delivery as Record<string, unknown>)[k];
    }
    if (Object.keys(deliveryDiff).length > 0) diff.delivery = deliveryDiff;
    if (Object.keys(diff).length > 0) {
      note(env, `update project ${fullName}`, [
        ...Object.keys(diff).filter((k) => k !== "delivery"),
        ...Object.keys(deliveryDiff).map((k) => `delivery.${k}`),
      ]);
      try {
        updateProject(env.ctx, project.id, diff as UpdateProjectRequest);
      } catch (err) {
        if (err instanceof PiFiError) throw new ConfigProblem(err.message, path);
        throw err;
      }
    }
    for (const k of Object.keys(delivery ?? {})) fields.push(`delivery.${k}`);
    if (fields.length > 0) declare(env, { kind: "project", id: project.id, key: path, fields });
  }
}

// ---- scopes ---------------------------------------------------------------------------------

/** The fields of a scope's source the file sets that differ from the stored one, as it reads them. */
function sourceDiff(current: object, declared: GitHubSourceInput): string[] {
  const shape = GitHubSourceInput.shape;
  const pick = (v: object) =>
    Object.fromEntries(Object.entries(v).filter(([k]) => k in shape && k !== "hostId"));
  const a = GitHubSourceInput.safeParse(pick(current));
  const b = GitHubSourceInput.safeParse(pick(declared));
  if (!a.success || !b.success) return ["source"];
  return changed(a.data, b.data as Record<string, unknown>);
}

function applyScopes(env: Env, scopes: NonNullable<PifiConfigFile["scopes"]>): void {
  const { ctx } = env;
  for (const [name, cfg] of Object.entries(scopes)) {
    const path = at("scopes", name);
    if (cfg.source && cfg.projects) {
      throw new ConfigProblem(
        "A scope with a source gets its projects from GitHub",
        at(path, "projects"),
      );
    }
    const projectIds = cfg.projects
      ? cfg.projects.flatMap((p) => {
          const found = env.names.projectIfAny(p);
          if (!found) env.out.warnings.push(`Scope "${name}": project ${p} is not listed (yet)`);
          return found ? [found.id] : [];
        })
      : null;
    const hostIds = cfg.hosts
      ? cfg.hosts.map((h) => env.names.host(h, at(path, "hosts")).id)
      : null;
    let source: GitHubSourceInput | null = null;
    if (cfg.source) {
      const { connection, ...rest } = cfg.source;
      const c = env.names.connection(connection, at(path, "source", "connection"));
      source = { ...rest, connectionId: c.id } as GitHubSourceInput;
    }
    const cur: Scope | undefined = env.names.scopeIfAny(name);
    let id: string;
    const created = !cur;
    if (!cur) {
      const created = createScope(
        ctx,
        ScopeInput.parse({ name, mode: cfg.mode ?? "all", projectIds, hostIds, source }),
      );
      id = created.id;
      note(env, `create scope "${name}"`);
      if (created.source) env.out.after.push(() => syncScopeSoon(ctx, created.id));
    } else {
      id = cur.id;
      const patch: Record<string, unknown> = {};
      const sourceFields: string[] = [];
      if ((cfg.mode ?? "all") !== cur.mode) patch.mode = cfg.mode ?? "all";
      if (differs(hostIds, cur.hostIds)) patch.hostIds = hostIds;
      if (!source && differs(projectIds, cur.projectIds)) patch.projectIds = projectIds;
      if (!source && cur.source) patch.source = null;
      if (source) {
        const diff = cur.source ? sourceDiff(cur.source, source) : ["source"];
        if (diff.length > 0) {
          patch.source = source;
          sourceFields.push(...diff.map((k) => `source.${k}`));
        }
      }
      if (Object.keys(patch).length > 0) {
        note(env, `update scope "${name}"`, [
          ...Object.keys(patch).filter((k) => k !== "source"),
          ...sourceFields,
        ]);
        try {
          const { added } = patchScope(ctx, id, patch);
          if (added) env.out.after.push(() => syncScopeSoon(ctx, id));
        } catch (err) {
          if (err instanceof PiFiError) throw new ConfigProblem(err.message, path);
          throw err;
        }
      }
    }
    declare(env, { kind: "scope", id, key: path, fields: null, ...(created ? { created } : {}) });
  }
}

// ---- automations ----------------------------------------------------------------------------

/** The part of a stored automation that the file sets, for comparing with what it declares. */
function inputOf(a: Automation): AutomationInput {
  const {
    id: _i,
    nextAt: _n,
    lastEvaluatedAt: _l,
    lastOutcome: _o,
    failureCount: _f,
    webhookTokenSet: _w,
    createdAt: _c,
    updatedAt: _u,
    ...rest
  } = a;
  return AutomationInput.parse(rest);
}

function applyAutomations(env: Env, automations: NonNullable<PifiConfigFile["automations"]>): void {
  const { ctx } = env;
  const svc = requireService(ctx, "automations");
  const all = ctx.store.automations.list();
  const prefer = env.before.get("automation") ?? new Set<string>();
  for (const [name, cfg] of Object.entries(automations)) {
    const path = at("automations", name);
    const { project, target, host, profile, limits, ...rest } = cfg;
    let projectId = "";
    let resolved: AutomationInput["target"];
    if (project !== undefined) {
      projectId = env.names.project(project, at(path, "project")).id;
      resolved = { kind: "project" };
    } else if (target && "scope" in target) {
      resolved = { kind: "scope", scopeId: env.names.scope(target.scope, at(path, "target")).id };
    } else {
      resolved = {
        kind: "projects",
        projectIds: (target as { projects: string[] }).projects.map(
          (p) => env.names.project(p, at(path, "target", "projects")).id,
        ),
      };
    }
    let input: AutomationInput;
    try {
      input = AutomationInput.parse({
        ...rest,
        name,
        projectId,
        target: resolved,
        hostId: host ? env.names.host(host, at(path, "host")).id : null,
        profileId: profile ? env.names.profile(profile, at(path, "profile")).id : null,
        limits,
      });
    } catch (err) {
      if (err instanceof ConfigProblem) throw err;
      throw new ConfigProblem(String(err instanceof Error ? err.message : err), path);
    }
    // The same name in the same project is the same automation: the one it declared before, or one
    // made in the web app (taken over in place, with its history), when there is exactly one.
    const sameName = all.filter(
      (a) =>
        a.name === name &&
        (a.target?.kind ?? "project") === resolved.kind &&
        (resolved.kind !== "project" || a.projectId === projectId),
    );
    const mine = sameName.filter((a) => prefer.has(a.id));
    const candidates = mine.length > 0 ? mine : sameName;
    if (candidates.length > 1) {
      throw new ConfigProblem(
        `There is more than one automation named "${name}"; rename the others or delete them`,
        path,
      );
    }
    const cur = candidates[0];
    let id: string;
    const created = !cur;
    try {
      if (!cur) {
        id = svc.create(input).id;
        note(env, `create automation "${name}"`);
      } else {
        id = cur.id;
        const want: Record<string, unknown> = { ...input };
        const have: Record<string, unknown> = { ...inputOf(cur) };
        if (input.target.kind !== "project") {
          // Stored with the first project of its target: not something the file says.
          delete want.projectId;
          delete have.projectId;
        }
        const diff = changed(have, want);
        if (diff.length > 0) {
          svc.update(id, input);
          note(env, `${prefer.has(id) ? "update" : "take over"} automation "${name}"`, diff);
        }
      }
    } catch (err) {
      if (err instanceof PiFiError) throw new ConfigProblem(err.message, path);
      throw err;
    }
    declare(env, {
      kind: "automation",
      id,
      key: path,
      fields: null,
      ...(created ? { created } : {}),
    });
  }
}

// ---- the whole file -------------------------------------------------------------------------

/**
 * Make the store say what the file says, in one transaction: any problem leaves it as it was. What
 * the file no longer declares is unlocked, and a whole thing (automation, scope, profile, rule)
 * that it declared before is removed.
 */
export function applyConfig(
  ctx: CoordinatorContext,
  doc: Omit<PifiConfigFile, "settings"> & { settings?: ConfigSettings },
  previous: Declared[],
  /** Called last, inside the transaction, with what the file now declares. */
  persist?: (declared: Declared[]) => void,
  /** Work out what would change and leave everything as it was. */
  dry = false,
): ApplyResult {
  const before = new Map<string, Set<string>>();
  for (const d of previous) {
    if (!before.has(d.kind)) before.set(d.kind, new Set());
    before.get(d.kind)!.add(d.id);
  }
  const out: ApplyResult = { declared: [], warnings: [], changes: [], after: [] };
  const createdBefore = new Set(previous.filter((d) => d.created).map((d) => `${d.kind}:${d.id}`));
  const env: Env = { ctx, names: new Names(ctx, before), before, out, dry, createdBefore };
  try {
    ctx.store.tx(() => {
      if (doc.hosts) applyHosts(env, doc.hosts);
      // Profiles before settings: Ask PiFi's settings can name a profile the file declares.
      if (doc.profiles) applyProfiles(env, doc.profiles);
      if (doc.settings) applySettings(env, doc.settings);
      if (doc.policies) applyPolicies(env, doc.policies);
      if (doc.projects) applyProjects(env, doc.projects);
      if (doc.scopes) applyScopes(env, doc.scopes);
      if (doc.automations) applyAutomations(env, doc.automations);
      removeUndeclared(env, previous);
      persist?.(out.declared);
      // A plan writes nothing: the transaction rolls back.
      if (dry) throw new PlanOnly();
    });
  } catch (err) {
    if (!(err instanceof PlanOnly)) throw err;
  }
  return out;
}

const REMOVAL_ORDER: ConfigKind[] = ["automation", "scope", "rule", "profile"];

function removeUndeclared(env: Env, previous: Declared[]): void {
  const { ctx } = env;
  const still = new Set(env.out.declared.map((d) => `${d.kind}:${d.id}`));
  // Only what the file itself created goes with it; what it took over (made in the web app, or
  // built in) is only no longer locked.
  const gone = previous.filter((d) => !still.has(`${d.kind}:${d.id}`) && d.created === true);
  for (const kind of REMOVAL_ORDER) {
    for (const d of gone.filter((g) => g.kind === kind)) {
      try {
        if (kind === "automation") {
          if (ctx.store.automations.get(d.id)) {
            requireService(ctx, "automations").delete(d.id);
            note(env, `delete automation (${d.key})`);
          }
        } else if (kind === "scope") {
          if (ctx.store.scopes.get(d.id)) {
            deleteScope(ctx, d.id);
            note(env, `delete scope (${d.key})`);
          }
        } else if (kind === "rule") {
          const policies = requireService(ctx, "policies");
          const rule = policies.getRule(d.id);
          // A built-in rule is not removed: it is only no longer declared.
          if (rule && !rule.builtIn) {
            if (!env.dry) policies.deleteDeclared(d.id);
            note(env, `delete rule (${d.key})`);
          }
        } else if (kind === "profile") {
          if (ctx.store.profiles.get(d.id)) {
            deleteProfile(ctx, d.id);
            note(env, `delete profile (${d.key})`);
          }
        }
      } catch (err) {
        if (!(err instanceof PiFiError)) throw err;
        env.out.warnings.push(`${d.key} is no longer in the file, but it was kept: ${err.message}`);
      }
    }
  }
}
