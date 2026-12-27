import { z } from "zod";
import { type UINode, validateUINode } from "./ui.js";

export const ContributionPlacement = z.enum([
  "sidebar.header",
  "sidebar.footer",
  "session.panel",
  "composer.pill",
  /** `adapter.trackers.v1`: a live summary above the input that opens its detail. */
  "composer.tracker",
  /** `composer.suggestions.v1`: an editable next-prompt or command suggestion in the composer. */
  "composer.suggestion",
  /** `adapter.trackers.v1`: a short word on the session's navigator row. */
  "session.badge",
  "palette.item",
  "slash.command",
  /** `adapter.ui.v3`: one action in the composer's + menu. */
  "composer.action",
  /** `adapter.ui.v4`: a key that runs one action. */
  "keyboard.shortcut",
  /** `adapter.ui.v6`: the session's Pi edits its prompt this way. */
  "composer.editor",
]);
export type ContributionPlacement = z.infer<typeof ContributionPlacement>;

/** `composer.editor`: how the session's Pi edits its prompt. */
export const ComposerEditor = z.object({ mode: z.enum(["vim"]) }).strict();
export type ComposerEditor = z.infer<typeof ComposerEditor>;

const Id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/);
const ActionId = z.string().min(1).max(200);
const Keywords = z.array(z.string().min(1).max(80)).max(20);
/** Coordinated footer placement tier (`composer.footer.v1`). */
export const TrackerRole = z.enum(["activity", "control", "metric"]);
export type TrackerRole = z.infer<typeof TrackerRole>;

/** Optional 1-tap inline action button beside a `composer.tracker` item (`composer.footer.v1`). */
export const TrackerQuickAction = z
  .object({
    id: ActionId,
    label: z.string().min(1).max(40),
    tone: z.enum(["default", "primary", "danger"]).optional(),
  })
  .strict();
export type TrackerQuickAction = z.infer<typeof TrackerQuickAction>;

/** `adapter.ui.v5`: a tracker's static colour. */
export const TrackerTone = z.enum(["neutral", "accent", "info", "success", "warning", "danger"]);
export type TrackerTone = z.infer<typeof TrackerTone>;
/** `adapter.ui.v5`: a named icon drawn before a tracker's text. */
export const TrackerIcon = z.enum([
  "hammer",
  "map",
  "message-circle",
  "list-checks",
  "shield",
  "zap",
  "eye",
  "bot",
  "terminal",
  "git-branch",
  "book-open",
  "clock",
]);
export type TrackerIcon = z.infer<typeof TrackerIcon>;

/** Contract and host feature: a tracker may carry the subscription windows it shows. */
export const QUOTA_WINDOWS_FEATURE = "quota.windows.v1";
const QuotaSlug = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,39}$/);
const QuotaText = z.string().min(1).max(80);
const EpochMs = z.number().int().nonnegative();
export const TrackerQuotaWindow = z
  .object({
    /** Stable within the account: which limit this is ("5h", "week", "model:x:week"). */
    key: QuotaText,
    label: QuotaText,
    usedPct: z.number().min(0).max(100),
    /** When the provider reported it, not when it was drawn. */
    observedAt: EpochMs,
    resetAt: EpochMs.optional(),
  })
  .strict();
export type TrackerQuotaWindow = z.infer<typeof TrackerQuotaWindow>;
/** `quota.windows.v1`: a plugin's readings of one account's subscription limits. */
export const TrackerQuota = z
  .object({
    provider: QuotaSlug,
    /** Which sign-in it was read with, such as "pi" or "claude-code". */
    source: QuotaSlug,
    /** Opaque, the same for one account on every host; absent when the provider names none. */
    accountKey: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    windows: z.array(TrackerQuotaWindow).min(1).max(16),
  })
  .strict();
export type TrackerQuota = z.infer<typeof TrackerQuota>;

