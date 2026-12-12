import { useSyncExternalStore } from "react";

/** Spec 10: desktop >= 1200, compact 768-1199, mobile < 768. */
export type Breakpoint = "desktop" | "compact" | "mobile";

export const BREAKPOINTS = { compact: 768, desktop: 1200 } as const;

function current(): Breakpoint {
  if (typeof window === "undefined") return "desktop";
  const w = window.innerWidth;
  if (w >= BREAKPOINTS.desktop) return "desktop";
  if (w >= BREAKPOINTS.compact) return "compact";
  return "mobile";
}

function subscribe(cb: () => void): () => void {
  const queries = [
    window.matchMedia(`(min-width: ${BREAKPOINTS.compact}px)`),
    window.matchMedia(`(min-width: ${BREAKPOINTS.desktop}px)`),
  ];
  for (const q of queries) q.addEventListener("change", cb);
  return () => {
    for (const q of queries) q.removeEventListener("change", cb);
  };
}

export function useBreakpoint(): Breakpoint {
  return useSyncExternalStore(subscribe, current, () => "desktop");
}

/** A screen whose short side is at most this many CSS pixels is a phone's. */
export const PHONE_SCREEN_MAX = 540;

/**
 * A phone on its side: a touch screen, turned to landscape, whose short side is a phone's. It
 * reads the screen, not the viewport, so an on-screen keyboard that shrinks the viewport (Android's
 * `resizes-content`), a short desktop window or a split screen never turns it on.
 */
export function isPhoneOnItsSide(i: {
  coarse: boolean;
  landscape: boolean;
  screenWidth: number;
  screenHeight: number;
}): boolean {
  return i.coarse && i.landscape && Math.min(i.screenWidth, i.screenHeight) <= PHONE_SCREEN_MAX;
}

function screenLandscape(): boolean {
  const type = screen.orientation?.type;
  if (type) return type.startsWith("landscape");
  const legacy = (window as unknown as { orientation?: number }).orientation;
  if (typeof legacy === "number") return Math.abs(legacy) === 90;
  return screen.width > screen.height;
}

function computeShort(): boolean {
  if (typeof window === "undefined" || typeof screen === "undefined") return false;
  return isPhoneOnItsSide({
    coarse: window.matchMedia?.("(pointer: coarse)").matches ?? false,
    landscape: screenLandscape(),
    screenWidth: screen.width,
    screenHeight: screen.height,
  });
}

let short = false;
const shortListeners = new Set<() => void>();

function refreshShort(): void {
  const next = computeShort();
  // The `short:` CSS variant (styles.css) reads this attribute.
  document.documentElement.toggleAttribute("data-short", next);
  if (next === short) return;
  short = next;
  for (const l of shortListeners) l();
}

/** Keep <html data-short> on whether this is a phone on its side; call before the first render. */
export function installShortViewport(): () => void {
  refreshShort();
  const coarse = window.matchMedia?.("(pointer: coarse)");
  window.addEventListener("resize", refreshShort);
  window.addEventListener("orientationchange", refreshShort);
  screen.orientation?.addEventListener?.("change", refreshShort);
  coarse?.addEventListener("change", refreshShort);
  return () => {
    window.removeEventListener("resize", refreshShort);
    window.removeEventListener("orientationchange", refreshShort);
    screen.orientation?.removeEventListener?.("change", refreshShort);
    coarse?.removeEventListener("change", refreshShort);
  };
}

/**
 * True on a phone on its side (isPhoneOnItsSide): headers and toolbars give their rows to the
 * lists and the conversation.
 */
export function useShortViewport(): boolean {
  return useSyncExternalStore(
    (cb) => {
      shortListeners.add(cb);
      return () => shortListeners.delete(cb);
    },
    () => short,
    () => false,
  );
}

/** True when the primary input is touch. */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const q = window.matchMedia("(pointer: coarse)");
      q.addEventListener("change", cb);
      return () => q.removeEventListener("change", cb);
    },
    () => window.matchMedia("(pointer: coarse)").matches,
    () => false,
  );
}
