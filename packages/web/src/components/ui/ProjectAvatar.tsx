import { cn } from "../../lib/cn";

/** A stable hue (0-359) for a project name. */
export function projectHue(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

/** Soft tile colours for a hue, shared by letter tiles and icon tiles. */
export function tileStyle(hue: number, chroma = 0.15): React.CSSProperties {
  return {
    backgroundColor: `color-mix(in srgb, oklch(0.66 ${chroma} ${hue}) 24%, var(--pifi-surface))`,
    color: `color-mix(in srgb, oklch(0.48 ${chroma + 0.01} ${hue}) 72%, var(--pifi-text))`,
  };
}

/** A decorative letter tile; the project's name is always beside it. */
export function ProjectAvatar({
  name,
  size = "sm",
  className,
}: {
  name: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const h = projectHue(name);
  return (
    <span
      aria-hidden
      className={cn(
        "inline-grid shrink-0 place-items-center rounded font-bold",
        size === "sm" && "size-4 text-[9.5px]",
        size === "md" && "size-5 text-[11px]",
        size === "lg" && "size-8 rounded-lg text-sm",
        className,
      )}
      style={tileStyle(h)}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