/** What a `composer.tracker` shows beside its title. */
export const TrackerSummary = z
  .object({
    /** Progress or a count, such as "2/5" or "3". */
    count: z.string().min(1).max(32).optional(),
    status: z.enum(["idle", "running", "ok", "error", "attention"]).optional(),
    /** The step in progress, such as the current todo. */
    step: z.string().min(1).max(160).optional(),
    /** `composer.footer.v1`: placement tier coordinated by PiFi (default "activity"). */
    role: TrackerRole.optional(),
    /** `composer.footer.v1`: optional 1-tap inline action button beside the item. */
    quickAction: TrackerQuickAction.optional(),
    /** `adapter.ui.v3`: false = the chip opens nothing. */
    detail: z.boolean().optional(),
    /** `adapter.ui.v5`: a static colour for the chip. */
    tone: TrackerTone.optional(),
    /** `adapter.ui.v5`: an icon drawn before the chip's text. */
    icon: TrackerIcon.optional(),
    /** `quota.windows.v1`: the limits behind this tracker, for PiFi's forecasts. Never shown. */
    quota: TrackerQuota.optional(),
  })
  .strict();
export type TrackerSummary = z.infer<typeof TrackerSummary>;
/**
 * `composer.suggestions.v2`: the only terminal input a suggestion may carry. The plugin makes one
 * for each step of each offer and checks it on arrival. No key sends it, and it can hold no text.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape byte is the point
const SUGGESTION_SIGNAL = /^\x1b\[>7733;[0-9]{1,12}~$/;
export function isSuggestionSignal(value: unknown): value is string {
  return typeof value === "string" && SUGGESTION_SIGNAL.test(value);
}
const SuggestionSignal = z
  .string()
  .regex(SUGGESTION_SIGNAL, "Only a suggestion's own one-shot signal is allowed");

/** Editable prompt or command text offered by a `composer.suggestion` contribution. */
export const ComposerSuggestion = z
  .object({
    /** Exact text inserted into the composer when accepted (never auto-sent). */
    text: z.string().min(1).max(4000),
    /** Presentation hint (default "prompt"). */
    kind: z.enum(["prompt", "command"]).optional(),
    /** `composer.suggestions.v2`: puts the offered command in Pi's empty editor. Submits nothing. */
    accept: SuggestionSignal.optional(),
    /** `composer.suggestions.v2`: submits the accepted command while it is unchanged in the editor. */
    submit: SuggestionSignal.optional(),
  })
  .strict()
  .refine((s) => s.accept === undefined || s.submit === undefined, {
    message: "A suggestion is either to accept or to submit, not both",
  });
