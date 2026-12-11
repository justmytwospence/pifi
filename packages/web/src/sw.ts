/// <reference lib="webworker" />
import { cleanupOutdatedCaches, matchPrecache, precacheAndRoute } from "workbox-precaching";
import { readBadgeRev, writeBadgeRev } from "./badgeRev";
import {
  afterClick,
  groupedShow,
  isNewerBadge,
  NOTIFICATION_BADGE,
  NOTIFICATION_ICON,
  parsePushData,
  refreshNotice,
  serialQueue,
  settledNotice,
  settleInFamily,
  type TrayNotice,
} from "./swPush";

/**
 * Service worker: precache the app shell, serve it for offline navigations,
 * show/clear push notifications (one tag per session; a family of sessions that started one
 * another collapses into one notification) and route notification clicks to the exact deep link.
 */

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null } | string>;
};

/**
 * Files Caddy swaps for the dev build's under PIFI_WEB_FLAVOR=dev (deploy/web.Caddyfile). From
 * the precache, dev.pifi and branch previews would show the main icons and name, so they always
 * load from the network.
 */
const FLAVORED = new Set([
  "icon.svg",
  "apple-touch-icon.png",
  "icon-192.png",
  "icon-512.png",
  "maskable-512.png",
  "manifest.webmanifest",
]);

function unflavored(entry: { url: string } | string): boolean {
  const url = typeof entry === "string" ? entry : entry.url;
  return !FLAVORED.has(url.replace(/^\//, ""));
}

// Navigations never come from the precache: "/" would otherwise match the precached index.html
// (directoryIndex) and every visit to the bare domain or the installed app's start URL would run
// the previous build until a later reload. The network-first handler below serves navigations and
// falls back to the precached shell only offline or on a server error.
precacheAndRoute(self.__WB_MANIFEST.filter(unflavored), { directoryIndex: "", cleanURLs: false });
cleanupOutdatedCaches();

self.addEventListener("install", () => {
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

const NO_SPA_FALLBACK = /^\/(api|ws|adapter-frames|healthz|readyz)(\/|$)/;

// Network first for navigations; fall back to the precached shell when offline, and when the
// server answers with an error (a deploy recreating the web container, a proxy without its
// upstream) so a refresh never lands on a bare 404 or 502 page.
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.mode !== "navigate") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || NO_SPA_FALLBACK.test(url.pathname)) return;
  const shell = async (res?: Response) =>
    (await matchPrecache("/index.html")) ?? res ?? Response.error();
  event.respondWith(
    fetch(req).then(
      (res) => (res.status === 404 || res.status >= 500 ? shell(res) : res),
      () => shell(),
    ),
  );
});

const ICON = NOTIFICATION_ICON;
const BADGE = NOTIFICATION_BADGE;

/**
 * Everything that reads the tray and then changes it runs through one queue, so pushes that arrive
 * together (one reconcile showing two members of a family, a burst replayed when a phone comes back
 * online) merge into one family notification instead of each merging into the same old tray.
 */
const serial = serialQueue();

self.addEventListener("push", (event) => {
  const p = parsePushData(event.data);
  event.waitUntil(
    serial(async () => {
      if (p.type === "clear") await clearTag(p.tag, p);
      else if (p.type === "badge") await refreshBadge(p);
      else {
        const n = groupedShow(p, await tray());
        if (n.leave) {
          await self.registration.showNotification(n.leave.note.title, {
            ...n.leave.note.options,
            icon: ICON,
            badge: BADGE,
          } as NotificationOptions);
          for (const tag of n.leave.close) await closeByTag(tag);
        }
        await self.registration.showNotification(n.title, {
          ...n.options,
          icon: ICON,
          badge: BADGE,
        } as NotificationOptions);
        for (const tag of n.close) await closeByTag(tag);
      }
      await updateBadge(p.badge, p.badgeRev);
    }),
  );
});

/** The notifications showing now. */
async function tray(): Promise<TrayNotice[]> {
  return (await self.registration.getNotifications()).map((n) => ({
    title: n.title,
    body: n.body,
    tag: n.tag,
    data: n.data as unknown,
    timestamp: (n as Notification & { timestamp?: number }).timestamp,
  }));
}

