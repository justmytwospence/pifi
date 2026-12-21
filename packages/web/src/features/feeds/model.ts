/**
 * Sessions another runtime owns (a Pi Roam server on a host), as PiFi lists them: read-only rows in sections of their
 * own, never mixed into PiFi's branches. Pure functions over what `GET /api/session-feeds` answered.
 */
import { type Host, type HostFeed, sessionFeedPath, sessionFeedUrl } from "@pifi/protocol";
import type { NavFilter } from "../code/model";
import type { Where } from "../scopes/where";

export interface FeedRowView {
  /** `(hostId, sourceId, id)`: unique across hosts and sources, and never a PiFi session id. */
  key: string;
  hostId: string;
  sourceId: string;
  id: string;
  title: string;
  status: "working" | "idle" | "failed" | "stopped" | "unread";
  touchedAt: number;
  /** Open requests waiting on you; null when the source could not read them all. */
  waiting: number | null;
  label: string;
  hostName: string;
  /** PiFi's own page for it (shareable). */
  path: string;
  /** Where it opens in its runtime; null when the runtime is only on its machine. */
  url: string | null;
}

export interface FeedSection {
  key: string;
  label: string;
  hostName: string;
  partial: boolean;
  rows: FeedRowView[];
}

export const feedKey = (hostId: string, sourceId: string, id: string) =>
  `${hostId}\u0000${sourceId}\u0000${id}`;

function rowsOf(feed: HostFeed, hosts: Record<string, Host>): FeedRowView[] {
  const hostName = hosts[feed.hostId]?.name ?? "a host";
  return feed.rows.map((r) => ({
    key: feedKey(feed.hostId, feed.sourceId, r.id),
    hostId: feed.hostId,
    sourceId: feed.sourceId,
    id: r.id,
    title: r.title,
    status: r.status,
    touchedAt: r.touchedAt,
    waiting: r.waiting,
    label: feed.label,
    hostName,
    path: sessionFeedPath(feed.hostId, feed.sourceId, r.id),
    url: sessionFeedUrl(feed, r.id),
  }));
}

/** Waiting on you (an open request) or failed: what Attention lists. */
export const needsYou = (r: Pick<FeedRowView, "waiting" | "status">) =>
  (r.waiting ?? 0) > 0 || r.status === "failed";

/** Whether a row shows under a Sessions filter (the same predicate the counts use). */
export function inFilter(r: FeedRowView, filter: NavFilter): boolean {
  switch (filter) {
    case "current":
      return true;
    case "active":
      return r.status === "working" || r.status === "unread" || needsYou(r);
    case "attention":
      return needsYou(r);
    case "archived":
      return false;
  }
}

export interface FeedFilters {
  filter: NavFilter;
  query: string;
  where: Where | null;
  /** A scope is selected: it names projects, and these sessions belong to none. */
  scoped: boolean;
}

/** Whether a row passes everything but the status filter. */
function visible(r: FeedRowView, f: FeedFilters): boolean {
  if (f.scoped) return false;
  if (f.where?.kind === "client") return false;
  if (f.where?.kind === "host" && f.where.id !== r.hostId) return false;
  const q = f.query.trim().toLowerCase();
  return !q || r.title.toLowerCase().includes(q) || r.label.toLowerCase().includes(q);
}

/** One section per host and source, rows needing you first, then the most recent. */
export function feedSections(
  feeds: readonly HostFeed[],
  hosts: Record<string, Host>,
  f: FeedFilters,
): FeedSection[] {
  const out: FeedSection[] = [];
  for (const feed of feeds) {
    const rows = rowsOf(feed, hosts)
      .filter((r) => visible(r, f) && inFilter(r, f.filter))
      .sort(
        (a, b) =>
          Number(needsYou(b)) - Number(needsYou(a)) ||
          b.touchedAt - a.touchedAt ||
          a.id.localeCompare(b.id),
      );
    if (rows.length === 0) continue;
    const hostName = hosts[feed.hostId]?.name ?? "a host";
    out.push({
      key: `${feed.hostId}\u0000${feed.sourceId}`,
      label: feed.label,
      hostName,
      partial: feed.partial,
      rows,
    });
  }
  return out;
}

/** How many rows each status filter shows (the filter chips' counts), all other filters applied. */
export function feedCounts(
  feeds: readonly HostFeed[],
  hosts: Record<string, Host>,
  f: Omit<FeedFilters, "filter">,
): Record<NavFilter, number> {
  const all = feeds
    .flatMap((feed) => rowsOf(feed, hosts))
    .filter((r) => visible(r, { ...f, filter: "current" }));
  return {
    current: all.length,
    active: all.filter((r) => inFilter(r, "active")).length,
    attention: all.filter((r) => inFilter(r, "attention")).length,
    archived: 0,
  };
}

/** What Attention lists of them: failures and sessions with requests waiting on you, one row each. */
export function feedAttention(
  feeds: readonly HostFeed[],
  hosts: Record<string, Host>,
): FeedRowView[] {
  return feeds
    .flatMap((feed) => rowsOf(feed, hosts))
    .filter(needsYou)
    .sort((a, b) => b.touchedAt - a.touchedAt || a.key.localeCompare(b.key));
}

/** One row by its address, or null. */
export function findFeedRow(
  feeds: readonly HostFeed[],
  hosts: Record<string, Host>,
  hostId: string,
  sourceId: string,
  id: string,
): FeedRowView | null {
  const feed = feeds.find((f) => f.hostId === hostId && f.sourceId === sourceId);
  return feed ? (rowsOf(feed, hosts).find((r) => r.id === id) ?? null) : null;
}

/** A row's status in words (never the color alone). */
export function feedStatusText(r: Pick<FeedRowView, "status" | "waiting">): string {
  if ((r.waiting ?? 0) > 0)
    return r.waiting === 1 ? "1 request waiting on you" : `${r.waiting} requests waiting on you`;
  switch (r.status) {
    case "working":
      return "Working";
    case "failed":
      return "Failed";
    case "stopped":
      return "Stopped";
    case "unread":
      return "Unread";
    case "idle":
      return "Idle";
  }
}
