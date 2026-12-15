import { z } from "zod";

/**
 * Automations that work through items: an automation's target (where), source (what work),
 * recipe (how each item runs), requested delivery (how far) and limits (how much), and the
 * project's delivery profile (how far unattended work may go there). See docs/automations.md.
 */

const Id = z.string().min(1);
const Iso = z.string();
export const Hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);
/** The end of a span may be midnight at the end of the day. */
export const Hhmm24 = z.union([Hhmm, z.literal("24:00")]);
const Label = z.string().min(1).max(100);

// ---- automation parts ------------------------------------------------------------------

export const AutomationTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("project") }),
  z.object({ kind: z.literal("projects"), projectIds: z.array(Id).min(1).max(50) }),
  z.object({ kind: z.literal("scope"), scopeId: Id }),
]);
export type AutomationTarget = z.infer<typeof AutomationTarget>;

/**
 * Where a watched source starts: `now` holds what already matched when the automation was enabled
 * for your review; `all` takes it on too.
 */
export const SourceSince = z.enum(["now", "all"]);
export type SourceSince = z.infer<typeof SourceSince>;

export const IssuesSource = z
  .object({
    kind: z.literal("issues"),
    /** Issue statuses (repository status, else board column) that opt an issue in. */
    statuses: z.array(z.string().min(1).max(200)).max(10).default([]),
    /** Also take open issues assigned to the connection's account. */
    assigned: z.boolean().default(false),
    /** When not empty, an issue needs one of these labels. */
    labels: z.array(Label).max(20).default([]),
    /** An issue with any of these labels is held. */
    skipLabels: z.array(Label).max(20).default([]),
    pollMinutes: z.number().int().min(5).max(1440).default(15),
    since: SourceSince.default("now"),
  })
  .refine((s) => s.statuses.length > 0 || s.assigned || s.labels.length > 0, {
    message: "Choose what opts an issue in: a status, a label, or issues assigned to you",
    path: ["statuses"],
  });
export type IssuesSource = z.infer<typeof IssuesSource>;

/** Your open pull requests in the target projects: existing work the automation takes over. */
export const BranchesSource = z.object({
  kind: z.literal("branches"),
  pollMinutes: z.number().int().min(5).max(1440).default(15),
  since: SourceSince.default("all"),
});
export type BranchesSource = z.infer<typeof BranchesSource>;

export const AutomationSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("template") }),
  IssuesSource,
  BranchesSource,
]);
export type AutomationSource = z.infer<typeof AutomationSource>;

/** One of each kind at most; a task you write stands alone. */
export const AutomationSources = z
  .array(AutomationSource)
  .min(1)
  .max(3)
  .refine((list) => new Set(list.map((s) => s.kind)).size === list.length, {
    message: "Use each kind of source once",
  })
  .refine((list) => list.length === 1 || list.every((s) => s.kind !== "template"), {
    message: "A task you write cannot be combined with other sources",
  });
export type AutomationSources = z.infer<typeof AutomationSources>;

/** The stages an item's work can go through, in its own workspace. */
export const ItemStage = z.enum(["prompt", "assess", "implement", "fix", "deliver", "refresh"]);
export type ItemStage = z.infer<typeof ItemStage>;

/** Before a stage starts: go on by itself, or wait for you. */
export const GateMode = z.enum(["auto", "ask"]);
export type GateMode = z.infer<typeof GateMode>;
export const AutomationGates = z.partialRecord(ItemStage, GateMode);
export type AutomationGates = z.infer<typeof AutomationGates>;

/** What happens on an item when something about its work changes. */
export const AutomationReactions = z.object({
  /** Its base (or the branch it is stacked on) moved. */
  baseMoved: z.enum(["rebase", "off"]),
  /** Its checks fail (after an update from its base, or on the pushed commit). */
  checksFailed: z.enum(["fix", "off"]),
});
export type AutomationReactions = z.infer<typeof AutomationReactions>;

export const AutomationRecipe = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("prompt") }),
  z.object({ kind: z.literal("staged"), coordinate: z.boolean().optional() }),
]);
export type AutomationRecipe = z.infer<typeof AutomationRecipe>;

