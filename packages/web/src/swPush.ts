import type { PushPayload } from "@pifi/protocol";

/** Pure push helpers for the service worker (kept out of sw.ts so Node tests can import them). */

type Show = Extract<PushPayload, { type: "show" }>;
export type BadgePush = Extract<PushPayload, { type: "badge" }>;

/** Paths the server answers itself: never a page of the app. */
export const SERVER_PATHS = /^\/(api|ws|adapter-frames|healthz|readyz)(\/|$)/;

/**
 * Where a notification may lead: a relative path of this app, its query (`?interaction=`) kept.
 * Anything else, an absolute or protocol-relative URL included, opens Activity.
 */
export function appPath(raw: unknown): string {
  const origin = "https://app.invalid";
  if (typeof raw !== "string" || !raw.startsWith("/")) return "/attention";
  let url: URL;
  try {
    url = new URL(raw, origin);
  } catch {
    return "/attention";
  }
  const outside = url.origin !== origin || url.pathname.startsWith("//");
  if (outside || SERVER_PATHS.test(url.pathname)) return "/attention";
  return url.pathname + url.search + url.hash;
}

export const FALLBACK_PUSH: Show = {
  type: "show",
  title: "PiFi",
  body: "Something changed. Open PiFi to see it.",
  tag: "pifi",
  url: "/attention",
  renotify: false,
};

export const NOTIFICATION_ICON = "/icon-192.png";
/** Monochrome, for the Android status bar. */
export const NOTIFICATION_BADGE = "/badge-96.png";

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
      url: appPath(v.url),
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
      ...(isString(v.url) && appPath(v.url) === v.url ? { url: v.url } : {}),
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
      url: appPath(v.url),
      renotify: v.renotify === true,
      ...(num(v.timestamp) === undefined ? {} : { timestamp: num(v.timestamp) }),
      ...(num(v.badge) === undefined ? {} : { badge: num(v.badge) }),
      ...rev(),
      ...(isString(v.group) && v.group ? { group: v.group } : {}),
      ...(isString(v.groupTitle) && v.groupTitle ? { groupTitle: v.groupTitle } : {}),
    };
  }
  return FALLBACK_PUSH;
}

/**
 * Where a settled notification leads: the coordinator names the session, and a notification about
 * one request keeps naming it, so a later tap shows how that one ended, not the next one.
 */
function settledUrl(next: string | undefined, was: string | undefined): string | undefined {
  if (next && was?.startsWith(`${next}?`) && was.includes("interaction=")) return was;
  return next ?? was;
}

/**
 * What a notification that no longer needs you becomes when no window is visible to close it: a
 * push must show something, so it stays, quietly, as the session's name and the last thing it
 * said (from the coordinator), or as it was. Same tag, no sound, no alert, and the same family.
 */
export function settledNotice(
  tag: string,
  prev: { title: string; body: string; data: unknown } | null,
  next: { title?: string; body?: string; url?: string },
) {
  const was = (prev?.data as FamilyData | null) ?? {};
  // A family's member keeps its family, so the next member to need you collapses with it.
  const family =
    isString(was.group) && was.group
      ? { group: was.group, ...(isString(was.groupTitle) ? { groupTitle: was.groupTitle } : {}) }
      : {};
  return {
    title: next.title ?? prev?.title ?? "PiFi",
    options: {
      body: next.body ?? prev?.body ?? "",
      tag,
      silent: true,
      renotify: false,
      data: {
        url: settledUrl(next.url, isString(was.url) ? was.url : undefined) ?? "/attention",
        resolved: true,
        ...family,
      },
    },
  };
}

/**
 * Runs tasks one at a time, in the order they were queued: the worker reads the tray, then shows
 * and closes notifications, so two pushes handled at once would each merge into the same snapshot
 * and leave a family split in two. A failed task does not stop the ones after it.
 */
export function serialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (task) => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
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

/** One session's notification, as kept inside a family's collapsed notification. */
export interface FamilyMember {
  tag: string;
  title: string;
  body: string;
  url: string;
  timestamp?: number;
  /** No longer needs you: left in place until the app next opens (see `settledNotice`). */
  resolved?: boolean;
}

/**
 * The most sessions one collapsed notification tracks: a whole family, the root and the 12 open
 * sessions started under it (the coordinator's MAX_FAMILY_SESSIONS).
 */
export const MAX_MEMBERS = 13;