export type ComposerSuggestion = z.infer<typeof ComposerSuggestion>;
const Common = {
  placement: ContributionPlacement,
  order: z.number().int().min(-1000).max(1000).optional(),
  actionId: ActionId.optional(),
  tracker: TrackerSummary.optional(),
  suggestion: ComposerSuggestion.optional(),
  /** `composer.editor` only. */
  editor: ComposerEditor.optional(),
  /** `keyboard.shortcut` only: a lowercase Pi key id such as `shift+tab`, `alt+a` or `ctrl+s`. */
  keys: z
    .string()
    .regex(/^(?:(?:ctrl|alt|shift|meta)\+)*(?:[a-z0-9]|tab|enter|space|f\d{1,2}|[,./;'[\]-])$/)
    .optional(),
};
export const ContributionDescriptor = z
  .object({
    id: Id,
    ...Common,
    name: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,39}$/)
      .optional(),
    keywords: Keywords.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.placement === "slash.command" && (!v.name || !v.actionId)) {
      ctx.addIssue({ code: "custom", message: "Slash commands need name and actionId" });
    }
    if (v.placement === "palette.item" && !v.actionId) {
      ctx.addIssue({ code: "custom", message: "Palette items need actionId" });
    }
    if (v.placement !== "slash.command" && v.name !== undefined) {
      ctx.addIssue({ code: "custom", message: "Only slash commands have names" });
    }
    if (v.placement !== "palette.item" && v.keywords !== undefined) {
      ctx.addIssue({ code: "custom", message: "Only palette items have keywords" });
    }
    if (v.placement === "composer.pill" && v.actionId !== undefined) {
      ctx.addIssue({ code: "custom", message: "Composer pills are not interactive" });
    }
    if (v.placement === "composer.action" && v.actionId !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Composer actions dispatch their action's id",
      });
    }
    if (v.placement === "keyboard.shortcut") {
      if (v.actionId !== undefined)
        ctx.addIssue({ code: "custom", message: "Keyboard shortcuts dispatch their action's id" });
      if (v.keys === undefined)
        ctx.addIssue({ code: "custom", message: "Keyboard shortcuts need keys" });
    } else if (v.keys !== undefined) {
      ctx.addIssue({ code: "custom", message: "Only keyboard shortcuts have keys" });
    }
    if (v.placement === "composer.editor") {
      if (!v.editor) ctx.addIssue({ code: "custom", message: "Composer editors need editor" });
      if (v.actionId !== undefined)
        ctx.addIssue({ code: "custom", message: "Composer editors are not interactive" });
    } else if (v.editor !== undefined) {
      ctx.addIssue({ code: "custom", message: "Only composer editors have editor" });
    }
    if (v.placement === "session.badge" && v.actionId !== undefined) {
      ctx.addIssue({ code: "custom", message: "Session badges are not interactive" });
    }
    if (v.placement !== "composer.tracker" && v.tracker !== undefined) {
      ctx.addIssue({ code: "custom", message: "Only composer trackers have a tracker summary" });
    }
    if (v.placement === "composer.suggestion" && !v.suggestion) {
      ctx.addIssue({ code: "custom", message: "Composer suggestions require a suggestion" });
    }
    if (v.placement !== "composer.suggestion" && v.suggestion !== undefined) {
      ctx.addIssue({ code: "custom", message: "Only composer suggestions have a suggestion" });
    }
  });
export type ContributionDescriptor = z.infer<typeof ContributionDescriptor>;

const ContributionInput = z
  .object({
    ...Common,
    title: z.string().min(1).max(100),
    node: z.unknown(),
    mobileFallback: z.string().min(1).max(2000),
    state: z.unknown().optional(),
    name: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,39}$/)
      .optional(),
    keywords: Keywords.optional(),
  })
  .strict();
export type AdapterContribution = Omit<z.infer<typeof ContributionInput>, "node"> & {
  node: UINode;
};

export const SESSION_BADGE_MAX = 24;

/** Bound untrusted JSON before recursive Zod parsing; avoid cycles and pathological inputs. */
export function boundContributionJson(value: unknown, maxBytes = 256 * 1024): void {
  const stack: { value: unknown; depth: number; leave?: boolean }[] = [{ value, depth: 0 }];
  const ancestors = new Set<object>();
  let count = 0;
  let characterCount = 0;
  while (stack.length) {
    const { value: v, depth, leave } = stack.pop()!;
    if (leave) {
      ancestors.delete(v as object);
      continue;
    }
    if (++count > 20_000 || depth > 32) throw new Error("Contribution exceeds complexity limit");
    if (typeof v === "string") {
      characterCount += v.length;
      if (characterCount > maxBytes) throw new Error("Contribution exceeds size limit");
    }
    if (v === null || typeof v === "string" || typeof v === "boolean") continue;
    if (typeof v === "number" && Number.isFinite(v)) continue;
    if (!v || typeof v !== "object") throw new Error("Contribution contains a non-JSON value");
    if (ancestors.has(v)) throw new Error("Contribution contains a cycle");
    ancestors.add(v);
    stack.push({ value: v, depth, leave: true });
    if (Array.isArray(v)) {
      for (const child of v) stack.push({ value: child, depth: depth + 1 });
    } else {
      if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) {
        throw new Error("Contribution contains a non-plain object");
      }
      for (const [key, child] of Object.entries(v)) {
        characterCount += key.length;
        if (characterCount > maxBytes) throw new Error("Contribution exceeds size limit");
        stack.push({ value: child, depth: depth + 1 });
      }
    }
  }
  const json = JSON.stringify(value);
  let bytes = 0;
  for (const char of json) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > maxBytes) throw new Error("Contribution exceeds size limit");
  }
}

