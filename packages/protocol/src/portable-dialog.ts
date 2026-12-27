import { z } from "zod";
import { InteractionDisplay, InteractionKind } from "./entities.js";
import { PiFiError } from "./errors.js";
import {
  type Field,
  type FormValue,
  type InteractionResponse,
  isFieldVisible,
  type UINode,
  validateUINode,
} from "./ui.js";

declare const TextEncoder: { new (): { encode(input: string): Uint8Array } };

/**
 * A dialog an extension describes itself, so every client can draw it: the contract between
 * PiFi's Pi connector and the host. It has exactly one response control with inert context
 * around it, and the host checks each answer against it. Nothing here is stored as is, and
 * nothing here grants trust. Anything outside the contract is rejected, never truncated,
 * stripped or filled with a default.
 */
export interface PortableDialog {
  version: 1;
  title: string;
  kind: InteractionKind;
  display: InteractionDisplay;
  presentation: UINode;
  toolCallId?: string;
  /** A device sign-in: its private code is read separately, while the dialog is pending. */
  devicePrompt?: true;
}

export const PORTABLE_TITLE_MAX = 160;
export const PORTABLE_MAX_BYTES = 256 * 1024;

/** Deeper than any tree within `UI_MAX_DEPTH`; bounds the recursive parsing below. */
const JSON_MAX_DEPTH = 40;
const PROTOTYPE_KEYS = new Set(["__proto__", "prototype", "constructor"]);

const fail = (what: string, why: string): never => {
  throw new PiFiError("invalid_request", `Invalid ${what}: ${why}`);
};

/** A bounded, plain-JSON copy of untrusted input, without prototype keys. */
function boundedJson(raw: unknown, what: string): unknown {
  const stack: [unknown, number][] = [[raw, 0]];
  let count = 0;
  while (stack.length) {
    const [value, depth] = stack.pop()!;
    // Every JSON value takes at least a byte.
    if (++count > PORTABLE_MAX_BYTES) fail(what, "too large");
    if (depth > JSON_MAX_DEPTH) fail(what, "nested too deeply");
    if (value === null || typeof value === "string" || typeof value === "boolean") continue;
    if (typeof value === "number" && Number.isFinite(value)) continue;
    if (typeof value !== "object") fail(what, "not JSON");
    const object = value as object;
    const array = Array.isArray(object);
    const prototype = Object.getPrototypeOf(object);
    if (!array && prototype !== Object.prototype && prototype !== null) fail(what, "not JSON");
    for (const [key, child] of Object.entries(object)) {
      if (PROTOTYPE_KEYS.has(key)) fail(what, "a prototype key");
      // An absent property, as JSON writes it.
      if (child !== undefined || array) stack.push([child, depth + 1]);
    }
  }
  const json = JSON.stringify(raw);
  if (json === undefined) fail(what, "not JSON");
  if (new TextEncoder().encode(json).length > PORTABLE_MAX_BYTES) fail(what, "too large");
  return JSON.parse(json);
}

const Id = z
  .string()
  .refine((s) => s.trim() !== "" && !PROTOTYPE_KEYS.has(s), "an empty or reserved ID");
const Tone = z.enum(["default", "muted", "success", "warning", "danger"]);
const ShowIf = z.strictObject({ field: Id, values: z.array(z.string()).min(1) });
const Option = z.strictObject({
  value: Id,
  label: z.string(),
  description: z.string().optional(),
  preview: z.string().optional(),
});
const AllowOther = z.strictObject({ label: z.string(), placeholder: z.string().optional() });

const PortableField = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("select"),
    name: Id,
    label: z.string(),
    options: z.array(Option),
    initial: z.string().optional(),
    allowOther: AllowOther.optional(),
    showIf: ShowIf.optional(),
  }),
  z.strictObject({
    kind: z.literal("multiselect"),
    name: Id,
    label: z.string(),
    options: z.array(Option),
    allowOther: AllowOther.optional(),
    min: z.number().int().min(0).optional(),
    max: z.number().int().min(1).optional(),
    showIf: ShowIf.optional(),
  }),
  z.strictObject({
    kind: z.literal("text"),
    name: Id,
    label: z.string(),
    placeholder: z.string().optional(),
    multiline: z.boolean().optional(),
    prefill: z.string().optional(),
    showIf: ShowIf.optional(),
  }),
]);

