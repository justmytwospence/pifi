import type { Host, Session } from "@pifi/protocol";
import { useCallback, useMemo } from "react";
import { create } from "zustand";

export type Surface = "chat" | "terminal";

export function canUseTerminal(session: Session, host: Host | undefined): boolean {
  return (
    session.terminal === true &&
    host?.capabilities?.terminal === true &&
    host.connectivity === "connected"
  );
}

const storageKey = (sessionId: string) => `pifi:surface:${sessionId}`;

function stored(sessionId: string): Surface {
  try {
    return localStorage.getItem(storageKey(sessionId)) === "terminal" ? "terminal" : "chat";
  } catch {
    return "chat";
  }
}

/** What each session shows on this page; until one is chosen here, the stored choice holds. */
const useSurfaces = create<Record<string, Surface>>(() => ({}));

export function setSessionSurface(sessionId: string, value: Surface): void {
  useSurfaces.setState({ [sessionId]: value });
  try {
    localStorage.setItem(storageKey(sessionId), value);
  } catch {
    // Storage is full or blocked: the choice lasts for this page.
  }
}

/** Per-session Chat/Terminal choice, kept in localStorage and shared by everything that shows it. */
export function useSessionSurface(sessionId: string): [Surface, (v: Surface) => void] {
  const chosen = useSurfaces((s) => s[sessionId]);
  const fallback = useMemo(() => stored(sessionId), [sessionId]);
  const set = useCallback((v: Surface) => setSessionSurface(sessionId, v), [sessionId]);
  return [chosen ?? fallback, set];
}
