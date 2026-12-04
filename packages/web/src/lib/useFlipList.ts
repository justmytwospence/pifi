import { type RefObject, useLayoutEffect, useRef } from "react";

/** How long a moved item takes to reach its new place (ms). */
export const FLIP_MS = 220;
/** Material's "emphasized decelerate": quick to start, gentle to land. */
const EASING = "cubic-bezier(0.05, 0.7, 0.1, 1)";

type Positions = Map<string, { x: number; y: number }>;

/**
 * Every `[data-flip-id]` element's position in the scroll container's content, so a scroll between
 * two renders is not mistaken for a move.
 */
export function measure(root: HTMLElement): Positions {
  const box = root.getBoundingClientRect();
  const out: Positions = new Map();
  for (const el of root.querySelectorAll<HTMLElement>("[data-flip-id]")) {
    const r = el.getBoundingClientRect();
    out.set(el.dataset.flipId!, {
      x: r.left - box.left + root.scrollLeft,
      y: r.top - box.top + root.scrollTop,
    });
  }
  return out;
}

/**
 * FLIP: when a re-render moves `[data-flip-id]` items inside `root`, each glides from where it was
 * to where it now is (a transform, so layout and focus are untouched) and a new item fades in.
 * Positions are read during render, before React commits, so they are fresh even when an item
 * changed size in a render of its own. Off under `prefers-reduced-motion`, and for items that are
 * off screen both before and after the move.
 */
export function useFlipList(root: RefObject<HTMLElement | null>): void {
  const first = useRef<Positions | null>(null);
  // Read during render: the DOM still shows the previous commit (including any in-flight move).
  if (root.current) first.current = measure(root.current);

  useLayoutEffect(() => {
    const el = root.current;
    const before = first.current;
    if (!el || !before || before.size === 0) return;
    if (typeof el.animate !== "function") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const view = { top: el.scrollTop, bottom: el.scrollTop + el.clientHeight };
    const onScreen = (y: number, h: number) => y + h > view.top && y < view.bottom;
    const items = el.querySelectorAll<HTMLElement>("[data-flip-id]");
    // Settle running moves first so "last" is the real layout position.
    for (const item of items) for (const a of item.getAnimations()) if (a.id === "flip") a.cancel();
    const last = measure(el);
    for (const item of items) {
      const id = item.dataset.flipId!;
      const to = last.get(id)!;
      const from = before.get(id);
      const h = item.offsetHeight;
      if (!from) {
        if (!onScreen(to.y, h)) continue;
        const a = item.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: FLIP_MS,
          easing: "ease-out",
        });
        a.id = "flip";
        continue;
      }
      const dx = from.x - to.x;
      const dy = from.y - to.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      if (!onScreen(from.y, h) && !onScreen(to.y, h)) continue;
      const a = item.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
        { duration: FLIP_MS, easing: EASING },
      );
      a.id = "flip";
    }
  });
}
