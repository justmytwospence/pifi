import { z } from "zod";

/**
 * Automations that work through items: an automation's target (where), source (what work),
 * recipe (how each item runs), requested delivery (how far) and limits (how much), and the
 * project's delivery profile (how far unattended work may go there). See docs/automations.md.
 */

const Id = z.string().min(1);
const Iso = z.string();
const Hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);
const Label = z.string().min(1).max(100);

// ---- automation parts ------------------------------------------------------------------

export const AutomationTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("project") }),
  z.object({ kind: z.literal("projects"), projectIds: z.array(Id).min(1).max(50) }),
  z.object({ kind: z.literal("scope"), scopeId: Id }),
]);
export type AutomationTarget = z.infer<typeof AutomationTarget>;

export const IssuesSource = z
  .object({
    kind: z.literal("issues"),
    /** Issue statuses (repository status, else board column) that opt an issue in. */
    statuses: z.array(z.string().min(1).max(200)).max(10).default(["Todo"]),
    /** Also take open issues assigned to the connection's account. */
    assigned: z.boolean().default(false),
    /** When not empty, an issue needs one of these labels. */
    labels: z.array(Label).max(20).default([]),
    /** An issue with any of these labels is held. */
    skipLabels: z.array(Label).max(20).default([]),
    pollMinutes: z.number().int().min(5).max(1440).default(15),
  })
  .refine((s) => s.statuses.length > 0 || s.assigned, {
    message: "Choose a status that opts an issue in, or issues assigned to you",
    path: ["statuses"],
  });
export type IssuesSource = z.infer<typeof IssuesSource>;

export const AutomationSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("template") }),
  IssuesSource,
]);
export type AutomationSource = z.infer<typeof AutomationSource>;

export const AutomationRecipe = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("prompt") }),
  z.object({ kind: z.literal("staged") }),
]);
export type AutomationRecipe = z.infer<typeof AutomationRecipe>;

export const AutomationDeliver = z.enum(["commit", "push", "pr"]);
export type AutomationDeliver = z.infer<typeof AutomationDeliver>;

export const ActiveHours = z
  .object({ start: Hhmm, end: Hhmm, timezone: z.string().min(1).max(64) })
  .refine((h) => h.start !== h.end, { message: "Start and end must differ", path: ["end"] });
export type ActiveHours = z.infer<typeof ActiveHours>;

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
  source: AutomationSource;
  recipe: AutomationRecipe;
  deliver: AutomationDeliver;
  limits: AutomationLimits;
}

export const AUTOMATION_WORK_DEFAULTS: AutomationWork = {
  target: { kind: "project" },
  source: { kind: "template" },
  recipe: { kind: "prompt" },
  deliver: "commit",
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
  source?: AutomationSource | undefined;
  recipe?: AutomationRecipe | undefined;
  deliver?: AutomationDeliver | undefined;
  limits?: Partial<AutomationLimits> | undefined;
}

/** An automation's work parts with defaults filled (stored automations lack them). */
export function automationWork(a: AutomationWorkFields): AutomationWork {
  const d = AUTOMATION_WORK_DEFAULTS;
  const l = a.limits ?? {};
  return {
    target: a.target ?? d.target,
    source: a.source ?? d.source,
    recipe: a.recipe ?? d.recipe,
    deliver: a.deliver ?? d.deliver,
    limits: {
      maxConcurrent: l.maxConcurrent ?? null,
      maxStartsPerDay: l.maxStartsPerDay ?? null,
      maxAwaitingReview: l.maxAwaitingReview ?? null,
      maxCostUsdPerDay: l.maxCostUsdPerDay ?? null,
      activeHours: l.activeHours ?? null,
    },
  };
}

/** Whether an automation works through items (any work part differs from its default). */
export function usesItems(a: AutomationWorkFields): boolean {
  const w = automationWork(a);
  return (
    w.target.kind !== "project" ||
    w.source.kind !== "template" ||
    w.recipe.kind !== "prompt" ||
    w.deliver !== "commit" ||
    Object.values(w.limits).some((v) => v !== null)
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
};

export const ProjectDelivery = z.object({
  ceiling: deliveryFields.ceiling.default("commit"),
  base: deliveryFields.base.default(null),
  branchTemplate: deliveryFields.branchTemplate.default("{number}-{slug}"),
  draft: deliveryFields.draft.default(true),
  previewUrl: deliveryFields.previewUrl.default(null),
  protectedPaths: deliveryFields.protectedPaths.default([]),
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
  rejected: "landed",
};

export const ITEM_LABEL: Record<AutomationItemState, string> = {
  queued: "Waiting to start",
  running: "Working",
  delivering: "Publishing",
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
  rejected: "Closed without merging",
};

export const STAGE_LABEL = {
  prompt: "Working",
  assess: "Reading the issue",
  implement: "Implementing",
} as const;

/** Terminal states: the item is finished and its key may be tried again (see the retry rule). */
export const TERMINAL_ITEM_STATES: readonly AutomationItemState[] = [
  "no_change",
  "failed",
  "merged",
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
]);
export type AutomationHoldCode = z.infer<typeof AutomationHoldCode>;

export const AutomationWaitCode = z.enum([
  "concurrency",
  "daily_cap",
  "review_backlog",
  "cost_cap",
  "outside_hours",
  "host_offline",
  "dispatch_paused",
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
  IssueRef.extend({ kind: z.literal("issue"), also: z.array(IssueRef).max(2) }),
  z.object({ kind: z.literal("project") }),
]);
export type ItemSubject = z.infer<typeof ItemSubject>;

export const ItemStage = z.enum(["prompt", "assess", "implement"]);
export type ItemStage = z.infer<typeof ItemStage>;

export const AutomationItem = z.object({
  id: Id,
  automationId: Id,
  key: z.string().min(1),
  attempt: z.number().int().min(1),
  projectId: Id,
  title: z.string(),
  subject: ItemSubject,
  state: AutomationItemState,
  stage: ItemStage.nullable(),
  level: DeliveryCeiling,
  reached: z.enum(["none", "plan", "commit", "push", "pr"]),
  declaredBranch: z.string().nullable(),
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
