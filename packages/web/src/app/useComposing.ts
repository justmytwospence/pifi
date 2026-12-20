import { useSyncExternalStore } from "react";

/**
 * True while the on-screen keyboard is up for a text field: the viewport is under 75% of its
 * unobstructed height and focus is in a textarea or text input. The bottom nav hides then
 * (spec 10).
 *
 * iOS ignores `interactive-widget`, so only the visual viewport shrinks and `innerHeight`
 * stays put. Android Chrome honours `resizes-content` (index.html), so `innerHeight` shrinks
 * with the keyboard too and a ratio against it never drops. We therefore compare against the
 * height recorded while no text field was focused (per layout width, so rotation starts a new
 * baseline), falling back to the oriented screen height before one exists.
 */
export function isTextField(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(
      el.type,
    );
  }
  return (el as HTMLElement).isContentEditable === true;
}

const KEYBOARD_RATIO = 0.75;
/** Unobstructed viewport height per layout width, recorded while no text field is focused. */
const baselines = new Map<number, number>();

export function keyboardOpen(i: {
  focused: boolean;
  viewportHeight: number;
  baseline: number | null;
  screenHeight: number;
}): boolean {
  if (!i.focused) return false;
  const reference = i.baseline ?? i.screenHeight;
  return reference > 0 && i.viewportHeight < reference * KEYBOARD_RATIO;
}

function orientedScreenHeight(): number {
  const { width, height } = window.screen;
  const landscape = window.matchMedia?.("(orientation: landscape)").matches ?? width > height;
  return landscape ? Math.min(width, height) : Math.max(width, height);
}

/** The focused field is a session's composer (Composer.tsx marks it). */
function inComposer(el: Element | null): boolean {
  return !!el && el instanceof HTMLElement && el.hasAttribute("data-keyboard-composer");
}

interface KeyboardState {
  /** The on-screen keyboard is up for some text field. */
  keyboard: boolean;
  /** ...and that field is a session's composer. */
  composer: boolean;
}

function compute(): KeyboardState {
  if (typeof window === "undefined") return { keyboard: false, composer: false };
  const vv = window.visualViewport;
  if (!vv) return { keyboard: false, composer: false };
  const active = document.activeElement;
  const focused = isTextField(active);
  const width = window.innerWidth; // changes on rotation, not with the keyboard
  // The latest unfocused height (not the maximum), so split-screen resizes leave no stale value.
  if (!focused) baselines.set(width, Math.max(window.innerHeight, vv.height));
  const keyboard = keyboardOpen({
    focused,
    viewportHeight: Math.min(vv.height, window.innerHeight),
    baseline: baselines.get(width) ?? null,
    screenHeight: orientedScreenHeight(),
  });
  return { keyboard, composer: keyboard && inComposer(active) };
}

/*
 * One set of listeners for every component that asks, and every one of them is told about each
 * change (a single shared snapshot compared per subscriber would tell only the first).
 */
let state: KeyboardState = { keyboard: false, composer: false };
const listeners = new Set<() => void>();
let detach: (() => void) | null = null;

function update(): void {
  const next = compute();
  if (next.keyboard === state.keyboard && next.composer === state.composer) return;
  state = next;
  for (const l of [...listeners]) l();
}

function attach(): () => void {
  const deferred = () => setTimeout(update, 0);
  const vv = window.visualViewport;
  vv?.addEventListener("resize", update);
  window.addEventListener("resize", update);
  document.addEventListener("focusin", update);
  document.addEventListener("focusout", deferred);
  return () => {
    vv?.removeEventListener("resize", update);
    window.removeEventListener("resize", update);
    document.removeEventListener("focusin", update);
    document.removeEventListener("focusout", deferred);
  };
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  if (!detach) detach = attach();
  update();
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) {
      detach?.();
      detach = null;
    }
  };
}

export function useComposingWithKeyboard(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => state.keyboard,
    () => false,
  );
}

/**
 * True while the on-screen keyboard is up for a session's composer, not for another field (a
 * search inside a popover beside it keeps everything around it in place).
 */
export function useTypingInComposer(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => state.composer,
    () => false,
  );
}
