import { flushAllDrafts } from "../drafts";

/** How long after the app comes back to the foreground a new version may still reload it. */
export const RESUME_RELOAD_WINDOW_MS = 5_000;
/** Minimum time between update checks. */
export const UPDATE_CHECK_INTERVAL_MS = 60_000;

/**
 * Whether a waiting new version should reload the page now: while the app is hidden, or just
 * after it came back (before anyone has started using it). Otherwise it waits for the next time.
 */
export function shouldReloadForUpdate(
  hidden: boolean,
  resumedAt: number | null,
  now: number,
): boolean {
  return hidden || (resumedAt !== null && now - resumedAt < RESUME_RELOAD_WINDOW_MS);
}

/**
 * Keep a long-lived page (an installed PWA resumed from the background never navigates) on the
 * deployed version: check for a new service worker whenever the app returns to the foreground
 * and hourly, and when one takes over, reload at a moment that does not interrupt anyone.
 */
export function installAppUpdates(): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const sw = navigator.serviceWorker;
  // The first install also claims the page; only a replacement means a new version.
  let hadController = Boolean(sw.controller);
  let pending = false;
  let resumedAt: number | null = null;
  let lastCheck = 0;

  const reloadIfQuiet = () => {
    if (!pending) return;
    if (!shouldReloadForUpdate(document.visibilityState === "hidden", resumedAt, Date.now()))
      return;
    pending = false;
    flushAllDrafts();
    window.location.reload();
  };

  const check = async () => {
    if (Date.now() - lastCheck < UPDATE_CHECK_INTERVAL_MS) return;
    lastCheck = Date.now();
    try {
      await (await sw.getRegistration())?.update();
    } catch {
      // offline or the server is restarting: the next resume or interval tries again
    }
  };

  sw.addEventListener("controllerchange", () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    pending = true;
    reloadIfQuiet();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      resumedAt = Date.now();
      void check();
    } else {
      resumedAt = null;
    }
    reloadIfQuiet();
  });
  window.setInterval(() => void check(), 60 * 60 * 1000);
}
