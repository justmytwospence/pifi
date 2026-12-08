import type { PushPayload } from "@pifi/protocol";

/** Pure push helpers for the service worker (kept out of sw.ts so Node tests can import them). */

type Show = Extract<PushPayload, { type: "show" }>;
export type BadgePush = Extract<PushPayload, { type: "badge" }>;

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
  const rev = (): { badgeRev?: number } => {
    const r = num(v?.badgeRev);
    return r === undefined ? {} : { badgeRev: r };
  };
  if (
    v?.type === "badge" &&
    isString(v.tag) &&
    isString(v.title) &&
    isString(v.body) &&
    isString(v.url) &&
    num(v.badge) !== undefined &&
    num(v.badgeRev) !== undefined
  ) {
    return {
      type: "badge",
      tag: v.tag,
      badge: v.badge as number,
      badgeRev: v.badgeRev as number,
      title: v.title,
      body: v.body,
      url: v.url,
    };
  }
  if (v?.type === "clear" && isString(v.tag)) {
    const badge = num(v.badge);
    return {
      type: "clear",
      tag: v.tag,
      ...(badge === undefined ? {} : { badge }),
      ...rev(),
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
      ...rev(),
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

/** A pushed badge applies unless a newer one was already written. */
export function isNewerBadge(last: number | null, rev: number | undefined): boolean {
  return rev === undefined || last === null || rev >= last;
}

export interface TrayNotice {
  title: string;
  body: string;
  tag: string;
  data: unknown;
  timestamp?: number;
}

/**
 * What a badge refresh shows: the newest notification in the tray again, silently, or the
 * summary when there is none (a push must show something, or iOS revokes the subscription).
 */
export function refreshNotice(p: BadgePush, open: readonly TrayNotice[]) {
  let newest: TrayNotice | undefined;
  for (const n of open) if (!newest || (n.timestamp ?? 0) >= (newest.timestamp ?? 0)) newest = n;
  if (!newest || newest.tag === p.tag) {
    return {
      title: p.title,
      options: {
        body: p.body,
        tag: p.tag,
        silent: true,
        renotify: false,
        data: { url: p.url, resolved: true },
      },
    };
  }
  return {
    title: newest.title,
    options: {
      body: newest.body,
      tag: newest.tag,
      silent: true,
      renotify: false,
      data: newest.data,
      ...(newest.timestamp === undefined ? {} : { timestamp: newest.timestamp }),
    },
  };
}
