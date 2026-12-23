import { z } from "zod";

/**
 * The Time page's ledger: run facts that hosts read from Pi session files, terminal evidence
 * from PiFi's bridge extension, and the REST shapes the web app reads. Times are ISO strings
 * unless a field says milliseconds; durations are milliseconds.
 */

const Iso = z.string();
const int = z.number().int().min(0);

/** Host feature, negotiated in `welcome`: the host sends `ledger.facts` and `ledger.evidence` events. */
export const LEDGER_FEATURE = "ledger.v1";
export const LEDGER_WORK_FEATURE = "ledger.work.v1";
export const LEDGER_PARAMS_VERSION = 2;

const Origin = z.enum(["human", "agent", "assumed_human"]);
export type LedgerOrigin = z.infer<typeof Origin>;

export const LedgerUsage = z.object({
  provider: z.string(),
  model: z.string(),
  calls: int,
  input: int,
  output: int,
  cacheRead: int,
  cacheWrite: int,
  costUsd: z.number().min(0),
  modelMs: int,
  /** The thinking level in force for these calls; absent from older hosts. */
  thinking: z.string().max(32).optional(),
});
export type LedgerUsage = z.infer<typeof LedgerUsage>;

export const LedgerRunFact = z.object({
  /** `${entryId}@${entryTimestamp}` of the run's first entry. */
  key: z.string().min(1).max(200),
  startedAt: Iso,
  endedAt: Iso.nullable(),
  lastAt: Iso,
  outcome: z.enum(["settled", "aborted", "error", "open"]),
  prompts: z
    .array(z.object({ at: Iso, origin: Origin }))
    .min(1)
    .max(200),
  usage: z.array(LedgerUsage).max(50),
  firstCall: z
    .object({ cacheRead: int, cacheWrite: int, cacheWriteCostUsd: z.number().min(0) })
    .nullable(),
  outputTokensLast: int,
});
export type LedgerRunFact = z.infer<typeof LedgerRunFact>;

/**
 * Agent work a plugin declared (a background job): one item, its records merged by the host's
 * scanner. `source` is the declaring adapter's id, `sourceLabel` the name it gave the work.
 */
export const LedgerWorkFact = z.object({
  key: z.string().min(1).max(200),
  source: z.string().min(1).max(100),
  sourceLabel: z.string().min(1).max(60),
  label: z.string().max(200),
  startedAt: Iso,
  endedAt: Iso.nullable(),
  lastAt: Iso,
});
export type LedgerWorkFact = z.infer<typeof LedgerWorkFact>;

export const LedgerSessionFact = z.object({
  nativeSessionId: z.string(),
  sessionFile: z.string(),
  cwd: z.string(),
  startedAt: Iso,
  parentSessionFile: z.string().nullable(),
  root: z.enum(["sessions", "extra"]),
  name: z.string().max(300).nullable(),
  runs: z.array(LedgerRunFact).max(100),
  /** Plugin-declared agent work; absent from older hosts. */
  work: z.array(LedgerWorkFact).max(200).optional(),
  /** Active sources whose prior work this complete replay replaces. */
  replaceWorkSources: z.array(LedgerWorkFact.shape.source).optional(),
});
export type LedgerSessionFact = z.infer<typeof LedgerSessionFact>;

export const LedgerFacts = z.object({
  v: z.literal(1),
  sessions: z.array(LedgerSessionFact).max(100),
});
export type LedgerFacts = z.infer<typeof LedgerFacts>;

/** Terminal evidence; times are milliseconds since the epoch. */
export const LedgerEvidenceEvent = z.discriminatedUnion("k", [
  z.object({ k: z.literal("focus"), at: int, focused: z.boolean() }),
  z.object({ k: z.literal("active"), from: int, to: int, inputs: int, scrolls: int }),
]);
export type LedgerEvidenceEvent = z.infer<typeof LedgerEvidenceEvent>;

export const LedgerEvidenceBatch = z.object({
  v: z.literal(1),
  source: z.literal("terminal"),
  events: z.array(LedgerEvidenceEvent).min(1).max(64),
});
export type LedgerEvidenceBatch = z.infer<typeof LedgerEvidenceBatch>;

export const LedgerTokens = z.object({ input: int, output: int, cacheRead: int, cacheWrite: int });
export type LedgerTokens = z.infer<typeof LedgerTokens>;

export const LedgerTotals = z.object({
  attentionMs: int,
  estimatedAttentionMs: int,
  bridgedMs: int,
  watchingMs: int,
  agentMs: int,
  agentWallMs: int,
  modelMs: int,
  unattendedAgentMs: int,
  contendedWaitMs: int,
  awayWaitMs: int,
  apiCostUsd: z.number(),
  subscriptionCostUsd: z.number(),
  tokens: LedgerTokens,
  runs: int,
  sessions: int,
  /** Part of agentMs that plugin-declared background work added. Absent from older coordinators. */
  backgroundAgentMs: int.optional(),
  /** The same by the name the plugin gave its work. Absent from older coordinators. */
  backgroundAgentMsBySource: z.record(z.string(), int).optional(),
});
export type LedgerTotals = z.infer<typeof LedgerTotals>;