export const AutomationDeliver = z.enum(["commit", "push", "pr"]);
export type AutomationDeliver = z.infer<typeof AutomationDeliver>;

/** Days of the week, 0 = Sunday to 6 = Saturday, in the allowed hours' time zone. */
export const Weekday = z.number().int().min(0).max(6);

/** One stretch of the day, optionally only on some days of the week. */
export const HoursSpan = z
  .object({
    /**
     * The days the span may start on (a span across midnight belongs to the day it starts).
     * Absent: every day.
     */
    days: z.array(Weekday).min(1).max(7).optional(),
    start: Hhmm,
    end: Hhmm24,
  })
  .refine((s) => s.start !== s.end, { message: "Start and end must differ", path: ["end"] });
export type HoursSpan = z.infer<typeof HoursSpan>;

/**
 * Hours stored before spans existed were one span: `{ start, end, timezone, days? }`. Read them
 * as `{ timezone, spans: [that span] }`; anything else passes through for the schema to judge.
 */
export function legacyHours(v: unknown): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  const h = v as Record<string, unknown>;
  if ("spans" in h || !("start" in h) || !("end" in h)) return v;
  const { timezone, start, end, days } = h;
  return { timezone, spans: [{ ...(days === undefined ? {} : { days }), start, end }] };
}

/** A time zone and the stretches of the week that count, for allowed hours and publish hours. */
export const Hours = z.preprocess(
  legacyHours,
  z.object({
    timezone: z.string().min(1).max(64),
    spans: z.array(HoursSpan).min(1).max(14),
  }),
);
export type Hours = z.infer<typeof Hours>;

export const ActiveHours = Hours;
export type ActiveHours = Hours;

export const AutomationLimits = z.object({
  maxConcurrent: z.number().int().min(1).max(8).nullable(),
  maxStartsPerDay: z.number().int().min(1).max(100).nullable(),
  maxAwaitingReview: z.number().int().min(1).max(50).nullable(),
  maxCostUsdPerDay: z.number().positive().nullable(),
  activeHours: ActiveHours.nullable(),
});
export type AutomationLimits = z.infer<typeof AutomationLimits>;

export interface AutomationWork {
  target: AutomationTarget;
  sources: AutomationSource[];
  recipe: AutomationRecipe;
  deliver: AutomationDeliver;
  limits: AutomationLimits;
  gates: AutomationGates;
  reactions: AutomationReactions;
}

export const AUTOMATION_WORK_DEFAULTS: AutomationWork = {
  target: { kind: "project" },
  sources: [{ kind: "template" }],
  recipe: { kind: "prompt" },
  deliver: "commit",
  gates: {},
  reactions: { baseMoved: "off", checksFailed: "off" },
  limits: {
    maxConcurrent: null,
    maxStartsPerDay: null,
    maxAwaitingReview: null,
    maxCostUsdPerDay: null,
    activeHours: null,
  },
};

export interface AutomationWorkFields {
  target?: AutomationTarget | undefined;
  sources?: AutomationSource[] | undefined;
  recipe?: AutomationRecipe | undefined;
  deliver?: AutomationDeliver | undefined;
  limits?: Partial<AutomationLimits> | undefined;
  gates?: AutomationGates | undefined;
  reactions?: Partial<AutomationReactions> | undefined;
}

/** An automation's work parts with defaults filled (stored automations lack them). */
export function automationWork(a: AutomationWorkFields): AutomationWork {
  const d = AUTOMATION_WORK_DEFAULTS;
  const l = a.limits ?? {};
  const deliver = a.deliver ?? d.deliver;
  // An automation that publishes keeps what it published current, unless told otherwise.
  const publishes = deliver !== "commit";
  return {
    target: a.target ?? d.target,
    sources: a.sources?.length ? a.sources : d.sources,
    recipe: a.recipe ?? d.recipe,
    deliver,
    gates: a.gates ?? {},
    reactions: {
      baseMoved: a.reactions?.baseMoved ?? (publishes ? "rebase" : "off"),
      checksFailed: a.reactions?.checksFailed ?? (publishes ? "fix" : "off"),
    },
    limits: {
      maxConcurrent: l.maxConcurrent ?? null,
      maxStartsPerDay: l.maxStartsPerDay ?? null,
      maxAwaitingReview: l.maxAwaitingReview ?? null,
      maxCostUsdPerDay: l.maxCostUsdPerDay ?? null,
      activeHours: hoursOf(l.activeHours),
    },
  };
}