/** The members kept when there are too many: settled ones go first, oldest first. */
function trimMembers(members: readonly FamilyMember[]): FamilyMember[] {
  const out = [...members];
  while (out.length > MAX_MEMBERS) {
    const settled = out.findIndex((m) => m.resolved);
    out.splice(settled === -1 ? 0 : settled, 1);
  }
  return out;
}

interface FamilyData {
  url?: unknown;
  group?: unknown;
  groupTitle?: unknown;
  members?: unknown;
  updates?: unknown;
  resolved?: unknown;
}

const dataOf = (n: TrayNotice): FamilyData => (n.data as FamilyData | null) ?? {};

/** The family a tray notification belongs to, if it is in one. */
export const groupOf = (n: TrayNotice): string | null => {
  const g = dataOf(n).group;
  return isString(g) && g ? g : null;
};

/**
 * The sessions a tray notification stands for: the ones it collapses, else itself. A notification
 * that collapses several keeps them in `data.members`; the notification's own tag is the newest's.
 */
export function membersOf(n: TrayNotice): FamilyMember[] {
  const d = dataOf(n);
  if (Array.isArray(d.members)) {
    const out: FamilyMember[] = [];
    for (const m of d.members as Partial<FamilyMember>[]) {
      if (m && isString(m.tag) && isString(m.title) && isString(m.body) && isString(m.url)) {
        out.push({
          tag: m.tag,
          title: m.title,
          body: m.body,
          url: m.url,
          ...(typeof m.timestamp === "number" ? { timestamp: m.timestamp } : {}),
          ...(m.resolved === true ? { resolved: true } : {}),
        });
      }
    }
    if (out.length) return out;
  }
  return [
    {
      tag: n.tag,
      title: n.title,
      body: n.body,
      url: isString(d.url) ? d.url : "/attention",
      ...(n.timestamp === undefined ? {} : { timestamp: n.timestamp }),
      ...(d.resolved === true ? { resolved: true } : {}),
    },
  ];
}

/** Whether a tray notification collapses several sessions (so its tag is not the whole story). */
export const isCollapsed = (n: TrayNotice): boolean =>
  Array.isArray(dataOf(n).members) && membersOf(n).length > 1;

export interface FamilyNote {
  title: string;
  options: {
    body: string;
    tag: string;
    renotify: boolean;
    silent?: boolean;
    timestamp?: number;
    data: Record<string, unknown>;
  };
}

/**
 * The one notification for a family. A single member is shown as itself (with the family in its
 * data so later ones find it). Several collapse: the family's title, how many sessions and updates,
 * and the newest member's text; its tag is the newest member's, and a click opens the newest. The
 * newest means the newest that still needs you, while any does. `members` run oldest to newest.
 */
export function composeFamily(
  group: string,
  groupTitle: string | undefined,
  members: readonly FamilyMember[],
  updates: number,
  renotify: boolean,
): FamilyNote {
  const kept = trimMembers(members);
  // The newest member that still needs you leads (its text, tag and link); the newest of all only
  // once every member is settled.
  const last = kept.findLast((m) => !m.resolved) ?? (kept[kept.length - 1] as FamilyMember);
  const settled = kept.every((m) => m.resolved);
  const common = {
    group,
    ...(groupTitle ? { groupTitle } : {}),
    ...(settled ? { resolved: true } : {}),
  };
  const alert = renotify ? { renotify: true } : { renotify: false, silent: true };
  const stamp = last.timestamp === undefined ? {} : { timestamp: last.timestamp };
  if (kept.length === 1) {
    return {
      title: last.title,
      options: {
        body: last.body,
        tag: last.tag,
        ...alert,
        ...stamp,
        data: { url: last.url, ...common },
      },
    };
  }
  const u = Math.max(updates, kept.length);
  return {
    title: groupTitle ?? last.title,
    options: {
      body: `${kept.length} sessions \u00b7 ${u} updates\n${last.title}: ${last.body}`,
      tag: last.tag,
      ...alert,
      ...stamp,
      data: { url: last.url, ...common, members: kept, updates: u },
    },
  };
}

/**
 * What a `show` push displays, given the notifications already in the tray. Without a `group` it is
 * the notification itself, as always. With one, the family's notifications in the tray (and the
 * sessions they collapse) merge with this one into a single notification; `close` lists the tags of
 * the notifications it replaces. `tag` stays the session's, so replacement still works per session.
 * A session that was collapsed into another family's notification (or into one while it now has
 * none) leaves it: `leave` is what that notification becomes without it, shown before this one.
 */
