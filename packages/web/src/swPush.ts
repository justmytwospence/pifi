import type { PushPayload } from "@pifi/protocol";

/** Pure push helpers for the service worker (kept out of sw.ts so Node tests can import them). */

type Show = Extract<PushPayload, { type: "show" }>;

export const FALLBACK_PUSH: Show = {
  type: "show",
  title: "PiFi",
  body: "Something changed. Open PiFi to see it.",
  tag: "pifi",
  url: "/attention",
  renotify: false,
};

const isString = (v: unknown): v is string => typeof v === "string";

/** Always returns something to show or clear: every push must be user-visible. */
export function parsePushData(data: { json(): unknown; text(): string } | null): PushPayload {
  if (!data) return FALLBACK_PUSH;
  let v: Record<string, unknown> | null;
  try {
    v = data.json() as Record<string, unknown> | null;
  } catch {
    let text = "";
    try {
      text = data.text();
    } catch {
      // unreadable body
    }
    return text ? { ...FALLBACK_PUSH, body: text } : FALLBACK_PUSH;
  }
  const num = (x: unknown): number | undefined => (typeof x === "number" ? x : undefined);
  if (v?.type === "clear" && isString(v.tag)) {
    const badge = num(v.badge);
    return {
      type: "clear",
      tag: v.tag,
      ...(badge === undefined ? {} : { badge }),
      ...(v.reason === "seen" ? { reason: "seen" as const } : {}),
      ...(isString(v.title) ? { title: v.title } : {}),
      ...(isString(v.body) ? { body: v.body } : {}),
      ...(isString(v.url) ? { url: v.url } : {}),
    };
  }
  if (
    v?.type === "show" &&
    isString(v.title) &&
    isString(v.body) &&
    isString(v.tag) &&
    isString(v.url)
  ) {
    return {
      type: "show",
      title: v.title,
      body: v.body,
      tag: v.tag,
      url: v.url,
      renotify: v.renotify === true,
      ...(num(v.timestamp) === undefined ? {} : { timestamp: num(v.timestamp) }),
      ...(num(v.badge) === undefined ? {} : { badge: num(v.badge) }),
    };
  }
  return FALLBACK_PUSH;
}

/**
 * What a notification that no longer needs you becomes when no window is visible to close it: a
 * push must show something, so it stays, quietly, as the session's name and the last thing it
 * said (from the coordinator), or as it was. Same tag, no sound, no alert.
 */
export function settledNotice(
  tag: string,
  prev: { title: string; body: string; data: unknown } | null,
  next: { title?: string; body?: string; url?: string },
) {
  const prevUrl = (prev?.data as { url?: unknown } | null)?.url;
  return {
    title: next.title ?? prev?.title ?? "PiFi",
    options: {
      body: next.body ?? prev?.body ?? "",
      tag,
      silent: true,
      renotify: false,
      data: { url: next.url ?? (isString(prevUrl) ? prevUrl : "/attention"), resolved: true },
    },
  };
}
