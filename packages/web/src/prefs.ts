import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ThemeMode } from "./app/themeRegistry";
import type { KeymapOverrides } from "./features/keymap/keymap";

/**
 * Per-device preferences persisted under `pifi:prefs` (spec 10: filters,
 * selected project, pane sizes and last session persist per device).
 */

export const PANE_LIMITS = {
  navigator: { min: 220, max: 360, default: 264 },
  inspector: { min: 320, max: 600, default: 380 },
  boardColumn: { min: 288, max: 360, default: 320 },
  /** A document beside the conversation (the workspace's secondary region). */
  document: { min: 360, max: 1200, default: 640 },
} as const;

export type PaneName = keyof typeof PANE_LIMITS;

export type Density = "compact" | "standard" | "comfortable";

/** Reading text: justified and hyphenated like a book, or ragged right. */
export type TextAlign = "justify" | "start";

export interface Prefs {
  /** Selected project for Board/Code filters; null means all projects. */
  selectedProjectId: string | null;
  /** Last opened session (Code view reopens it). */
  lastSessionId: string | null;
  /** Project of the last session created with New session (prefills the next one). */
  lastNewSessionProjectId: string | null;
  paneSizes: Record<PaneName, number>;
  inspectorCollapsed: boolean;
  /** Rail labels expanded (desktop/compact). */
  railExpanded: boolean;
  /** Desktop composer: Enter sends, Shift+Enter inserts a newline. */
  sendWithEnter: boolean;
  /** Spacing and reading-text size; null follows the device (resolveDensity). */
  density: Density | null;
  /** Lists and boards with room to spare use a roomier density than `density`. */
  densityFit: boolean;
  /** Alignment of reading text (.pifi-prose paragraphs and list items). */
  textAlign: TextAlign;
  /** Light, dark, or follow the device. */
  themeMode: ThemeMode;
  /** Theme id used when the appearance is light. */
  lightTheme: string;
  /** Theme id used when the appearance is dark. */
  darkTheme: string;
  /** How much tool activity the transcript shows. */
  transcriptDetail: "detailed" | "normal" | "summary";
  /** What Send does while Pi works: queue the message, or steer now. */
  followUpMode: "queue" | "steer";
  /** Navigation-only Vim shortcuts; text editing and terminal input remain native. */
  vimNavigation: boolean;
  /** Vim editing in the prompt box: follow the session's Pi (pi-vim), always, or never; ignored on touch screens. */
  vimEditing: "pi" | "on" | "off";
  /** Custom keys per context: `{ "global": { "session.back": ["alt+b"] } }`. */
  keymapOverrides: KeymapOverrides;
  /** Order of the navigation destinations (rail, bottom bar, More); ids as in app/navigation. */
  navOrder: string[];
  /** How many of `navOrder` the phone's bottom bar shows; the rest are under More. */
  navBar: number;
  /** Free-form per-view filter state, keyed by view (e.g. "board", "navigator"). */
  filters: Record<string, unknown>;
}

export interface PrefsStore extends Prefs {
  set<K extends keyof Prefs>(key: K, value: Prefs[K]): void;
  setPaneSize(pane: PaneName, px: number): void;
  setFilter<T>(view: string, value: T): void;
}

export function clampPane(pane: PaneName, px: number): number {
  const l = PANE_LIMITS[pane];
  return Math.round(Math.min(l.max, Math.max(l.min, px)));
}

function defaultSendWithEnter(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return true;
  // Desktop (fine pointer, wide) defaults to Enter-to-send; touch devices use the Send button.
  return window.matchMedia("(min-width: 768px) and (pointer: fine)").matches;
}

/** Media query under which an unset density is Compact: phone widths. */
export const COMPACT_BY_DEFAULT = "(max-width: 767px)";

/** The density in effect: the device's choice, else Compact at phone widths and Standard elsewhere. */
export function resolveDensity(pref: Density | null, compactByDefault: boolean): Density {
  return pref ?? (compactByDefault ? "compact" : "standard");
}

/**
 * Upgrade stored preferences. Version 2 replaced the "Fold finished turns" switch with the three
 * levels of tool activity: a device that had folding off keeps every tool call visible.
 */
export function migratePrefs(persisted: unknown, version: number): unknown {
  if (version >= 3 || persisted === null || typeof persisted !== "object") return persisted;
  let out = persisted as Record<string, unknown>;
  if (version < 2) {
    const { collapseWork, ...rest } = out;
    out = { ...rest, transcriptDetail: collapseWork === false ? "detailed" : "normal" };
  }
  if (typeof out.vimEditing === "boolean")
    out = { ...out, vimEditing: out.vimEditing ? "on" : "pi" };
  return out;
}

export const usePrefs = create<PrefsStore>()(
  persist(
    (set) => ({
      selectedProjectId: null,
      lastSessionId: null,
      lastNewSessionProjectId: null,
      paneSizes: {
        navigator: PANE_LIMITS.navigator.default,
        inspector: PANE_LIMITS.inspector.default,
        boardColumn: PANE_LIMITS.boardColumn.default,
        document: PANE_LIMITS.document.default,
      },
      inspectorCollapsed: false,
      railExpanded: false,
      sendWithEnter: defaultSendWithEnter(),
      density: null,
      densityFit: true,
      textAlign: "justify",
      themeMode: "system",
      lightTheme: "pifi-light",
      darkTheme: "pifi-dark",
      transcriptDetail: "normal",
      followUpMode: "queue",
      vimNavigation: true,
      vimEditing: "pi",
      keymapOverrides: {},
      navOrder: [
        "code",
        "board",
        "attention",
        "ask",
        "tasks",
        "queue",
        "automations",
        "time",
        "settings",
      ],
      navBar: 4,
      filters: {},
      set: (key, value) => set({ [key]: value } as Partial<Prefs>),
      setPaneSize: (pane, px) =>
        set((s) => ({ paneSizes: { ...s.paneSizes, [pane]: clampPane(pane, px) } })),
      setFilter: (view, value) => set((s) => ({ filters: { ...s.filters, [view]: value } })),
    }),
    {
      name: "pifi:prefs",
      version: 3,
      migrate: (persisted, version) => migratePrefs(persisted, version) as PrefsStore,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ set: _s, setPaneSize: _p, setFilter: _f, ...prefs }) => prefs,
    },
  ),
);

/** Read a persisted filter for a view with a fallback. */
export function useFilter<T>(view: string, fallback: T): [T, (v: T) => void] {
  const value = usePrefs((s) => s.filters[view]) as T | undefined;
  const setFilter = usePrefs((s) => s.setFilter);
  return [value ?? fallback, (v: T) => setFilter(view, v)];
}
