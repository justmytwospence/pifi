/**
 * The session workspace as a pure model (docs/spec.md, "The workspace contract"): what the person
 * is looking at besides the conversation, and where it can be shown. It records views by identity
 * only (an inspector tab, a document id, a run's fold key), never their content, and it holds no
 * list of documents: `documents.ts` owns the open files and diffs, this only remembers that one was
 * focused so closing it returns to what was shown before.
 */
import type { Breakpoint } from "../../app/useBreakpoint";
import type { InspectorTab } from "./context";
import { CONVERSATION_MIN } from "./model";

export type WorkspaceFocus =
  | { kind: "primary" }
  | { kind: "inspector"; tab: InspectorTab }
  | { kind: "document"; id: string }
  | { kind: "steps"; key: string };

export interface WorkspaceState {
  focus: WorkspaceFocus;
  /** Earlier foci, most recent last; never holds `focus` itself. */
  recent: WorkspaceFocus[];
  /** What Back left, nearest last: Forward returns there until something else is opened. */
  forward: WorkspaceFocus[];
  panels: WorkspacePanels;
}

/** The sidebar: its views open one by one and stay open beside whatever the focus is on. */
export interface WorkspacePanels {
  open: boolean;
  /** The open views; the sidebar draws them in its own fixed order. */
  expanded: InspectorTab[];
  /** Heights the person set, in px. */
  heights: Partial<Record<InspectorTab, number>>;
  /** Counts the times a view was asked for, so asking again brings it back into sight. */
  asked: number;
}

/** What still exists: the views a focus may name. */
export interface WorkspaceAvailable {
  tabs: readonly InspectorTab[];
  documents: readonly string[];
  steps: readonly string[];
}

export type WorkspaceAction =
  | { type: "open"; focus: WorkspaceFocus }
  /** Close `focus` (the current one when omitted): it leaves the history too. */
  | { type: "close"; focus?: WorkspaceFocus }
  /** Return to the previous focus; Forward has the one it left. */
  | { type: "back" }
  | { type: "forward" }
  | { type: "reconcile"; available: WorkspaceAvailable }
  /** Open or close one of the sidebar's views; the others stay as they are. */
  | { type: "togglePanel"; tab: InspectorTab }
  /** Show one of its views without putting away the document that is read. */
  | { type: "revealPanel"; tab: InspectorTab }
  /** Null: back to its share of the sidebar. */
  | { type: "resizePanel"; tab: InspectorTab; height: number | null }
  /** Close the sidebar; what was open in it is there when it opens again. */
  | { type: "closePanels" }
  | { type: "reset" };

export const RECENT_MAX = 12;
export const PRIMARY: WorkspaceFocus = { kind: "primary" };
export const NO_PANELS: WorkspacePanels = { open: false, expanded: [], heights: {}, asked: 0 };
export const INITIAL_WORKSPACE: WorkspaceState = {
  focus: PRIMARY,
  recent: [],
  forward: [],
  panels: NO_PANELS,
};

/** The identity of a focus: equal foci have equal keys. */
export function focusKey(f: WorkspaceFocus): string {
  switch (f.kind) {
    case "primary":
      return "primary";
    case "inspector":
      return `inspector:${f.tab}`;
    case "document":
      return `document:${f.id}`;
    case "steps":
      return `steps:${f.key}`;
  }
}

const same = (a: WorkspaceFocus, b: WorkspaceFocus) => focusKey(a) === focusKey(b);

function popRecent(
  recent: WorkspaceFocus[],
  forward: WorkspaceFocus[],
  panels: WorkspacePanels,
): WorkspaceState {
  const rest = [...recent];
  const focus = rest.pop() ?? PRIMARY;
  return { focus, recent: rest, forward: forward.filter((f) => !same(f, focus)), panels };
}