/** Stored hours (possibly the one-span shape from before spans) as `Hours`, or null. */
export function hoursOf(raw: unknown): Hours | null {
  if (raw === null || raw === undefined) return null;
  const parsed = Hours.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Whether an automation works through items (any work part differs from its default). */
export function usesItems(a: AutomationWorkFields): boolean {
  const w = automationWork(a);
  return (
    w.target.kind !== "project" ||
    w.sources.length !== 1 ||
    w.sources[0]!.kind !== "template" ||
    w.recipe.kind !== "prompt" ||
    w.deliver !== "commit" ||
    Object.values(w.limits).some((v) => v !== null) ||
    // A gate you answered "Always" to stays a gate setting ("auto"): the automation's kind
    // does not change under its queued items.
    Object.keys(w.gates).length > 0 ||
    w.reactions.baseMoved !== "off" ||
    w.reactions.checksFailed !== "off"
  );
}

// ---- project delivery profile -----------------------------------------------------------

export const DeliveryCeiling = z.enum(["plan", "commit", "push", "pr"]);
export type DeliveryCeiling = z.infer<typeof DeliveryCeiling>;
export const DELIVERY_CEILINGS = DeliveryCeiling.options;
export const DELIVERY_CEILING_LABELS: Record<DeliveryCeiling, string> = {
  plan: "Plan only",
  commit: "Commit locally",
  push: "Push the branch",
  pr: "Open a pull request",
};
export const DELIVER_LABELS: Record<AutomationDeliver, string> = {
  commit: "Stop at local commits",
  push: "Push the branch",
  pr: "Open a pull request",
};

const BranchTemplate = z
  .string()
  .min(1)
  .max(200)
  .refine((t) => t.includes("{number}") || t.includes("{slug}"), {
    message: "Use {number} or {slug} in the branch name",
  });
const PreviewUrl = z
  .string()
  .max(500)
  .refine((u) => u.startsWith("https://") || u.startsWith("http://"), {
    message: "The preview URL must start with https:// or http://",
  });

export const deliveryFields = {
  ceiling: DeliveryCeiling,
  base: z.string().min(1).max(255).nullable(),
  branchTemplate: BranchTemplate,
  draft: z.boolean(),
  previewUrl: PreviewUrl.nullable(),
  protectedPaths: z.array(z.string().min(1).max(300)).max(50),
  /** Update a branch from its base at most this often, unless a conflict is predicted. */
  refreshEveryHours: z.number().int().min(1).max(168),
  /**
   * Unattended work does nothing visible on the git provider (push, pull request, update,
   * retarget) outside these hours. Null: any time its ceiling allows.
   */
  publishHours: Hours.nullable(),
};

export const ProjectDelivery = z.object({
  ceiling: deliveryFields.ceiling.default("commit"),
  base: deliveryFields.base.default(null),
  branchTemplate: deliveryFields.branchTemplate.default("{number}-{slug}"),
  draft: deliveryFields.draft.default(true),
  previewUrl: deliveryFields.previewUrl.default(null),
  protectedPaths: deliveryFields.protectedPaths.default([]),
  refreshEveryHours: deliveryFields.refreshEveryHours.default(6),
  publishHours: deliveryFields.publishHours.default(null),
});
export type ProjectDelivery = z.infer<typeof ProjectDelivery>;
export const ProjectDeliveryPatch = z.object(deliveryFields).partial().strict();
export type ProjectDeliveryPatch = z.infer<typeof ProjectDeliveryPatch>;

/** A project's delivery profile with defaults filled. */
export function deliveryOf(p: { delivery?: unknown }): ProjectDelivery {
  const parsed = ProjectDelivery.safeParse(p.delivery ?? {});
  return parsed.success ? parsed.data : ProjectDelivery.parse({});
}

const LEVEL_ORDER: DeliveryCeiling[] = ["plan", "commit", "push", "pr"];

/** How far an item may go: the lower of what the automation asks and the project allows. */
export function effectiveLevel(
  deliver: AutomationDeliver,
  ceiling: DeliveryCeiling,
): DeliveryCeiling {
  if (ceiling === "plan") return "plan";
  return LEVEL_ORDER.indexOf(deliver) <= LEVEL_ORDER.indexOf(ceiling) ? deliver : ceiling;
}

/** A title as a branch slug: lowercase words joined by `-`, at most 40 characters. */
export function issueSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}

