import { type FormFactor, PUSH_FEATURE } from "@pifi/protocol";
import { writeBadgeRev } from "./badgeRev";
import { shell } from "./native/native";
import { type FamilyMember, NOTIFICATION_BADGE, NOTIFICATION_ICON, pruneFamily } from "./swPush";
import { api, apiGet, apiPost } from "./sync/api";

/** Web push helpers (Settings > Notifications). */

export type PushPermission = "granted" | "denied" | "default" | "unknown" | "unsupported";

export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/** Whether running as an installed app (iOS only allows push in Home Screen apps). */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    shell() === "native" ||
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function isIos(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/** Phones and tablets are notified only while nobody is at a desktop. */
export function formFactor(): FormFactor {
  if (typeof navigator === "undefined") return "desktop";
  return isIos() || /Android|Mobi/i.test(navigator.userAgent) ? "mobile" : "desktop";
}

/** What this web app's service worker handles, reported with the push subscription. */
export function pushFeatures(): string[] {
  const features: string[] = [PUSH_FEATURE.badge];
  const nav = navigator as Navigator & { setAppBadge?: unknown };
  if (typeof nav.setAppBadge === "function" && !/Android/i.test(navigator.userAgent)) {
    features.push(PUSH_FEATURE.appBadge);
  }
  if (typeof window !== "undefined" && "pushManager" in window) {
    features.push(PUSH_FEATURE.declarative);
  }
  return features;
}

export function pushPermission(): PushPermission {
  if (!pushSupported()) return "unsupported";
  return Notification.permission as PushPermission;
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/**
 * Ask for permission (must be called from a user gesture), subscribe with the
 * coordinator's VAPID key and register the subscription. Returns the resulting
 * permission.
 */
export async function subscribePush(): Promise<PushPermission> {
  if (!pushSupported()) return "unsupported";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    await reportPermission(permission).catch(() => undefined);
    return permission;
  }
  const reg = await navigator.serviceWorker.ready;
  // Coordinator routes/push.ts: GET /api/push/vapid-public-key -> {publicKey}.
  const { publicKey: key } = await apiGet<{ publicKey: string }>("/api/push/vapid-public-key");
  if (!key) throw new Error("The coordinator has no push key configured");
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    });
  }
  const json = sub.toJSON();
  await apiPost("/api/push/subscriptions", {
    endpoint: json.endpoint,
    keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
    permission: "granted",
    formFactor: formFactor(),
    features: pushFeatures(),
  });
  return "granted";
}

/** Remove this browser's subscription locally and on the coordinator. */
export async function unsubscribePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await api("/api/push/subscriptions", {
    method: "DELETE",
    body: { endpoint: sub.endpoint },
  }).catch(() => undefined);
  await sub.unsubscribe();
}

/** Tell the coordinator this device's permission state (shown in Settings). */
export async function reportPermission(permission: NotificationPermission): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  const json = sub.toJSON();
  await apiPost("/api/push/subscriptions", {
    endpoint: json.endpoint,
    keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
    permission,
    formFactor: formFactor(),
    features: pushFeatures(),
  });
}

/** Re-register this browser's subscription so the coordinator knows its current form factor. */
export async function refreshPushSubscription(): Promise<void> {
  if (pushPermission() !== "granted") return;
  try {
    await reportPermission("granted");
  } catch {
    // best effort
  }
}

/**
 * Closes this device's notifications for sessions that no longer need you: those `closing` selects
 * as a whole, and sessions inside a family's collapsed notification (`drop`), which is closed when
 * none are left and otherwise shown again quietly for the rest.
 */
async function closeFromTray(
  closing: (n: Notification) => boolean,
  drop: (m: FamilyMember) => boolean,
): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration();
  for (const n of (await reg?.getNotifications()) ?? []) {
    const r = pruneFamily(
      {
        title: n.title,
        body: n.body,
        tag: n.tag,
        data: n.data as unknown,
        timestamp: (n as Notification & { timestamp?: number }).timestamp,
      },
      drop,
    );
    if (r.action === "keep") {
      if (closing(n)) n.close();
    } else if (r.action === "close") n.close();
    else {
      await reg?.showNotification(r.note.title, {
        ...r.note.options,
        icon: NOTIFICATION_ICON,
        badge: NOTIFICATION_BADGE,
      } as NotificationOptions);
      for (const tag of r.close) {
        for (const old of (await reg?.getNotifications({ tag })) ?? []) old.close();
      }
    }
  }
}

/** Close the notification for a session (it is on screen now). */
export async function closeSessionNotifications(sessionId: string): Promise<void> {
  if (!pushSupported()) return;
  const tag = `session-${sessionId}`;
  try {
    await closeFromTray(
      (n) => n.tag === tag,
      (m) => m.tag === tag,
    );
  } catch {
    // best effort
  }
}

/** The app icon badge (installed apps on iOS and desktop); a count of 0 clears it. */
export function setAppBadge(count: number): void {
  const nav = navigator as Navigator & {
    setAppBadge?: (n?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  try {
    const p = count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.();
    void p?.catch(() => undefined);
    void writeBadgeRev(Date.now());
  } catch {
    // unsupported
  }
}

/** Close this device's notifications with these tags: the coordinator says they no longer need you. */
export async function closeNotifications(tags: readonly string[]): Promise<void> {
  if (!pushSupported() || tags.length === 0) return;
  try {
    const wanted = new Set(tags);
    await closeFromTray(
      (n) => wanted.has(n.tag),
      (m) => wanted.has(m.tag),
    );
  } catch {
    // no service worker
  }
}

/** Close notifications that no longer need you, left quietly by clear pushes (called when the app is in the foreground). */
export async function closeResolvedNotifications(): Promise<void> {
  if (!pushSupported()) return;
  await closeFromTray(
    (n) => (n.data as { resolved?: boolean } | null)?.resolved === true,
    (m) => m.resolved === true,
  );
}

export function sendTestNotification(): Promise<unknown> {
  return apiPost("/api/push/test");
}
