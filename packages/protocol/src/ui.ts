import { z } from "zod";
import { PiFiError } from "./errors.js";

/** Portable UI components rendered by every client (web, mobile, terminal). */

export type Tone = "default" | "muted" | "success" | "warning" | "danger";
export type ActionTone = "default" | "primary" | "danger";

export interface ShowIf {
  field: string;
  values: string[];
}

export interface FieldOption {
  value: string;
  label: string;
  description?: string;
  preview?: string;
}

export type Field =
  | {
      kind: "select";
      name: string;
      label: string;
      options: FieldOption[];
      /** The option chosen when the form opens (its `value`); the order of `options` stays as given. */
      initial?: string;
      allowOther?: { label: string; placeholder?: string };
      showIf?: ShowIf;
    }
  | {
      kind: "multiselect";
      name: string;
      label: string;
      options: FieldOption[];
      allowOther?: { label: string; placeholder?: string };
      min?: number;
      max?: number;
      showIf?: ShowIf;
    }
  | {
      kind: "text";
      name: string;
      label: string;
      placeholder?: string;
      multiline?: boolean;
      prefill?: string;
      showIf?: ShowIf;
    };

export type UIRef =
  | { kind: "file"; path: string }
  | { kind: "session"; sessionId: string }
  | { kind: "task"; taskId: string }
  | { kind: "native_session"; hostId: string; sessionFile: string }
  /** `ui.nodes.v2`: an http(s) link, opened in a new tab. */
  | { kind: "url"; url: string };

/** `ui.nodes.v2`: one step of a checklist. */
export interface ChecklistItem {
  text: string;
  state: "todo" | "doing" | "done" | "skipped";
  note?: string;
}

/** `adapter.ui.v4`: what an action reports back; the client shows `message` as a toast. */
export interface ActionOutcome {
  /** At most 300 characters. */
  message?: string;
  tone?: "success" | "info" | "error";
}

/** `adapter.ui.v3`: what the client does after an action succeeded. */
export interface ActionEffects {
  /** Append this text to the session's composer draft. */
  insert?: string;
  /** Send `{ draft }` (the composer text) as the action's payload; clear the draft afterwards. */
  takeDraft?: boolean;
  /** Open this adapter's `session.panel` contribution (by id). */
  openPanel?: string;
}

/** `ui.nodes.v2`: one row of a `rows` node (a job, a subagent, a file). */
export interface UIRow {
  title: string;
  /** Short state word, such as "running" or "exit 1". */
  status?: string;
  tone?: Tone;
  /** Secondary text, such as an elapsed time. */
  meta?: string;
  /** What "Open" opens. */
  ref?: UIRef;
  /** `composer.footer.v1`: inline per-row action buttons dispatched to `onAction`. */
  actions?: ({
    id: string;
    label: string;
    tone?: ActionTone;
    disabled?: boolean;
  } & ActionEffects)[];
}

export type UINode =
  | { t: "text"; text: string; tone?: Tone }
  | { t: "markdown"; text: string }
  | { t: "code"; text: string; lang?: string }
  | { t: "diff"; patch: string }
  | { t: "list"; items: UINode[]; ordered?: boolean }
  | { t: "table"; columns: string[]; rows: string[][] }
  | { t: "section"; title?: string; collapsible?: boolean; open?: boolean; children: UINode[] }
  | { t: "tabs"; tabs: { id: string; label: string; children: UINode[] }[] }
  | { t: "progress"; label: string; value?: number; status?: "running" | "ok" | "error" }
  | { t: "ref"; ref: UIRef; label: string }
  | { t: "form"; formId: string; fields: Field[]; submitLabel: string; cancelLabel?: string }
  | {
      t: "confirm";
      message: string;
      confirmLabel: string;
      cancelLabel: string;
      destructive?: boolean;
    }
  | {
      t: "actions";
      label?: string;
      layout?: "row" | "segmented";
      actions: ({
        id: string;
        label: string;
        tone?: ActionTone;
        active?: boolean;
        disabled?: boolean;
      } & ActionEffects)[];
    }
  /** `ui.nodes.v2`. */
  | { t: "checklist"; items: ChecklistItem[] }
  | { t: "facts"; items: { label: string; value: string; mono?: boolean }[] }
  | { t: "rows"; rows: UIRow[] }
  | { t: "badge"; text: string; tone?: Tone }
  /** `adapter.ui.v3`: the tail of a log file on the host, polled while `live`. */
  | { t: "log"; path: string; live?: boolean };