/** Fill `{number}` and `{slug}` of a branch template; throws on an invalid branch name. */
export function renderWorkBranch(
  template: string,
  issue: { number: number; title: string },
): string {
  const branch = template
    .replaceAll("{number}", String(issue.number))
    .replaceAll("{slug}", issueSlug(issue.title) || String(issue.number))
    .replace(/-{2,}/g, "-");
  if (
    !/^[A-Za-z0-9._/-]{1,200}$/.test(branch) ||
    branch.includes("..") ||
    branch.startsWith("-") ||
    branch.startsWith("/") ||
    branch.endsWith("/") ||
    branch.endsWith(".lock")
  ) {
    throw new Error("Invalid branch name");
  }
  return branch;
}

/** Fill `{branch}` and `{slug}` of a preview URL template. */
export function renderPreviewUrl(template: string, branch: string): string {
  const slug = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return template.replaceAll("{branch}", branch).replaceAll("{slug}", slug);
}

// ---- items ------------------------------------------------------------------------------

export const AutomationItemState = z.enum([
  "queued",
  "running",
  "delivering",
  "refreshing",
  "gated",
  "waiting",
  "prepared",
  "needs_you",
  "committed",
  "pushed",
  "pr_open",
  "held",
  "no_change",
  "failed",
  "merged",
  "accepted",
  "rejected",
]);
export type AutomationItemState = z.infer<typeof AutomationItemState>;

export const AutomationItemGroup = z.enum([
  "ready",
  "needs_you",
  "in_progress",
  "held",
  "nothing",
  "failed",
  "landed",
]);
export type AutomationItemGroup = z.infer<typeof AutomationItemGroup>;

export const ITEM_GROUP: Record<AutomationItemState, AutomationItemGroup> = {
  queued: "in_progress",
  running: "in_progress",
  delivering: "in_progress",
  refreshing: "in_progress",
  gated: "needs_you",
  waiting: "needs_you",
  prepared: "needs_you",
  needs_you: "needs_you",
  committed: "ready",
  pushed: "ready",
  pr_open: "ready",
  held: "held",
  no_change: "nothing",
  failed: "failed",
  merged: "landed",
  accepted: "landed",
  rejected: "landed",
};

export const ITEM_LABEL: Record<AutomationItemState, string> = {
  queued: "Waiting to start",
  running: "Working",
  delivering: "Publishing",
  refreshing: "Updating from its base",
  gated: "Waiting for your go-ahead",
  waiting: "Waiting for your answer",
  prepared: "Plan ready",
  needs_you: "Needs you",
  committed: "Committed locally",
  pushed: "Branch pushed",
  pr_open: "Pull request open",
  held: "Held",
  no_change: "Nothing to change",
  failed: "Failed",
  merged: "Merged",
  accepted: "Accepted",
  rejected: "Closed without merging",
};

export const STAGE_LABEL: Record<ItemStage, string> = {
  prompt: "Working",
  assess: "Reading the issue",
  implement: "Implementing",
  fix: "Fixing checks",
  deliver: "Publishing",
  refresh: "Updating from its base",
};

/** What a gate before each stage asks. */
export const GATE_LABEL: Record<ItemStage, string> = {
  prompt: "Start it",
  assess: "Start it",
  implement: "Implement it",
  fix: "Fix the checks",
  deliver: "Publish it",
  refresh: "Update it from its base",
};

