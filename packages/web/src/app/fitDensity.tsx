import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type Density, usePrefs } from "../prefs";
import { useDensity } from "./density";

export const DENSITIES = [
  "compact",
  "standard",
  "comfortable",
] as const satisfies readonly Density[];
const rank = (d: Density) => DENSITIES.indexOf(d);
/** Room (px) an upgrade must leave under the last item, so a list does not switch straight back. */
export const FIT_MARGIN = 16;
/** Quiet time (ms) after the last touch, click, key, wheel or list scroll before a list changes density. */
export const FIT_IDLE_MS = 1200;

/** Pixels each density's content would run past the scroller's visible bottom; <= 0 fits. */
export type Overflow = Record<Density, number>;

/**
 * Measures one scroller: its `[data-fit-end]` sentinel (optional value = px of trailing padding
 * after it) and every `[data-reveal]` wrapper in it (never nested). Null without a sentinel.
 */
export function measureOverflow(scroller: HTMLElement): Overflow | null {
  const end = scroller.querySelector<HTMLElement>("[data-fit-end]");
  if (!end) return null;
  const box = scroller.getBoundingClientRect();
  const endY = end.getBoundingClientRect().top - box.top + scroller.scrollTop;
  const reserve = Number(end.dataset.fitEnd) || 0;
  const padding = Number.parseFloat(getComputedStyle(scroller).paddingBottom) || 0;
  const base = endY - (scroller.clientHeight - padding - reserve);
  const out: Overflow = { compact: base, standard: base, comfortable: base };
  for (const w of scroller.querySelectorAll<HTMLElement>("[data-reveal]")) {
    const at = (w.dataset.reveal ?? "").split(" ");
    const rendered = w.getBoundingClientRect().height;
    const natural = (w.firstElementChild as HTMLElement | null)?.scrollHeight ?? 0;
    for (const d of DENSITIES) out[d] += (at.includes(d) ? natural : 0) - rendered;
  }
  return out;
}

/** The worst overflow of each density across scrollers; null is no information. */
export function mergeOverflow(a: Overflow | null, b: Overflow | null): Overflow | null {
  if (!a) return b;
  if (!b) return a;
  return {
    compact: Math.max(a.compact, b.compact),
    standard: Math.max(a.standard, b.standard),
    comfortable: Math.max(a.comfortable, b.comfortable),
  };
}

/**
 * The roomiest density at or above the setting whose content fits with FIT_MARGIN to spare,
 * every step between fitting too. `current` stays while it still fits.
 */
export function chooseFitDensity(
  setting: Density,
  current: Density,
  overflow: Overflow | null,
): Density {
  if (!overflow) return setting;
  let best = setting;
  for (const d of DENSITIES) {
    if (rank(d) <= rank(setting)) continue;
    if (overflow[d] <= -FIT_MARGIN) best = d;
    else break;
  }
  if (rank(current) > rank(best) && overflow[current] <= 0) return current;
  return best;
}

/** The density a list's Reveals follow; null outside a fitted list. */
export const ListDensityContext = createContext<Density | null>(null);

/** The fitted density of the enclosing list, else this device's setting. */
export function useListDensity(): Density {
  const fitted = useContext(ListDensityContext);
  const setting = useDensity();
  return fitted ?? setting;
}

/** Input tracking shared by every fitted list: density changes wait for a quiet moment. */
const input = { last: 0, pressed: false, installed: false };
function touch() {
  input.last = performance.now();
}
function installInputTracking() {
  if (input.installed || typeof document === "undefined") return;
  input.installed = true;
  const opts = { capture: true, passive: true } as const;
  document.addEventListener(
    "pointerdown",
    () => {
      input.pressed = true;
      touch();
    },
    opts,
  );
  for (const type of ["pointerup", "pointercancel"] as const)
    document.addEventListener(
      type,
      () => {
        input.pressed = false;
        touch();
      },
      opts,
    );
  for (const type of ["keydown", "wheel", "touchstart"] as const)
    document.addEventListener(type, touch, opts);
}

interface FitState {
  density: Density;
  animate: boolean;
  settled: boolean;
}

/**
 * The density a list shows: the device's setting, raised to the roomiest one whose content still
 * fits the list's scrollers (see measureOverflow). Changes wait until the user is idle and are
 * held while `locked`. Applies at once, without animation, the first time it can measure.
 */
export function useFitDensity(
  scrollers: () => HTMLElement[],
  options: { locked?: boolean } = {},
): { density: Density; animate: boolean } {
  const setting = useDensity();
  const enabled = usePrefs((s) => s.densityFit);
  const [state, setState] = useState<FitState>({
    density: setting,
    animate: false,
    settled: false,
  });
  const latest = useRef({ scrollers, setting, enabled, locked: !!options.locked, state });
  latest.current = { scrollers, setting, enabled, locked: !!options.locked, state };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const watched = useRef(new Set<Element>());
  const evaluateRef = useRef<() => void>(() => undefined);

  const evaluate = useCallback(() => {
    const { scrollers, setting, enabled, locked, state } = latest.current;
    if (!enabled) return;
    installInputTracking();
    const els = scrollers();
    if (typeof ResizeObserver !== "undefined" && !observer.current)
      observer.current = new ResizeObserver(() => evaluateRef.current());
    for (const el of els) {
      for (const target of [el, el.querySelector("[data-fit-end]")?.parentElement]) {
        if (target && !watched.current.has(target)) {
          watched.current.add(target);
          observer.current?.observe(target);
          if (target === el) el.addEventListener("scroll", touch, { passive: true });
        }
      }
    }
    let overflow: Overflow | null = null;
    for (const el of els) overflow = mergeOverflow(overflow, measureOverflow(el));
    if (!overflow) return;
    const current = rank(state.density) < rank(setting) ? setting : state.density;
    const next = chooseFitDensity(setting, current, overflow);
    if (!state.settled) {
      setState({ density: next, animate: false, settled: true });
      requestAnimationFrame(() => setState((s) => ({ ...s, animate: true })));
      return;
    }
    if (next === current) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      if (state.density !== current) setState((s) => ({ ...s, density: current }));
      return;
    }
    if (locked) return;
    const wait = input.last + FIT_IDLE_MS - performance.now();
    if (input.pressed || wait > 0) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => evaluateRef.current(), Math.max(wait, 150));
      return;
    }
    setState((s) => ({ ...s, density: next }));
  }, []);
  evaluateRef.current = evaluate;

  // After every commit: the content may have changed.
  useLayoutEffect(() => {
    evaluate();
  });
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      observer.current?.disconnect();
      for (const el of watched.current) el.removeEventListener("scroll", touch);
      watched.current.clear();
    },
    [],
  );

  const shown =
    !enabled || !state.settled
      ? setting
      : rank(state.density) < rank(setting)
        ? setting
        : state.density;
  return { density: shown, animate: state.animate };
}
