import { z } from "zod";
import {
  AutomationInput,
  OverseerSettings,
  ProfileInput,
  ProjectFolder,
  SessionLifecycleSettings,
} from "./api.js";
import {
  AutomationLimits,
  AutomationsSettings,
  Hhmm,
  Hhmm24,
  type Hours,
  ProjectDeliveryPatch,
} from "./automation-work.js";
import { Priority, Trigger, WorktreeDir } from "./entities.js";
import { GitHubSourceInput } from "./issues.js";
import { LedgerSettings } from "./ledger.js";
import { PolicyPhase, PolicySettings } from "./policies.js";

/**
 * The shape of `pifi.yaml`: PiFi's configuration as a file (docs/configuration.md). Everything in
 * it is something the web app can also set; whatever the file declares is applied by the
 * coordinator and locked in the web app. Things in the file are named, never identified by PiFi's
 * ids: projects by `owner/repo`, hosts, profiles, scopes, automations and rules by their name.
 */

export const CONFIG_VERSION = 1;

/** Day names in the file, indexed by day number (0 = Sunday, as everywhere else). */
export const CONFIG_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export const ConfigDay = z.enum(CONFIG_DAYS);
export type ConfigDay = z.infer<typeof ConfigDay>;

const ConfigHoursSpan = z
  .object({
    days: z.array(ConfigDay).min(1).max(7).optional(),
    start: Hhmm,
    end: Hhmm24,
  })
  .refine((s) => s.start !== s.end, { message: "Start and end must differ", path: ["end"] });

