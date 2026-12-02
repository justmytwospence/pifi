export const CATALOG_CALLBACK_PATH = "/settings/projects/connect/callback";
const KEY = "pifi_catalog_oauth_callback";

export function captureCatalogCallback(): void {
  if (typeof window === "undefined" || window.location.pathname !== CATALOG_CALLBACK_PATH) return;
  const params = new URLSearchParams(window.location.search);
  const state = params.get("state");
  const code = params.get("code");
  if (state && code) {
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ state, code }));
    } catch {
      // ignore storage errors
    }
  }
  if (window.location.search) {
    window.history.replaceState(null, "", CATALOG_CALLBACK_PATH);
  }
}

export function takeCatalogCallback(): { state: string; code: string } | null {
  captureCatalogCallback();
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { state?: unknown; code?: unknown };
    if (typeof parsed.state === "string" && typeof parsed.code === "string") {
      return { state: parsed.state, code: parsed.code };
    }
  } catch {
    // ignore
  }
  return null;
}
