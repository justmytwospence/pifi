import { useLayoutEffect, useRef, useState } from "react";

/** A DOM node that outlives where it is shown, and the places its scrollers were left at. */
export interface StableHost {
  node: HTMLDivElement;
  scrolls: Map<Element, { top: number; left: number }>;
}

/**
 * A node to render a view into (with a portal) that `StableSlot` then shows in one place or
 * another. React keeps the view mounted while it moves, so a change of width, a drawer or a page
 * never costs its state: the message box keeps its text and attachments, a file its unsaved edit.
 */
export function useStableHost(className: string): StableHost | null {
  const [host] = useState<StableHost | null>(() => {
    if (typeof document === "undefined") return null;
    const node = document.createElement("div");
    node.className = className;
    return { node, scrolls: new Map() };
  });
  useLayoutEffect(() => {
    if (!host) return;
    const onScroll = (e: Event) => {
      if (e.target instanceof Element)
        host.scrolls.set(e.target, { top: e.target.scrollTop, left: e.target.scrollLeft });
    };
    host.node.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => host.node.removeEventListener("scroll", onScroll, { capture: true });
  }, [host]);
  return host;
}

/**
 * Shows `host` here until this unmounts or another slot takes it. Render the slot before the
 * portal that fills the host: its effects then find the view in the document.
 */
export function StableSlot({ host }: { host: StableHost | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !host) return;
    el.appendChild(host.node);
    // Taking a node out of the document resets its scrollers.
    for (const [scroller, at] of host.scrolls) {
      if (!host.node.contains(scroller)) host.scrolls.delete(scroller);
      else {
        scroller.scrollTop = at.top;
        scroller.scrollLeft = at.left;
      }
    }
    return () => {
      if (host.node.parentNode === el) el.removeChild(host.node);
    };
  }, [host]);
  return <div ref={ref} className="contents" />;
}
