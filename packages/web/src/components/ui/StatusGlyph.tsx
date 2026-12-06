import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/cn";
import { TONE_TEXT, type Tone } from "./Badge";
import type { StatusInfo } from "./StatusChip";

/** The shape of a status: each kind reads differently even without colour. */
export type GlyphKind =
  | "running"
  | "needs_input"
  | "review"
  | "idle"
  | "failed"
  | "stopped"
  | "paused"
  | "none";

const RING = { cx: 8, cy: 8, r: 6, fill: "none", stroke: "currentColor", strokeWidth: 2 } as const;

function shape(kind: GlyphKind): ReactNode {
  switch (kind) {
    case "running":
      return (
        <>
          <circle {...RING} strokeOpacity={0.25} />
          <path
            d="M14 8a6 6 0 0 0-6-6"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
          />
        </>
      );
    case "needs_input":
    case "failed":
      return (
        <>
          <circle cx={8} cy={8} r={8} fill="currentColor" />
          <text
            x={8}
            y={11.5}
            textAnchor="middle"
            fontSize={10}
            fontWeight={700}
            fill="var(--pifi-bg)"
            fontFamily="system-ui, sans-serif"
          >
            {kind === "failed" ? "!" : "?"}
          </text>
        </>
      );
    case "review":
      return (
        <>
          <circle {...RING} />
          <circle cx={8} cy={8} r={3} fill="currentColor" />
        </>
      );
    case "paused":
      return (
        <>
          <circle {...RING} />
          <path
            d="M6.5 5.5v5M9.5 5.5v5"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinecap="round"
          />
        </>
      );
    case "stopped":
      return <rect x={3} y={3} width={10} height={10} rx={2.5} fill="currentColor" />;
    case "none":
      return <circle {...RING} strokeDasharray="2.5 2.5" />;
    default:
      return <circle {...RING} />;
  }
}

/** A status as a small glyph with a spoken label; only running work moves. */
export function StatusGlyph({
  status,
  size = "md",
  className,
  decorative,
  still,
  ...rest
}: {
  status: StatusInfo;
  size?: "sm" | "md";
  className?: string;
  /** Next to its own words (a pill): hidden from assistive technology. */
  decorative?: boolean;
  /** Never spin, for headings. */
  still?: boolean;
} & Pick<HTMLAttributes<HTMLSpanElement>, "id"> & { "data-testid"?: string }) {
  const Icon = status.icon;
  return (
    <span
      {...rest}
      {...(decorative
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": status.label, title: status.label })}
      className={cn(
        "inline-flex shrink-0",
        size === "sm" ? "size-3" : "size-3.5",
        TONE_TEXT[status.tone],
        className,
      )}
    >
      {status.glyph ? (
        <svg
          viewBox="0 0 16 16"
          aria-hidden
          className={cn("size-full", status.glyph === "running" && !still && "animate-spin")}
        >
          {shape(status.glyph)}
        </svg>
      ) : (
        <Icon aria-hidden className={cn("size-full", status.spin && !still && "animate-spin")} />
      )}
    </span>
  );
}

const DOT: Record<Tone, string> = {
  neutral: "bg-subtle",
  strong: "bg-text",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  accent: "bg-accent",
};

/** A still dot in the status's colour, for tight places such as a title bar. */
export function StatusDot({ status, className }: { status: StatusInfo; className?: string }) {
  return (
    <span
      role="img"
      aria-label={status.label}
      title={status.label}
      className={cn("inline-block size-2 shrink-0 rounded-full", DOT[status.tone], className)}
    />
  );
}
