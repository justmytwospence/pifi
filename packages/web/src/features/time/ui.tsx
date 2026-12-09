import type { CSSProperties, ReactNode } from "react";
import { ProjectAvatar } from "../../components/ui/ProjectAvatar";
import { cn } from "../../lib/cn";
import { groupColor } from "./colors";

/** Series colors with one meaning everywhere on the page. */
export const INK = {
  you: "var(--pifi-accent)",
  youSoft: "color-mix(in oklab, var(--pifi-accent) 38%, transparent)",
  agents: "color-mix(in oklab, var(--pifi-text) 62%, transparent)",
  muted: "color-mix(in oklab, var(--pifi-text) 16%, transparent)",
  wait: "var(--pifi-warning)",
  blocked: "var(--pifi-danger)",
};

/** Colors of the three kinds of counted attention. */
export const MIX = {
  composing: INK.you,
  reviewing: "hsl(190 70% 50%)",
  deciding: "hsl(268 70% 66%)",
};

/**
 * Headline numbers in one row, for a narrow screen. With `onChange` they are a radio group that
 * picks what the chart below shows.
 */
export function StatStrip<K extends string>({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: { key: K; label: string; value: ReactNode; color?: string }[];
  value?: K;
  onChange?: (key: K) => void;
}) {
  const cell = "min-w-0 border-b-2 px-4 pt-2.5 pb-2 text-left";
  return (
    <div
      {...(onChange ? { role: "radiogroup", "aria-label": label } : {})}
      className="grid shrink-0 auto-cols-fr grid-flow-col border-b border-border"
    >
      {items.map((it) => {
        const on = value === it.key;
        const body = (
          <>
            <span className="block truncate text-xs text-muted">{it.label}</span>
            <span className="mt-0.5 block truncate text-xl leading-tight font-semibold tracking-tight tabular-nums">
              {it.value}
            </span>
          </>
        );
        return onChange ? (
          // biome-ignore lint/a11y/useSemanticElements: button-based radio group (WAI-ARIA radio pattern)
          <button
            key={it.key}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(it.key)}
            className={cn(cell, on ? "bg-surface-2" : "border-transparent")}
            style={on ? { borderBottomColor: it.color ?? "var(--pifi-text)" } : undefined}
          >
            {body}
          </button>
        ) : (
          <div key={it.key} className={cn(cell, "border-transparent")}>
            {body}
          </div>
        );
      })}
    </div>
  );
}

/** A row of headline numbers: no boxes, a hairline between them. */
export function Stats({ children }: { children: ReactNode }) {
  return (
    <div className="grid shrink-0 grid-cols-2 gap-y-3 border-b border-border px-1 py-3 md:auto-cols-fr md:grid-flow-col md:grid-cols-none md:divide-x md:divide-border">
      {children}
    </div>
  );
}

export function Stat({
  label,
  value,
  unit,
  detail,
  spark,
  color = INK.muted,
  selected,
  onSelect,
}: {
  label: string;
  value: ReactNode;
  unit?: ReactNode;
  detail?: ReactNode;
  /** One value per bucket of the range, drawn as a small bar strip. */
  spark?: number[];
  color?: string;
  /** With `onSelect`, the number is a toggle that picks what a chart below shows. */
  selected?: boolean;
  onSelect?: () => void;
}) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs text-muted">{label}</span>
        {spark ? <Spark values={spark} color={color} /> : null}
      </div>
      <div className="mt-0.5 truncate text-2xl leading-tight font-semibold tracking-tight tabular-nums">
        {value}
        {unit ? <span className="ml-1.5 text-xs font-normal text-muted">{unit}</span> : null}
      </div>
      <div className="mt-0.5 line-clamp-2 text-xs text-subtle">{detail}</div>
    </>
  );
  if (!onSelect) return <div className="min-w-0 px-3 md:px-4">{body}</div>;
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "relative flex min-w-0 flex-col justify-start px-3 text-left md:px-4",
        "after:absolute after:inset-x-3 after:-bottom-3 after:h-0.5 after:rounded-full md:after:inset-x-4",
        selected ? "after:bg-[var(--stat-ink)]" : "hover:after:bg-border-strong",
      )}
      style={{ "--stat-ink": color === INK.muted ? "var(--pifi-text)" : color } as CSSProperties}
    >
      {body}
    </button>
  );
}

