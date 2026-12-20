import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";

export interface ChipOption<T extends string> {
  value: T;
  label: ReactNode;
  badge?: ReactNode;
  /** Tooltip. */
  title?: string;
}

/** One row of filter chips that scrolls sideways instead of wrapping (a radio group). */
export function ChipTabs<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
  wrap,
}: {
  options: ChipOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Accessible name. */
  label: string;
  className?: string;
  /** Show every chip, on more lines if needed, instead of scrolling (where there is room). */
  wrap?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const idx = options.findIndex((o) => o.value === value);
  // Chips that continue past an edge fade out there instead of being cut off.
  const [fade, setFade] = useState({ left: false, right: false });
  const measure = () => {
    const el = root.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setFade((f) => (f.left === left && f.right === right ? f : { left, right }));
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: measure reads the element, not state
  useEffect(() => {
    measure();
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [options.length]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keep the selection in view when it changes
  useEffect(() => {
    root.current
      ?.querySelector<HTMLElement>('[aria-checked="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [value]);
  return (
    <div
      ref={root}
      role="radiogroup"
      aria-label={label}
      data-chip-scroll
      onScroll={measure}
      style={
        fade.left || fade.right
          ? {
              maskImage: `linear-gradient(to right, ${fade.left ? "transparent, black 28px" : "black, black"}, ${fade.right ? "black calc(100% - 28px), transparent" : "black"})`,
            }
          : undefined
      }
      className={cn(
        "flex min-w-0 items-center gap-1.5",
        wrap ? "flex-wrap gap-y-0.5" : "pifi-scroll-x",
        className,
      )}
      onKeyDown={(e) => {
        let next = -1;
        if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (idx + 1) % options.length;
        else if (e.key === "ArrowLeft" || e.key === "ArrowUp")
          next = (idx - 1 + options.length) % options.length;
        if (next < 0) return;
        e.preventDefault();
        onChange(options[next]!.value);
        const btns = e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]');
        btns[next]?.focus();
      }}
    >
      {options.map((o) => {
        const selected = o.value === value;
        return (
          // biome-ignore lint/a11y/useSemanticElements: button-based radio group (WAI-ARIA radio pattern)
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            title={o.title}
            onClick={() => onChange(o.value)}
            className="group/chip inline-flex h-11 shrink-0 items-center pointer-fine:h-8"
          >
            <span
              data-on={selected ? "" : undefined}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-subhead font-medium whitespace-nowrap transition-colors pointer-fine:h-7",
                "pifi-chip",
                selected
                  ? "bg-text text-bg"
                  : "bg-surface text-muted ring-1 ring-border ring-inset group-hover/chip:text-text phone:ring-0",
              )}
            >
              {o.label}
              {o.badge}
            </span>
          </button>
        );
      })}
    </div>
  );
}
