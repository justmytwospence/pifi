import { useEffect, useRef } from "react";
import { EDGE, edgeBackResult, lockAxis, velocity } from "../../lib/gestures";
import { motion } from "../../lib/motion";
import { topBack } from "../chrome";

export interface SwipeBackControl {
  /** Whether there is a screen to go back to. */
  canPop(): boolean;
  /** The screen underneath (shown once `show()` has rendered). */
  under(): HTMLElement | null;
  top(): HTMLElement | null;
  /** Make the screen underneath visible. */
  show(): void;
  /** The drag ended: `committed` goes back. */
  settle(committed: boolean): void;
}

/**
 * Swipe from the left edge to go back, as in a native iOS app: the top screen follows the finger
 * and the one beneath slides out from under it. A view that registered its own back (an open
 * image, a panel over the chat) gets it first. Only where the system has no back gesture of its
 * own: the installed iOS web app.
 */
export function useStackSwipeBack(enabled: boolean, ctl: SwipeBackControl): void {
  const latest = useRef(ctl);
  latest.current = ctl;
  useEffect(() => {
    if (!enabled) return;
    let track: {
      x: number;
      y: number;
      dx: number;
      axis: "x" | "y" | null;
      samples: { t: number; v: number }[];
      own: (() => void) | null;
    } | null = null;
    const els = () => ({ top: latest.current.top(), under: latest.current.under() });
    const place = (dx: number, width: number, transition: string) => {
      const { top, under } = els();
      if (top) {
        top.style.transition = transition;
        top.style.transform = dx ? `translateX(${dx}px)` : "";
        top.style.boxShadow = dx ? "-8px 0 24px rgb(0 0 0 / 0.25)" : "";
      }
      if (under) {
        const f = width ? Math.min(1, dx / width) : 1;
        under.style.transition = transition;
        under.style.transform = f < 1 ? `translateX(${-28 * (1 - f)}%)` : "";
      }
    };
    const clear = () => {
      for (const el of Object.values(els())) {
        if (!el) continue;
        el.style.transition = "";
        el.style.transform = "";
        el.style.boxShadow = "";
      }
    };
    const onStart = (e: TouchEvent) => {
      track = null;
      const t = e.touches[0];
      if (e.touches.length !== 1 || !t || t.clientX > EDGE) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const own = topBack();
      if (!own && !latest.current.canPop()) return;
      track = { x: t.clientX, y: t.clientY, dx: 0, axis: null, samples: [], own };
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!track || !t) return;
      const dx = t.clientX - track.x;
      if (track.axis === null) {
        track.axis = lockAxis(dx, t.clientY - track.y);
        if (track.axis === null) return;
        if (track.axis === "x" && !track.own) latest.current.show();
      }
      if (track.axis === "y" || dx <= 0) {
        if (track.axis === "y") track = null;
        return;
      }
      e.preventDefault();
      track.dx = dx;
      track.samples.push({ t: e.timeStamp, v: dx });
      track.samples = track.samples.slice(-12);
      place(dx, track.own ? 0 : window.innerWidth, "none");
    };
    const onEnd = (e: TouchEvent) => {
      const d = track;
      track = null;
      if (d?.axis !== "x") return;
      const width = window.innerWidth;
      const ease = `${Math.min(motion().push, 260)}ms ${motion().ease}`;
      const commit =
        d.dx > 0 && e.type === "touchend" && edgeBackResult(d.dx, velocity(d.samples), width);
      place(commit ? width : 0, d.own ? 0 : width, `transform ${ease}`);
      window.setTimeout(
        () => {
          if (commit) {
            if (d.own) d.own();
            else latest.current.settle(true);
          } else if (!d.own) latest.current.settle(false);
          requestAnimationFrame(() => requestAnimationFrame(clear));
        },
        Math.min(motion().push, 260),
      );
    };
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", onEnd);
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onEnd);
      clear();
    };
  }, [enabled]);
}
