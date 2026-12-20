import {
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { EDGE, lockAxis, pageResult, rubberBand, velocity } from "./gestures";
import { haptic } from "./haptics";
import { motion as motionTokens } from "./motion";
import { createSwipeProgress, type SwipeProgress } from "./swipeProgress";

/** Drags that start here belong to the element (fields, swipeable rows, opt-outs). */
const IGNORE = "input, textarea, select, [contenteditable], [data-no-swipe], [data-swipe-row]";

/** Whether a drag from `el` would scroll something sideways inside `root` (code, diffs, tabs). */
function inHorizontalScroller(el: HTMLElement | null, root: HTMLElement): boolean {
  for (let n = el; n && n !== root; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 1) {
      const o = getComputedStyle(n).overflowX;
      if (o === "auto" || o === "scroll") return true;
    }
  }
  return false;
}

export interface SwipeTabs {
  /** Spread on the element that takes the swipe (give it `touch-pan-y`). */
  bind: {
    onPointerDown: (e: PointerEvent) => void;
    onPointerMove: (e: PointerEvent) => void;
    onPointerUp: (e: PointerEvent) => void;
    onPointerCancel: (e: PointerEvent) => void;
    onClickCapture: (e: MouseEvent) => void;
  };
  /** The content that follows the finger and slides in when the tab changes. */
  innerRef: RefObject<HTMLDivElement | null>;
  /** Pass to the tab strip so its indicator follows the finger. */
  progress: SwipeProgress;
  /** Pager mode: spread on each pane of the track (inert and hidden unless shown). */
  pane: (id: string) => { inert?: boolean; "data-pane-hidden"?: "" };
}

/** How a pager glides between panes, or back to rest: quick off the finger, soft landing. */
const GLIDE_MS = () => Math.min(motionTokens().push, 320);

const shift = (dx: number) => `translate3d(${dx}px, 0, 0)`;

