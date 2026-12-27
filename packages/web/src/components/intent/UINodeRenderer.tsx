import type { ActionEffects, UINode, UIRef } from "@pifi/protocol";
import {
  Check,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleSlash,
  CircleX,
  ExternalLink,
  FileCode,
  LoaderCircle,
} from "lucide-react";
import { useId, useState } from "react";
import { cn } from "../../lib/cn";
import { Button } from "../ui/Button";
import { HorizontalOverflow } from "../ui/HorizontalOverflow";
import { PropRow } from "../ui/PropertyGrid";
import { Spinner } from "../ui/Spinner";
import { TabPanel, Tabs } from "../ui/Tabs";
import { TextLink } from "../ui/TextLink";
import { CodeBlock } from "./CodeBlock";
import { ConfirmRenderer } from "./ConfirmRenderer";
import { IntentContext, type IntentHandlers, useIntent } from "./context";
import { DiffView } from "./DiffView";
import { FormRenderer } from "./FormRenderer";
import { LogView } from "./LogView";
import { Markdown } from "./Markdown";

export interface UINodeRendererProps extends IntentHandlers {
  node: UINode;
  className?: string;
}

/**
 * Renders a portable UINode tree. Interactive nodes (form, confirm, actions)
 * respond through the handlers given here (or an enclosing IntentContext).
 */
export function UINodeRenderer({ node, className, ...handlers }: UINodeRendererProps) {
  const parent = useIntent();
  const hasOwn = Object.values(handlers).some((v) => v !== undefined);
  const content = (
    <div className={cn("flex min-w-0 flex-col gap-3", className)}>
      <NodeView node={node} />
    </div>
  );
  if (!hasOwn) return content;
  return (
    <IntentContext.Provider value={{ ...parent, ...stripUndefined(handlers) }}>
      {content}
    </IntentContext.Provider>
  );
}