/** The sidebar with `tab` open in it. Tools is the sidebar itself, never one of its views. */
function reveal(panels: WorkspacePanels, tab: InspectorTab): WorkspacePanels {
  const known = tab === "tools" || panels.expanded.includes(tab);
  return {
    ...panels,
    open: true,
    expanded: known ? panels.expanded : [...panels.expanded, tab],
    asked: panels.asked + 1,
  };
}

/** `f` at the end of a history, once; the conversation is where a history starts, never in one. */
function remember(list: WorkspaceFocus[], f: WorkspaceFocus): WorkspaceFocus[] {
  if (f.kind === "primary") return list;
  return [...list.filter((x) => !same(x, f)), f].slice(-RECENT_MAX);
}

export const canGoBack = (s: WorkspaceState): boolean =>
  s.focus.kind !== "primary" || s.recent.length > 0;
export const canGoForward = (s: WorkspaceState): boolean => s.forward.length > 0;

/** The tab a missing inspector tab falls back to: an extension's panel to Details, the rest to Changes. */
export function fallbackTab(tab: InspectorTab): InspectorTab {
  return tab.startsWith("adapter:") || tab === "extensions" ? "task" : "changes";
}

function exists(f: WorkspaceFocus, a: WorkspaceAvailable): boolean {
  switch (f.kind) {
    case "primary":
      return true;
    case "inspector":
      // `extensions` is Details with its disclosure open.
      return a.tabs.includes(f.tab === "extensions" ? "task" : f.tab);
    case "document":
      return a.documents.includes(f.id);
    case "steps":
      return a.steps.includes(f.key);
  }
}

/** Only entries were filtered out, so equal lengths mean equal lists. */
const unchanged = (s: WorkspaceState, recent: WorkspaceFocus[], forward: WorkspaceFocus[]) =>
  recent.length === s.recent.length && forward.length === s.forward.length;

export function moveWorkspace(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  const { panels } = state;
  const next = move(state, action);
  // Whatever leads to a view (a link, Back) finds it open. One that only stands in for a view that
  // went away is not opened unasked.
  return next.focus.kind === "inspector" &&
    !same(next.focus, state.focus) &&
    next.panels === panels &&
    action.type !== "reconcile"
    ? { ...next, panels: reveal(panels, next.focus.tab) }
    : next;
}