const EffectsShape = {
  insert: z.string().min(1).max(16000).optional(),
  takeDraft: z.boolean().optional(),
  openPanel: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/)
    .optional(),
};

const ToneSchema = z.enum(["default", "muted", "success", "warning", "danger"]);
const ShowIfSchema = z.object({ field: z.string(), values: z.array(z.string()) });
const OptionSchema = z.object({
  value: z.string(),
  label: z.string(),
  description: z.string().optional(),
  preview: z.string().optional(),
});
const AllowOther = z.object({ label: z.string(), placeholder: z.string().optional() });

export const FieldSchema: z.ZodType<Field> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("select"),
    name: z.string(),
    label: z.string(),
    options: z.array(OptionSchema),
    initial: z.string().optional(),
    allowOther: AllowOther.optional(),
    showIf: ShowIfSchema.optional(),
  }),
  z.object({
    kind: z.literal("multiselect"),
    name: z.string(),
    label: z.string(),
    options: z.array(OptionSchema),
    allowOther: AllowOther.optional(),
    min: z.number().int().min(0).optional(),
    max: z.number().int().min(1).optional(),
    showIf: ShowIfSchema.optional(),
  }),
  z.object({
    kind: z.literal("text"),
    name: z.string(),
    label: z.string(),
    placeholder: z.string().optional(),
    multiline: z.boolean().optional(),
    prefill: z.string().optional(),
    showIf: ShowIfSchema.optional(),
  }),
]);

const RefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("file"), path: z.string() }),
  z.object({ kind: z.literal("session"), sessionId: z.string() }),
  z.object({ kind: z.literal("task"), taskId: z.string() }),
  z.object({ kind: z.literal("native_session"), hostId: z.string(), sessionFile: z.string() }),
  z.object({
    kind: z.literal("url"),
    url: z
      .string()
      .max(2000)
      .regex(/^https?:\/\/[^\s]+$/i, "must be an http(s) URL"),
  }),
]);

export const UINodeSchema: z.ZodType<UINode> = z.lazy(() =>
  z.discriminatedUnion("t", [
    z.object({ t: z.literal("text"), text: z.string(), tone: ToneSchema.optional() }),
    z.object({ t: z.literal("markdown"), text: z.string() }),
    z.object({ t: z.literal("code"), text: z.string(), lang: z.string().optional() }),
    z.object({ t: z.literal("diff"), patch: z.string() }),
    z.object({
      t: z.literal("list"),
      items: z.array(UINodeSchema),
      ordered: z.boolean().optional(),
    }),
    z.object({
      t: z.literal("table"),
      columns: z.array(z.string()),
      rows: z.array(z.array(z.string())),
    }),
    z.object({
      t: z.literal("section"),
      title: z.string().optional(),
      collapsible: z.boolean().optional(),
      open: z.boolean().optional(),
      children: z.array(UINodeSchema),
    }),
    z.object({
      t: z.literal("tabs"),
      tabs: z.array(
        z.object({ id: z.string(), label: z.string(), children: z.array(UINodeSchema) }),
      ),
    }),
    z.object({
      t: z.literal("progress"),
      label: z.string(),
      value: z.number().min(0).max(1).optional(),
      status: z.enum(["running", "ok", "error"]).optional(),
    }),
    z.object({ t: z.literal("ref"), ref: RefSchema, label: z.string() }),
    z.object({
      t: z.literal("form"),
      formId: z.string(),
      fields: z.array(FieldSchema),
      submitLabel: z.string(),
      cancelLabel: z.string().optional(),
    }),
    z.object({
      t: z.literal("confirm"),
      message: z.string(),
      confirmLabel: z.string(),
      cancelLabel: z.string(),
      destructive: z.boolean().optional(),
    }),
    z.object({
      t: z.literal("actions"),
      label: z.string().min(1).max(80).optional(),
      layout: z.enum(["row", "segmented"]).optional(),
      actions: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          tone: z.enum(["default", "primary", "danger"]).optional(),
          active: z.boolean().optional(),
          disabled: z.boolean().optional(),
          ...EffectsShape,
        }),
      ),
    }),
    z.object({
      t: z.literal("checklist"),
      items: z.array(
        z.object({
          text: z.string(),
          state: z.enum(["todo", "doing", "done", "skipped"]),
          note: z.string().optional(),
        }),
      ),
    }),
    z.object({
      t: z.literal("facts"),
      items: z.array(
        z.object({ label: z.string(), value: z.string(), mono: z.boolean().optional() }),
      ),
    }),
    z.object({
      t: z.literal("rows"),
      rows: z.array(
        z.object({
          title: z.string(),
          status: z.string().optional(),
          tone: ToneSchema.optional(),
          meta: z.string().optional(),
          ref: RefSchema.optional(),
          actions: z
            .array(
              z.object({
                id: z.string().min(1).max(200),
                label: z.string().min(1).max(60),
                tone: z.enum(["default", "primary", "danger"]).optional(),
                disabled: z.boolean().optional(),
                ...EffectsShape,
              }),
            )
            .max(4)
            .optional(),
        }),
      ),
    }),
    z.object({ t: z.literal("badge"), text: z.string(), tone: ToneSchema.optional() }),
    z.object({
      t: z.literal("log"),
      path: z.string().min(1).max(4096).startsWith("/"),
      live: z.boolean().optional(),
    }),
  ]),
) as z.ZodType<UINode>;

