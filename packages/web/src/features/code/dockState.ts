import type { Interaction, UINode } from "@pifi/protocol";
import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { create } from "zustand";
import {
  answeredHere,
  type InteractionDraft,
  isDocumentPresentation,
  lostHere,
} from "../../components/intent/InteractionCard";
import { usePendingInteractions, useSyncStore } from "../../sync/store";

/**
 * Which request the session shows:
 * - `none`: nothing is waiting.
 * - `current`: the request on screen.
 * - `stale`: the linked or shown request is gone; another is never put in its place unasked.
 */
export type RequestFocus =
  | { state: "none" }
  | { state: "current"; id: string }
  | { state: "stale"; id: string };

/**
 * `requestedId` is a request someone asked for by id (a notification link), `selectedId` the one
 * on screen. A missing requested id is stale even when nothing else waits; a selected one that
 * went away is stale only while another request could be mistaken for it.
 */
export function requestFocus(
  pending: Pick<Interaction, "id">[],
  requestedId: string | null,
  selectedId: string | null,
): RequestFocus {
  const id = requestedId ?? selectedId;
  if (id === null) {
    const first = pending[0];
    return first ? { state: "current", id: first.id } : { state: "none" };
  }
  if (pending.some((i) => i.id === id)) return { state: "current", id };
  return requestedId !== null || pending.length > 0 ? { state: "stale", id } : { state: "none" };
}

/** A body longer than this many lines takes the full reader. */
const LONG_LINES = 16;
const LINE_CHARS = 80;

function bodyLines(node: UINode): number {
  const lines = (text: string) =>
    text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / LINE_CHARS)), 0);
  switch (node.t) {
    case "text":
    case "markdown":
    case "code":
      return lines(node.text);
    case "diff":
      return lines(node.patch);
    case "confirm":
      return lines(node.message);
    case "table":
      return node.rows.length;
    case "facts":
      return node.items.length;
    case "list":
      return node.items.reduce((n, c) => n + bodyLines(c), 0);
    case "section":
      return node.children.reduce((n, c) => n + bodyLines(c), 0);
    default:
      return 0;
  }
}

/** Plans and long requests take the reader; short confirmations and forms stay inline. */
export function needsReader(i: Pick<Interaction, "display" | "kind" | "presentation">): boolean {
  if (isDocumentPresentation(i.presentation) || i.display === "full") return true;
  if (i.display === "dock") return false;
  return i.kind === "plan" || bodyLines(i.presentation) > LONG_LINES;
}

/** Answers being filled in, by `<id>:<revision>`; they outlive minimizing and leaving. */
export const dockDrafts = new Map<string, InteractionDraft>();

interface Entry {
  /** The request on screen, pinned so a later one never takes its place. */
  selected: string | null;
  /** `selected` was asked for by a link: say when it is gone, even with nothing else waiting. */
  linked: boolean;
  /** The requests waiting when the reader left for the conversation; a new one opens the dock. */
  minimized: string[] | null;
  /** The navigation whose link was applied, so a link targets its request once. */
  seen: string | null;
}
const EMPTY: Entry = { selected: null, linked: false, minimized: null, seen: null };

interface DockStore {
  bySession: Record<string, Entry>;
  patch: (sessionId: string, p: Partial<Entry>) => void;
}
export const useDockStore = create<DockStore>((set) => ({
  bySession: {},
  patch: (sessionId, p) =>
    set((s) => ({
      bySession: {
        ...s.bySession,
        [sessionId]: { ...(s.bySession[sessionId] ?? EMPTY), ...p },
      },
    })),
}));

// A confirmed resolution drops its draft, and sign-out everything typed.
// (Optional call: some tests replace the store with a selector.)
useSyncStore.subscribe?.((s, prev) => {
  if (s.interactions !== prev.interactions) {
    for (const key of dockDrafts.keys()) {
      const state = s.interactions[key.slice(0, key.lastIndexOf(":"))]?.state;
      if (state && state !== "pending") dockDrafts.delete(key);
    }
  }
  if (!prev.hydrated || s.hydrated) return;
  useDockStore.setState({ bySession: {} });
  dockDrafts.clear();
  answeredHere.clear();
  lostHere.clear();
});

/** Show this request's answer controls (a transcript link, a chooser). */
export function openRequest(sessionId: string, id: string): void {
  useDockStore.getState().patch(sessionId, { selected: id, linked: false, minimized: null });
}

