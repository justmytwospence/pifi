import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { useSyncStore } from "../../sync/store";

const MAX_VISITS = 500;
const MAX_HISTORY = 100;
const MAX_ARCHIVED = 20;

interface NavState {
  /** Session id to the last time it was shown (epoch ms). */
  visits: Record<string, number>;
  /** Letter a-z to session id. */
  marks: Record<string, string>;
  /** Sessions shown, oldest first (this tab only). */
  history: string[];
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

/** A session is open: note when, and add it to the back/forward history. */
export function recordVisit(id: string): void {
  const s = get();
  let visits = { ...s.visits, [id]: Date.now() };
  const ids = Object.keys(visits);
  if (ids.length > MAX_VISITS) {
    const keep = ids.sort((a, b) => visits[b]! - visits[a]!).slice(0, MAX_VISITS);
    visits = Object.fromEntries(keep.map((k) => [k, visits[k]!]));
  }
  if (historyMove === id && s.history[s.index] === id) {
    historyMove = null;
    set({ visits });
    return;
  }
  historyMove = null;
  const history = s.history.slice(0, s.index + 1);
  if (history[history.length - 1] !== id) history.push(id);
  while (history.length > MAX_HISTORY) history.shift();
  set({ visits, history, index: history.length - 1 });
}

const usable = (id: string): boolean => {
  const session = useSyncStore.getState().sessions[id];
  return !!session && session.archivedAt === null;
};

/** Move through the history; returns the session to show, or null at either end. */
export function historyStep(dir: -1 | 1): string | null {
  const { history, index } = get();
  for (let i = index + dir; i >= 0 && i < history.length; i += dir) {
    const id = history[i]!;
    if (!usable(id)) continue;
    historyMove = id;
    set({ index: i });
    return id;
  }
  return null;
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