function move(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  const { panels } = state;
  switch (action.type) {
    case "togglePanel": {
      const { tab } = action;
      if (tab === "tools") return state;
      if (!panels.expanded.includes(tab)) return move(state, { type: "revealPanel", tab });
      const focused = state.focus.kind === "inspector" && state.focus.tab === tab;
      return {
        ...state,
        focus: focused ? { kind: "inspector", tab: "tools" } : state.focus,
        panels: { ...panels, expanded: panels.expanded.filter((t) => t !== tab) },
      };
    }
    case "revealPanel": {
      const focus: WorkspaceFocus = { kind: "inspector", tab: action.tab };
      const shown = reveal(panels, action.tab);
      return state.focus.kind === "document"
        ? { ...state, recent: remember(state.recent, focus), panels: shown }
        : { ...move(state, { type: "open", focus }), panels: shown };
    }
    case "resizePanel": {
      const heights = { ...panels.heights };
      if (action.height === null) delete heights[action.tab];
      else heights[action.tab] = action.height;
      return { ...state, panels: { ...panels, heights } };
    }
    case "closePanels": {
      const closed = panels.open ? { ...panels, open: false } : panels;
      if (state.focus.kind === "inspector")
        return { ...move(state, { type: "open", focus: PRIMARY }), panels: closed };
      return closed === panels ? state : { ...state, panels: closed };
    }
    case "open": {
      // Asked for again: a view closed or scrolled away since then comes back.
      if (same(state.focus, action.focus))
        return state.focus.kind === "inspector"
          ? { ...state, panels: reveal(panels, state.focus.tab) }
          : state;
      // The previous focus is remembered once, at the end; the new one leaves the history.
      const recent = remember(
        state.recent.filter((f) => !same(f, action.focus)),
        state.focus,
      );
      return { focus: action.focus, recent, forward: [], panels };
    }
    case "close": {
      const closed = action.focus ?? state.focus;
      const recent = state.recent.filter((f) => !same(f, closed));
      const forward = state.forward.filter((f) => !same(f, closed));
      if (!same(state.focus, closed))
        return unchanged(state, recent, forward) ? state : { ...state, recent, forward };
      return popRecent(recent, forward, panels);
    }
    case "back":
      if (!canGoBack(state)) return state;
      return popRecent(state.recent, remember(state.forward, state.focus), panels);
    case "forward": {
      const forward = [...state.forward];
      const focus = forward.pop();
      if (!focus) return state;
      const recent = remember(
        state.recent.filter((f) => !same(f, focus)),
        state.focus,
      );
      return { focus, recent, forward, panels };
    }
    case "reconcile": {
      const a = action.available;
      const recent = state.recent.filter((f) => exists(f, a));
      const forward = state.forward.filter((f) => exists(f, a));
      const expanded = panels.expanded.filter((t) => exists({ kind: "inspector", tab: t }, a));
      const left = expanded.length === panels.expanded.length ? panels : { ...panels, expanded };
      if (exists(state.focus, a))
        return unchanged(state, recent, forward) && left === panels
          ? state
          : { focus: state.focus, recent, forward, panels: left };
      if (state.focus.kind === "inspector") {
        const tab = fallbackTab(state.focus.tab);
        const focus: WorkspaceFocus = a.tabs.includes(tab)
          ? { kind: "inspector", tab }
          : { kind: "inspector", tab: "changes" };
        const others = (list: WorkspaceFocus[]) => list.filter((f) => !same(f, focus));
        return { focus, recent: others(recent), forward: others(forward), panels: left };
      }
      return popRecent(recent, forward, left);
    }
    case "reset":
      return INITIAL_WORKSPACE;
  }
}

/** The inspector tab to show: the focused one, else the most recent one, else Changes. */
export function inspectorTabOf(state: WorkspaceState): InspectorTab {
  if (state.focus.kind === "inspector") return state.focus.tab;
  for (let i = state.recent.length - 1; i >= 0; i--) {
    const f = state.recent[i]!;
    if (f.kind === "inspector") return f.tab;
  }
  return "changes";
}

/** The narrowest conversation-plus-secondary width that shows both side by side. */
export const BESIDE_MIN = 972;

export interface WorkspaceGeometry {
  /** Measured CSS pixels for the conversation and the secondary region together. */
  width: number;
  breakpoint: Breakpoint;
  /** A document is maximized in this session. */
  maximized: boolean;
  /** The person collapsed the inspector (a preference; projection never changes it). */
  collapsed: boolean;
  /** A phone on its side: every row goes to the content. */
  short: boolean;
  /** The session is loaded, so there is context to show beside it. */
  hasContext: boolean;
}

export type WorkspacePlacement = "beside" | "overlay" | "primary" | "focused";

/**
 * Where the focused secondary view goes. `primary`: nothing is focused besides the conversation.
 * `focused`: a maximized document fills the space. `beside`: there is room for both, on a desktop,
 * not short. `overlay`: it takes the conversation's place (compact, short, too narrow).
 * A pure function of measured geometry: it never commits a preference.
 */
export function projectWorkspace(state: WorkspaceState, g: WorkspaceGeometry): WorkspacePlacement {
  if (state.focus.kind === "primary" || !g.hasContext) return "primary";
  if (g.maximized && state.focus.kind === "document") return "focused";
  if (g.breakpoint === "desktop" && !g.short && g.width >= BESIDE_MIN) return "beside";
  return "overlay";
}

/** The conversation never gets less than its minimum beside a document. */
export function besideWidth(total: number, preferred: number, min: number, max: number): number {
  const room = total - CONVERSATION_MIN - 6;
  return Math.max(Math.min(min, room), Math.min(preferred, max, room));
}
