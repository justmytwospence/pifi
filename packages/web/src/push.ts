import { type Device, type FormFactor, PUSH_FEATURE } from "@pifi/protocol";
import { writeBadgeRev } from "./badgeRev";
import { shell } from "./native/native";
import { type FamilyMember, NOTIFICATION_BADGE, NOTIFICATION_ICON, pruneFamily } from "./swPush";
import { api, apiGet, apiPost } from "./sync/api";

/** Web push helpers (Settings > Notifications). */

export type PushPermission = "granted" | "denied" | "default" | "unknown" | "unsupported";

/** What this device would need to be notified, as last checked. */
export interface PushStatus {
  permission: PushPermission;
  /** The coordinator accepted this browser's subscription at the last check. */
  registered: boolean;
  /** The name the coordinator knows the subscribed device by. */
  device: string | null;
  /** Notifications were turned off here, with the permission still granted. */
  turnedOff: boolean;
}

export type NotificationState =
  | "install"
  | "enable"
  | "blocked"
  | "reconnect"
  | "on"
  | "unsupported";

export function notificationState(status: PushStatus, needsInstall: boolean): NotificationState {
  if (needsInstall) return "install";
  if (status.permission === "unsupported") return "unsupported";
  if (status.permission === "denied") return "blocked";
  if (status.permission !== "granted") return "enable";
  if (status.registered) return "on";
  return status.turnedOff ? "enable" : "reconnect";
}

/** Set by "Disable on this device", so it does not read as a subscription that was lost. */
const OFF_KEY = "pifi.push.off";

function turnedOff(): boolean {
  try {
    return localStorage.getItem(OFF_KEY) === "1";
  } catch {
    return false;
  }
}

function setTurnedOff(off: boolean): void {
  try {
    if (off) localStorage.setItem(OFF_KEY, "1");
    else localStorage.removeItem(OFF_KEY);
  } catch {
    // no storage: a disabled device reads as needing a reconnect
  }
}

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

/** iOS and iPadOS deliver push only to the Home Screen app. */
export function needsHomeScreen(): boolean {
  return isIos() && !isStandalone();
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
  setTurnedOff(false);
  return "granted";
}

/** Remove this browser's subscription locally and on the coordinator. */
export async function unsubscribePush(): Promise<void> {
  const before = turnedOff();
  // Set first, and after any check under way: none may register what is being removed.
  setTurnedOff(true);
  try {
    await checking;
    const sub = await currentSubscription();
    if (!sub) return;
    await api("/api/push/subscriptions", {
      method: "DELETE",
      body: { endpoint: sub.endpoint },
    }).catch(() => undefined);
    await sub.unsubscribe();
  } catch (e) {
    setTurnedOff(before);
    throw e;
  }
}

/** Drop a subscription the push service no longer knows, so that reconnecting makes a new one. */
export async function dropDeadSubscription(): Promise<void> {
  await (await currentSubscription())?.unsubscribe();
}

/**
 * Tell the coordinator this device's permission state (shown in Settings). Returns the device as
 * the coordinator has it, or null without a subscription. The endpoint keys it: never a second one.
 */
export async function reportPermission(permission: NotificationPermission): Promise<Device | null> {
  const sub = await currentSubscription();
  if (!sub) return null;
  const json = sub.toJSON();
  return apiPost<Device>("/api/push/subscriptions", {
    endpoint: json.endpoint,
    keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
    permission,
    formFactor: formFactor(),
    features: pushFeatures(),
  });
}

let checking: Promise<PushStatus> | null = null;

async function checkSubscription(): Promise<PushStatus> {
  const status: PushStatus = {
    permission: pushPermission(),
    registered: false,
    device: null,
    turnedOff: turnedOff(),
  };
  if (status.permission !== "granted" || status.turnedOff) return status;
  try {
    const device = await reportPermission("granted");
    if (!device) return status;
    return { ...status, registered: true, device: device.name ?? null };
  } catch {
    // Offline or refused: the next foreground or recovery checks again.
    return status;
  }
}

/**
 * Re-register a granted subscription, so the coordinator knows it and its current form factor, and
 * say how this device stands. Never asks for permission. Calls made meanwhile share one check.
 */
export function refreshPushSubscription(): Promise<PushStatus> {
  checking ??= checkSubscription().finally(() => {
    checking = null;
  });
  return checking;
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

/** `sent` counts what a push service accepted: not what was shown. */
export function sendTestNotification(): Promise<{ sent: number; removed: number; failed: number }> {
  return apiPost("/api/push/test");
}