/**
 * The nodes a portable dialog may hold, strictly: no unknown kinds or keys, so no log paths,
 * terminal frames, links, or client-side effects on actions.
 */
const PortableNode: z.ZodType<UINode> = z.lazy(() =>
  z.discriminatedUnion("t", [
    z.strictObject({ t: z.literal("text"), text: z.string(), tone: Tone.optional() }),
    z.strictObject({ t: z.literal("markdown"), text: z.string() }),
    z.strictObject({ t: z.literal("code"), text: z.string(), lang: z.string().optional() }),
    z.strictObject({ t: z.literal("diff"), patch: z.string() }),
    z.strictObject({
      t: z.literal("facts"),
      items: z.array(
        z.strictObject({ label: z.string(), value: z.string(), mono: z.boolean().optional() }),
      ),
    }),
    z.strictObject({
      t: z.literal("table"),
      columns: z.array(z.string()),
      rows: z.array(z.array(z.string())),
    }),
    z.strictObject({
      t: z.literal("list"),
      items: z.array(PortableNode),
      ordered: z.boolean().optional(),
    }),
    z.strictObject({
      t: z.literal("section"),
      title: z.string().optional(),
      collapsible: z.boolean().optional(),
      open: z.boolean().optional(),
      children: z.array(PortableNode),
    }),
    z.strictObject({
      t: z.literal("form"),
      formId: Id,
      fields: z.array(PortableField),
      submitLabel: z.string(),
      cancelLabel: z.string().optional(),
    }),
    z.strictObject({
      t: z.literal("confirm"),
      message: z.string(),
      confirmLabel: z.string(),
      cancelLabel: z.string(),
      destructive: z.boolean().optional(),
    }),
    z.strictObject({
      t: z.literal("actions"),
      label: z.string().min(1).max(80).optional(),
      layout: z.enum(["row", "segmented"]).optional(),
      actions: z
        .array(
          z.strictObject({
            id: Id,
            label: z.string(),
            tone: z.enum(["default", "primary", "danger"]).optional(),
            active: z.boolean().optional(),
            disabled: z.literal(false, "a disabled action").optional(),
          }),
        )
        .min(1),
    }),
  ]),
) as z.ZodType<UINode>;

const Dialog = z.strictObject({
  version: z.literal(1),
  title: z
    .string()
    .max(PORTABLE_TITLE_MAX)
    .refine((s) => s.trim() !== "", "a blank title"),
  kind: InteractionKind,
  display: InteractionDisplay,
  presentation: PortableNode,
  toolCallId: z.string().min(1).optional(),
  devicePrompt: z.literal(true).optional(),
});

type Control = Extract<UINode, { t: "form" | "confirm" | "actions" }>;

function controls(node: UINode): Control[] {
  switch (node.t) {
    case "form":
    case "confirm":
    case "actions":
      return [node];
    case "section":
      return node.children.flatMap(controls);
    case "list":
      return node.items.flatMap(controls);
    default:
      return [];
  }
}

const unique = (ids: string[]) => new Set(ids).size === ids.length;

/** Field names, options and conditions that cannot be answered unambiguously. */
function checkFields(fields: Field[]): void {
  const no = (why: string) => fail("portable dialog", why);
  const earlier = new Map<string, Field>();
  for (const field of fields) {
    if (earlier.has(field.name)) no("duplicate field names");
    if (field.showIf) {
      // Only an earlier field, so conditions can never form a cycle.
      const source =
        earlier.get(field.showIf.field) ?? no("a condition on a missing or later field");
      if (source.kind !== "text") {
        const values = new Set(source.options.map((o) => o.value));
        if (!field.showIf.values.every((v) => values.has(v))) no("a condition on a missing option");
      }
    }
    earlier.set(field.name, field);
    if (field.kind === "text") continue;
    const values = field.options.map((o) => o.value);
    if (!unique(values)) no("duplicate option values");
    const choices = values.length + (field.allowOther ? 1 : 0);
    if (choices === 0) no("a field with no choices");
    if (field.kind === "select") {
      if (field.initial !== undefined && !values.includes(field.initial)) no("a missing option");
    } else if ((field.min ?? 0) > Math.min(field.max ?? choices, choices)) {
      no("impossible choice counts");
    }
  }
}

