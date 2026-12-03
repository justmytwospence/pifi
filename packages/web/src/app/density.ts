import { useSyncExternalStore } from "react";
import { COMFORTABLE_BY_DEFAULT, type Density, resolveDensity, usePrefs } from "../prefs";

function query(): MediaQueryList | undefined {
  return typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia(COMFORTABLE_BY_DEFAULT)
    : undefined;
}

/** Keep <html data-density> on the density in effect; returns a disposer. Call before the first render. */
export function installDensity(): () => void {
  const root = document.documentElement;
  const mq = query();
  const apply = () => {
    root.dataset.density = resolveDensity(usePrefs.getState().density, mq?.matches ?? false);
  };
  apply();
  const unsubscribe = usePrefs.subscribe(apply);
  mq?.addEventListener("change", apply);
  return () => {
    unsubscribe();
    mq?.removeEventListener("change", apply);
  };
}

function subscribe(cb: () => void): () => void {
  const mq = query();
  mq?.addEventListener("change", cb);
  return () => mq?.removeEventListener("change", cb);
}

/** The density in effect on this device now. */
export function useDensity(): Density {
  const pref = usePrefs((s) => s.density);
  const byDefault = useSyncExternalStore(
    subscribe,
    () => query()?.matches ?? false,
    () => false,
  );
  return resolveDensity(pref, byDefault);
}