/** Hours with day names; read as the same `Hours` the API uses. */
/** A time zone the runtime knows (`America/Los_Angeles`), never a silent fallback to UTC. */
const KnownTimeZone = z
  .string()
  .min(1)
  .max(64)
  .refine(
    (tz) => {
      try {
        new Intl.DateTimeFormat("en-CA", { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    },
    { message: "Unknown time zone" },
  );

export const ConfigHours = z
  .object({
    timezone: KnownTimeZone,
    spans: z.array(ConfigHoursSpan).min(1).max(14),
  })
  .transform(
    (h): Hours => ({
      timezone: h.timezone,
      spans: h.spans.map((s) => ({
        ...(s.days ? { days: s.days.map((d) => CONFIG_DAYS.indexOf(d)) } : {}),
        start: s.start,
        end: s.end,
      })),
    }),
  );

/** Install configuration: read when the coordinator starts, and mapped onto its `PIFI_*` names. */
export const ConfigServer = z
  .object({
    publicUrl: z.string().min(1),
    listen: z.string().min(1),
    trustedOrigins: z.array(z.string().min(1)),
    trustedProxies: z.array(z.string().min(1)),
    sharedDomain: z.string().min(1),
    logLevel: z.enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"]),
    pairingOnly: z.boolean(),
    hostEnrollSecret: z.string().min(1),
    oidc: z
      .object({
        issuer: z.string().min(1),
        clientId: z.string().min(1),
        clientSecret: z.string().min(1),
        label: z.string().min(1),
        scopes: z.string().min(1),
        ownerEmail: z.string().min(1),
        ownerSubject: z.string().min(1),
        ownerGroup: z.string().min(1),
      })
      .partial()
      .strict(),
  })
  .partial()
  .strict();
export type ConfigServer = z.infer<typeof ConfigServer>;

const ConfigAskPifi = OverseerSettings.omit({ hostId: true, profileId: true, wakeOn: true })
  .extend({
    /** A host by name; null for the default. */
    host: z.string().min(1).nullable(),
    /** A profile by name; null for the default. */
    profile: z.string().min(1).nullable(),
    wakeOn: OverseerSettings.shape.wakeOn.partial(),
  })
  .partial()
  .strict();

/** Server-wide settings, one section per settings page. */
export const ConfigSettings = z
  .object({
    automations: AutomationsSettings.partial().strict(),
    sessions: SessionLifecycleSettings.partial().strict(),
    askPifi: ConfigAskPifi,
    time: z.object({ planFees: LedgerSettings.shape.planFees }).partial().strict(),
    policies: z
      .object({ modelClassifications: PolicySettings.shape.modelClassifications })
      .strict(),
  })
  .partial()
  .strict();
export type ConfigSettings = z.infer<typeof ConfigSettings>;

export const ConfigHost = z.object({ checkoutRoot: ProjectFolder.nullable() }).partial().strict();

/**
 * A profile in the file: only the fields it names, with no defaults filled in, so taking over a
 * profile (a built-in one, say) changes those fields and keeps the rest.
 */
export const ConfigProfile = z
  .object({
    provider: ProfileInput.shape.provider.unwrap().optional(),
    model: ProfileInput.shape.model.unwrap().optional(),
    thinking: ProfileInput.shape.thinking.unwrap().optional(),
    projectTrust: ProfileInput.shape.projectTrust.unwrap().optional(),
    extraArgs: ProfileInput.shape.extraArgs.unwrap().optional(),
    resources: ProfileInput.shape.resources.unwrap().optional(),
  })
  .strict();

export const ConfigProject = z
  .object({
    /** A host by name. */
    defaultHost: z.string().min(1).nullable(),
    /** A profile by name. */
    defaultProfile: z.string().min(1).nullable(),
    maxConcurrentRuns: z.number().int().min(1).max(32),
    automationEnabled: z.boolean(),
    setupCommand: z.string().nullable(),
    checks: z.array(z.string()),
    workspaceSharing: z.enum(["single_writer", "shared"]),
    worktreeDir: WorktreeDir,
    ensureSessions: z.boolean(),
    removeLanded: z.boolean(),
    keepLanded: z.boolean(),
    delivery: ProjectDeliveryPatch.omit({ publishHours: true })
      .extend({ publishHours: ConfigHours.nullable() })
      .partial()
      .strict(),
  })
  .partial()
  .strict();

export const ConfigScope = z
  .object({
    mode: z.enum(["all", "pinned"]).optional(),
    /** Projects by `owner/repo`. */
    projects: z.array(z.string().min(1)).optional(),
    /** Hosts by name. */
    hosts: z.array(z.string().min(1)).optional(),
    /** Issues from GitHub; its projects are then kept by GitHub. */
    source: z
      .object({
        /** The connection that reads them: `<kind>:<account>`, such as `pat:octocat`. */
        connection: z.string().min(1),
        ...GitHubSourceInput.omit({ connectionId: true, hostId: true }).shape,
      })
      .strict()
      .optional(),
  })
  .strict();

export const ConfigRule = z
  .object({
    scope: z.enum(["server", "profile"]),
    /** The profile, by name, for a rule of scope `profile`. */
    profile: z.string().min(1).optional(),
    phases: z.array(PolicyPhase).min(1).max(2),
    priority: z.number().int().min(-1000000).max(1000000),
    enabled: z.boolean(),
    expression: z.string().min(1).max(8192),
  })
  .strict()
  .refine((r) => (r.scope === "profile") === (r.profile !== undefined), {
    message: "A rule of scope profile names its profile, and no other rule does",
    path: ["profile"],
  });

export const ConfigPolicies = z
  .object({
    /** Your own rules, by name. */
    rules: z.record(z.string().min(1).max(120), ConfigRule),
    /** PiFi's built-in rules, by id: whether they are on and in what order. */
    builtIns: z.record(
      z.string().min(1),
      z.object({ enabled: z.boolean(), priority: z.number().int() }).partial().strict(),
    ),
  })
  .partial()
  .strict();

const ConfigAutomationLimits = AutomationLimits.partial()
  .extend({ activeHours: ConfigHours.nullable() })
  .partial();

export const ConfigAutomation = AutomationInput.omit({
  name: true,
  projectId: true,
  hostId: true,
  profileId: true,
  target: true,
  limits: true,
  trigger: true,
  template: true,
})
  .extend({
    /** When it runs; an automation that watches for work needs no trigger. */
    trigger: Trigger.default({ kind: "manual" }),
    /** The task it makes (or, for each item it takes, the title and extra instructions). */
    template: z
      .object({
        title: z.string().min(1),
        objective: z.string().default(""),
        acceptanceCriteria: z.array(z.string()).default([]),
        priority: Priority.default(2),
      })
      .strict(),
    /** The project, by `owner/repo`. Give this or `target`. */
    project: z.string().min(1).optional(),
    /** Several projects (by `owner/repo`), or a scope (by name). Give this or `project`. */
    target: z
      .union([
        z.object({ projects: z.array(z.string().min(1)).min(1).max(50) }).strict(),
        z.object({ scope: z.string().min(1) }).strict(),
      ])
      .optional(),
    /** A host by name; absent or null for the project's. */
    host: z.string().min(1).nullable().default(null),
    /** A profile by name; absent or null for the project's. */
    profile: z.string().min(1).nullable().default(null),
    limits: ConfigAutomationLimits.default({}),
  })
  .strict()
  .refine((a) => (a.project === undefined) !== (a.target === undefined), {
    message: "Give either project or target",
    path: ["project"],
  });

const Name = z.string().min(1).max(200);

export const PifiConfigFile = z
  .object({
    version: z.literal(CONFIG_VERSION),
    server: ConfigServer,
    settings: ConfigSettings,
    hosts: z.record(Name, ConfigHost),
    profiles: z.record(Name, ConfigProfile),
    projects: z.record(Name, ConfigProject),
    scopes: z.record(Name, ConfigScope),
    policies: ConfigPolicies,
    automations: z.record(Name, ConfigAutomation),
  })
  .partial()
  .required({ version: true })
  .strict();
export type PifiConfigFile = z.output<typeof PifiConfigFile>;

/** Where editors find the schema: the first line of the file names it. */
export const CONFIG_SCHEMA_URL =
  "https://raw.githubusercontent.com/justmytwospence/pifi/dev/docs/schema/pifi-config.schema.json";

/** The JSON Schema of the file (docs/schema/pifi-config.schema.json is generated from it). */
export function configJsonSchema(): Record<string, unknown> {
  return {
    ...z.toJSONSchema(PifiConfigFile, { io: "input", unrepresentable: "any" }),
    $id: CONFIG_SCHEMA_URL,
    title: "PiFi configuration (pifi.yaml)",
    description:
      "PiFi's configuration as a file: the coordinator applies what it declares and locks it in the web app. See docs/configuration.md.",
  };
}

/** The top-level keys that hold named things, in the order they are applied. */
export const CONFIG_SECTIONS = [
  "settings",
  "hosts",
  "profiles",
  "policies",
  "projects",
  "scopes",
  "automations",
] as const;

// ---- environment ----------------------------------------------------------------------------

/**
 * What an environment variable can set, over what the file says: scalar settings, by an explicit
 * table (never derived from a name). A setting set here is locked in the web app with the
 * variable's name. Lists of objects (automations, scopes, rules) are file-only.
 */
export type EnvKind = "int" | "bool" | "string" | "time-or-off" | "name-or-none";
export const SETTINGS_ENV: Record<string, { path: [string, ...string[]]; kind: EnvKind }> = {
  PIFI_AUTOMATIONS_MAX_CONCURRENT: { path: ["automations", "maxConcurrent"], kind: "int" },
  PIFI_SESSIONS_ARCHIVE_ENDED_AFTER_DAYS: {
    path: ["sessions", "archiveEndedAfterDays"],
    kind: "int",
  },
  PIFI_SESSIONS_KEEP_UNREAD_DAYS: { path: ["sessions", "keepUnreadDays"], kind: "int" },
  PIFI_SESSIONS_ARCHIVE_WHEN_CLOSED: { path: ["sessions", "archiveWhenClosed"], kind: "bool" },
  PIFI_SESSIONS_REMOVE_LANDED_WORKTREES: {
    path: ["sessions", "removeLandedWorktrees"],
    kind: "bool",
  },
  PIFI_SESSIONS_SLEEP_IDLE_AFTER_MINUTES: {
    path: ["sessions", "sleepIdleAfterMinutes"],
    kind: "int",
  },
  PIFI_ASK_PIFI_ENABLED: { path: ["askPifi", "enabled"], kind: "bool" },
  PIFI_ASK_PIFI_HOST: { path: ["askPifi", "host"], kind: "name-or-none" },
  PIFI_ASK_PIFI_PROFILE: { path: ["askPifi", "profile"], kind: "name-or-none" },
  PIFI_ASK_PIFI_INSTRUCTIONS: { path: ["askPifi", "instructions"], kind: "string" },
  PIFI_ASK_PIFI_DIGEST_TIME: { path: ["askPifi", "digestTime"], kind: "time-or-off" },
  PIFI_ASK_PIFI_TIMEZONE: { path: ["askPifi", "timezone"], kind: "string" },
  PIFI_ASK_PIFI_NEEDS_INPUT_MINUTES: { path: ["askPifi", "needsInputMinutes"], kind: "int" },
  PIFI_ASK_PIFI_WAKE_ON_FAILED: { path: ["askPifi", "wakeOn", "failed"], kind: "bool" },
  PIFI_ASK_PIFI_WAKE_ON_REVIEW: { path: ["askPifi", "wakeOn", "review"], kind: "bool" },
  PIFI_ASK_PIFI_WAKE_ON_NEEDS_INPUT: { path: ["askPifi", "wakeOn", "needsInput"], kind: "bool" },
};

/** The `server:` keys and the coordinator environment variables they stand for. */
export const SERVER_ENV: Record<
  string,
  { env: string; kind: "string" | "list" | "bool"; secret?: true }
> = {
  publicUrl: { env: "PIFI_PUBLIC_URL", kind: "string" },
  listen: { env: "PIFI_LISTEN", kind: "string" },
  trustedOrigins: { env: "PIFI_TRUSTED_ORIGINS", kind: "list" },
  trustedProxies: { env: "PIFI_TRUSTED_PROXIES", kind: "list" },
  sharedDomain: { env: "PIFI_SHARED_DOMAIN", kind: "string" },
  logLevel: { env: "PIFI_LOG_LEVEL", kind: "string" },
  pairingOnly: { env: "PIFI_PAIRING_ONLY", kind: "bool" },
  hostEnrollSecret: { env: "PIFI_HOST_ENROLL_SECRET", kind: "string", secret: true },
  "oidc.issuer": { env: "PIFI_OIDC_ISSUER", kind: "string" },
  "oidc.clientId": { env: "PIFI_OIDC_CLIENT_ID", kind: "string" },
  "oidc.clientSecret": { env: "PIFI_OIDC_CLIENT_SECRET", kind: "string", secret: true },
  "oidc.label": { env: "PIFI_OIDC_LABEL", kind: "string" },
  "oidc.scopes": { env: "PIFI_OIDC_SCOPES", kind: "string" },
  "oidc.ownerEmail": { env: "PIFI_OIDC_OWNER_EMAIL", kind: "string" },
  "oidc.ownerSubject": { env: "PIFI_OIDC_OWNER_SUBJECT", kind: "string" },
  "oidc.ownerGroup": { env: "PIFI_OIDC_OWNER_GROUP", kind: "string" },
};

/** Variables that may also be given as `<NAME>_FILE`, the path of a file holding the value. */
export const SECRET_ENV = Object.values(SERVER_ENV)
  .filter((v) => v.secret)
  .map((v) => v.env);

// ---- status ---------------------------------------------------------------------------------

/** What kinds of thing the file can declare, as the status and the locks name them. */
export const ConfigKind = z.enum([
  "automation",
  "scope",
  "profile",
  "rule",
  "project",
  "host",
  "settings",
]);
export type ConfigKind = z.infer<typeof ConfigKind>;

/**
 * What the file declares, by the id of each thing (a settings section by its name). A whole thing
 * is locked when its id is listed with no fields; otherwise only the listed fields are, by the name
 * the API uses (`delivery.base` for a project's delivery profile).
 */
export const ConfigManaged = z.object({
  automations: z.array(z.string()),
  scopes: z.array(z.string()),
  profiles: z.array(z.string()),
  rules: z.array(z.string()),
  projects: z.record(z.string(), z.array(z.string())),
  hosts: z.record(z.string(), z.array(z.string())),
  settings: z.record(z.string(), z.array(z.string())),
});
export type ConfigManaged = z.infer<typeof ConfigManaged>;

export const ConfigStatus = z.object({
  /** The file or folder in use (`PIFI_CONFIG`); null when there is none. */
  source: z.string().nullable(),
  state: z.enum(["off", "ok", "error"]),
  appliedAt: z.string().nullable(),
  hash: z.string().nullable(),
  /** What kept the last good configuration in force. */
  error: z
    .object({
      message: z.string(),
      file: z.string().optional(),
      line: z.number().int().optional(),
      path: z.string().optional(),
    })
    .nullable(),
  warnings: z.array(z.string()),
  /** Server settings in the file changed since PiFi started: they apply on a restart. */
  restartNeeded: z.boolean(),
  managed: ConfigManaged,
  /** Settings set by an environment variable: the setting (`automations.maxConcurrent`) and the variable. */
  env: z.record(z.string(), z.string()),
});
export type ConfigStatus = z.infer<typeof ConfigStatus>;

/** `POST /api/config/plan`: what applying these files now would change, without changing it. */
export const ConfigPlanRequest = z.object({
  files: z
    .array(z.object({ file: z.string().min(1).max(500), text: z.string().max(2_000_000) }))
    .min(1)
    .max(100),
});
export type ConfigPlanRequest = z.infer<typeof ConfigPlanRequest>;

export const ConfigPlan = z.object({
  ok: z.boolean(),
  error: ConfigStatus.shape.error,
  /** One line for each thing that would be created, changed, taken over or deleted. */
  changes: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type ConfigPlan = z.infer<typeof ConfigPlan>;

export const EMPTY_CONFIG_STATUS: ConfigStatus = {
  source: null,
  state: "off",
  appliedAt: null,
  hash: null,
  error: null,
  warnings: [],
  restartNeeded: false,
  managed: {
    automations: [],
    scopes: [],
    profiles: [],
    rules: [],
    projects: {},
    hosts: {},
    settings: {},
  },
  env: {},
};