async function closeByTag(tag: string): Promise<void> {
  for (const n of await self.registration.getNotifications({ tag })) n.close();
}

/** A quiet refresh: the newest notification again (or a summary), unless a window is visible. */
async function refreshBadge(p: Extract<ReturnType<typeof parsePushData>, { type: "badge" }>) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (windows.some((c) => c.visibilityState === "visible")) return;
  const open = await tray();
  const n = refreshNotice(p, open);
  await self.registration.showNotification(n.title, {
    ...n.options,
    icon: ICON,
    badge: BADGE,
  } as NotificationOptions);
}

/** The app icon count, where the platform allows it from a worker. */
async function updateBadge(count: number | undefined, rev?: number): Promise<void> {
  if (count === undefined) return;
  if (!isNewerBadge(await readBadgeRev(), rev)) return;
  if (rev !== undefined) await writeBadgeRev(rev);
  const nav = self.navigator as Navigator & {
    setAppBadge?: (n?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  // A mutable declarative push can leave the call unsettled: do not hold the handler for it.
  const settle = (p: Promise<void> | undefined) =>
    Promise.race([p ?? Promise.resolve(), new Promise<void>((r) => setTimeout(r, 1000))]);
  try {
    await settle(count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.());
  } catch {
    // unsupported
  }
  for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
    c.postMessage({ type: "badge-applied" });
  }
}

/**
 * A notification that no longer needs you. With a PiFi window visible it simply closes. Otherwise
 * a push must still show something (Safari revokes the subscription after a few that do not, and
 * other browsers show their own "updated in the background" note), so it stays under the same tag,
 * silently, as the session's name and the last thing it said.
 */
async function clearTag(
  tag: string,
  next: { title?: string; body?: string; url?: string },
): Promise<void> {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const visible = windows.some((c) => c.visibilityState === "visible");
  // A session inside a family's collapsed notification is taken out of it, or settled within it.
  const inFamily = settleInFamily(tag, await tray(), next, visible);
  if (inFamily) {
    if (inFamily.action === "close") await closeByTag(inFamily.tag);
    if (inFamily.action === "replace") {
      await self.registration.showNotification(inFamily.note.title, {
        ...inFamily.note.options,
        icon: ICON,
        badge: BADGE,
      } as NotificationOptions);
      for (const t of inFamily.close) await closeByTag(t);
    }
    return;
  }
  const open = await self.registration.getNotifications({ tag });
  if (visible) {
    for (const n of open) n.close();
    return;
  }
  const prev = open[0] ? { title: open[0].title, body: open[0].body, data: open[0].data } : null;
  const n = settledNotice(tag, prev, next);
  await self.registration.showNotification(n.title, {
    ...n.options,
    icon: ICON,
    badge: BADGE,
  } as NotificationOptions);
}

self.addEventListener("notificationclick", (event) => {
  const clicked = event.notification;
  clicked.close();
  const raw = (clicked.data as { url?: string } | null)?.url ?? "/";
  const target = new URL(raw, self.location.origin).href;
  // A family's collapsed notification stands for other sessions too: they stay in the tray.
  const rest = afterClick({
    title: clicked.title,
    body: clicked.body,
    tag: clicked.tag,
    data: clicked.data as unknown,
    timestamp: (clicked as Notification & { timestamp?: number }).timestamp,
  });
  if (rest) {
    event.waitUntil(
      serial(() =>
        self.registration.showNotification(rest.title, {
          ...rest.options,
          icon: ICON,
          badge: BADGE,
        } as NotificationOptions),
      ),
    );
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const sameOrigin = windows.filter((c) => new URL(c.url).origin === self.location.origin);
      const existing = sameOrigin.find((c) => c.url === target) ?? sameOrigin[0];
      if (existing) {
        try {
          const focused = (await existing.focus()) ?? existing;
          if (focused.url !== target) {
            // The app navigates in place (keeps drafts and sync state); see main.tsx.
            focused.postMessage({ type: "navigate", url: target });
          }
          return;
        } catch {
          // focus() is not allowed for this client: open a window instead.
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});
