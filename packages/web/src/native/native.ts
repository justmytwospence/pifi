// The one bridge to the native apps (docs/platforms.md, "Native layer"), and the only code that
// asks which platform it runs on. On the web every call falls back to something sensible; inside
// the iOS app the same call becomes a message to the app's script message handler
// (`window.webkit.messageHandlers.pifi`, docs/native-bridge.md). Every call is defensive, so an
// app without the handler, or one that rejects, never breaks the page.

export type Platform = "web" | "ios" | "android";
export type Shell = "browser" | "pwa" | "native";

/** The native apps append `PiFiApp/<version> (<platform>)` to the user agent. */
export const NATIVE_UA = /PiFiApp\/\S+ \((ios|android)\)/;

export function platformFromUserAgent(ua: string): Platform {
  const m = NATIVE_UA.exec(ua);
  return m ? (m[1] as Platform) : "web";
}

export function shellFor(platform: Platform, standalone: boolean): Shell {
  return platform !== "web" ? "native" : standalone ? "pwa" : "browser";
}

/** The platform this page runs on: the attribute set before paint, else the user agent. */
export function platform(): Platform {
  if (typeof document === "undefined") return "web";
  const set = document.documentElement.dataset.platform;
  if (set === "ios" || set === "android" || set === "web") return set;
  return typeof navigator === "undefined" ? "web" : platformFromUserAgent(navigator.userAgent);
}

function standalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    !!window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** How the page is hosted: a browser tab, an installed web app, or a native app's web view. */
export function shell(): Shell {
  if (typeof document === "undefined") return "browser";
  const set = document.documentElement.dataset.shell;
  if (set === "browser" || set === "pwa" || set === "native") return set;
  return shellFor(platform(), standalone());
}

type Handler = { postMessage(message: unknown): unknown };

/** The app's script message handler (a `WKScriptMessageHandlerWithReply`), inside the app. */
function handler(): Handler | null {
  if (typeof window === "undefined") return null;
  const h = (window as unknown as { webkit?: { messageHandlers?: { pifi?: Handler } } }).webkit
    ?.messageHandlers?.pifi;
  return h && typeof h.postMessage === "function" ? h : null;
}

/** How a message to the app ended: no app to hear it, a reply, or a rejection. */
export type NativeReply = { kind: "missing" } | { kind: "ok"; reply: unknown } | { kind: "error" };

/** Posts a `{type, …}` message to the app and resolves with its reply; never throws. */
export async function postNative(
  message: { type: string } & Record<string, unknown>,
): Promise<NativeReply> {
  const h = handler();
  if (!h) return { kind: "missing" };
  try {
    return { kind: "ok", reply: (await h.postMessage(message)) ?? null };
  } catch {
    return { kind: "error" };
  }
}

/**
 * Light or dark bars to match the page, and the page's colours so the app draws its own screens
 * in them; native only (the web has theme-color).
 */
export function statusBar(theme: "light" | "dark", colors?: Record<string, string> | null): void {
  if (platform() === "web") return;
  void postNative({ type: "theme", theme, ...(colors ? { colors } : {}) });
}
