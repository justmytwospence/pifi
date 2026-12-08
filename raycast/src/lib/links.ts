/** Deep links into the PiFi web app. There is no native app or URL scheme. */

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

function parseHttpUrl(raw: string | undefined | null): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * The origin that web links use: the coordinator's `publicUrl` (from /api/me), unless it points at
 * this machine while the extension reaches the coordinator elsewhere; then the coordinator URL.
 */
export function webBase(publicUrl: string | undefined | null, coordinatorUrl: string): string {
  const pub = parseHttpUrl(publicUrl);
  const coordinator = parseHttpUrl(coordinatorUrl);
  if (pub && !(coordinator && isLoopbackHost(pub.hostname) && !isLoopbackHost(coordinator.hostname))) {
    return `${pub.origin}${pub.pathname.replace(/\/+$/, "")}`;
  }
  return coordinator
    ? `${coordinator.origin}${coordinator.pathname.replace(/\/+$/, "")}`
    : coordinatorUrl.replace(/\/+$/, "");
}

export const sessionPath = (id: string, interactionId?: string | null) =>
  `/code/${encodeURIComponent(id)}${interactionId ? `?interaction=${encodeURIComponent(interactionId)}` : ""}`;
export const taskPath = (id: string) => `/tasks/${encodeURIComponent(id)}`;

export interface WebLinks {
  session(id: string, interactionId?: string | null): string;
  task(id: string): string;
  tasks: string;
  board: string;
  attention: string;
  queue: string;
  hosts: string;
  /** A coordinator-supplied path (AttentionItem.deepLink), made absolute. */
  path(deepLink: string | null | undefined, fallback?: string): string;
}

export function webLinks(base: string): WebLinks {
  const root = base.replace(/\/+$/, "");
  return {
    session: (id, interactionId) => `${root}${sessionPath(id, interactionId)}`,
    task: (id) => `${root}${taskPath(id)}`,
    tasks: `${root}/tasks`,
    board: `${root}/board`,
    attention: `${root}/attention`,
    queue: `${root}/queue`,
    hosts: `${root}/settings/hosts`,
    path(deepLink, fallback = "/attention") {
      // Only same-origin paths: never follow an absolute URL from the API.
      const p = deepLink && deepLink.startsWith("/") && !deepLink.startsWith("//") ? deepLink : fallback;
      return `${root}${p}`;
    },
  };
}
