/** A rectangle in pixels. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Squarified treemap (Bruls, Huizing, van Wijk): lay `items` out in `box`, areas proportional to
 * their values, rows filled while that keeps the tiles closer to square. Items keep the order
 * they are given in (pass them largest first); items without a positive value are left out.
 */
export function squarify<T extends { value: number }>(items: T[], box: Box): (T & Box)[] {
  const list = items.filter((it) => it.value > 0);
  const total = list.reduce((n, it) => n + it.value, 0);
  if (!(total > 0) || box.w <= 0 || box.h <= 0) return [];
  const scale = (box.w * box.h) / total;
  const areas = list.map((it) => it.value * scale);
  const out: (T & Box)[] = [];
  const r = { ...box };
  const worst = (sum: number, min: number, max: number, side: number) =>
    Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min));
  let start = 0;
  while (start < list.length) {
    const side = Math.min(r.w, r.h);
    let end = start + 1;
    let sum = areas[start]!;
    let min = sum;
    let max = sum;
    while (end < list.length) {
      const a = areas[end]!;
      const next = worst(sum + a, Math.min(min, a), Math.max(max, a), side);
      if (next > worst(sum, min, max, side)) break;
      sum += a;
      min = Math.min(min, a);
      max = Math.max(max, a);
      end++;
    }
    const last = end === list.length;
    if (r.w >= r.h) {
      // A column along the left edge; the last one takes what is left, against rounding.
      const cw = last ? r.w : sum / r.h;
      let y = r.y;
      for (let i = start; i < end; i++) {
        const h = i === end - 1 ? r.y + r.h - y : areas[i]! / cw;
        out.push({ ...list[i]!, x: r.x, y, w: cw, h });
        y += h;
      }
      r.x += cw;
      r.w -= cw;
    } else {
      const rh = last ? r.h : sum / r.w;
      let x = r.x;
      for (let i = start; i < end; i++) {
        const w = i === end - 1 ? r.x + r.w - x : areas[i]! / rh;
        out.push({ ...list[i]!, x, y: r.y, w, h: rh });
        x += w;
      }
      r.y += rh;
      r.h -= rh;
    }
    start = end;
  }
  return out;
}

export interface TreeLeaf {
  key: string;
  label: string;
  value: number;
  /** The part of `value` that is estimated, drawn lighter. */
  soft: number;
  /** Its own color, where a leaf is not a shade of its group's. */
  color?: string;
}

export interface TreeGroup {
  key: string;
  label: string;
  color: string;
  value: number;
  soft: number;
  leaves: TreeLeaf[];
}

export type Tile = Box & {
  /** Unique across the map, stable across metrics and zoom, so a tile can move to its new place. */
  id: string;
  kind: "group" | "leaf" | "rest";
  group: string;
  /** The leaf's key; for a group or the rest, the group's. */
  key: string;
  label: string;
  value: number;
  soft: number;
  /** Rest: how many leaves it folds in (0 when it only holds what no leaf accounts for). */
  count: number;
  /** Header band height of a group tile. */
  head: number;
  /** The leaf's value against its group's largest leaf, for its shade. */
  weight: number;
  /** A leaf's own color, if it has one. */
  color?: string;
};

/** Leaves smaller than this many square pixels fold into their group's rest tile. */
export const MIN_LEAF_AREA = 900;
const MAX_LEAVES = 40;
const HEAD = 20;

function leafTiles(g: TreeGroup, box: Box): Tile[] {
  if (box.w < 6 || box.h < 6) return [];
  const sorted = [...g.leaves].filter((l) => l.value > 0).sort((a, b) => b.value - a.value);
  // Nothing to split the group by (its parts are not known, or not loaded): the group stands alone.
  if (sorted.length === 0) return [];
  const listed = sorted.reduce((n, l) => n + l.value, 0);
  const total = Math.max(g.value, listed);
  if (!(total > 0)) return [];
  const perValue = (box.w * box.h) / total;
  const kept: TreeLeaf[] = [];
  let restValue = Math.max(0, g.value - listed);
  let restSoft = 0;
  let count = 0;
  for (const l of sorted) {
    if (kept.length < MAX_LEAVES && l.value * perValue >= MIN_LEAF_AREA) kept.push(l);
    else {
      restValue += l.value;
      restSoft += l.soft;
      count++;
    }
  }
  // Leaves that would not fill a sliver are not worth a rest tile of their own.
  if (restValue * perValue < 4) restValue = 0;
  const max = kept[0]?.value ?? 1;
  const items = [
    ...kept.map((l) => ({ ...l, kind: "leaf" as const, count: 0 })),
    ...(restValue > 0
      ? [
          {
            key: `${g.key}\u0000rest`,
            label: count > 0 ? `+${count}` : "Other",
            value: restValue,
            soft: restSoft,
            kind: "rest" as const,
            count,
          },
        ]
      : []),
  ];
  return squarify(items, box).map((t) => ({
    ...t,
    id: t.kind === "rest" ? `r:${g.key}` : `s:${t.key}`,
    group: g.key,
    head: 0,
    weight: t.kind === "leaf" ? t.value / max : 0,
  }));
}

/**
 * The tiles of a two-level map: one per group, with its leaves inside below a header band. With
 * `zoom`, that group alone fills the box and only its leaves are shown.
 */
export function layoutTree(groups: TreeGroup[], W: number, H: number, zoom: string | null): Tile[] {
  const box = { x: 0, y: 0, w: W, h: H };
  const groupTile = (g: TreeGroup, b: Box, head: number): Tile => ({
    ...b,
    id: `g:${g.key}`,
    kind: "group",
    group: g.key,
    key: g.key,
    label: g.label,
    value: g.value,
    soft: g.soft,
    count: 0,
    head,
    weight: 1,
  });
  const z = zoom ? groups.find((g) => g.key === zoom) : undefined;
  if (z) return [groupTile(z, box, 0), ...leafTiles(z, box)];
  const sorted = [...groups].sort((a, b) => b.value - a.value);
  const out: Tile[] = [];
  for (const b of squarify(sorted, box)) {
    const head = b.w >= 64 && b.h >= 44 ? HEAD : 0;
    out.push(groupTile(b, b, head));
    const pad = head ? 2 : 1;
    out.push(
      ...leafTiles(b, {
        x: b.x + pad,
        y: b.y + (head || pad),
        w: b.w - 2 * pad,
        h: b.h - (head || pad) - pad,
      }),
    );
  }
  return out;
}

/**
 * The tiles to draw. While the leaves are loading, a rest tile that folds no leaf only stands for
 * what has not arrived yet, so it is left out and its group's body shows the wait instead.
 */
export function shownTiles(tiles: Tile[], loading: boolean): Tile[] {
  return loading ? tiles.filter((t) => !(t.kind === "rest" && t.count === 0)) : tiles;
}
