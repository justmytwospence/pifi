import { usePrefs } from "../prefs";

/** Keep <html data-text-align> on the reading-text alignment preference; returns a disposer. */
export function installTextAlign(): () => void {
  const root = document.documentElement;
  const apply = () => {
    root.dataset.textAlign = usePrefs.getState().textAlign;
  };
  apply();
  return usePrefs.subscribe(apply);
}