export function groupedShow(p: Show, open: readonly TrayNotice[]) {
  // A session that left the family it was collapsed in (its root's children were closed, or a
  // root moved): the others are shown again first, without it, so this push replaces only its own.
  const left = open.find(
    (n) =>
      groupOf(n) !== (p.group ?? null) &&
      isCollapsed(n) &&
      membersOf(n).some((m) => m.tag === p.tag),
  );
  const pruned = left ? pruneFamily(left, (m) => m.tag === p.tag) : null;
  const leave = pruned?.action === "replace" ? { leave: pruned } : {};
  if (!p.group) {
    return {
      ...leave,
      title: p.title,
      options: {
        body: p.body,
        tag: p.tag,
        data: { url: p.url },
        renotify: p.renotify,
        timestamp: p.timestamp,
      } as Record<string, unknown>,
      close: [] as string[],
    };
  }
  const mine = open.filter((n) => groupOf(n) === p.group);
  const members: FamilyMember[] = [];
  let updates = 1;
  for (const n of mine) {
    const d = dataOf(n);
    updates += typeof d.updates === "number" ? d.updates : 1;
    for (const m of membersOf(n)) if (m.tag !== p.tag) members.push(m);
  }
  members.sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
  members.push({
    tag: p.tag,
    title: p.title,
    body: p.body,
    url: p.url,
    ...(p.timestamp === undefined ? {} : { timestamp: p.timestamp }),
  });
  const note = composeFamily(p.group, p.groupTitle, members, updates, p.renotify);
  return {
    ...leave,
    title: note.title,
    options: note.options as unknown as Record<string, unknown>,
    close: mine.map((n) => n.tag).filter((t) => t !== note.options.tag),
  };
}

/**
 * Takes sessions out of a collapsed notification (they were seen, or no longer need you). Nothing
 * to do for a notification that does not collapse several. Else it closes when none are left, and
 * otherwise is shown again, quietly, for the rest (a single one as itself).
 */
export function pruneFamily(
  n: TrayNotice,
  drop: (m: FamilyMember) => boolean,
):
  | { action: "keep" }
  | { action: "close"; tag: string }
  | { action: "replace"; note: FamilyNote; close: string[] } {
  if (!isCollapsed(n)) return { action: "keep" };
  const members = membersOf(n);
  const rest = members.filter((m) => !drop(m));
  if (rest.length === members.length) return { action: "keep" };
  if (rest.length === 0) return { action: "close", tag: n.tag };
  const d = dataOf(n);
  const note = composeFamily(
    isString(d.group) ? d.group : "",
    isString(d.groupTitle) ? d.groupTitle : undefined,
    rest,
    typeof d.updates === "number" ? d.updates : rest.length,
    false,
  );
  return { action: "replace", note, close: note.options.tag === n.tag ? [] : [n.tag] };
}

/**
 * What stays in the tray after a tap on a notification: a tap closes it and opens its session (the
 * newest member's), so a collapsed notification comes back, quietly, for the members still in it.
 * Null when nothing else was in it.
 */
export function afterClick(n: TrayNotice): FamilyNote | null {
  const r = pruneFamily(n, (m) => m.tag === n.tag);
  return r.action === "replace" ? r.note : null;
}

/**
 * A session's notification that no longer needs you, when it lives inside a collapsed one: with a
 * window visible it is dropped from it; otherwise it stays in it, quietly, as the session's name
 * and the last thing it said. Null when the tag is not in a collapsed notification.
 */
export function settleInFamily(
  tag: string,
  open: readonly TrayNotice[],
  next: { title?: string; body?: string; url?: string },
  windowVisible: boolean,
): ReturnType<typeof pruneFamily> | null {
  const n = open.find((x) => isCollapsed(x) && membersOf(x).some((m) => m.tag === tag));
  if (!n) return null;
  if (windowVisible) return pruneFamily(n, (m) => m.tag === tag);
  const d = dataOf(n);
  const members = membersOf(n).map((m) =>
    m.tag === tag
      ? {
          ...m,
          title: next.title ?? m.title,
          body: next.body ?? m.body,
          url: settledUrl(next.url, m.url) ?? m.url,
          resolved: true as const,
        }
      : m,
  );
  const note = composeFamily(
    isString(d.group) ? d.group : "",
    isString(d.groupTitle) ? d.groupTitle : undefined,
    members,
    typeof d.updates === "number" ? d.updates : members.length,
    false,
  );
  return { action: "replace", note, close: note.options.tag === n.tag ? [] : [n.tag] };
}
