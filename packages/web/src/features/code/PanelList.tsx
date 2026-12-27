import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { CountBadge } from "../../components/ui/Badge";
import { Splitter } from "../../components/ui/Splitter";
import { cn } from "../../lib/cn";
import type { InspectorTab } from "./context";
import type { InspectorTabInfo } from "./inspectorTabs";

export const PANEL_MIN = 120;
const PANEL_DEFAULT = 260;
const HEADER = 36;
/** A view's header and its resize handle. */
const FRAME = HEADER + 6;
/** How much of the list below stays in sight. */
const PEEK = 160;

/** The height of an open view's body nobody resized: an equal share of the sidebar. */
export function panelShare(room: number, count: number): number {
  if (room <= 0 || count === 0) return PANEL_DEFAULT;
  const each = Math.max((room - PEEK) / count - FRAME, PANEL_DEFAULT);
  return Math.round(Math.max(PANEL_MIN, Math.min(each, room - FRAME)));
}

export const panelDomId = (tab: InspectorTab) => `panel-${tab.replace(/[^\w-]/g, "_")}`;

/**
 * The session's open views, one under the other in a fixed order, each with its own height and
 * scrolling. `single` shows just one, filling the page, as a phone does; the views are the same
 * elements either way, so turning the screen loses nothing in them.
 */
export function PanelList({
  tabs,
  expanded,
  heights,
  single = null,
  room,
  asked,
  matches,
  keep,
  onToggle,
  onResize,
  renderPane,
}: {
  tabs: readonly InspectorTabInfo[];
  expanded: readonly InspectorTab[];
  heights: Partial<Record<InspectorTab, number>>;
  single?: InspectorTab | null;
  /** The sidebar's own height, which the views share. */
  room: number;
  /** The view to bring into sight, again whenever `n` changes. */
  asked: { tab: InspectorTab; n: number };
  /** Whether a search still lists this view. */
  matches: (tab: InspectorTab) => boolean;
  /** On screen, or a closed view that stays mounted with what was typed and read in it. */
  keep: (tab: InspectorTab) => boolean;
  onToggle: (tab: InspectorTab) => void;
  /** Null: back to its share. */
  onResize: (tab: InspectorTab, height: number | null) => void;
  renderPane: (tab: InspectorTab) => { body: ReactNode; flush?: boolean };
}) {
  const share = panelShare(room, expanded.length);
  const max = Math.max(PANEL_MIN, room - FRAME);
  const target = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time it is asked for
  useEffect(() => {
    const section = target.current;
    const scroller = section?.parentElement;
    if (!section || !scroller || single) return;
    const s = section.getBoundingClientRect();
    const v = scroller.getBoundingClientRect();
    if (s.top < v.top || s.height > v.height) scroller.scrollTop += s.top - v.top;
    else if (s.bottom > v.bottom) scroller.scrollTop += s.bottom - v.bottom;
  }, [asked.tab, asked.n, single]);
  return tabs.map((info) => {
    const { id } = info;
    const open = single ? single === id : expanded.includes(id);
    if (!keep(id)) return null;
    const shown = open && (single !== null || matches(id));
    const height = Math.min(max, Math.max(PANEL_MIN, heights[id] ?? share));
    const pane = renderPane(id);
    return (
      // Its heading button names it; the view inside brings its own regions.
      <div
        key={id}
        ref={asked.tab === id ? target : undefined}
        data-panel={id}
        hidden={!shown}
        className={cn("min-w-0", shown && "flex flex-col", single ? "min-h-0 flex-1" : "shrink-0")}
      >
        {!single && (
          <button
            type="button"
            data-keyboard-item
            aria-expanded
            aria-controls={panelDomId(id)}
            onClick={() => onToggle(id)}
            style={{ minHeight: HEADER }}
            className="flex w-full min-w-0 shrink-0 items-center gap-2 bg-surface-2/60 px-4 text-left text-sm font-semibold outline-offset-[-2px] hover:bg-surface-2"
          >
            <ChevronRight aria-hidden className="size-3.5 shrink-0 rotate-90 text-subtle" />
            <info.icon aria-hidden className="size-4 shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate">{info.label}</span>
            {info.detail && (
              <span className="max-w-[50%] min-w-0 truncate text-xs font-normal text-muted">
                {info.detail}
              </span>
            )}
            {info.count !== undefined && (
              <CountBadge count={info.count} label={info.countLabel ?? ""} tone={info.tone} />
            )}
          </button>
        )}
        <div
          id={panelDomId(id)}
          data-scroll-root
          style={single ? undefined : { height }}
          className={cn(
            "relative min-h-0 min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain",
            single && "flex-1",
            pane.flush ? "p-0" : single ? "p-3" : "px-4 py-2",
          )}
        >
          {pane.body}
        </div>
        {!single && (
          <Splitter
            label={`Resize ${info.label}`}
            orientation="horizontal"
            value={height}
            min={PANEL_MIN}
            max={max}
            onChange={(px) => onResize(id, px)}
            onReset={() => onResize(id, null)}
          />
        )}
      </div>
    );
  });
}