/** The group an item shows under: one that needs you stays visible as such whatever its state. */
export function itemGroup(item: {
  state: AutomationItemState;
  blocked?: unknown;
}): AutomationItemGroup {
  return item.blocked ? "needs_you" : ITEM_GROUP[item.state];
}

/** Terminal states: the item is finished and its key may be tried again (see the retry rule). */
export const TERMINAL_ITEM_STATES: readonly AutomationItemState[] = [
  "no_change",
  "failed",
  "merged",
  "accepted",
  "rejected",
];

export const AutomationHoldCode = z.enum([
  "skip_label",
  "retry_blocked",
  "description_unavailable",
  "not_code",
  "plan_only",
  "auto_start_off",
  "no_checkout",
  "branch_conflict",
  "backlog",
  /** You skipped it at its start; it starts when you release it. */
  "skipped",
  /** Work on it exists elsewhere (a branch, a session, a pull request that is not this item's). */
  "exists",
  /** Its project is no longer one of the automation's. */
  "out_of_target",
]);
export type AutomationHoldCode = z.infer<typeof AutomationHoldCode>;

export const AutomationWaitCode = z.enum([
  "concurrency",
  "daily_cap",
  "review_backlog",
  "cost_cap",
  "outside_hours",
  "outside_publish_hours",
  "host_offline",
  "dispatch_paused",
  "stacked",
  "proposed",
]);
export type AutomationWaitCode = z.infer<typeof AutomationWaitCode>;

export const IssueRef = z.object({
  nodeId: Id,
  repository: z.string().min(1),
  number: z.number().int().positive(),
  title: z.string().max(1000),
  url: z.string(),
});
export type IssueRef = z.infer<typeof IssueRef>;

export const ItemSubject = z.discriminatedUnion("kind", [
  IssueRef.extend({ kind: z.literal("issue"), also: z.array(IssueRef).max(5) }),
  z.object({ kind: z.literal("project") }),
  /** Existing work taken over: a branch, usually with its pull request. */
  z.object({ kind: z.literal("branch"), branch: z.string().min(1) }),
]);
export type ItemSubject = z.infer<typeof ItemSubject>;

/** Something that happened to an item's work, which a reaction may answer with a stage. */
export const ItemEvent = z.enum(["base_moved", "checks_failed"]);
export type ItemEvent = z.infer<typeof ItemEvent>;

/** Why an open item needs you although its work stands (its state is kept). */
export const ItemBlockCode = z.enum([
  "conflict",
  "diverged",
  "checks_failed",
  "fix_failed",
  /** Publishing it would publish a change to one of the project's protected paths. */
  "protected",
]);
export type ItemBlockCode = z.infer<typeof ItemBlockCode>;

/** What the agent said about a plan it assessed: shown on a review page, never parsed for readiness. */
export const AssessmentBrief = z.object({
  change: z.string(),
  defaults: z.string(),
  blockers: z.string(),
  followUp: z.string(),
  /** The path the agent recommends, in plain words. */
  recommendation: z.string().max(240).optional(),
  /** Checks still to run (before merging, or evidence needed before any safe work). */
  verification: z.string().max(240).optional(),
  /** The one choice that needs your judgment, with the agent's recommended answer. */
  question: z
    .object({
      text: z.string().min(1).max(200),
      choices: z.array(z.string().min(1).max(60)).min(2).max(4),
      recommended: z.number().int().min(0).max(3),
    })
    .nullable()
    .optional(),
});
export type AssessmentBrief = z.infer<typeof AssessmentBrief>;

/** An assessed plan waiting for you: blocked on an answer, awaiting approval, or a plan only. */
export const AssessmentReview = z.object({
  itemId: Id,
  taskId: Id,
  runId: Id,
  sessionId: Id,
  decisionId: Id.nullable(),
  status: z.enum(["blocked", "approval", "prepared"]),
  brief: AssessmentBrief.nullable(),
  /** The plan as written, without PiFi's marker lines. */
  plan: z.string().nullable(),
  /** Why a reply cannot be sent now (null: it can). */
  replyUnavailable: z.string().nullable(),
});
export type AssessmentReview = z.infer<typeof AssessmentReview>;

