import { useEffect, useLayoutEffect, useRef } from "react";
import { create } from "zustand";
import type { ScreenPrimaryAction } from "../components/ui/Screen";

/** Shell chrome controlled by views (e.g. full-screen mobile detail hides the bottom nav). */
interface ChromeStore {
  hideBottomNav: number;
  /** Handlers for the edge-swipe back gesture; the last one registered is the top. */
  back: (() => void)[];
  /** Screens' primary actions, drawn beside the phone's tab bar; the last one registered is shown. */
  primary: { id: symbol; action: ScreenPrimaryAction }[];
}

export const useChrome = create<ChromeStore>()(() => ({ hideBottomNav: 0, back: [], primary: [] }));

/** Offer `action` beside the tab bar while `active` (the screen on top shows its own). */
export function usePrimaryAction(action: ScreenPrimaryAction | null, active: boolean): void {
  const id = useRef(Symbol("primary")).current;
  useLayoutEffect(() => {
    if (!action || !active) return;
    useChrome.setState((s) => ({
      primary: [...s.primary.filter((p) => p.id !== id), { id, action }],
    }));
    return () => useChrome.setState((s) => ({ primary: s.primary.filter((p) => p.id !== id) }));
  }, [action, active, id]);
}

/** The primary action of the screen on top, if it has one. */
export function useTopPrimary(): ScreenPrimaryAction | null {
  return useChrome((s) => s.primary[s.primary.length - 1]?.action ?? null);
}

/** Hide the mobile bottom nav while mounted (full-screen task detail, diff view). */
export function useHideBottomNav(active = true): void {
  useEffect(() => {
    if (!active) return;
    useChrome.setState((s) => ({ hideBottomNav: s.hideBottomNav + 1 }));
    return () => useChrome.setState((s) => ({ hideBottomNav: s.hideBottomNav - 1 }));
  }, [active]);
}

/** Make the edge-swipe back gesture (installed iOS app) run `handler` while this view is mounted. */
export function useSwipeBack(handler: (() => void) | null): void {
  const latest = useRef(handler);
  latest.current = handler;
  const active = handler !== null;
  useEffect(() => {
    if (!active) return;
    const wrapper = () => latest.current?.();
    useChrome.setState((s) => ({ back: [...s.back, wrapper] }));
    return () => useChrome.setState((s) => ({ back: s.back.filter((b) => b !== wrapper) }));
  }, [active]);
}

/** The handler of the topmost view that registered one. */
export function topBack(): (() => void) | null {
  const { back } = useChrome.getState();
  return back[back.length - 1] ?? null;
}
