import type { ReactNode } from "react";
import { useListDensity } from "../../app/fitDensity";
import { cn } from "../../lib/cn";
import type { Density } from "../../prefs";

/**
 * Content a list shows only at some densities (app/fitDensity.tsx). It stays mounted and
 * collapsed so its height can be measured. Never nest Reveals. Spacing goes in `className`,
 * never on the outer wrappers.
 */
export function Reveal({
  at,
  as: Tag = "div",
  className,
  children,
}: {
  at: readonly Density[];
  as?: "div" | "span";
  className?: string;
  children: ReactNode;
}) {
  const shown = at.includes(useListDensity());
  return (
    <Tag
      data-reveal={at.join(" ")}
      data-shown={shown ? "" : undefined}
      aria-hidden={shown ? undefined : true}
      {...(shown ? {} : { inert: true })}
      className="pifi-reveal"
    >
      <Tag className="pifi-reveal-clip">
        <Tag className={cn(Tag === "span" && "block", className)}>{children}</Tag>
      </Tag>
    </Tag>
  );
}
