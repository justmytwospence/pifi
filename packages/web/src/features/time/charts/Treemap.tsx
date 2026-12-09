import { type ReactNode, useEffect, useRef, useState } from "react";
import { topKeyboardLayer } from "../../../components/ui/keyboardLayers";
import { cn } from "../../../lib/cn";
import { fmtPct, ratio } from "../format";
import { Tip } from "../ui";
import { Sized } from "./Sized";
import { layoutTree, shownTiles, type Tile, type TreeGroup } from "./squarify";

const mix = (color: string, pct: number) =>
  `color-mix(in oklab, ${color} ${Math.round(pct)}%, var(--pifi-surface))`;
/** Estimated time: the tile's own color, washed out toward the page. */
const SOFT = "color-mix(in oklab, var(--pifi-surface) 50%, transparent)";
/** Tiles sliding to their new places, after a zoom only. */
const MOVE =
  "motion-safe:transition-[left,top,width,height,opacity] motion-safe:duration-500 motion-safe:ease-[cubic-bezier(0.2,0,0,1)]";
/** Dimming on hover, always. */
const FADE = "motion-safe:transition-opacity motion-safe:duration-150";
/** How long tiles may still be sliding after a zoom. */
const MOVE_MS = 600;

/**
 * A two-level map of where the range went: a tile per project sized by the chosen metric, its Pi
 * sessions inside. Tiles keep their identity across metrics and zoom, so a change of either moves
 * them to their new places instead of redrawing the map.
 */
