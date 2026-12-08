/** Browser contexts signed in to the seeded demo, shared by capture.ts and record.ts. */
import type { Browser, BrowserContext } from "@playwright/test";

export type Scheme = "light" | "dark";
export type Device = "desktop" | "phone";

/** Hides blinking carets so a second capture of the same screen is pixel-identical. */
export const STILL_CSS =
  "*{caret-color:transparent!important}.xterm-cursor{visibility:hidden!important}";

export async function context(
  browser: Browser,
  url: string,
  token: string,
  device: Device,
  scheme: Scheme,
  extra: Parameters<Browser["newContext"]>[0] = {},
  /** Freeze the page's clock at this time, so relative times ("now", "2m") do not depend on how long a capture takes. */
  frozenAt?: number,
): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    baseURL: url,
    colorScheme: scheme,
    serviceWorkers: "block",
    reducedMotion: "reduce",
    ...(device === "phone"
      ? {
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 3,
          isMobile: true,
          hasTouch: true,
        }
      : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }),
    ...extra,
  });
  const enrollment = await fetch(`${url}/api/devices/enrollments`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  }).then((r) => r.json() as Promise<{ token: string }>);
  const res = await ctx.request.post("/api/enroll", {
    data: { token: enrollment.token, name: "Site capture", kind: "browser" },
  });
  if (res.status() !== 201) throw new Error(`enroll failed: ${res.status()}`);
  if (frozenAt !== undefined) await ctx.clock.setFixedTime(frozenAt);
  await ctx.addInitScript((css) => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.append(style);
    });
  }, STILL_CSS);
  return ctx;
}
