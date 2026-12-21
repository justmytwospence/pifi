import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Splitter } from "../../components/ui/Splitter";
import { cn } from "../../lib/cn";
import { useElementHeight } from "./hooks";

/**
 * A DOM node that outlives where it is shown: a view rendered into it with a portal keeps its
 * React state while `HostSlot` moves it between places (the conversation's place, the region
 * beside it), so a geometry change never remounts an open document.
 */
export function useDetachedHost(className: string): HTMLDivElement | null {
  const [host] = useState(() => {
    if (typeof document === "undefined") return null;
    const el = document.createElement("div");
    el.className = className;
    return el;
  });
  return host;
}

/** Shows `host` here; it leaves when this unmounts or another slot takes it. */
export function HostSlot({ host, hidden }: { host: HTMLElement | null; hidden?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !host) return;
    el.appendChild(host);
    return () => {
      if (host.parentNode === el) el.removeChild(host);
    };
  }, [host]);
  useLayoutEffect(() => {
    if (host) host.style.display = hidden ? "none" : "";
  }, [host, hidden]);
  return <div ref={ref} className="contents" />;
}

/** The share of the secondary region a document takes above its inspector. */
export const DOC_SHARE = { min: 0.35, max: 0.8, default: 0.65 } as const;
/** Each of the two keeps at least this much height; below twice it, the document has it alone. */
export const SECTION_MIN = 120;
/** Below this height the inspector is not shown under a document (Back to it instead). */
export const STACK_MIN = 300;

/**
 * The region beside the conversation: what is inspected (`top`: a document with its tabs, or the
 * steps of a run) above the inspector it was opened from (`bottom`), split by a row splitter.
 * `focusTop` (Focus document) hides the bottom section only. With nothing on top, the inspector
 * fills it. The bottom stays at one place in the tree, so the inspector never remounts.
 */
export function WorkspaceArea({
  top,
  bottom,
  focusTop,
  className,
  style,
}: {
  top: ReactNode | null;
  bottom: ReactNode | null;
  focusTop: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  const [ref, height] = useElementHeight<HTMLDivElement>();
  const [share, setShare] = useState<number>(DOC_SHARE.default);
  const stacked = top !== null && bottom !== null && !focusTop && height >= STACK_MIN;
  const min = Math.max(SECTION_MIN, Math.round(height * DOC_SHARE.min));
  const max = Math.min(height - SECTION_MIN, Math.round(height * DOC_SHARE.max));
  const topPx = Math.min(max, Math.max(min, Math.round(height * share)));
  return (
    <div
      ref={ref}
      data-testid="workspace-area"
      className={cn("flex min-h-0 min-w-0 flex-col", className)}
      style={style}
    >
      {top !== null && (
        <div
          data-testid="workspace-top"
          className={cn("flex min-h-0 min-w-0 flex-col", stacked ? "shrink-0" : "flex-1")}
          style={stacked ? { height: topPx } : undefined}
        >
          {top}
        </div>
      )}
      {stacked && (
        <Splitter
          label="Resize document"
          orientation="horizontal"
          value={topPx}
          min={min}
          max={max}
          onChange={(px) => height > 0 && setShare(px / height)}
          onReset={() => setShare(DOC_SHARE.default)}
        />
      )}
      {bottom !== null && (
        <div
          data-testid="workspace-bottom"
          hidden={top !== null && !stacked}
          className={cn(
            "min-h-0 min-w-0 flex-1 flex-col",
            top !== null && !stacked ? "hidden" : "flex",
          )}
        >
          {bottom}
        </div>
      )}
    </div>
  );
}