export const UI_MAX_DEPTH = 12;
export const UI_MAX_NODES = 2000;

function children(node: UINode): UINode[] {
  switch (node.t) {
    case "list":
      return node.items;
    case "section":
      return node.children;
    case "tabs":
      return node.tabs.flatMap((tab) => tab.children);
    default:
      return [];
  }
}

/** Parse and bound a UI tree. Throws PiFiError(ui_tree_too_large) past the limits. */
export function validateUINode(input: unknown): UINode {
  const node = UINodeSchema.parse(input);
  let count = 0;
  const walk = (n: UINode, depth: number) => {
    count++;
    if (depth > UI_MAX_DEPTH) {
      throw new PiFiError("ui_tree_too_large", `UI tree deeper than ${UI_MAX_DEPTH}`);
    }
    if (count > UI_MAX_NODES) {
      throw new PiFiError("ui_tree_too_large", `UI tree has more than ${UI_MAX_NODES} nodes`);
    }
    for (const c of children(n)) walk(c, depth + 1);
  };
  walk(node, 1);
  return node;
}

const CHECK_MARK = { todo: "[ ]", doing: "[~]", done: "[x]", skipped: "[-]" } as const;

/**
 * The same tree for a reader without `ui.nodes.v2`: a checklist becomes a list, facts a table,
 * rows a list, a badge text, and a URL its label and address. Returns the input when nothing in
 * it is new.
 */
export function downgradeUINode(node: UINode): UINode {
  const all = (nodes: UINode[]): UINode[] => {
    const out = nodes.map(downgradeUINode);
    return out.some((n, i) => n !== nodes[i]) ? out : nodes;
  };
  const text = (t: string, tone?: Tone): UINode =>
    tone && tone !== "default" ? { t: "text", text: t, tone } : { t: "text", text: t };
  switch (node.t) {
    case "checklist":
      return {
        t: "list",
        items: node.items.map((i) =>
          text(`${CHECK_MARK[i.state]} ${i.text}${i.note ? ` (${i.note})` : ""}`),
        ),
      };
    case "facts":
      return {
        t: "table",
        columns: ["Field", "Value"],
        rows: node.items.map((i) => [i.label, i.value]),
      };
    case "rows":
      return {
        t: "list",
        items: node.rows.map((r) =>
          text([r.title, r.status, r.meta].filter(Boolean).join(" · "), r.tone),
        ),
      };
    case "badge":
      return text(node.text, node.tone);
    case "actions": {
      const hasNew =
        node.label !== undefined ||
        node.layout !== undefined ||
        node.actions.some((a) => a.active !== undefined || a.disabled !== undefined);
      if (!hasNew) return node;
      return {
        t: "actions",
        actions: node.actions.map(({ id, label, tone }) =>
          tone !== undefined ? { id, label, tone } : { id, label },
        ),
      };
    }
    case "ref":
      return node.ref.kind === "url"
        ? text(node.label ? `${node.label}: ${node.ref.url}` : node.ref.url)
        : node;
    case "list": {
      const items = all(node.items);
      return items === node.items ? node : { ...node, items };
    }
    case "section": {
      const children = all(node.children);
      if (children === node.children && node.open === undefined) return node;
      const { open: _open, ...rest } = node;
      return { ...rest, children };
    }
    case "tabs": {
      let changed = false;
      const tabs = node.tabs.map((tab) => {
        const children = all(tab.children);
        if (children === tab.children) return tab;
        changed = true;
        return { ...tab, children };
      });
      return changed ? { ...node, tabs } : node;
    }
    default:
      return node;
  }
}

/**
 * The same tree for a reader without `adapter.ui.v3`: a log becomes its path, actions that need
 * the client to insert or take the draft are dropped, and `openPanel` is removed. Returns the
 * input when nothing in it is new.
 */
