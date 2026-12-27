/** Where a session's reader goes, and which navigation a view belongs to (pure, plus two maps). */
import type { Breakpoint } from "../../app/useBreakpoint";
import { PANE_LIMITS } from "../../prefs";
import type { InspectorTabInfo } from "./inspectorTabs";
import { CONVERSATION_MIN } from "./model";
import {
  BESIDE_MIN,
  projectWorkspace,
  type WorkspaceFocus,
  type WorkspaceGeometry,
  type WorkspaceState,
} from "./workspace";

/**
 * Where what is focused is shown. `beside`: next to the conversation. `drawer`: over it. `place`: a
 * document in the conversation's place, behind its tab. `page`: a phone's page over the
 * conversation. `closed`: nothing is read, the conversation has all of it.
 */
export type ReaderFrame = "closed" | "beside" | "drawer" | "place" | "page";

/** A list beside the conversation needs less room than a document does. */
export const LIST_BESIDE_MIN = CONVERSATION_MIN + 6 + PANE_LIMITS.inspector.min;

export interface ReaderGeometry
  extends Pick<WorkspaceGeometry, "width" | "breakpoint" | "maximized" | "short"> {
  /** This session's documents take the conversation's place even with room beside it. */
  inMain: boolean;
}

export function readerFrame(state: WorkspaceState, g: ReaderGeometry): ReaderFrame {
  const { focus } = state;
  if (focus.kind === "primary") return "closed";
  if (g.breakpoint === "mobile") return "page";
  // Not measured yet: opening a drawer for one frame would take the focus.
  if (g.width <= 0) return "closed";
  const document = focus.kind === "document";
  const placement = projectWorkspace(state, { ...g, collapsed: false, hasContext: true });
  // Beside an open sidebar a document takes the conversation's place, behind its tab.
  if (placement === "focused" || (document && (g.inMain || sidebarBeside(state, g))))
    return "place";
  if (placement === "beside") return "beside";
  if (focus.kind === "inspector" && roomForList(g)) return "beside";
  return document ? "place" : "drawer";
}

/**
 * Whether the sidebar stands beside whatever else is shown. It steps aside for a maximized
 * document and for the steps of a run, which take its place until they are closed.
 */
export function sidebarBeside(state: WorkspaceState, g: ReaderGeometry): boolean {
  const { focus, panels } = state;
  if (!panels.open || !roomForList(g)) return false;
  if (focus.kind === "document") return !g.maximized;
  return focus.kind !== "steps" || g.width < BESIDE_MIN;
}

const roomForList = (g: { breakpoint: Breakpoint; short: boolean; width: number }) =>
  g.breakpoint === "desktop" && !g.short && g.width >= LIST_BESIDE_MIN;

/** The reader's title for what it shows. */
export function focusTitle(focus: WorkspaceFocus, tabs: readonly InspectorTabInfo[]): string {
  switch (focus.kind) {
    case "primary":
      return "Conversation";
    case "steps":
      return "Steps";
    case "document": {
      const path = focus.id.startsWith("media:") ? "Image" : focus.id;
      return path.split("/").pop()?.replace(/^\w+:/, "") || "File";
    }
    case "inspector":
      if (focus.tab === "tools") return "Tools";
      if (focus.tab === "pr") return "Pull request";
      if (focus.tab === "extensions") return "Diagnostics";
      return tabs.find((t) => t.id === focus.tab)?.label ?? "Tools";
  }
}

/** History entries a session's own views push over it: the phone's reader, a full-screen image. */
export const READER_STATE = { syReader: true } as const;

export function isReaderEntry(state: unknown): boolean {
  return (state as { syReader?: unknown } | null)?.syReader === true;
}

/** An entry a session's own view pushed: no link was followed to it. */
export const isOverlayEntry = (state: unknown): boolean =>
  isReaderEntry(state) || (state as { syImagePushed?: unknown } | null)?.syImagePushed === true;

const navigations = new Map<string, string>();

/**
 * The navigation that brought the person to this session: the key of its history entry, which the
 * entries its views push over it keep. What a link asks for (`?tab=`, `?interaction=`) applies
 * once per navigation, so neither opening a page nor turning the phone asks again.
 */
export function navigationKey(
  sessionId: string,
  location: { key: string; state: unknown },
): string {
  const known = navigations.get(sessionId);
  if (isOverlayEntry(location.state)) return known ?? location.key;
  if (known !== location.key) navigations.set(sessionId, location.key);
  return location.key;
}

const arrivals = new Map<string, string>();

/** Whether `navigation` has not been looked at yet (mounting again after a turn is no arrival). */
export function arriving(sessionId: string, navigation: string): boolean {
  return arrivals.get(sessionId) !== navigation;
}

export function arrived(sessionId: string, navigation: string): void {
  arrivals.set(sessionId, navigation);
}
