import { type FocusEvent, type RefObject, useCallback, useEffect, useRef } from "react";
import { useCoarsePointer } from "../../app/useBreakpoint";
import { topKeyboardLayer } from "../../components/ui/keyboardLayers";

/**
 * While the palette is open, its search owns the keyboard: one Escape closes it whatever has
 * focus, typing goes into the search, and the search does not stay blurred: focus moved elsewhere
 * comes back, and a search dropped to nowhere closes the palette.
 */
export function usePaletteFocus(
  open: boolean,
  root: RefObject<HTMLElement | null>,
  input: RefObject<HTMLInputElement | null>,
  close: () => void,
): { onInputBlur: (e: FocusEvent<HTMLInputElement>) => void } {
  const closeRef = useRef(close);
  closeRef.current = close;
  const openRef = useRef(open);
  openRef.current = open;
  const coarse = useCoarsePointer();
  const isTop = useCallback(() => topKeyboardLayer()?.root.current === root.current, [root]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.key === "Process" || !isTop()) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
        return;
      }
      const el = input.current;
      if (!el || document.activeElement === el) return;
      if ((e.key.length === 1 || e.key === "Backspace") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        el.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, input, isTop]);

  const onInputBlur = useCallback(
    (e: FocusEvent<HTMLInputElement>) => {
      if (coarse) return;
      if (e.relatedTarget instanceof Node && root.current?.contains(e.relatedTarget)) return;
      requestAnimationFrame(() => {
        const el = input.current;
        if (!openRef.current || !el?.isConnected || !isTop()) return;
        const active = document.activeElement;
        // Inside the palette (an answer's link, its own surface): leave it there.
        if (active && root.current?.contains(active)) return;
        // Dropped to nowhere while this window kept focus: something outside the page (a browser
        // extension's Escape, typically) blurred the search and kept the key. Close, as Escape would.
        if (document.hasFocus() && (!active || active === document.body)) {
          closeRef.current();
          return;
        }
        el.focus({ preventScroll: true });
      });
    },
    [coarse, root, input, isTop],
  );

  return { onInputBlur };
}
