import type { Presence } from "@pifi/protocol";
import { useEffect } from "react";
import { closeSessionNotifications, formFactor } from "./push";
import type { SyncClient } from "./sync/client";

/**
 * Presence leases for notification routing (spec 16): whether this client is
 * in the foreground, when the user last interacted, and which session is on
 * screen. Sent every 20 s and on change. A socket alone is not presence.
 */

const HEARTBEAT_MS = 20_000;
const INTERACTION_THROTTLE_MS = 10_000;

let client: SyncClient | null = null;
let viewing: string | null = null;
let interactedAt: string | null = null;
let lastSentAt = 0;
let lastSent: Presence | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

function isForeground(): boolean {
  return document.visibilityState === "visible";
}

/** In the app: visible and holding the keyboard focus (a computer's background window is not). */
function isFocused(): boolean {
  return isForeground() && document.hasFocus();
}

export function currentPresence(): Presence {
  return {
    foreground: isForeground(),
    focused: isFocused(),
    interactedAt,
    viewing: viewing && isForeground() ? { sessionId: viewing } : null,
    formFactor: formFactor(),
  };
}

function send(force = false): void {
  if (!client) return;
  const p = currentPresence();
  const changed =
    !lastSent ||
    lastSent.foreground !== p.foreground ||
    lastSent.focused !== p.focused ||
    lastSent.viewing?.sessionId !== p.viewing?.sessionId;
  if (!force && !changed) return;
  if (client.send({ type: "presence", presence: p })) {
    lastSent = p;
    lastSentAt = Date.now();
  }
}

function onInteraction(): void {
  interactedAt = new Date().toISOString();
  if (Date.now() - lastSentAt > INTERACTION_THROTTLE_MS) send(true);
}

function onVisibility(): void {
  if (isForeground()) interactedAt = new Date().toISOString();
  send(true);
  if (isForeground() && viewing) void closeSessionNotifications(viewing);
}

function onBlur(): void {
  send(true);
}

/** Start reporting presence over the sync client. Returns a stop function. */
export function startPresence(c: SyncClient): () => void {
  client = c;
  if (isForeground()) interactedAt = new Date().toISOString();
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pointerdown", onInteraction, { passive: true });
  window.addEventListener("keydown", onInteraction, { passive: true });
  window.addEventListener("wheel", onInteraction, { passive: true });
  window.addEventListener("touchstart", onInteraction, { passive: true });
  window.addEventListener("focus", onVisibility);
  window.addEventListener("blur", onBlur);
  const offLive = c.onLive(() => send(true));
  timer = setInterval(() => send(true), HEARTBEAT_MS);
  send(true);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pointerdown", onInteraction);
    window.removeEventListener("keydown", onInteraction);
    window.removeEventListener("wheel", onInteraction);
    window.removeEventListener("touchstart", onInteraction);
    window.removeEventListener("focus", onVisibility);
    window.removeEventListener("blur", onBlur);
    offLive();
    if (timer) clearInterval(timer);
    timer = null;
    client = null;
  };
}

/** The session on screen in this window, if any. */
export function viewingSession(): string | null {
  return viewing;
}

/** In the app: visible and focused. A wait is shown in the app then, not as a notification. */
export function inApp(): boolean {
  return isFocused();
}

/** Set which session is on screen (null when none). */
export function setViewing(sessionId: string | null): void {
  if (viewing === sessionId) return;
  viewing = sessionId;
  send();
  if (sessionId && isForeground()) void closeSessionNotifications(sessionId);
}

/** Report the session on screen while the calling component is mounted. */
export function useViewingSession(sessionId: string | null | undefined): void {
  useEffect(() => {
    setViewing(sessionId ?? null);
    return () => setViewing(null);
  }, [sessionId]);
}

/**
 * Report a session as on screen while an overlay (the palette's answer) shows it over a page,
 * then put back what was on screen before. Unlike `useViewingSession`, closing does not clear
 * the session underneath.
 */
export function useViewingOver(sessionId: string | null): void {
  useEffect(() => {
    if (!sessionId) return;
    const before = viewing;
    setViewing(sessionId);
    return () => {
      if (viewing === sessionId) setViewing(before);
    };
  }, [sessionId]);
}
