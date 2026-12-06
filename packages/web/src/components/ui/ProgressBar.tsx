import { cn } from "../../lib/cn";

/** A thin determinate bar with a spoken label. */
export function ProgressBar({
  value,
  max,
  label,
  tone = "accent",
  className,
}: {
  value: number;
  max: number;
  label: string;
  tone?: "accent" | "success";
  className?: string;
}) {
  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      className={cn(
        "inline-block h-1 w-16 shrink-0 overflow-hidden rounded-full bg-surface-3",
        className,
      )}
    >
      <span
        className={cn("block h-full rounded-full", tone === "success" ? "bg-success" : "bg-accent")}
        style={{ width: `${max > 0 ? Math.round((value / max) * 100) : 0}%` }}
      />
    </span>
  );
}