export function Spark({ values, color }: { values: number[]; color: string }) {
  const max = Math.max(...values, 0);
  if (!(max > 0)) return null;
  const w = Math.max(2, Math.min(5, Math.floor(72 / values.length) - 1));
  return (
    <span aria-hidden className="flex h-4 shrink-0 items-end gap-px">
      {values.map((v, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: buckets are positional
          key={i}
          className="rounded-[1px]"
          style={{
            width: w,
            height: `${Math.max(v > 0 ? 8 : 0, (v / max) * 100)}%`,
            background: color,
          }}
        />
      ))}
    </span>
  );
}

/** A titled region of the page. Regions are divided by hairlines, never boxed. */
export function Section({
  title,
  hint,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title: ReactNode;
  hint?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("flex min-h-0 min-w-0 flex-col", className)}>
      <header className="flex shrink-0 flex-wrap items-baseline gap-x-2 gap-y-1 px-4 pt-3 pb-1.5">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        {hint ? <span className="text-xs text-subtle">{hint}</span> : null}
        {actions ? <span className="ml-auto flex items-center gap-2">{actions}</span> : null}
      </header>
      <div className={cn("min-h-0 flex-1 px-4 pb-3", bodyClassName)}>{children}</div>
    </section>
  );
}

export function Dot({ color, className }: { color: string; className?: string }) {
  return (
    <i
      aria-hidden
      className={cn("inline-block size-2 shrink-0 rounded-[3px]", className)}
      style={{ background: color }}
    />
  );
}

/** A project's letter tile in its chart color, so it doubles as the legend. */
export function ProjectTile({
  id,
  name,
  className,
}: {
  /** The project key ("unassigned" included). */
  id: string;
  name: string;
  className?: string;
}) {
  return <ProjectAvatar name={name} color={groupColor(id, name)} className={className} />;
}

export function Key({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted">
      <Dot color={color} />
      {children}
    </span>
  );
}

/** A floating readout that follows the pointer inside a `relative` container. */
export function Tip({
  x,
  y,
  flip,
  children,
}: {
  x: number;
  y: number;
  /** Open to the left of the point (near the right edge). */
  flip?: boolean;
  children: ReactNode;
}) {
  const style: CSSProperties = flip
    ? { right: `calc(100% - ${x - 10}px)`, top: y }
    : { left: x + 10, top: y };
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-30 max-w-64 min-w-36 rounded-lg border border-border bg-surface px-2.5 py-2 text-xs shadow-pop"
      style={style}
    >
      {children}
    </div>
  );
}

export function TipRow({
  color,
  label,
  value,
  strong,
}: {
  color?: string;
  label: ReactNode;
  value: ReactNode;
  strong?: boolean;
}) {
  return (
    <div className={cn("flex items-center gap-1.5 py-px", strong && "font-semibold")}>
      {color ? <Dot color={color} /> : null}
      <span className="min-w-0 flex-1 truncate text-muted">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

/** A number with a proportional bar, for comparing down a table column. */
export function BarCell({
  value,
  max,
  color,
  children,
}: {
  value: number;
  max: number;
  color: string;
  children: ReactNode;
}) {
  return (
    <span className="flex items-center justify-end gap-2">
      <span>{children}</span>
      <span
        aria-hidden
        className="hidden h-1.5 w-10 shrink-0 overflow-hidden rounded-full bg-surface-2 xl:block"
      >
        <span
          className="block h-full rounded-full"
          style={{
            width: `${max > 0 ? Math.max(value > 0 ? 3 : 0, (value / max) * 100) : 0}%`,
            background: color,
          }}
        />
      </span>
    </span>
  );
}

export const TABLE = "w-full table-auto border-collapse text-[13px] tabular-nums";
export const TH =
  "sticky top-0 z-[1] bg-surface px-1.5 py-1.5 text-right text-xs font-normal text-subtle first:pl-4 first:text-left last:pr-4";
export const TD =
  "border-t border-border px-1.5 py-1.5 text-right whitespace-nowrap first:pl-4 first:text-left last:pr-4";
