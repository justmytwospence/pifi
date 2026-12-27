import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";

/** Fades the side that has more behind it; nothing fades at the real end. */
export const OVERFLOW_FADE =
  "[--fade-end:0px] [--fade-start:0px] [mask-image:linear-gradient(to_right,transparent,#000_var(--fade-start),#000_calc(100%-var(--fade-end)),transparent)] data-[overflow-end=true]:[--fade-end:16px] data-[overflow-start=true]:[--fade-start:16px]";

/**
 * Marks a sideways scroller with where more of it lies (`data-overflow-start`, `-end`), as it
 * scrolls and as it or its content changes size. True while there is anything to scroll to.
 */
export function useOverflowEdges(ref: RefObject<HTMLElement | null>): boolean {
  const [overflows, setOverflows] = useState(false);
  const mark = useRef(() => {});
  mark.current = () => {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    el.dataset.overflowStart = String(max > 1 && el.scrollLeft > 1);
    el.dataset.overflowEnd = String(max > 1 && el.scrollLeft < max - 1);
    setOverflows(max > 1);
  };
  // After every render: new content changes what overflows without resizing the scroller.
  useLayoutEffect(() => mark.current());
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const run = () => mark.current();
    el.addEventListener("scroll", run, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(run);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", run);
      ro?.disconnect();
    };
  }, [ref]);
  return overflows;
}

/** What a scroller needs so the keyboard can scroll it, only while there is something to scroll. */
export const scrollerProps = (overflows: boolean, label: string) =>
  overflows ? { tabIndex: 0, role: "region", "aria-label": label } : {};

/** Content wider than its column scrolls here, never the page. */
export function HorizontalOverflow({
  children,
  label,
  className,
}: {
  children: ReactNode;
  /** Names the scroller for the keyboard and screen readers. */
  label: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const overflows = useOverflowEdges(ref);
  return (
    <div className={cn("min-w-0 max-w-full", className)}>
      <div
        ref={ref}
        data-testid="horizontal-overflow"
        {...scrollerProps(overflows, label)}
        className={cn("overflow-x-auto overscroll-x-contain", OVERFLOW_FADE)}
      >
        {children}
      </div>
    </div>
  );
}
