/**
 * The revision of the app icon badge last written, shared by the window and the service worker
 * through Cache Storage: a push carrying an older revision must not overwrite a newer badge.
 */
const CACHE = "pifi-badge";
const KEY = "/__pifi/badge-rev";

export async function readBadgeRev(): Promise<number | null> {
  try {
    if (typeof caches === "undefined") return null;
    const hit = await (await caches.open(CACHE)).match(KEY);
    const v = hit ? ((await hit.json()) as unknown) : null;
    return typeof v === "number" ? v : null;
  } catch {
    return null;
  }
}

export async function writeBadgeRev(rev: number): Promise<void> {
  try {
    if (typeof caches === "undefined") return;
    await (await caches.open(CACHE)).put(KEY, new Response(JSON.stringify(rev)));
  } catch {
    // best effort
  }
}
