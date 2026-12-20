import type { LucideIcon } from "lucide-react";
import { type ReactNode, useId } from "react";
import { cn } from "../../lib/cn";

/** A titled block of a side pane or drawer: flat, divided from the next by a rule. */
export function PaneSection({
  title,
  meta,
  action,
  children,
  className,
}: {
  title: string;
  /** Quiet text after the title (a count, a summary). */
  meta?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "flex min-w-0 flex-col gap-2 border-b border-border py-4 last:border-b-0",
        className,
      )}
    >
      <div className="flex items-center gap-2">
        <h3 id={id} className="text-sm font-semibold">
          {title}
        </h3>
        {meta !== undefined && meta !== null && meta !== false ? (
          <span className="min-w-0 flex-1 truncate text-xs text-muted">{meta}</span>
        ) : (
          <span className="flex-1" />
        )}
        {action}
      </div>
      {children}
    </section>
  );
}

/** One property: an optional icon and label, then its value. */
export function PropRow({
  icon: Icon,
  label,
  children,
  compact = false,
}: {
  icon?: LucideIcon;
  label: string;
  children: ReactNode;
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        "grid min-w-0 items-baseline gap-x-2 py-1 text-sm",
        "phone:border-t phone:border-border phone:px-4 phone:py-2.5 phone:first:border-t-0",
        compact ? "grid-cols-[6.5rem_minmax(0,1fr)]" : "grid-cols-[8.5rem_minmax(0,1fr)]",
      )}
    >
      <dt className="flex items-center gap-2 text-muted">
        {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
        {label}
      </dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

/** A thin bar for a share of something used. */
export function Meter({
  percent,
  tone,
  label,
}: {
  percent: number;
  tone: "muted" | "warning" | "danger";
  label: string;
}) {
  const p = Math.min(100, Math.max(0, percent));
  return (
    // biome-ignore lint/a11y/useSemanticElements: a styled bar, not the native meter
    <div
      role="meter"
      aria-label={label}
      aria-valuenow={Math.round(p)}
      aria-valuemin={0}
      aria-valuemax={100}
      className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3"
    >
      <div
        className={cn(
          "h-full rounded-full",
          tone === "danger" ? "bg-danger" : tone === "warning" ? "bg-warning" : "bg-accent",
        )}
        style={{ width: `${p}%` }}
      />
    </div>
  );
}