function hasInteractive(node: UINode): boolean {
  if (node.t === "form" || node.t === "confirm") return true;
  if (node.t === "section") return node.children.some(hasInteractive);
  if (node.t === "list") return node.items.some(hasInteractive);
  if (node.t === "tabs") return node.tabs.some((t) => t.children.some(hasInteractive));
  return false;
}

export function validateContribution(
  id: string,
  input: unknown,
): {
  descriptor: ContributionDescriptor;
  title: string;
  node: UINode;
  mobileFallback: string;
  state?: unknown;
} {
  Id.parse(id);
  boundContributionJson(input);
  const parsed = ContributionInput.parse(input);
  const node = validateUINode(parsed.node);
  const { title, mobileFallback, state, node: _node, ...meta } = parsed;
  const descriptor = ContributionDescriptor.parse({ ...meta, id });
  if (descriptor.placement === "slash.command" && node.t !== "form") {
    throw new Error("Slash command content must be a form");
  }
  if (descriptor.placement === "composer.pill" && node.t !== "text" && node.t !== "progress") {
    throw new Error("Composer pill content must be text or progress");
  }
  if (descriptor.placement === "composer.suggestion" && node.t !== "text" && node.t !== "code") {
    throw new Error("Composer suggestion content must be text or code");
  }
  if (
    descriptor.placement === "keyboard.shortcut" &&
    !(node.t === "actions" && node.actions.length === 1)
  ) {
    throw new Error("A keyboard shortcut is one actions node with one action");
  }
  if (descriptor.placement === "composer.editor" && node.t !== "text") {
    throw new Error("Composer editor content must be text");
  }
  if (
    descriptor.placement === "composer.action" &&
    !(node.t === "actions" && node.actions.length === 1)
  ) {
    throw new Error("A composer action is one actions node with one action");
  }
  if (descriptor.placement === "session.badge") {
    if (node.t !== "text" && node.t !== "badge") {
      throw new Error("Session badge content must be text or a badge");
    }
    if (node.text.length === 0 || node.text.length > SESSION_BADGE_MAX) {
      throw new Error(`Session badge text must be 1 to ${SESSION_BADGE_MAX} characters`);
    }
  }
  if (descriptor.placement !== "session.panel" && state !== undefined) {
    throw new Error("Only session panels accept renderer state");
  }
  if (state !== undefined) boundContributionJson(state, 64 * 1024);
  if (hasInteractive(node) && !descriptor.actionId) {
    throw new Error("Interactive content requires actionId");
  }
  return { descriptor, title, node, mobileFallback, ...(state === undefined ? {} : { state }) };
}

export function validateContributionCard(node: unknown): UINode {
  boundContributionJson(node);
  const checked = validateUINode(node);
  if (hasInteractive(checked)) throw new Error("Timeline cards cannot contain forms or confirms");
  return checked;
}

export function contributionSlot(id: string): string {
  return `@slot/${Id.parse(id)}`;
}

export function contributionKey(adapterId: string, id: string): string {
  return JSON.stringify([adapterId, Id.parse(id)]);
}

/** One line that says what a tracker says: its title, count and current step. */
export function trackerText(title: string, tracker: TrackerSummary | undefined): string {
  const head = tracker?.count ? `${title} ${tracker.count}` : title;
  return tracker?.step ? `${head} · ${tracker.step}` : head;
}
