import { useSyncExternalStore } from "react";
import { statusBar } from "../native/native";
import { readPalette } from "../native/palette";
import { usePrefs } from "../prefs";
import {
  resolveScheme,
  type Scheme,
  type ThemeDef,
  type ThemeMode,
  themeFor,
} from "./themeRegistry";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function query(): MediaQueryList | undefined {
  return typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia(DARK_QUERY)
    : undefined;
}

/**
 * Put the active scheme and theme on <html> (`data-scheme`, `data-theme`) and tint the browser
 * chrome to the theme's background. Keep in step with the inline script in index.html.
 */
export function applyTheme(
  root: HTMLElement,
  mode: ThemeMode,
  light: string,
  dark: string,
  systemDark: boolean,
): { scheme: Scheme; theme: ThemeDef } {
  const scheme = resolveScheme(mode, systemDark);
  const theme = themeFor(scheme === "dark" ? dark : light, scheme);
  root.dataset.scheme = scheme;
  root.dataset.theme = theme.id;
  const bg = getComputedStyle(root).getPropertyValue("--pifi-bg").trim();
  if (bg) {
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      meta.setAttribute("content", bg);
    }
  }
  statusBar(scheme, readPalette(root));
  return { scheme, theme };
}

/** Keep <html> on the theme in effect; returns a disposer. Call before the first render. */
export function installTheme(): () => void {
  const root = document.documentElement;
  const mq = query();
  let first = true;
  const apply = () => {
    const before = `${root.dataset.scheme}/${root.dataset.theme}`;
    const { lightTheme, darkTheme, themeMode } = usePrefs.getState();
    const switching = !first;
    first = false;
    applyTheme(root, themeMode, lightTheme, darkTheme, mq?.matches ?? false);
    if (switching && before !== `${root.dataset.scheme}/${root.dataset.theme}`) {
      root.classList.add("pifi-theme-switching");
      requestAnimationFrame(() =>
        requestAnimationFrame(() => root.classList.remove("pifi-theme-switching")),
      );
    }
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

/** Whether the device asks for dark. */
export function useSystemDark(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => query()?.matches ?? false,
    () => false,
  );
}

/** The scheme in effect on this device now. */
export function useActiveScheme(): Scheme {
  const mode = usePrefs((s) => s.themeMode);
  return resolveScheme(mode, useSystemDark());
}

/** The theme chosen for a scheme. */
export function useSchemeTheme(scheme: Scheme): ThemeDef {
  const id = usePrefs((s) => (scheme === "dark" ? s.darkTheme : s.lightTheme));
  return themeFor(id, scheme);
}