/** Validate a producer's dialog. Throws PiFiError(invalid_request or ui_tree_too_large). */
export function parsePortableDialog(raw: unknown): PortableDialog {
  const parsed = Dialog.safeParse(boundedJson(raw, "portable dialog"));
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return fail("portable dialog", `${issue.path.join(".") || "dialog"}: ${issue.message}`);
  }
  const dialog = parsed.data;
  validateUINode(dialog.presentation);
  const found = controls(dialog.presentation);
  if (found.length !== 1) fail("portable dialog", "it needs exactly one response control");
  const control = found[0]!;
  if (control.t === "form") checkFields(control.fields);
  if (control.t === "actions" && !unique(control.actions.map((a) => a.id))) {
    fail("portable dialog", "duplicate action IDs");
  }
  return dialog;
}

const Answer = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("form"), values: z.record(z.string(), z.unknown()) }),
  z.strictObject({ kind: z.literal("confirm"), confirmed: z.boolean() }),
  z.strictObject({ kind: z.literal("action"), actionId: z.string() }),
  z.strictObject({ kind: z.literal("cancel") }),
]);
const Other = z.strictObject({ other: z.string() });

// Messages name fields, never what was answered.
function checkValue(field: Field, value: unknown): FormValue | undefined {
  const no = (why: string) => fail("answer", `${why} (${field.name})`);
  if (field.kind === "text") {
    if (value === undefined || typeof value === "string") return value;
    return no("not text");
  }
  const options = new Set(field.options.map((o) => o.value));
  if (field.kind === "select") {
    if (value === undefined) return no("a required choice is missing");
    if (typeof value === "string") return options.has(value) ? value : no("an unknown choice");
    const other = Other.safeParse(value);
    if (!field.allowOther || !other.success || !other.data.other.trim())
      return no("invalid choice");
    return other.data;
  }
  const parsed = z.array(z.string()).optional().safeParse(value);
  if (!parsed.success) return no("not a list of choices");
  const picks = parsed.data ?? [];
  if (!unique(picks)) no("a duplicate choice");
  // With `allowOther`, one entry may be free text.
  const free = picks.filter((v) => !options.has(v));
  if (free.length > (field.allowOther ? 1 : 0) || free.some((v) => !v.trim())) {
    no("an unknown choice");
  }
  if (picks.length < (field.min ?? 0)) no("too few choices");
  if (field.max !== undefined && picks.length > field.max) no("too many choices");
  return parsed.data;
}

/**
 * Check an answer against its dialog: a cancel, or exactly the declared response. A form takes
 * values for its visible fields only, returned in field order. Throws PiFiError(invalid_request).
 */
export function checkPortableAnswer(dialog: PortableDialog, raw: unknown): InteractionResponse {
  const parsed = Answer.safeParse(boundedJson(raw, "answer"));
  if (!parsed.success) return fail("answer", "not a response");
  const answer = parsed.data;
  if (answer.kind === "cancel") return answer;
  const control = controls(dialog.presentation)[0];
  if (control?.t === "confirm" && answer.kind === "confirm") return answer;
  if (control?.t === "actions" && answer.kind === "action") {
    if (control.actions.some((a) => a.id === answer.actionId && !a.disabled)) return answer;
    return fail("answer", "an unknown action");
  }
  if (control?.t !== "form" || answer.kind !== "form") {
    return fail("answer", "the wrong kind of response");
  }
  const values: Record<string, FormValue> = {};
  for (const field of control.fields) {
    // `values` holds visible fields only, so a hidden field cannot reveal another.
    if (!isFieldVisible(field, values)) continue;
    const given = Object.hasOwn(answer.values, field.name) ? answer.values[field.name] : undefined;
    const value = checkValue(field, given);
    if (value !== undefined) values[field.name] = value;
  }
  if (Object.keys(answer.values).some((name) => !Object.hasOwn(values, name))) {
    fail("answer", "a hidden or unknown field");
  }
  return { kind: "form", values };
}
