import type { ReactNode } from "react";
import { cn } from "../../lib/cn";
import type { Tone } from "./Badge";
import type { StatusInfo } from "./StatusChip";
import { StatusGlyph } from "./StatusGlyph";

/** Tone ink on tone tint (styles.css); neutral and strong use the surface scale. */
export const PILL_CLASSES: Record<Tone, string> = {
  neutral: "bg-surface-2 text-muted",
  strong: "bg-surface-3 text-text",
  info: "bg-info-tint text-info-ink",
  success: "bg-success-tint text-success-ink",
  warning: "bg-warning-tint text-warning-ink",
  danger: "bg-danger-tint text-danger-ink",
  accent: "bg-accent-tint text-accent-ink",
};

/** A status as a small pill: its glyph (still) and its words. Used for headings and counts. */
export function StatusPill({
  status,
  label,
  size = "md",
  className,
}: {
  status: StatusInfo;
  label?: ReactNode;
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md font-semibold",
        size === "md" ? "h-[22px] px-2 text-xs" : "h-[18px] px-1.5 text-caption",
        PILL_CLASSES[status.tone],
        className,
      )}
    >
      <StatusGlyph status={status} size="sm" decorative still />
      <span className="truncate">{label ?? status.label}</span>
    </span>
  );
}