/** The effects an action asks of the client, or nothing at all. */
function effectsOf(a: ActionEffects): ActionEffects | undefined {
  const { insert, takeDraft, openPanel } = a;
  if (insert === undefined && takeDraft === undefined && openPanel === undefined) return undefined;
  return {
    ...(insert !== undefined ? { insert } : {}),
    ...(takeDraft !== undefined ? { takeDraft } : {}),
    ...(openPanel !== undefined ? { openPanel } : {}),
  };
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const TONE_TEXT = {
  default: "text-text",
  muted: "text-muted",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
} as const;

export function NodeView({ node }: { node: UINode }) {
  switch (node.t) {
    case "text":
      return (
        <p
          className={cn(
            "text-sm break-words whitespace-pre-wrap",
            TONE_TEXT[node.tone ?? "default"],
          )}
        >
          {node.text}
        </p>
      );
    case "markdown":
      return <Markdown text={node.text} />;
    case "code":
      return <CodeBlock text={node.text} lang={node.lang} maxHeight="24rem" />;
    case "diff":
      return <DiffView patch={node.patch} />;
    case "list":
      return <ListView node={node} />;
    case "table":
      return (
        <HorizontalOverflow label="Table" className="overflow-clip rounded-md border border-border">
          <table className="w-full border-collapse text-sm [&_td]:min-w-20 [&_th]:min-w-20">
            <thead className="bg-surface-2">
              <tr>
                {node.columns.map((c, i) => (
                  <th
                    // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional
                    key={i}
                    scope="col"
                    className="border-b border-border px-3 py-1.5 text-left font-medium"
                  >
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {node.rows.map((r, ri) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
                <tr key={ri} className="border-b border-border last:border-b-0">
                  {r.map((cell, ci) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
                    <td key={ci} className="px-3 py-1.5 align-top break-words">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </HorizontalOverflow>
      );
    case "section":
      return <SectionView node={node} />;
    case "tabs":
      return <TabsView node={node} />;
    case "progress":
      return <ProgressView node={node} />;
    case "ref":
      return <RefView refValue={node.ref} label={node.label} />;
    case "form":
      return <FormRenderer node={node} />;
    case "confirm":
      return <ConfirmRenderer node={node} />;
    case "actions":
      return <ActionsView node={node} />;
    case "checklist":
      return <ChecklistView node={node} />;
    case "facts":
      return (
        <dl className="flex min-w-0 flex-col">
          {node.items.map((item, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: facts are positional
            <PropRow compact key={i} label={item.label}>
              <span
                className={cn("whitespace-pre-wrap", item.mono && "font-mono text-xs leading-5")}
              >
                {item.value}
              </span>
            </PropRow>
          ))}
        </dl>
      );
    case "rows":
      return <RowsView node={node} />;
    case "badge":
      return <BadgeView text={node.text} tone={node.tone} />;
    case "log":
      return <LogView path={node.path} live={node.live === true} />;
    default:
      return null;
  }
}

function Children({ nodes }: { nodes: UINode[] }) {
  return (
    <>
      {nodes.map((n, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: UINode trees have no ids
        <NodeView key={i} node={n} />
      ))}
    </>
  );
}

function ListView({ node }: { node: Extract<UINode, { t: "list" }> }) {
  const Tag = node.ordered ? "ol" : "ul";
  return (
    <Tag
      className={cn(
        "flex flex-col gap-1.5 pl-5 text-sm",
        node.ordered ? "list-decimal" : "list-disc",
      )}
    >
      {node.items.map((item, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: list items are positional
        <li key={i} className="min-w-0">
          <div className="flex min-w-0 flex-col gap-2">
            <NodeView node={item} />
          </div>
        </li>
      ))}
    </Tag>
  );
}

function SectionView({ node }: { node: Extract<UINode, { t: "section" }> }) {
  if (node.collapsible) {
    return (
      <details className="group min-w-0" open={node.open !== false}>
        <summary className="tap flex cursor-pointer list-none items-center gap-1.5 py-1 text-sm font-medium [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden
            className="size-4 shrink-0 transition-transform group-open:rotate-90"
          />
          {node.title ?? "Details"}
        </summary>
        <div className="flex min-w-0 flex-col gap-3 border-l border-border pl-3 ml-2 mt-1">
          <Children nodes={node.children} />
        </div>
      </details>
    );
  }
  // A segmented control and the muted line after it read as one group: the line is its caption.
  const groups = captionGroups(node.children);
  const captioned = groups.some((g) => g.length > 1);
  return (
    <section className={cn("flex min-w-0 flex-col", captioned ? "gap-4" : "gap-2")}>
      {node.title && <h3 className="text-sm font-semibold">{node.title}</h3>}
      {groups.map((g, i) =>
        g.length === 1 ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: UINode trees have no ids
          <NodeView key={i} node={g[0]!} />
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: UINode trees have no ids
          <div key={i} className="flex min-w-0 flex-col gap-1.5">
            <NodeView node={g[0]!} />
            <p className="px-0.5 text-subhead leading-snug text-muted">
              {(g[1] as Extract<UINode, { t: "text" }>).text}
            </p>
          </div>
        ),
      )}
    </section>
  );
}

/** Pairs each segmented control with a muted text node right after it. */
export function captionGroups(nodes: UINode[]): UINode[][] {
  const out: UINode[][] = [];
  for (const n of nodes) {
    const last = out.at(-1);
    if (
      last?.length === 1 &&
      last[0]!.t === "actions" &&
      last[0]!.layout === "segmented" &&
      n.t === "text" &&
      n.tone === "muted"
    ) {
      last.push(n);
    } else out.push([n]);
  }
  return out;
}

function TabsView({ node }: { node: Extract<UINode, { t: "tabs" }> }) {
  const prefix = useId();
  const [active, setActive] = useState(node.tabs[0]?.id ?? "");
  const current = node.tabs.find((t) => t.id === active) ?? node.tabs[0];
  if (!current) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Tabs
        label="Sections"
        idPrefix={prefix}
        tabs={node.tabs.map((t) => ({ id: t.id, label: t.label }))}
        value={current.id}
        onChange={setActive}
        scrollable
      />
      <TabPanel idPrefix={prefix} id={current.id} className="flex min-w-0 flex-col gap-3">
        <Children nodes={current.children} />
      </TabPanel>
    </div>
  );
}

function ProgressView({ node }: { node: Extract<UINode, { t: "progress" }> }) {
  const status = node.status ?? "running";
  const Icon = status === "ok" ? CircleCheck : status === "error" ? CircleX : LoaderCircle;
  const statusText = status === "ok" ? "Done" : status === "error" ? "Failed" : "In progress";
  const pct = node.value === undefined ? null : Math.round(node.value * 100);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center gap-2 text-sm">
        {status === "running" ? (
          <Spinner className="size-4 text-info" />
        ) : (
          <Icon
            aria-hidden
            className={cn(
              "size-4 shrink-0",
              status === "ok" && "text-success",
              status === "error" && "text-danger",
            )}
          />
        )}
        <span className="min-w-0 flex-1 truncate">{node.label}</span>
        <span className="shrink-0 text-xs text-muted">
          {statusText}
          {pct !== null ? ` · ${pct}%` : ""}
        </span>
      </div>
      {pct !== null && (
        <div
          role="progressbar"
          aria-label={node.label}
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 overflow-hidden rounded-full bg-surface-3"
        >
          <div
            className={cn(
              "h-full rounded-full",
              status === "error" ? "bg-danger" : status === "ok" ? "bg-success" : "bg-accent",
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  );
}

export function refHref(ref: UIRef): string | null {
  switch (ref.kind) {
    case "session":
      return `/code/${encodeURIComponent(ref.sessionId)}`;
    case "task":
      return `/tasks/${encodeURIComponent(ref.taskId)}`;
    default:
      return null;
  }
}

function RefView({ refValue, label }: { refValue: UIRef; label: string }) {
  const { onOpenFile } = useIntent();
  const href = refHref(refValue);
  if (href) {
    return (
      <TextLink to={href} size="sm">
        {label}
      </TextLink>
    );
  }
  if (refValue.kind === "file") {
    if (onOpenFile) {
      return (
        <TextLink
          size="sm"
          variant="inline"
          icon={<FileCode aria-hidden className="size-4 shrink-0" />}
          onClick={() => onOpenFile(refValue.path)}
        >
          <span className="truncate">{label || refValue.path}</span>
        </TextLink>
      );
    }
    return (
      <span
        className="inline-flex min-w-0 items-center gap-1 font-mono text-sm"
        title={refValue.path}
      >
        <FileCode aria-hidden className="size-4 shrink-0 text-muted" />
        <span className="truncate">{label || refValue.path}</span>
      </span>
    );
  }
  if (refValue.kind === "url") {
    return (
      <a
        href={refValue.url}
        target="_blank"
        rel="noreferrer noopener"
        className="inline-flex min-w-0 items-center gap-1 text-sm text-accent hover:underline"
      >
        <span className="truncate">{label || refValue.url}</span>
        <ExternalLink aria-hidden className="size-3.5 shrink-0" />
      </a>
    );
  }
  if (refValue.kind !== "native_session") return <span className="text-sm">{label}</span>;
  return (
    <span className="text-sm" title={refValue.sessionFile}>
      {label} <span className="text-muted">(native Pi session, not imported)</span>
    </span>
  );
}

const BADGE_TONE = {
  default: "border-border text-text",
  muted: "border-border text-muted",
  success: "border-success text-success",
  warning: "border-warning text-warning",
  danger: "border-danger text-danger",
} as const;

export function BadgeView({ text, tone }: { text: string; tone?: keyof typeof BADGE_TONE }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center self-start rounded-full border px-2 py-0.5 text-xs",
        BADGE_TONE[tone ?? "default"],
      )}
    >
      <span className="truncate">{text}</span>
    </span>
  );
}

const CHECK_LABEL = { todo: "To do", doing: "In progress", done: "Done", skipped: "Skipped" };

function ChecklistView({ node }: { node: Extract<UINode, { t: "checklist" }> }) {
  return (
    <ul className="flex min-w-0 flex-col gap-1 text-sm">
      {node.items.map((item, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: checklist items are positional
        <li key={i} data-state={item.state} className="flex min-w-0 items-start gap-2">
          {item.state === "doing" ? (
            <Spinner className="mt-0.5 size-4 text-info" />
          ) : item.state === "done" ? (
            <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
          ) : item.state === "skipped" ? (
            <CircleSlash aria-hidden className="mt-0.5 size-4 shrink-0 text-subtle" />
          ) : (
            <Circle aria-hidden className="mt-0.5 size-4 shrink-0 text-subtle" />
          )}
          <span className="sr-only">{CHECK_LABEL[item.state]}: </span>
          <span
            className={cn(
              "min-w-0 flex-1 break-words",
              item.state === "done" && "text-muted",
              item.state === "skipped" && "text-subtle line-through",
              item.state === "doing" && "font-medium",
            )}
          >
            {item.text}
            {item.note && <span className="block text-xs font-normal text-muted">{item.note}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function RowsView({ node }: { node: Extract<UINode, { t: "rows" }> }) {
  const { onRespond, onAction, busy, disabled } = useIntent();
  const trigger = (a: { id: string } & ActionEffects) => {
    // An action that asks something of the client goes where it can be done: to `onAction`.
    const effects = effectsOf(a);
    if (effects && onAction) onAction(a.id, effects);
    else if (onRespond) onRespond({ kind: "action", actionId: a.id });
    else onAction?.(a.id);
  };
  const canAct = !disabled && (!!onRespond || !!onAction);
  return (
    <ul className="flex min-w-0 flex-col divide-y divide-border text-sm">
      {node.rows.map((row, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
        <li key={i} className="flex min-w-0 items-center gap-2 py-2">
          <span className="min-w-0 flex-1 truncate" title={row.title}>
            {row.title}
          </span>
          {row.status && (
            <span className={cn("shrink-0 text-xs", TONE_TEXT[row.tone ?? "muted"])}>
              {row.status}
            </span>
          )}
          {row.meta && (
            <span className="shrink-0 text-xs text-subtle tabular-nums">{row.meta}</span>
          )}
          {row.ref && (
            <span className="shrink-0">
              <RefView refValue={row.ref} label="Open" />
            </span>
          )}
          {canAct && row.actions && row.actions.length > 0 && (
            <span className="flex shrink-0 items-center gap-1">
              {row.actions.map((a) => (
                <Button
                  key={a.id}
                  size="sm"
                  variant={
                    a.tone === "primary" ? "primary" : a.tone === "danger" ? "danger" : "secondary"
                  }
                  disabled={busy || a.disabled === true}
                  onClick={() => trigger(a)}
                >
                  {a.label}
                </Button>
              ))}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Repeated labels told apart: the second "a" reads "a (2)". */
export function choiceLabels(labels: string[]): string[] {
  const seen = new Map<string, number>();
  return labels.map((l) => {
    const n = (seen.get(l) ?? 0) + 1;
    seen.set(l, n);
    return n === 1 ? l : `${l} (${n})`;
  });
}

/** Too many, too long or repeated choices do not fit side by side. */
export function actionsAsList(actions: { label: string }[]): boolean {
  const labels = actions.map((a) => a.label);
  return (
    actions.length > 3 ||
    labels.some((l) => l.length > 16) ||
    new Set(labels).size !== labels.length
  );
}

function ActionsView({ node }: { node: Extract<UINode, { t: "actions" }> }) {
  const { onRespond, onAction, busy, disabled } = useIntent();
  if (disabled) return null;
  const trigger = (a: { id: string } & ActionEffects) => {
    // An action that asks something of the client goes where it can be done: to `onAction`.
    const effects = effectsOf(a);
    if (effects && onAction) onAction(a.id, effects);
    else if (onRespond) onRespond({ kind: "action", actionId: a.id });
    else onAction?.(a.id);
  };
  const noHandler = !onRespond && !onAction;
  if (node.layout === "segmented" && actionsAsList(node.actions)) {
    const labels = choiceLabels(node.actions.map((a) => a.label));
    return (
      <fieldset aria-label={node.label} className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
        {node.label && (
          <span className="px-0.5 text-xs font-semibold text-muted">{node.label}</span>
        )}
        <ul className="flex min-w-0 flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
          {node.actions.map((a, i) => (
            <li key={a.id}>
              <button
                type="button"
                aria-pressed={a.active === true}
                disabled={busy || a.disabled === true || noHandler}
                onClick={() => trigger(a)}
                className={cn(
                  "tap flex min-h-9 w-full items-center gap-2 px-3 text-left text-subhead disabled:opacity-50",
                  a.active
                    ? "bg-surface-2 font-semibold text-text"
                    : "text-muted hover:bg-surface-2/60 hover:text-text",
                )}
              >
                {a.active ? (
                  <Check aria-hidden className="size-4 shrink-0 text-accent" />
                ) : (
                  <span aria-hidden className="size-4 shrink-0" />
                )}
                <span className="truncate">{labels[i]}</span>
              </button>
            </li>
          ))}
        </ul>
      </fieldset>
    );
  }
  if (node.layout === "segmented") {
    return (
      <div className="flex min-w-0 flex-col gap-1.5">
        {node.label && (
          <span className="px-0.5 text-xs font-semibold text-muted">{node.label}</span>
        )}
        <fieldset
          aria-label={node.label}
          className="m-0 flex max-w-full items-stretch gap-1 rounded-xl border-0 bg-surface-2 p-1"
        >
          {node.actions.map((a) => (
            <button
              key={a.id}
              type="button"
              aria-pressed={a.active === true}
              disabled={busy || a.disabled === true || noHandler}
              onClick={() => trigger(a)}
              className={cn(
                "tap inline-flex min-h-8 min-w-0 flex-1 items-center justify-center rounded-lg px-3 text-subhead font-medium transition-colors disabled:opacity-50",
                a.active
                  ? a.tone === "danger"
                    ? "bg-danger-tint font-semibold text-danger-ink shadow-xs ring-1 ring-danger/30"
                    : "bg-surface font-semibold text-text shadow-xs ring-1 ring-border"
                  : a.tone === "danger"
                    ? "text-danger hover:bg-surface/60"
                    : "text-muted hover:bg-surface/60 hover:text-text",
              )}
            >
              <span className="truncate">{a.label}</span>
            </button>
          ))}
        </fieldset>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {node.label && <span className="text-xs font-medium text-muted">{node.label}</span>}
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
        {node.actions.map((a) => (
          <Button
            key={a.id}
            aria-pressed={a.active !== undefined ? a.active : undefined}
            className="h-auto min-h-9 min-w-0 justify-start py-1.5 text-left whitespace-normal sm:justify-center sm:text-center"
            variant={
              a.tone === "primary" || a.active
                ? "primary"
                : a.tone === "danger"
                  ? "danger"
                  : "secondary"
            }
            disabled={busy || a.disabled === true || noHandler}
            onClick={() => trigger(a)}
          >
            {a.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