/** Guidance for another assessment of the same plan. It never approves implementation. */
export const ReviseAssessment = z
  .object({
    runId: Id,
    decisionId: Id.nullable(),
    feedback: z.string().trim().min(1).max(4000),
  })
  .strict();
export type ReviseAssessment = z.infer<typeof ReviseAssessment>;

/** What an assessment left you: a choice to make, or evidence it waits for. */
export const AssessmentDisposition = z.enum(["choice", "verification"]);
export type AssessmentDisposition = z.infer<typeof AssessmentDisposition>;

/**
 * Why a planning pass took the issues it took: what started it, the source's rules then, which
 * issues matched and why the others did not go in. Recorded once, when the pass is admitted.
 */
export const BatchSelection = z.object({
  at: Iso,
  trigger: z.enum(["manual", "watch"]),
  occurrenceId: Id.optional(),
  requestedAt: Iso.optional(),
  automationName: z.string().max(200),
  projectName: z.string().max(200),
  rules: z.object({
    assigned: z.boolean(),
    statuses: z.array(z.string().max(200)).max(10),
    labels: z.array(z.string().max(200)).max(20),
    skipLabels: z.array(z.string().max(200)).max(20),
    since: SourceSince,
  }),
  /** Distinct open issues the source matched in what was scanned. */
  matchedCount: z.number().int().min(0),
  included: z
    .array(
      z.object({
        nodeId: Id,
        number: z.number().int().positive(),
        matchedBy: z.array(z.string().max(200)).max(10),
      }),
    )
    .max(20),
  excluded: z
    .array(
      z.object({
        number: z.number().int().positive(),
        reason: z.string().max(200),
        until: Iso.optional(),
      }),
    )
    .max(50),
  /** All exclusions, also those past the 50 listed. */
  excludedCount: z.number().int().min(0),
  /** False when the scan stopped before reading every matching issue. */
  complete: z.boolean(),
  maxAwaitingReview: z.number().int().nullable(),
  maxConcurrent: z.number().int().nullable(),
});
export type BatchSelection = z.infer<typeof BatchSelection>;

/** A manual start of the queue lets what was queued then start outside the allowed hours, for a while. */
export const ManualStart = z.object({ occurrenceId: Id, until: Iso });
export type ManualStart = z.infer<typeof ManualStart>;

export const CombineItems = z.object({ from: Id }).strict();
export type CombineItems = z.infer<typeof CombineItems>;

export const CoordinationPlanning = z.object({
  phase: z.literal("planning"),
  refreshed: z.boolean(),
  failedRunId: Id.optional(),
  candidates: z
    .array(
      z.object({
        id: Id,
        number: z.number().int().positive(),
        nodeId: Id,
        digest: z.string().regex(/^[0-9a-f]{64}$/),
      }),
    )
    .min(2)
    .max(20),
});
export type CoordinationPlanning = z.infer<typeof CoordinationPlanning>;

export const AutomationCoordination = z.discriminatedUnion("phase", [
  CoordinationPlanning,
  z.object({
    phase: z.literal("grouped"),
    seedId: Id,
    title: z.string().min(1).max(120),
    reason: z.string().min(1).max(300),
    after: z.array(Id).max(19),
  }),
]);
export type AutomationCoordination = z.infer<typeof AutomationCoordination>;

/** One proposed change of a coordinated plan, as applied: its item, issues, why, and what runs first. */
export const BatchPlanGroup = z.object({
  /** The item that carries this change (the seed's own group carries the seed's ID). */
  id: Id,
  issues: z.array(IssueRef).min(1).max(6),
  title: z.string().max(120),
  reason: z.string().max(300),
  /** The groups (item IDs) that must finish first. */
  after: z.array(Id).max(19),
});
export type BatchPlanGroup = z.infer<typeof BatchPlanGroup>;

/** What a planning pass decided, stored once on its seed when the partition is applied. */
export const BatchPlan = z.object({
  plannedAt: Iso,
  /** The planner's overview of the set; empty when it gave none usable. */
  summary: z.string().max(1200),
  groups: z.array(BatchPlanGroup).min(1).max(20),
});
export type BatchPlan = z.infer<typeof BatchPlan>;