function reducedMotion(): boolean {
  return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Swipe sideways to move to the neighbouring tab (touch and pen only). The content follows the
 * finger, resists at the first and last tab, and slides in from the side it came from; a tap on
 * a tab slides the same way.
 *
 * With `pager`, `innerRef` is a track holding one full-width pane per id, in order (give it the
 * `pifi-pager` class, and spread `pane(id)` on each pane): the panes sit side by side, the
 * neighbour comes into view with the finger, and a change of tab glides the track across.
 */
export function useSwipeTabs(
  ids: string[],
  value: string,
  onChange: (id: string) => void,
  enabled = true,
  /** Swiping right on the first tab runs this (e.g. back to the list), instead of resisting. */
  onBeforeFirst?: () => void,
  pager = false,
): SwipeTabs {
  const innerRef = useRef<HTMLDivElement>(null);
  const [progress] = useState(createSwipeProgress);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    dx: number;
    axis: "x" | "y" | null;
    samples: { t: number; v: number }[];
    /** Width of the swipe area, read once when the drag locks sideways. */
    width: number;
    /** Pager: where the track was when the finger caught it mid-glide (px). */
    base: number;
  } | null>(null);
  const swallow = useRef(false);
  const prev = useRef(value);
  const idx = ids.indexOf(value);
  const on = enabled && ids.length >= 2 && idx >= 0;

  /** Pager: how far (px) the track sits off its pane, while dragged. */
  const offset = useRef(0);
  const glide = useRef<Animation | null>(null);
  /**
   * Pager: put the track `dx` px off the current pane, and hold it there or glide to rest.
   * While it moves the track is its own compositor layer (`[data-paging]` sets will-change), so
   * a move repaints nothing, and the glide is a Web Animation that runs off the main thread. At
   * rest it is placed by `left` with no transform: a transform would make it the containing
   * block of the panes' fixed overlays (sheets, the full-screen diff).
   */
  const place = (dx: number, motion: "hold" | "glide" | "jump") => {
    const el = innerRef.current;
    if (!el || idx < 0) return;
    const left = `${-idx * 100}%`;
    if (el.style.left !== left) el.style.left = left;
    glide.current?.cancel();
    glide.current = null;
    const rest = () => {
      offset.current = 0;
      el.style.transform = "";
      // Every pane shows while the track moves; at rest only the current one does.
      delete el.dataset.paging;
    };
    if (motion === "jump" || (motion === "glide" && (dx === 0 || reducedMotion()))) {
      rest();
      return;
    }
    if (!("paging" in el.dataset)) el.dataset.paging = "";
    if (motion === "hold") {
      offset.current = dx;
      el.style.transform = shift(dx);
      return;
    }
    offset.current = 0;
    el.style.transform = shift(0);
    if (typeof el.animate !== "function") return rest();
    const a = el.animate([{ transform: shift(dx) }, { transform: shift(0) }], {
      duration: GLIDE_MS(),
      easing: motionTokens().ease,
    });
    glide.current = a;
    a.onfinish = () => {
      if (glide.current === a) {
        glide.current = null;
        rest();
      }
    };
  };
  /** Pager: where a running glide has the track now (px off its pane), to pick it up there. */
  const gliding = (): number => {
    const el = innerRef.current;
    if (!el || !glide.current) return 0;
    try {
      return new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
    } catch {
      return 0;
    }
  };
  useLayoutEffect(() => () => glide.current?.cancel(), []);

  // Pager: glide to the new pane from wherever the track was (the finger's release point, or
  // the old pane after a tap on a tab); a change of panes alone (one added) just moves it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: place reads the current idx
  useLayoutEffect(() => {
    if (!pager) return;
    const from = ids.indexOf(prev.current);
    const changed = prev.current !== value;
    prev.current = value;
    const width = innerRef.current?.parentElement?.offsetWidth ?? 0;
    if (changed && from >= 0 && idx >= 0) place(offset.current + (idx - from) * width, "glide");
    else place(0, "jump");
  }, [pager, value, idx]);

  // Slide the new tab in from the side it came from.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change of tab animates
  useLayoutEffect(() => {
    if (pager) return;
    const from = ids.indexOf(prev.current);
    prev.current = value;
    const el = innerRef.current;
    if (!el || from < 0 || idx < 0 || from === idx) return;
    el.style.transition = "";
    el.style.transform = "";
    if (reducedMotion()) return;
    const dir = idx > from ? 1 : -1;
    el.animate?.(
      [
        { transform: `translateX(${dir * 40}px)`, opacity: 0.3 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 220, easing: motionTokens().ease },
    );
  }, [value]);

  const settle = () => {
    if (pager) return place(offset.current, "glide");
    const el = innerRef.current;
    if (!el) return;
    el.style.transition = `transform 220ms ${motionTokens().ease}`;
    el.style.transform = "";
  };

  const up = (e: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (d?.axis !== "x") return;
    progress.emit(null);
    swallow.current = true;
    window.setTimeout(() => {
      swallow.current = false;
    }, 50);
    const width = d.width;
    const step = e.type === "pointercancel" ? 0 : pageResult(d.dx, velocity(d.samples), width);
    const next = ids[idx + step];
    if (step === -1 && idx === 0 && onBeforeFirst) {
      const el = innerRef.current;
      haptic();
      if (el) {
        el.style.transition = `transform 180ms ${motionTokens().ease}`;
        el.style.transform = pager ? shift(width) : `translateX(${width}px)`;
      }
      window.setTimeout(() => {
        onBeforeFirst();
        if (pager) {
          if (el) el.style.transition = "";
          place(0, "jump");
        } else if (el) {
          el.style.transition = "none";
          el.style.transform = "";
        }
      }, 180);
    } else if (step !== 0 && next !== undefined) {
      const el = innerRef.current;
      // A pager glides on from where the finger left it (the effect on the new value).
      if (el && !pager) {
        el.style.transition = "none";
        el.style.transform = "";
      }
      haptic();
      onChange(next);
    } else settle();
  };

  return {
    innerRef,
    progress,
    pane: (id) => (id === value ? {} : { inert: true, "data-pane-hidden": "" }),
    bind: {
      onPointerUp: up,
      onPointerCancel: up,
      onPointerDown(e) {
        drag.current = null;
        if (!on || !e.isPrimary || (e.pointerType !== "touch" && e.pointerType !== "pen")) return;
        // The left edge belongs to the system's (or our installed app's) back gesture.
        if (e.clientX <= EDGE) return;
        const target = e.target as HTMLElement;
        if (target.closest(IGNORE)) return;
        if (inHorizontalScroller(target, e.currentTarget as HTMLElement)) return;
        drag.current = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          dx: 0,
          axis: null,
          samples: [],
          width: 320,
          base: 0,
        };
      },
      onPointerMove(e) {
        const d = drag.current;
        if (!d || e.pointerId !== d.id) return;
        const dx = e.clientX - d.x;
        if (d.axis === null) {
          d.axis = lockAxis(dx, e.clientY - d.y);
          if (d.axis === null) return;
          if (d.axis === "y") {
            drag.current = null;
            return;
          }
          (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
          // Read layout once here, not on every move (a read after a write forces a layout).
          d.width = (e.currentTarget as HTMLElement).offsetWidth || 320;
          if (pager) d.base = gliding();
        }
        d.dx = dx;
        d.samples.push({ t: e.timeStamp, v: dx });
        d.samples = d.samples.slice(-12);
        const el = innerRef.current;
        if (!el) return;
        const width = d.width;
        const hasNeighbor = dx < 0 ? idx < ids.length - 1 : idx > 0 || !!onBeforeFirst;
        const shown = hasNeighbor ? dx : rubberBand(dx, width) * 0.4;
        if (pager) place(d.base + shown, "hold");
        else {
          el.style.transition = "none";
          el.style.transform = `translateX(${shown}px)`;
        }
        if (hasNeighbor) progress.emit(-dx / width);
      },
      onClickCapture(e) {
        if (swallow.current) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
    },
  };
}
