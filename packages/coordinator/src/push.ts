import { createHash } from "node:crypto";
import { type Device, type FormFactor, PUSH_FEATURE, type PushPayload } from "@pifi/protocol";
import webpush from "web-push";
import type { CoordinatorContext } from "./context.js";
import type { PushSubscriptionRow } from "./store.js";

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/**
 * Delivers one push message. Throws on failure; an error carrying `statusCode` 404 or 410 means
 * the subscription is gone. Injectable for tests (`pushSender` option).
 */
export type PushSender = (
  subscription: PushTarget,
  payload: PushPayload,
  vapid: VapidKeys & { subject: string },
  options: { topic: string; declarative: { origin: string } | null },
) => Promise<void>;

/**
 * The web app's origin when this subscription gets Declarative Web Push: an Apple endpoint whose
 * web app reported `declarative.v1`.
 */
export function declarativeOrigin(sub: PushSubscriptionRow): string | null {
  if (!sub.origin || !sub.features.includes(PUSH_FEATURE.declarative)) return null;
  try {
    return new URL(sub.endpoint).hostname.endsWith("push.apple.com") ? sub.origin : null;
  } catch {
    return null;
  }
}

/**
 * The payload as Safari's Declarative Web Push (RFC 8030 `web_push: 8030`): the notification and
 * badge are in the message itself, so they land even when the service worker does not run. It is
 * `mutable`, so the worker still handles it. `app_badge` and `mutable` sit at both levels because
 * their position moved between Safari 18.4 and 26.2. The original fields stay for the worker.
 */
export function declarativePayload(p: PushPayload, origin: string): Record<string, unknown> {
  const note =
    p.type === "show"
      ? { title: p.title, body: p.body, tag: p.tag, url: p.url, silent: !p.renotify }
      : p.type === "clear"
        ? {
            title: p.title ?? "PiFi",
            body: p.body ?? "",
            tag: p.tag,
            url: p.url ?? "/attention",
            silent: true,
          }
        : { title: p.title, body: p.body, tag: p.tag, url: p.url, silent: true };
  const badge = p.badge === undefined ? {} : { app_badge: p.badge };
  return {
    ...p,
    web_push: 8030,
    mutable: true,
    ...badge,
    notification: {
      title: note.title,
      ...(note.body ? { body: note.body } : {}),
      tag: note.tag,
      navigate: new URL(note.url, origin).href,
      silent: note.silent,
      mutable: true,
      ...badge,
    },
  };
}

/** The real sender: web-push with VAPID. */
export const webPushSender: PushSender = async (subscription, payload, vapid, options) => {
  const body = options.declarative
    ? declarativePayload(payload, options.declarative.origin)
    : payload;
  await webpush.sendNotification(subscription, JSON.stringify(body), {
    vapidDetails: {
      subject: vapid.subject,
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
    },
    TTL: 24 * 3600,
    // Pushes queued for an offline device collapse into the newest one per session.
    topic: options.topic,
    urgency: payload.type === "show" ? "high" : "normal",
  });
};

const VAPID_KEY = "vapid";

export interface SendResult {
  sent: number;
  removed: number;
  failed: number;
}

/** VAPID keys, subscriptions per device and delivery. */
export class PushService {
  constructor(
    private readonly ctx: CoordinatorContext,
    private readonly sender: PushSender = webPushSender,
  ) {}

  /** VAPID keys, generated once and stored in `settings`. */
  vapid(): VapidKeys {
    const existing = this.ctx.store.getSetting<VapidKeys | null>(VAPID_KEY, null);
    if (existing) return existing;
    const keys = webpush.generateVAPIDKeys();
    this.ctx.store.setSetting(VAPID_KEY, keys);
    return keys;
  }

  private subject(): string {
    const url = this.ctx.config.publicUrl;
    return url.startsWith("https://") ? url : "mailto:pifi@localhost";
  }

  subscriptions(deviceId: string): PushSubscriptionRow[] {
    return this.ctx.store.listPushSubscriptions(deviceId);
  }

  /** Store a browser subscription for a device and record its permission state. */
  subscribe(
    deviceId: string,
    sub: PushTarget,
    permission: Device["push"]["permission"],
    formFactor: FormFactor | null = null,
    client: { features: string[] | null; origin: string | null } = { features: null, origin: null },
  ): Device {
    const { store } = this.ctx;
    return store.tx(() => {
      if (permission === "granted") {
        store.upsertPushSubscription({
          deviceId,
          endpoint: sub.endpoint,
          subscription: { endpoint: sub.endpoint, keys: sub.keys },
          formFactor,
          features: client.features,
          origin: client.origin,
          createdAt: store.nowIso(),
        });
      } else {
        store.deletePushSubscription(sub.endpoint);
      }
      return this.syncDevice(deviceId, permission);
    });
  }

  unsubscribe(deviceId: string, endpoint: string | null): Device {
    const { store } = this.ctx;
    return store.tx(() => {
      if (endpoint) {
        const own = store.listPushSubscriptions(deviceId).some((s) => s.endpoint === endpoint);
        if (own) store.deletePushSubscription(endpoint);
      } else {
        store.deletePushSubscriptionsForDevice(deviceId);
      }
      return this.syncDevice(deviceId);
    });
  }

  /** Mirror subscription presence into `device.push`. */
  private syncDevice(deviceId: string, permission?: Device["push"]["permission"]): Device {
    const { store } = this.ctx;
    const d = store.devices.require(deviceId);
    const push: Device["push"] = {
      subscribed: store.listPushSubscriptions(deviceId).length > 0,
      permission: permission ?? d.push.permission,
    };
    if (JSON.stringify(push) === JSON.stringify(d.push)) return d;
    return store.putDevice({ ...d, push });
  }

  /** Send one message to one subscription. A 404 or 410 deletes the subscription. */
  async send(sub: PushSubscriptionRow, payload: PushPayload): Promise<"sent" | "gone" | "failed"> {
    const vapid = { ...this.vapid(), subject: this.subject() };
    const topic = createHash("sha256").update(payload.tag).digest("base64url").slice(0, 32);
    try {
      const origin = declarativeOrigin(sub);
      await this.sender(sub.subscription, payload, vapid, {
        topic,
        declarative: origin ? { origin } : null,
      });
      return "sent";
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        this.ctx.store.tx(() => {
          this.ctx.store.deletePushSubscription(sub.endpoint);
          if (this.ctx.store.devices.get(sub.deviceId)) this.syncDevice(sub.deviceId);
        });
        return "gone";
      }
      this.ctx.log.warn({ err, deviceId: sub.deviceId, status }, "push delivery failed");
      return "failed";
    }
  }

  /** Send to every subscription of a device. */
  async sendToDevice(deviceId: string, payload: PushPayload): Promise<SendResult> {
    const result: SendResult = { sent: 0, removed: 0, failed: 0 };
    for (const s of this.ctx.store.listPushSubscriptions(deviceId)) {
      const r = await this.send(s, payload);
      if (r === "sent") result.sent++;
      else if (r === "gone") result.removed++;
      else result.failed++;
    }
    return result;
  }
}