export function Treemap({
  groups,
  zoom,
  lit,
  onLit,
  litLeaf = null,
  onTile,
  format,
  tip,
  menu,
  onGroup,
  onZoomOut,
  empty,
  loading = false,
  view,
}: {
  groups: TreeGroup[];
  /** The group that fills the map, its leaves only. */
  zoom: string | null;
  /** The group lit from elsewhere on the page (the table, the bars). */
  lit: string | null;
  onLit: (group: string | null) => void;
  /** In a zoomed map, the leaf lit from elsewhere (the sessions table). */
  litLeaf?: string | null;
  /** The tile under the pointer, as it changes. */
  onTile?: (tile: Tile | null) => void;
  format: (v: number) => string;
  tip: (t: Tile) => ReactNode;
  /** The pinned panel for a leaf selected in a zoomed map. */
  menu?: (t: Tile, close: () => void) => ReactNode;
  onGroup: (key: string) => void;
  onZoomOut: () => void;
  empty: ReactNode;
  /**
   * The leaves are still on their way: groups keep their place and header, and what their leaves
   * do not yet account for is drawn as a pulse instead of an "Other" tile.
   */
  loading?: boolean;
  /**
   * What the map shows: its range, grouping, measure, estimates and pinned day. A new view is
   * drawn afresh with a quick fade; only a zoom within one view slides the tiles.
   */
  view?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hov, setHov] = useState<{ id: string; x: number; y: number } | null>(null);
  const [open, setOpen] = useState<{ id: string; x: number; y: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new zoom closes the panel
  useEffect(() => setOpen(null), [zoom]);
  // The latest zoom-out, so the key listener is not re-added on every render.
  const zoomOut = useRef(onZoomOut);
  zoomOut.current = onZoomOut;
  // Tiles slide only for a zoom, the one change where following a tile helps. Anything else that
  // moves them (a new measure, a pinned day, data arriving, the box resizing) redraws in place.
  const shownZoom = useRef(zoom);
  const slideUntil = useRef(0);
  if (shownZoom.current !== zoom) {
    shownZoom.current = zoom;
    slideUntil.current = performance.now() + MOVE_MS;
  }
  const slide = performance.now() < slideUntil.current;
  // The last layout, kept while only the pointer moves.
  const laid = useRef<{
    groups: TreeGroup[];
    W: number;
    H: number;
    zoom: string | null;
    tiles: Tile[];
  } | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      // A menu, overlay or dialog that is open takes Escape first.
      if (topKeyboardLayer()) return;
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest("input, textarea, select, [contenteditable], [role=dialog]")) return;
      if (open) setOpen(null);
      else if (zoom) zoomOut.current();
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, zoom]);

  const total = groups.reduce((n, g) => n + g.value, 0);
  // Zoomed into a group with nothing for this measure: say so, rather than draw an empty tile.
  const drawn = zoom ? (groups.find((g) => g.key === zoom)?.value ?? 0) : total;
  if (!(drawn > 0)) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-subtle">{empty}</div>
    );
  }
  const color = new Map(groups.map((g) => [g.key, g.color]));
  // A project's sessions can add up to a little more than the project (they are counted apart).
  const groupValue = new Map(
    groups.map((g) => [
      g.key,
      Math.max(
        g.value,
        g.leaves.reduce((n, l) => n + l.value, 0),
      ),
    ]),
  );
  const at = (e: { clientX: number; clientY: number }) => {
    const r = ref.current?.getBoundingClientRect();
    return r ? { x: e.clientX - r.left, y: e.clientY - r.top } : { x: 0, y: 0 };
  };

  return (
    <Sized>
      {(W, H) => {
        const c = laid.current;
        const all =
          c && c.groups === groups && c.W === W && c.H === H && c.zoom === zoom
            ? c.tiles
            : layoutTree(groups, W, H, zoom);
        laid.current = { groups, W, H, zoom, tiles: all };
        const tiles = shownTiles(all, loading);
        const byId = new Map(tiles.map((t) => [t.id, t]));
        const shown = hov && !open ? byId.get(hov.id) : undefined;
        const pinned = open ? byId.get(open.id) : undefined;
        return (
          <div
            key={view}
            ref={ref}
            aria-busy={loading || undefined}
            className="relative h-full w-full select-none motion-safe:animate-[pifi-fade-in_140ms_ease-out]"
            onPointerLeave={() => {
              setHov(null);
              onLit(null);
              onTile?.(null);
            }}
          >
            {tiles.map((t) => {
              const c = color.get(t.group) ?? "var(--pifi-subtle)";
              const dim = zoom
                ? litLeaf !== null && t.kind !== "group" && t.key !== litLeaf
                : lit !== null && lit !== t.group;
              const hot =
                hov?.id === t.id ||
                open?.id === t.id ||
                (!!zoom && t.kind === "leaf" && t.key === litLeaf);
              const inset = t.kind === "group" ? 0 : 1;
              const share = zoom
                ? ratio(t.value, groupValue.get(t.group) ?? 0)
                : t.kind === "group"
                  ? ratio(t.value, total)
                  : null;
              const big = t.w >= 52 && t.h >= 20;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-label={`${t.label}, ${format(t.value)}${share !== null ? `, ${fmtPct(share)}` : ""}`}
                  className={cn(
                    "absolute flex flex-col items-stretch justify-start overflow-hidden text-left outline-none focus-visible:ring-2 focus-visible:ring-text",
                    t.kind === "group" ? "rounded-[3px]" : "rounded-[2px]",
                    slide ? MOVE : FADE,
                  )}
                  style={{
                    left: t.x + inset,
                    top: t.y + inset,
                    width: Math.max(0, t.w - 2 * inset),
                    height: Math.max(0, t.h - 2 * inset),
                    opacity: dim ? 0.35 : 1,
                    background:
                      t.kind === "group"
                        ? mix(c, zoom ? 10 : t.head ? 16 : 55)
                        : t.kind === "rest"
                          ? mix(c, 24)
                          : t.color
                            ? // A leaf's own color (an effort level) is its meaning: keep it strong.
                              mix(t.color, 62 + 26 * Math.sqrt(t.weight))
                            : mix(c, 34 + 40 * Math.sqrt(t.weight)),
                    boxShadow:
                      hot && t.kind !== "group" ? "inset 0 0 0 1.5px var(--pifi-text)" : undefined,
                    zIndex: t.kind === "group" ? 0 : 1,
                  }}
                  onPointerMove={(e) => {
                    if (hov?.id !== t.id) onTile?.(t);
                    setHov({ id: t.id, ...at(e) });
                    onLit(t.group);
                  }}
                  onClick={(e) => {
                    if (!zoom) onGroup(t.group);
                    else if (t.kind === "leaf" && menu) {
                      // From the keyboard a click has no pointer position: use the tile's middle.
                      const p = e.detail === 0 ? { x: t.x + t.w / 2, y: t.y + t.h / 2 } : at(e);
                      setOpen(open?.id === t.id ? null : { id: t.id, ...p });
                    }
                  }}
                >
                  {loading && t.kind === "group" ? (
                    <span
                      aria-hidden
                      className="absolute inset-x-0 bottom-0 motion-safe:animate-pulse"
                      style={{
                        top: t.head,
                        background: mix(c, zoom ? 10 : 22),
                      }}
                    />
                  ) : null}
                  {t.kind !== "group" && t.soft > 0 && t.value > 0 ? (
                    <span
                      aria-hidden
                      className={cn("absolute inset-x-0 bottom-0", slide && MOVE)}
                      style={{
                        height: `${Math.min(100, (t.soft / t.value) * 100)}%`,
                        background: SOFT,
                      }}
                    />
                  ) : null}
                  {t.kind === "group" ? (
                    t.head ? (
                      <span className="relative flex h-5 items-center gap-1.5 px-1.5 text-[11px] whitespace-nowrap">
                        <i
                          aria-hidden
                          className="size-2 shrink-0 rounded-[2px]"
                          style={{ background: c }}
                        />
                        <span className="min-w-0 truncate font-semibold">{t.label}</span>
                        {t.w >= 110 ? (
                          <span className="shrink-0 text-muted tabular-nums">
                            {format(t.value)}
                          </span>
                        ) : null}
                        {share !== null && t.w > 150 ? (
                          <span className="shrink-0 text-subtle tabular-nums">{fmtPct(share)}</span>
                        ) : null}
                      </span>
                    ) : null
                  ) : big ? (
                    <span className="relative block px-1.5 py-1 text-[11px] leading-tight whitespace-nowrap">
                      <span
                        className={cn(
                          "block truncate",
                          t.kind === "rest" ? "text-text/75" : "font-medium",
                        )}
                      >
                        {t.kind === "rest" && t.count > 0 ? `${t.count} more` : t.label}
                      </span>
                      {t.h >= 34 ? (
                        <span className="block truncate text-text/70 tabular-nums">
                          {format(t.value)}
                          {zoom && share !== null && t.w > 90 ? ` \u00b7 ${fmtPct(share)}` : ""}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </button>
              );
            })}
            {shown ? (
              <Tip x={hov!.x} y={Math.max(0, Math.min(hov!.y, H - 190))} flip={hov!.x > W * 0.6}>
                {tip(shown)}
              </Tip>
            ) : null}
            {pinned && open && menu ? (
              <div
                className="absolute z-40 min-w-48 max-w-72 rounded-lg border border-border bg-surface p-2.5 text-xs shadow-pop"
                style={{
                  ...(open.x > W * 0.6 ? { right: W - open.x + 6 } : { left: open.x + 6 }),
                  top: Math.max(0, Math.min(open.y, H - 200)),
                }}
                onPointerMove={(e) => e.stopPropagation()}
              >
                {menu(pinned, () => setOpen(null))}
              </div>
            ) : null}
          </div>
        );
      }}
    </Sized>
  );
}
