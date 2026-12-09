import { type RefObject, useLayoutEffect, useRef } from "react";

const MAX = 200;

/**
 * Animate a list's rows to their new places when their order changes. Rows are the descendants
 * of `ref` with a `data-flip` key; each slides from where it was (first, last, invert, play).
 */
export function useFlip(ref: RefObject<HTMLElement | null>, order: string): void {
  const tops = useRef(new Map<string, number>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the order changes
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const rows = root.querySelectorAll<HTMLElement>("[data-flip]");
    const next = new Map<string, number>();
    const still =
      rows.length > MAX ||
      typeof window.matchMedia !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const el of rows) {
      const key = el.dataset.flip!;
      const top = el.offsetTop;
      next.set(key, top);
      const was = tops.current.get(key);
      if (still || was === undefined || was === top || typeof el.animate !== "function") continue;
      el.animate([{ transform: `translateY(${was - top}px)` }, { transform: "none" }], {
        duration: 260,
        easing: "cubic-bezier(0.2, 0, 0, 1)",
      });
    }
    tops.current = next;
  }, [order]);
}