export const AutomationItem = z.object({
  id: Id,
  automationId: Id,
  key: z.string().min(1),
  attempt: z.number().int().min(1),
  projectId: Id,
  title: z.string(),
  subject: ItemSubject,
  coordination: AutomationCoordination.nullable().optional(),
  /** On a coordination seed: the plan as applied. */
  batchPlan: BatchPlan.optional(),
  /** On a coordination seed: its unstarted changes were discarded at this time. */
  batchDiscardedAt: Iso.optional(),
  /** On a coordination seed (or lone coordinated item): why its issues were selected. */
  selection: BatchSelection.optional(),
  /** What its assessment left you, when it is not an ordinary plan. */
  assessmentDisposition: AssessmentDisposition.optional(),
  /** The evidence an assessment waits for (with disposition `verification`). */
  verification: z.string().max(240).optional(),
  /** Set by Run now on a coordinated automation: this item may start outside the allowed hours until `until`. */
  manualStart: ManualStart.nullable().optional(),
  /** A revised assessment is running after you replied; its result is never delivered directly. */
  revisionRequested: z.boolean().optional(),
  state: AutomationItemState,
  stage: ItemStage.nullable(),
  level: DeliveryCeiling,
  reached: z.enum(["none", "plan", "commit", "push", "pr"]),
  declaredBranch: z.string().nullable(),
  /** Other keys this item answers to (its branch, the issues its pull request closes). */
  aliases: z.array(z.string()).default([]),
  /** Keys taken into this item by you or a confirmed proposal: a source does not split them off. */
  combined: z.array(z.string()).default([]),
  /** The item or branch this one is stacked on; null means the project's base. */
  parent: z
    .object({ itemId: Id.nullable(), branch: z.string().min(1) })
    .nullable()
    .default(null),
  /** The tip of its base (or parent) its branch was last built on. */
  baseHead: z.string().nullable().default(null),
  /** Waiting for your decision before `gateStage` (state `gated`): its open decision request. */
  decisionId: Id.nullable().default(null),
  gateStage: ItemStage.nullable().default(null),
  /** Events waiting for the workspace to be free (or for the project's update interval). */
  pending: z
    .array(
      z.object({
        event: ItemEvent,
        since: Iso,
        message: z.string().nullable(),
        /** When it waits for a time (the project's update interval): that time. */
        until: Iso.nullable().default(null),
      }),
    )
    .default([]),
  /** The work stands, but it needs you (a conflict with its base, checks that stay red). */
  blocked: z
    .object({ code: ItemBlockCode, message: z.string(), files: z.array(z.string()).max(50) })
    .nullable()
    .default(null),
  /** The state to return to after an update or a fix. */
  resumeState: AutomationItemState.nullable().default(null),
  /** The branch head before an update in flight, restored if the update cannot finish. */
  restoreHead: z.string().nullable().default(null),
  refreshedAt: Iso.nullable().default(null),
  /** Fix attempts for the current head. */
  fixes: z.number().int().min(0).default(0),
  /** The assess stage proposes taking these issues into this item, for you to confirm. */
  proposal: z
    .object({ combine: z.array(IssueRef).max(5), reason: z.string().max(1000) })
    .nullable()
    .default(null),
  hold: z.object({ code: AutomationHoldCode, message: z.string() }).nullable(),
  waitReason: z.object({ code: AutomationWaitCode, message: z.string() }).nullable(),
  note: z.string().nullable(),
  occurrenceId: Id.nullable(),
  taskId: Id.nullable(),
  sessionId: Id.nullable(),
  hostId: Id.nullable(),
  branch: z.string().nullable(),
  base: z.string().nullable(),
  head: z.string().nullable(),
  pullRequest: z
    .object({ number: z.number().int().positive(), url: z.string(), draft: z.boolean() })
    .nullable(),
  previewUrl: z.string().nullable(),
  checks: z
    .object({
      state: z.enum(["pending", "pass", "fail", "none"]),
      total: z.number().int().min(0),
      failing: z.number().int().min(0),
      url: z.string().nullable(),
      checkedAt: Iso.nullable(),
    })
    .nullable(),
  costUsd: z.number().nullable(),
  startedAt: Iso.nullable(),
  endedAt: Iso.nullable(),
  createdAt: Iso,
  updatedAt: Iso,
});
export type AutomationItem = z.infer<typeof AutomationItem>;