export const LedgerSummary = z.object({
  paramsVersion: z.number().int(),
  generatedAt: Iso,
  coverage: z.object({
    reportingHostIds: z.array(z.string()),
    measuredVisits: int,
    estimatedVisits: int,
  }),
  totals: LedgerTotals,
  previous: LedgerTotals,
  groups: z.array(z.object({ key: z.string(), totals: LedgerTotals })),
  buckets: z.array(
    z.object({
      from: Iso,
      to: Iso,
      attentionMs: z.record(z.string(), int),
      estimatedAttentionMs: z.record(z.string(), int),
      agentMs: int,
      /** Agent time per project, for highlighting one project against the total. */
      agentMsByGroup: z.record(z.string(), int),
      /** Time at least one agent was running, overlaps counted once. Absent from older coordinators. */
      agentWallMs: int.optional(),
      /** Part of agentMs that plugin-declared background work added. Absent from older coordinators. */
      backgroundAgentMs: int.optional(),
      /** The same per project. Absent from older coordinators. */
      agentWallMsByGroup: z.record(z.string(), int).optional(),
      contendedWaitMs: int,
      apiCostUsd: z.number(),
      costByModel: z.record(z.string(), z.number()),
      /** API-equivalent cost per thinking level (`unknown` where none was recorded). Absent from older coordinators. */
      costByEffort: z.record(z.string(), z.number()).optional(),
      /** API-equivalent cost per project key. Absent from older coordinators. */
      costByGroup: z.record(z.string(), z.number()).optional(),
      /** Tokens of calls started in the bucket. Absent from older coordinators. */
      tokens: LedgerTokens.optional(),
      /** Total tokens (all four kinds) per project key. Absent from older coordinators. */
      tokensByGroup: z.record(z.string(), int).optional(),
      /** Total tokens per `provider/model`. Absent from older coordinators. */
      tokensByModel: z.record(z.string(), int).optional(),
    }),
  ),
  mix: z.object({
    composingMs: int,
    reviewingMs: int,
    decidingMs: int,
    watchingMs: int,
    estimatedMs: int,
  }),
  sittings: z.object({ count: int, medianMs: int }),
  visits: z.object({ count: int, medianMs: int, sessions: int }),
  switchesPerHour: z.number(),
  models: z.array(
    z.object({
      provider: z.string(),
      model: z.string(),
      apiCostUsd: z.number(),
      tokens: LedgerTokens,
    }),
  ),
  /** Cost per model and thinking level. Absent from older coordinators. */
  modelEfforts: z
    .array(
      z.object({
        provider: z.string(),
        model: z.string(),
        thinking: z.string(),
        apiCostUsd: z.number(),
        calls: int,
        tokens: LedgerTokens,
      }),
    )
    .optional(),
  subscription: z.array(
    z.object({
      provider: z.string(),
      monthlyFeeUsd: z.number(),
      periodFeeUsd: z.number(),
      allocatedUsd: z.number(),
    }),
  ),
});
export type LedgerSummary = z.infer<typeof LedgerSummary>;

export const LedgerVisit = z.object({
  id: z.string(),
  sessionKey: z.string(),
  from: Iso,
  to: Iso,
  confidence: z.enum(["measured", "estimated"]),
  endedBy: z.enum(["focus_out", "idle", "switch", "prompt"]),
  source: z.enum(["terminal", "web", "client", "prompt"]),
  composingMs: int,
  reviewingMs: int,
  decidingMs: int,
  watchingMs: int,
  inputs: int,
});
export type LedgerVisit = z.infer<typeof LedgerVisit>;

export const LedgerLane = z.object({
  sessionKey: z.string(),
  sessionId: z.string().nullable(),
  title: z.string(),
  projectId: z.string().nullable(),
  hostId: z.string(),
  subagent: z.boolean(),
  segments: z.array(
    z.object({
      state: z.enum(["run", "awaiting", "blocked", "machine", "parked", "work"]),
      from: Iso,
      to: Iso,
    }),
  ),
  /**
   * Agent load: how many agents ran at once in this session (the larger of its turn and its
   * declared background work). Absent from older coordinators.
   */
  load: z.array(z.object({ from: Iso, to: Iso, agents: int, background: int })).optional(),
  attentionMs: int,
  agentMs: int,
  contendedWaitMs: int,
  apiCostUsd: z.number(),
  runs: int,
  visits: int,
});
export type LedgerLane = z.infer<typeof LedgerLane>;

export const LedgerTimeline = z.object({
  from: Iso,
  to: Iso,
  sittings: z.array(z.object({ from: Iso, to: Iso })),
  bridges: z.array(z.object({ from: Iso, to: Iso, projectId: z.string().nullable() })),
  visits: z.array(LedgerVisit),
  lanes: z.array(LedgerLane),
});
export type LedgerTimeline = z.infer<typeof LedgerTimeline>;