export function downgradeV3UINode(node: UINode): UINode {
  const all = (nodes: UINode[]): UINode[] => {
    const out = nodes.map(downgradeV3UINode);
    return out.some((n, i) => n !== nodes[i]) ? out : nodes;
  };
  type Item = { insert?: string; takeDraft?: boolean; openPanel?: string };
  const keep = <T extends Item>(items: T[]): T[] | null => {
    if (
      !items.some(
        (a) => a.insert !== undefined || a.takeDraft !== undefined || a.openPanel !== undefined,
      )
    )
      return null;
    return items
      .filter((a) => a.insert === undefined && a.takeDraft === undefined)
      .map(({ openPanel: _o, ...rest }) => rest as unknown as T);
  };
  switch (node.t) {
    case "log":
      return { t: "text", text: `Log: ${node.path}`, tone: "muted" };
    case "actions": {
      const actions = keep(node.actions);
      if (!actions) return node;
      return actions.length ? { ...node, actions } : { t: "section", children: [] };
    }
    case "rows": {
      let changed = false;
      const rows = node.rows.map((row) => {
        const actions = row.actions ? keep(row.actions) : null;
        if (!actions) return row;
        changed = true;
        const { actions: _a, ...rest } = row;
        return actions.length ? { ...rest, actions } : rest;
      });
      return changed ? { ...node, rows } : node;
    }
    case "list": {
      const items = all(node.items);
      return items === node.items ? node : { ...node, items };
    }
    case "section": {
      const children = all(node.children);
      return children === node.children ? node : { ...node, children };
    }
    case "tabs": {
      let changed = false;
      const tabs = node.tabs.map((tab) => {
        const children = all(tab.children);
        if (children === tab.children) return tab;
        changed = true;
        return { ...tab, children };
      });
      return changed ? { ...node, tabs } : node;
    }
    default:
      return node;
  }
}

/** Whether a field with `showIf` is visible given current form values. */
export function isFieldVisible(
  field: Field,
  values: Record<string, FormValue | undefined>,
): boolean {
  if (!field.showIf) return true;
  const v = values[field.showIf.field];
  if (v === undefined) return false;
  if (typeof v === "string") return field.showIf.values.includes(v);
  if (Array.isArray(v)) return v.some((x) => field.showIf!.values.includes(x));
  return false;
}

export type FormValue = string | string[] | { other: string };
export const FormValueSchema: z.ZodType<FormValue> = z.union([
  z.string(),
  z.array(z.string()),
  z.object({ other: z.string() }),
]);

export const InteractionResponseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("form"), values: z.record(z.string(), FormValueSchema) }),
  z.object({ kind: z.literal("confirm"), confirmed: z.boolean() }),
  z.object({ kind: z.literal("action"), actionId: z.string() }),
  z.object({ kind: z.literal("cancel") }),
]);
export type InteractionResponse = z.infer<typeof InteractionResponseSchema>;

/** Small builders for adapters. */
export const ui = {
  text: (text: string, tone?: Tone): UINode =>
    tone ? { t: "text", text, tone } : { t: "text", text },
  markdown: (text: string): UINode => ({ t: "markdown", text }),
  code: (text: string, lang?: string): UINode =>
    lang ? { t: "code", text, lang } : { t: "code", text },
  diff: (patch: string): UINode => ({ t: "diff", patch }),
  list: (items: UINode[], ordered?: boolean): UINode => ({ t: "list", items, ordered }),
  table: (columns: string[], rows: string[][]): UINode => ({ t: "table", columns, rows }),
  section: (title: string | undefined, children: UINode[], collapsible?: boolean): UINode => ({
    t: "section",
    title,
    children,
    collapsible,
  }),
  progress: (label: string, value?: number, status?: "running" | "ok" | "error"): UINode => ({
    t: "progress",
    label,
    value,
    status,
  }),
  actions: (actions: { id: string; label: string; tone?: ActionTone }[]): UINode => ({
    t: "actions",
    actions,
  }),
  checklist: (items: ChecklistItem[]): UINode => ({ t: "checklist", items }),
  facts: (items: { label: string; value: string; mono?: boolean }[]): UINode => ({
    t: "facts",
    items,
  }),
  rows: (rows: UIRow[]): UINode => ({ t: "rows", rows }),
  badge: (text: string, tone?: Tone): UINode =>
    tone ? { t: "badge", text, tone } : { t: "badge", text },
  log: (path: string, live?: boolean): UINode =>
    live === undefined ? { t: "log", path } : { t: "log", path, live },
};