export const AutomationItemView = AutomationItem.extend({
  automationName: z.string(),
  projectName: z.string(),
});
export type AutomationItemView = z.infer<typeof AutomationItemView>;

export const AutomationBatchPhase = z.enum([
  "planning",
  "active",
  "waiting",
  "finished",
  "discarded",
]);
export type AutomationBatchPhase = z.infer<typeof AutomationBatchPhase>;

/** One planning pass for one project: its seed's ID, its scope and how far its changes got. */
export const AutomationBatchSummary = z.object({
  /** The seed item's ID (or a lone coordinated item's own ID). */
  id: Id,
  automationId: Id,
  projectId: Id,
  automationName: z.string(),
  projectName: z.string(),
  startedAt: Iso,
  updatedAt: Iso,
  phase: AutomationBatchPhase,
  issueCount: z.number().int().min(0),
  /** Proposed changes (groups); 0 while planning. */
  changeCount: z.number().int().min(0),
  /** Changes whose assessment produced a result. */
  assessedCount: z.number().int().min(0),
  /** Changes not started yet (no task). */
  queuedCount: z.number().int().min(0),
  /** Changes working now. */
  runningCount: z.number().int().min(0),
  sessionCount: z.number().int().min(0),
  workspaceCount: z.number().int().min(0),
  memberIds: z.array(Id),
  taskIds: z.array(Id),
  sessionIds: z.array(Id),
  decisionIds: z.array(Id),
  /** What started it, when recorded. */
  startKind: z.enum(["manual", "watch"]).optional(),
});
export type AutomationBatchSummary = z.infer<typeof AutomationBatchSummary>;

export const AutomationBatchGroup = BatchPlanGroup.extend({
  /** The live item carrying this change; null when it is no longer in the batch. */
  item: AutomationItem.nullable(),
  /** Its managed, nonarchived workspace, once its session has one. */
  workspaceId: Id.nullable(),
  assessed: z.boolean(),
});
export type AutomationBatchGroup = z.infer<typeof AutomationBatchGroup>;

export const AutomationBatch = AutomationBatchSummary.extend({
  summary: z.string(),
  groups: z.array(AutomationBatchGroup),
  /** Why these issues, when recorded (runs before it was recorded have none). */
  selection: BatchSelection.optional(),
  /**
   * Runs without a recorded selection: earlier attempts of this automation in the project still
   * inside their retry gap when this run started. History, not proof they matched the source then.
   */
  priorCooldowns: z
    .array(z.object({ number: z.number().int().positive(), until: Iso }))
    .max(50)
    .optional(),
});
export type AutomationBatch = z.infer<typeof AutomationBatch>;

/** Discard a disabled automation's unstarted changes of a finished plan: exactly these items. */
export const DiscardQueuedBatch = z.object({ memberIds: z.array(Id).min(1).max(20) }).strict();
export type DiscardQueuedBatch = z.infer<typeof DiscardQueuedBatch>;

export const AutomationActivity = z.object({
  items: z.array(AutomationItemView),
  errors: z.array(
    z.object({
      automationId: Id,
      automationName: z.string(),
      projectId: Id,
      projectName: z.string(),
      message: z.string(),
      at: Iso,
    }),
  ),
});
export type AutomationActivity = z.infer<typeof AutomationActivity>;

export const AutomationsSettings = z.object({
  maxConcurrent: z.number().int().min(1).max(16),
});
export type AutomationsSettings = z.infer<typeof AutomationsSettings>;
export const UpdateAutomationsSettings = AutomationsSettings.partial().strict();
export type UpdateAutomationsSettings = z.infer<typeof UpdateAutomationsSettings>;

export const PreviewItem = z.object({
  projectId: Id,
  projectName: z.string(),
  title: z.string(),
  state: z.enum(["would_start", "held", "tracked"]),
  message: z.string().nullable(),
});
export type PreviewItem = z.infer<typeof PreviewItem>;
