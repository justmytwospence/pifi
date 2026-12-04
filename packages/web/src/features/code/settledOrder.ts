import { useEffect, useMemo, useRef, useState } from "react";
import type { NavRow, NavSection, SessionList } from "./model";

/** The order of a session list: its rows, and its sections with their rows. */
export interface ListOrder {
  rows: string[];
  sections: { key: string; rows: string[] }[];
}

/** A reorder that is still moving is shown after this long without a further change (ms). */
export const SETTLE_MS = 1500;
/** ...and never later than this after the list first differed (ms). */
export const SETTLE_MAX_MS = 6000;

export function orderOf(list: SessionList): ListOrder {
  return {
    rows: list.rows.map((r) => r.session.id),
    sections: list.sections.map((s) => ({ key: s.key, rows: s.rows.map((r) => r.session.id) })),
  };
}

const sameIds = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

export function sameOrder(a: ListOrder, b: ListOrder): boolean {
  return (
    sameIds(a.rows, b.rows) &&
    a.sections.length === b.sections.length &&
    a.sections.every((s, i) => s.key === b.sections[i]!.key && sameIds(s.rows, b.sections[i]!.rows))
  );
}

const sorted = (ids: string[]) => [...ids].sort();

/** The same rows in the same sections, however they are ordered: nothing came or went. */
export function sameMembership(a: ListOrder, b: ListOrder): boolean {
  if (!sameIds(sorted(a.rows), sorted(b.rows))) return false;
  if (a.sections.length !== b.sections.length) return false;
  const keys = new Map(b.sections.map((s) => [s.key, s.rows]));
  return a.sections.every((s) => {
    const other = keys.get(s.key);
    return !!other && sameIds(sorted(s.rows), sorted(other));
  });
}

function byHeld<T>(rows: T[], id: (r: T) => string, held: string[]): T[] {
  const at = new Map(held.map((x, i) => [x, i]));
  return [...rows].sort((a, b) => (at.get(id(a)) ?? 0) - (at.get(id(b)) ?? 0));
}

/** `live` (its latest rows and details) with the rows and sections in the `held` order. */
export function inOrder(live: SessionList, held: ListOrder): SessionList {
  const rowId = (r: NavRow) => r.session.id;
  const heldSections = new Map(held.sections.map((s, i) => [s.key, { i, rows: s.rows }]));
  const sections: NavSection[] = [...live.sections]
    .sort((a, b) => (heldSections.get(a.key)?.i ?? 0) - (heldSections.get(b.key)?.i ?? 0))
    .map((s) => ({ ...s, rows: byHeld(s.rows, rowId, heldSections.get(s.key)?.rows ?? []) }));
  return { rows: byHeld(live.rows, rowId, held.rows), sections };
}

/**
 * Rows that swap places back and forth (two sessions trading the top spot as they work) flicker.
 * The list keeps its shown order until the live order has held still for `settleMs`, so a swap that
 * undoes itself never moves. Anything else shows at once: a row that came or went, a section that
 * came or went, and any change of `resetKey` (filter, search, grouping, sort, scope).
 */
export function useSettledOrder(
  live: SessionList,
  resetKey: string,
  settleMs = SETTLE_MS,
  maxMs = SETTLE_MAX_MS,
): SessionList {
  const liveOrder = useMemo(() => orderOf(live), [live]);
  const [held, setHeld] = useState<{ order: ListOrder; resetKey: string }>(() => ({
    order: liveOrder,
    resetKey,
  }));
  const immediate = held.resetKey !== resetKey || !sameMembership(liveOrder, held.order);
  const since = useRef<number | null>(null);

  useEffect(() => {
    if (immediate) {
      since.current = null;
      setHeld({ order: liveOrder, resetKey });
      return;
    }
    if (sameOrder(liveOrder, held.order)) {
      since.current = null;
      return;
    }
    const now = Date.now();
    since.current ??= now;
    const wait = Math.max(0, Math.min(settleMs, maxMs - (now - since.current)));
    const timer = setTimeout(() => {
      since.current = null;
      setHeld({ order: liveOrder, resetKey });
    }, wait);
    return () => clearTimeout(timer);
  }, [immediate, liveOrder, held, resetKey, settleMs, maxMs]);

  return useMemo(
    () => (immediate || sameOrder(liveOrder, held.order) ? live : inOrder(live, held.order)),
    [immediate, live, liveOrder, held],
  );
}
