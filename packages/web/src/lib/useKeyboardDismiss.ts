import { type RefObject, useEffect } from "react";

/** How far a finger must drag down before the keyboard goes. */
const DISMISS_DISTANCE = 24;

/**
 * Drags the keyboard away, as a native chat does: a touch that drags down 24 px or more inside
 * `ref` while a text field has focus blurs it. Needed where the platform shows no Done bar (the
 * iOS app hides WebKit's).
 */
export function useKeyboardDismiss(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let startY: number | null = null;
    const onStart = (e: TouchEvent) => {
      startY = e.touches.length === 1 ? (e.touches[0]?.clientY ?? null) : null;
    };
    const onMove = (e: TouchEvent) => {
      if (startY === null) return;
      const y = e.touches[0]?.clientY ?? startY;
      if (y - startY < DISMISS_DISTANCE) return;
      startY = null;
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement)
        active.blur();
    };
    const onEnd = () => {
      startY = null;
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: true });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, [ref]);
}