export const LedgerSessionRow = z.object({
  sessionKey: z.string(),
  sessionId: z.string().nullable(),
  title: z.string(),
  projectId: z.string().nullable(),
  hostId: z.string(),
  subagent: z.boolean(),
  visits: int,
  attentionMs: int,
  estimatedAttentionMs: int,
  agentMs: int,
  contendedWaitMs: int,
  awayWaitMs: int,
  apiCostUsd: z.number(),
  /** Absent from older coordinators. */
  tokens: LedgerTokens.optional(),
  /** Part of agentMs that plugin-declared background work added. Absent from older coordinators. */
  backgroundAgentMs: int.optional(),
  backgroundAgentMsBySource: z.record(z.string(), int).optional(),
  firstAt: Iso,
  lastAt: Iso,
});
export type LedgerSessionRow = z.infer<typeof LedgerSessionRow>;

export const LedgerSessions = z.object({ sessions: z.array(LedgerSessionRow) });
export type LedgerSessions = z.infer<typeof LedgerSessions>;

/** Upper edges of the return-time histogram; the last bucket is "1 h and over". */
export const LEDGER_HISTOGRAM_EDGES_MS = [30000, 60000, 120000, 300000, 900000, 3600000];

export const LedgerWaiting = z.object({
  totals: z.object({
    contendedMs: int,
    awayMs: int,
    medianReturnMs: int,
    p90ReturnMs: int,
    medianBlockedMs: int,
    utilization: z.number(),
    cacheCostUsd: z.number(),
    cacheReturns: int,
    abandoned: int,
    open: int,
  }),
  queue: z.array(z.object({ at: Iso, depth: int })),
  buckets: z.array(z.object({ from: Iso, to: Iso, contendedMs: int, awayMs: int, maxDepth: int })),
  histogram: z.object({ edgesMs: z.array(int), blocked: z.array(int), awaiting: z.array(int) }),
  displacement: z.object({
    keys: z.array(z.string()),
    matrix: z.array(z.array(int)),
    between: z.array(int),
  }),
});
export type LedgerWaiting = z.infer<typeof LedgerWaiting>;

export const LedgerSettings = z.object({
  planFees: z.record(z.string().min(1).max(60), z.number().min(0).max(100000)),
});
export type LedgerSettings = z.infer<typeof LedgerSettings>;

/** The settings as read: the fees, and every provider there is usage for, to set a fee on. */
export const LedgerSettingsView = LedgerSettings.extend({ providers: z.array(z.string()) });
export type LedgerSettingsView = z.infer<typeof LedgerSettingsView>;

/**
 * What a forecast can say about one limit. Only `runs_out` and `likely_to_last` are estimates;
 * the others say why there is none.
 */
export const QuotaForecastState = z.enum([
  "limit_reached",
  "runs_out",
  "likely_to_last",
  /** Enough readings, and none of them higher than the one before. */
  "no_recent_burn",
  /** Fewer than three readings, or less than half an hour of them. */
  "collecting",
  "reset_unknown",
  "stale",
  /** The reset has passed and no reading came after it. */
  "awaiting_reset",
]);
export type QuotaForecastState = z.infer<typeof QuotaForecastState>;

export const QuotaForecastWindow = z.object({
  key: z.string(),
  label: z.string(),
  usedPct: z.number(),
  /** Milliseconds since the epoch, as are the other times here. */
  observedAt: int,
  resetAt: int.nullable(),
  /** Percentage points per hour, when there are enough readings to say. */
  ratePerHour: z.number().nullable(),
  exhaustsAt: int.nullable(),
  state: QuotaForecastState,
});
export type QuotaForecastWindow = z.infer<typeof QuotaForecastWindow>;

export const QuotaAccount = z.object({
  id: z.string(),
  provider: z.string(),
  source: z.string(),
  /** Hosts that reported it. */
  hostIds: z.array(z.string()).min(1),
  /** `verified`: the provider named the account; `linked`: you said these hosts share it. */
  identity: z.enum(["verified", "linked", "unverified"]),
  windows: z.array(QuotaForecastWindow),
});
export type QuotaAccount = z.infer<typeof QuotaAccount>;

/** Hosts that you say use one account of a provider that does not name it. */
export const QuotaLinkGroup = z.strictObject({
  provider: z.string().min(1).max(40),
  source: z.string().min(1).max(40),
  hostIds: z.array(z.string().min(1).max(200)).min(2).max(50),
});
export type QuotaLinkGroup = z.infer<typeof QuotaLinkGroup>;

export const QuotaForecast = z.object({
  generatedAt: int,
  /** The links these accounts were grouped by; send it back to change them. */
  revision: z.string(),
  /** Every link, also of hosts that report nothing now. */
  links: z.array(QuotaLinkGroup),
  accounts: z.array(QuotaAccount),
});
export type QuotaForecast = z.infer<typeof QuotaForecast>;

/** Replaces every link. */
export const QuotaLinksBody = z.strictObject({
  revision: z.string().max(64),
  groups: z.array(QuotaLinkGroup).max(100),
});
export type QuotaLinksBody = z.infer<typeof QuotaLinksBody>;
