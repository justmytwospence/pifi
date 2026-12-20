import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  MessageCircleQuestion,
  Minimize2,
} from "lucide-react";
import { type PointerEvent, useRef } from "react";
import { InteractionCard, isDocumentPresentation } from "../../components/intent/InteractionCard";
import { IconButton } from "../../components/ui/IconButton";
import { cn } from "../../lib/cn";
import { SLOP } from "../../lib/gestures";
import { type DockController, type DockSize, dragDockSize } from "./dockState";
import { interactionDomId } from "./model";

/** Pointer handlers that turn a vertical drag on the dock header into a size change (touch/pen). */
function useDockDrag(size: DockSize | null, setSize: (s: DockSize) => void, enabled: boolean) {
  const start = useRef<{ y: number; captured: boolean } | null>(null);
  if (!enabled || size === null) return {};
  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.pointerType === "mouse") return;
      start.current = { y: e.clientY, captured: false };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const s = start.current;
      if (!s || s.captured || Math.abs(e.clientY - s.y) <= SLOP) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      s.captured = true;
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      const s = start.current;
      start.current = null;
      if (!s?.captured) return;
      const next = dragDockSize(size, e.clientY - s.y);
      if (next !== size) setSize(next);
    },
    onPointerCancel: () => {
      start.current = null;
    },
  };
}

/**
 * The session's pending questions, approvals and plan answers, docked above the composer: one at
 * a time, with a pager when several wait. The transcript shows only a plan's text and, once
 * answered, one line where the question was asked. The dock has three sizes: folded to its title,
 * half, and full (it replaces the transcript).
 */
export function RequestDock({
  dock,
  readOnlyReason,
  collapsed,
  mobile,
}: {
  dock: DockController;
  /** Answer controls hidden with this reason (read-only view, host offline). */
  readOnlyReason: string | null;
  /** The phone composer has focus: show only the title. */
  collapsed: boolean;
  /** Phone: a grab handle, and dragging the header changes the size. */
  mobile: boolean;
}) {
  const { pending, current, index, size } = dock;
  const drag = useDockDrag(size, dock.setSize, mobile);
  if (!current || !size) return null;
  const full = size === "full";
  const folded = collapsed || size === "peek";
  return (
    <section
      data-testid="request-dock"
      data-size={folded ? "peek" : size}
      aria-label="Needs input"
      className={cn(
        "flex min-w-0 flex-col rounded-lg border border-border-strong bg-bg",
        "pifi-dock phone:border-transparent phone:bg-surface phone:px-1.5",
        full && "min-h-0 flex-1",
      )}
    >
      {mobile && (
        <div
          aria-hidden
          className="pifi-grab mx-auto mt-1.5 h-1 w-9 shrink-0 rounded-full bg-border-strong"
        />
      )}
      <header
        {...drag}
        className={cn("flex min-w-0 items-center gap-2 px-3 py-1.5", mobile && "touch-none")}
      >
        <MessageCircleQuestion aria-hidden className="size-4 shrink-0 text-warning" />
        <button
          type="button"
          aria-expanded={!folded}
          aria-label={folded ? "Show the question" : "Fold the question"}
          onClick={() => dock.setSize(folded ? "half" : "peek")}
          className="tap min-w-0 flex-1 truncate text-left text-xs font-medium text-muted phone:text-footnote phone:font-semibold phone:text-warning"
        >
          {folded ? current.title : "Needs input"}
        </button>
        {pending.length > 1 && (
          <>
            <span className="shrink-0 text-xs text-muted tabular-nums">
              {index + 1} of {pending.length}
            </span>
            <IconButton
              size="sm"
              label="Previous question"
              icon={<ChevronLeft className="size-4" />}
              disabled={index === 0}
              onClick={() => dock.select(pending[index - 1]!.id)}
            />
            <IconButton
              size="sm"
              label="Next question"
              icon={<ChevronRight className="size-4" />}
              disabled={index === pending.length - 1}
              onClick={() => dock.select(pending[index + 1]!.id)}
            />
          </>
        )}
        <IconButton
          size="sm"
          label={full ? "Exit full screen" : "Full screen"}
          icon={full ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          onClick={() => dock.setSize(full ? "half" : "full")}
        />
      </header>
      {/* Every card stays mounted, so a half-filled form survives paging and folding. */}
      <div
        className={cn(
          "min-w-0 overflow-y-auto overscroll-contain",
          // A plan fills a full dock edge to edge, with its own header and answer bar.
          full
            ? current && isDocumentPresentation(current.presentation)
              ? "min-h-0 flex-1"
              : "min-h-0 flex-1 p-3"
            : "max-h-[45dvh] px-3 pb-3",
          folded && "hidden",
        )}
      >
        {pending.map((i) => {
          const doc = isDocumentPresentation(i.presentation);
          return (
            <div
              key={i.id}
              hidden={i.id !== current.id}
              data-testid="interaction-card"
              data-interaction-id={i.id}
              data-state={i.state}
              // A plan's text in the transcript carries the id; any other question lives only here.
              id={doc ? undefined : interactionDomId(i.id)}
            >
              {doc && full ? (
                <InteractionCard
                  mode="card"
                  interaction={i}
                  readOnlyReason={readOnlyReason}
                  dense={!full}
                  flush
                />
              ) : (
                <InteractionCard
                  mode="dock"
                  dense={!full}
                  interaction={i}
                  readOnlyReason={readOnlyReason}
                  planAnchorId={doc ? interactionDomId(i.id) : undefined}
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
