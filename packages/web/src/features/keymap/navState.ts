import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { useSyncStore } from "../../sync/store";

const MAX_VISITS = 500;
const MAX_HISTORY = 100;
const MAX_ARCHIVED = 20;
const MAX_KEYS = 50;

interface NavState {
  /** Session id to the last time it was shown (epoch ms). */
  visits: Record<string, number>;
  /** Letter a-z to session id. */
  marks: Record<string, string>;
  /** Sessions shown, oldest first (this tab only). */
  history: string[];
  /** For each entry, the browser history entries (router location keys) that showed it. */
  keys: string[][];
  index: number;
  /** Sessions archived from the keyboard or a swipe, newest last (this tab only). */
  archived: string[];
}

/** Set while the history moves itself, so showing the session it chose does not add an entry. */
let historyMove: string | null = null;

export const useNavState = create<NavState>()(
  persist(
    () => ({
      visits: {},
      marks: {},
      history: [] as string[],
      keys: [] as string[][],
      index: -1,
      archived: [] as string[],
    }),
    {
      name: "pifi:keymap-state",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ visits: s.visits, marks: s.marks }),
    },
  ),
);

const set = useNavState.setState;
const get = useNavState.getState;

/**
 * A session is open: note when, and add it to the back/forward history. The browser's own Back
 * and Forward (`POP`) return to an entry this history already has, so they move its cursor
 * instead of adding the session again and dropping what was ahead.
 */
export function recordVisit(
  id: string,
  navigationType: "POP" | "PUSH" | "REPLACE" = "PUSH",
  locationKey?: string,
): void {
  const s = get();
  let visits = { ...s.visits, [id]: Date.now() };
  const ids = Object.keys(visits);
  if (ids.length > MAX_VISITS) {
    const keep = ids.sort((a, b) => visits[b]! - visits[a]!).slice(0, MAX_VISITS);
    visits = Object.fromEntries(keep.map((k) => [k, visits[k]!]));
  }
  const stepped = historyMove === id;
  historyMove = null;
  const at =
    !stepped && navigationType === "POP" && locationKey ? popTarget(s, id, locationKey) : s.index;
  if (s.history[at] === id) {
    // Where the browser returned to, the entry a step chose, or another view of the session
    // already shown: nothing new.
    const known = s.keys[at] ?? [];
    if (!locationKey || known.includes(locationKey)) {
      set({ visits, index: at });
      return;
    }
    const keys = s.history.map((_, i) => s.keys[i] ?? []);
    keys[at] = [...known, locationKey].slice(-MAX_KEYS);
    set({ visits, keys, index: at });
    return;
  }
  const kept = s.history.slice(0, s.index + 1);
  const history = [...kept, id].slice(-MAX_HISTORY);
  const keys = [...kept.map((_, i) => s.keys[i] ?? []), locationKey ? [locationKey] : []].slice(
    -MAX_HISTORY,
  );
  set({ visits, history, keys, index: history.length - 1 });
}

/**
 * The entry a browser move returned to. One that was left before the page drew it has no key
 * here; the browser opens nothing new, so it is then the nearest entry of that session.
 */
function popTarget({ history, keys, index }: NavState, id: string, locationKey: string): number {
  let nearest = -1;
  for (let i = 0; i < history.length; i++) {
    if (history[i] !== id) continue;
    if (keys[i]?.includes(locationKey)) return i;
    if (nearest < 0 || Math.abs(i - index) < Math.abs(nearest - index)) nearest = i;
  }
  return nearest;
}

const usable = (id: string): boolean => {
  const session = useSyncStore.getState().sessions[id];
  return !!session && session.archivedAt === null;
};

/** The nearest entry in that direction whose session can still be shown, or -1. */
function stepTarget(dir: -1 | 1): number {
  const { history, index } = get();
  for (let i = index + dir; i >= 0 && i < history.length; i += dir)
    if (usable(history[i]!)) return i;
  return -1;
}

/** Whether `historyStep` would go anywhere. */
export function canStep(dir: -1 | 1): boolean {
  return stepTarget(dir) >= 0;
}

/** Move through the history; returns the session to show, or null at either end. */
export function historyStep(dir: -1 | 1): string | null {
  const i = stepTarget(dir);
  if (i < 0) return null;
  const id = get().history[i]!;
  historyMove = id;
  set({ index: i });
  return id;
}

/** The session shown before this one (Ctrl+6 in Vim), without moving the history. */
export function alternate(): string | null {
  const { history, index } = get();
  const current = history[index];
  for (let i = index - 1; i >= 0; i--) {
    const id = history[i]!;
    if (id !== current && usable(id)) {
      return id;
    }
  }
  return null;
}

export function setMark(letter: string, id: string): void {
  set((s) => {
    const marks = { ...s.marks };
    for (const [k, v] of Object.entries(marks)) if (v === id) delete marks[k];
    marks[letter] = id;
    return { marks };
  });
}

export function markOf(id: string): string | null {
  for (const [k, v] of Object.entries(get().marks)) if (v === id) return k;
  return null;
}

export function recordArchived(id: string): void {
  set((s) => ({ archived: [...s.archived.filter((a) => a !== id), id].slice(-MAX_ARCHIVED) }));
}

export function popArchived(): string | null {
  const { archived } = get();
  const id = archived[archived.length - 1];
  if (!id) return null;
  set({ archived: archived.slice(0, -1) });
  return id;
}
