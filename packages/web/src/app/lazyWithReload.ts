import { type ComponentProps, type ComponentType, createElement, lazy, useState } from "react";
import { flushAllDrafts } from "../drafts";

export const CHUNK_RELOAD_KEY = "pifi:chunk-reload-at";
export const CHUNK_RELOAD_WINDOW_MS = 10_000;

/** True (and records it) unless we already reloaded for a chunk error within the window. */
export function claimChunkReload(
  storage: Pick<Storage, "getItem" | "setItem"> | null,
  now: number,
): boolean {
  if (!storage) return false;
  const last = Number(storage.getItem(CHUNK_RELOAD_KEY) ?? 0);
  if (now - last < CHUNK_RELOAD_WINDOW_MS) return false;
  storage.setItem(CHUNK_RELOAD_KEY, String(now));
  return true;
}

function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export type Preloadable<T extends ComponentType<any>> = ComponentType<ComponentProps<T>> & {
  /** Fetch the chunk now. Never rejects, and never reloads the page: that is for a real visit. */
  preload: () => Promise<void>;
};

/**
 * React.lazy that reloads the page once when a route chunk fails (a deploy removed it), and that
 * can be warmed ahead of the visit. A warmed view renders at once: React holds a Suspense fallback
 * on screen for 300 ms once it has shown it, so a view that suspends even for a millisecond costs
 * that much on its first visit.
 */
export function lazyWithReload<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
): Preloadable<T> {
  let resolved: T | null = null;
  let warming: Promise<void> | null = null;
  const fetchModule = () =>
    load().then((m) => {
      resolved = m.default;
      return m;
    });
  const Lazy = lazy(() =>
    fetchModule().catch((err: unknown) => {
      const online = typeof navigator === "undefined" || navigator.onLine !== false;
      if (online && claimChunkReload(session(), Date.now())) {
        flushAllDrafts();
        window.location.reload();
        return new Promise<never>(() => {}); // keep the Suspense fallback until the reload
      }
      throw err; // Page's ErrorBoundary shows the fatal error
    }),
  );
  // biome-ignore lint/correctness/noComponentHookFactories: one view per route, made once at module load like React.lazy
  function View(props: ComponentProps<T>) {
    // Chosen once per mount: swapping the component type later would remount the page.
    const [Impl] = useState<ComponentType<any>>(() => resolved ?? Lazy);
    return createElement(Impl, props);
  }
  View.preload = () => {
    warming ??= fetchModule().then(
      () => undefined,
      () => {
        warming = null;
      },
    );
    return warming;
  };
  return View;
}

/** Warm views one at a time while the browser is idle, so the first visit to each is instant. */
export function preloadWhenIdle(views: { preload: () => Promise<void> }[]): () => void {
  let cancelled = false;
  const idle = (fn: () => void) => {
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void;
    };
    if (w.requestIdleCallback) w.requestIdleCallback(fn, { timeout: 2000 });
    else setTimeout(fn, 200);
  };
  const next = (i: number) => {
    if (cancelled || i >= views.length) return;
    idle(() => {
      if (cancelled) return;
      void views[i]!.preload().then(() => next(i + 1));
    });
  };
  next(0);
  return () => {
    cancelled = true;
  };
}