/** A new request does not replace a composer someone is writing in. */
function composerInUse(): boolean {
  if (typeof document === "undefined") return false;
  const el = document.activeElement;
  return (
    el instanceof HTMLTextAreaElement &&
    el.hasAttribute("data-keyboard-composer") &&
    el.value.trim() !== ""
  );
}

export interface DockController {
  pending: Interaction[];
  /** The request on screen (also while minimized). */
  current: Interaction | undefined;
  index: number;
  /** The answer surface replaces the composer. */
  expanded: boolean;
  /** The reader also replaces the transcript. */
  full: boolean;
  /** The linked or shown request is no longer waiting; `interaction` carries its outcome. */
  stale: { id: string; interaction: Interaction | undefined } | null;
  select: (id: string) => void;
  /** Back to the conversation; a strip keeps the request one press away. */
  minimize: () => void;
  /** Forget a stale request without opening another. */
  dismiss: () => void;
}

/** The session's request dock. `focusInteractionId` is the `?interaction=` link. */
export function useRequestDock(
  sessionId: string,
  focusInteractionId: string | null,
): DockController {
  const pending = usePendingInteractions(sessionId);
  const synced = useSyncStore((s) => s.synced);
  const location = useLocation();
  const entry = useDockStore((s) => s.bySession[sessionId]) ?? EMPTY;
  const patch = useDockStore((s) => s.patch);
  const has = (id: string) => pending.some((i) => i.id === id);

  const navigation = focusInteractionId ? `${location.key}:${focusInteractionId}` : null;
  const requested = navigation !== null && entry.seen !== navigation ? focusInteractionId : null;
  // A link waits for the server's own list before anything is said to be missing.
  const waiting = requested !== null && !synced && !has(requested);
  const linkNow = waiting ? null : requested;
  // Answered from this device: the next request may take its place.
  const selected =
    entry.selected && !has(entry.selected) && answeredHere.has(entry.selected)
      ? null
      : entry.selected;
  const held = selected && (entry.linked || lostHere.has(selected)) ? selected : null;
  const focus: RequestFocus = waiting
    ? { state: "none" }
    : requestFocus(pending, linkNow ?? held, selected);

  const ids = pending.map((i) => i.id).join(",");
  const arrival = useRef({ ids: "", known: new Set<string>(), typing: false });
  if (arrival.current.ids !== ids) {
    const arrived = pending.some((i) => !arrival.current.known.has(i.id));
    arrival.current = {
      ids,
      known: new Set(pending.map((i) => i.id)),
      typing: arrived && composerInUse(),
    };
  }
  const typing = arrival.current.typing && !linkNow;
  const minimized = linkNow ? null : entry.minimized;

  useEffect(() => {
    if (linkNow) {
      patch(sessionId, { selected: linkNow, linked: true, minimized: null, seen: navigation });
    } else if (waiting) {
      return;
    } else if (typing) {
      arrival.current.typing = false;
      patch(sessionId, { minimized: pending.map((i) => i.id) });
    } else if (focus.state === "current" && entry.selected !== focus.id) {
      patch(sessionId, { selected: focus.id, linked: false });
    } else if (focus.state === "none" && entry.selected && synced) {
      patch(sessionId, { selected: null, linked: false });
    }
  });

  const current = focus.state === "current" ? pending.find((i) => i.id === focus.id) : undefined;
  const expanded =
    current !== undefined &&
    !typing &&
    !(minimized && pending.every((i) => minimized.includes(i.id)));
  const staleId = focus.state === "stale" ? focus.id : null;
  const gone = useSyncStore((s) => (staleId ? s.interactions[staleId] : undefined));

  return {
    pending,
    current,
    index: current ? pending.indexOf(current) : 0,
    expanded,
    full: expanded && needsReader(current),
    stale: staleId
      ? { id: staleId, interaction: gone?.sessionId === sessionId ? gone : undefined }
      : null,
    select: (id) => openRequest(sessionId, id),
    minimize: () => patch(sessionId, { minimized: pending.map((i) => i.id) }),
    dismiss: () => {
      if (staleId) lostHere.delete(staleId);
      patch(sessionId, { selected: null, linked: false, minimized: pending.map((i) => i.id) });
    },
  };
}
