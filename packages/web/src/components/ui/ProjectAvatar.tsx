import { cn } from "../../lib/cn";

/** A stable hue (0-359) for a project name. */
export function projectHue(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

/**
 * One or two letters that stand for a project: the initials of its first two words (split at
 * hyphens, spaces, dots, underscores and capitals), or for a single word its first two letters,
 * so "pifi" and "pi-plugins" read Pi and PP instead of both P.
 */
export function projectInitials(name: string): string {
  const words = name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s\-_./]+/)
    .filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length > 1) return (words[0]!.charAt(0) + words[1]!.charAt(0)).toUpperCase();
  const [a = "", b = ""] = [...words[0]!];
  return a.toUpperCase() + b.toLowerCase();
}

export function tileStyle(hue: number, chroma = 0.15, color?: string): React.CSSProperties {
  return {
    backgroundColor: `color-mix(in srgb, ${color ?? `oklch(0.66 ${chroma} ${hue})`} 24%, var(--pifi-surface))`,
    color: `color-mix(in srgb, ${color ?? `oklch(0.48 ${chroma + 0.01} ${hue})`} 72%, var(--pifi-text))`,
  };
}

/** A decorative letter tile; the project's name is always beside it. */
export function ProjectAvatar({
  name,
  size = "sm",
  color,
  className,
}: {
  name: string;
  size?: "sm" | "md" | "lg";
  /** The project's color where the page gives it one (a chart's); otherwise a hue of its name. */
  color?: string;
  className?: string;
}) {
  const h = projectHue(name);
  return (
    <span
      aria-hidden
      className={cn(
        "inline-grid shrink-0 place-items-center rounded font-bold",
        "px-[3px] leading-none tracking-tight",
        size === "sm" && "h-4 min-w-4 text-[9px]",
        size === "md" && "h-5 min-w-5 text-[10.5px]",
        size === "lg" && "size-8 rounded-lg text-sm",
        className,
      )}
      style={tileStyle(h, 0.15, color)}
    >
      {projectInitials(name)}
    </span>
  );
}
