import { createHash } from "node:crypto";
import type { QuotaAccount, QuotaForecastWindow, QuotaLinkGroup } from "@pifi/protocol";

/**
 * Forecasts for subscription limits, from the readings hosts reported. Pure: the store reads the
 * rows, and nothing here estimates usage from cost.
 */

/** One reading of one limit, as one host reported it. */
export interface QuotaSample {
  hostId: string;
  provider: string;
  source: string;
  /** Null when the provider did not name the account. */
  accountKey: string | null;
  key: string;
  label: string;
  usedPct: number;
  /** Milliseconds since the epoch, as is `resetAt`. */
  observedAt: number;
  resetAt: number | null;
}

/** One host's unnamed account for a provider and source, put in a group by the owner. */
export interface QuotaLink {
  provider: string;
  source: string;
  hostId: string;
  groupId: string;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How far ahead of this clock a host's reading may be before it is not believed. */
export const QUOTA_FUTURE_SKEW_MS = 2 * MINUTE;
/** How far back a rate looks. */
export const QUOTA_LOOKBACK_MS = DAY;
/** A limit nobody has read for this long is left out. */
export const QUOTA_VISIBLE_MS = 7 * DAY;
const STALE_MS = 15 * MINUTE;
const RESET_CHANGE_MS = MINUTE;
const MIN_READINGS = 3;
const MIN_SPAN_MS = 30 * MINUTE;
/** The latest time a `Date` can hold: a very slow burn projects past it. */
const MAX_TIME_MS = 8.64e15;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const digest = (parts: unknown): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

/** The same hosts always get the same group, so saving one link leaves the other accounts' ids. */
export function quotaGroupId(provider: string, source: string, hostIds: string[]): string {
  return `qgr_${digest(["quota-group", provider, source, [...hostIds].sort(compare)])}`;
}

/** The links as groups of hosts, in a fixed order. */
export function quotaLinkGroups(links: QuotaLink[]): QuotaLinkGroup[] {
  const groups = new Map<string, QuotaLinkGroup>();
  for (const l of links) {
    const group = groups.get(l.groupId);
    if (group) group.hostIds.push(l.hostId);
    else groups.set(l.groupId, { provider: l.provider, source: l.source, hostIds: [l.hostId] });
  }
  return [...groups]
    .sort(([a], [b]) => compare(a, b))
    .map(([, g]) => ({ ...g, hostIds: g.hostIds.sort(compare) }));
}

/** Changes exactly when the links do, whatever order they are read in. */
export function quotaRevision(links: QuotaLink[]): string {
  return digest([
    "quota-links",
    links.map((l) => JSON.stringify([l.provider, l.source, l.hostId, l.groupId])).sort(compare),
  ]);
}

const linkKey = (x: { provider: string; source: string; hostId: string }): string =>
  JSON.stringify([x.provider, x.source, x.hostId]);

/**
 * One reading per time, oldest first. Two hosts can report the same provider reading; the one
 * whose readings are more recent wins, and percentages are never added up.
 */
function distinctReadings(samples: QuotaSample[]): QuotaSample[] {
  const newestOf = new Map<string, number>();
  for (const s of samples) {
    newestOf.set(s.hostId, Math.max(newestOf.get(s.hostId) ?? 0, s.observedAt));
  }
  const sorted = [...samples].sort(
    (a, b) =>
      a.observedAt - b.observedAt ||
      newestOf.get(b.hostId)! - newestOf.get(a.hostId)! ||
      compare(a.hostId, b.hostId) ||
      compare(a.source, b.source),
  );
  return sorted.filter((s, i) => s.observedAt !== sorted[i - 1]?.observedAt);
}

/** The newest readings that belong to one reset interval, oldest first. */
function currentInterval(readings: QuotaSample[], now: number): QuotaSample[] {
  const latest = readings.at(-1)!;
  let first = readings.length - 1;
  while (first > 0) {
    const before = readings[first - 1]!;
    if (before.observedAt < now - QUOTA_LOOKBACK_MS) break;
    // Usage only falls when the limit was reset, even if the provider kept the same reset time.
    if (before.usedPct > readings[first]!.usedPct) break;
    if (
      before.resetAt !== null &&
      latest.resetAt !== null &&
      Math.abs(before.resetAt - latest.resetAt) > RESET_CHANGE_MS
    ) {
      break;
    }
    first--;
  }
  return readings.slice(first);
}

function forecastWindow(samples: QuotaSample[], now: number): QuotaForecastWindow {
  const readings = currentInterval(distinctReadings(samples), now);
  const oldest = readings[0]!;
  const latest = readings.at(-1)!;
  const { key, label, usedPct, observedAt, resetAt } = latest;
  const without = (
    state: QuotaForecastWindow["state"],
    ratePerHour: number | null = null,
  ): QuotaForecastWindow => ({
    key,
    label,
    usedPct,
    observedAt,
    resetAt,
    ratePerHour,
    exhaustsAt: null,
    state,
  });

  const span = observedAt - oldest.observedAt;
  const enough = readings.length >= MIN_READINGS && span >= MIN_SPAN_MS;
  const rate = enough ? (usedPct - oldest.usedPct) / (span / HOUR) : null;

  if (resetAt !== null && resetAt <= now) return without("awaiting_reset");
  if (now - observedAt > STALE_MS) return without("stale");
  if (usedPct >= 100) return without("limit_reached", rate);
  if (resetAt === null) return without("reset_unknown");
  if (rate === null) return without("collecting");
  if (rate <= 0) return without("no_recent_burn", 0);
  const exhaustsAt = Math.min(
    MAX_TIME_MS,
    Math.round(observedAt + ((100 - usedPct) / rate) * HOUR),
  );
  return {
    ...without(exhaustsAt > resetAt ? "likely_to_last" : "runs_out", rate),
    exhaustsAt,
  };
}

/**
 * Group readings into accounts and forecast each of their limits. An account the provider named is
 * one account on every host. One it did not name is one per host, provider and source, unless the
 * owner linked those hosts. Named and unnamed readings never mix, nor do two names.
 */
export function forecastWindows(
  samples: QuotaSample[],
  links: QuotaLink[],
  now: number,
): QuotaAccount[] {
  const usable = samples.filter(
    (s) => s.observedAt >= now - QUOTA_VISIBLE_MS && s.observedAt <= now + QUOTA_FUTURE_SKEW_MS,
  );
  const groupOf = new Map(links.map((l) => [linkKey(l), l.groupId]));
  // A link joins nothing until two of its hosts have readings; until then the host stands alone.
  const reporting = new Map<string, Set<string>>();
  for (const s of usable) {
    const group = s.accountKey === null ? groupOf.get(linkKey(s)) : undefined;
    if (!group) continue;
    const hosts = reporting.get(group) ?? new Set();
    reporting.set(group, hosts.add(s.hostId));
  }

  const accounts = new Map<
    string,
    { identity: QuotaAccount["identity"]; provider: string; samples: QuotaSample[] }
  >();
  for (const s of usable) {
    const group = groupOf.get(linkKey(s));
    let identity: QuotaAccount["identity"] = "unverified";
    let parts: string[] = [s.provider, s.source, s.hostId];
    if (s.accountKey !== null) {
      identity = "verified";
      parts = [s.provider, s.accountKey];
    } else if (group && reporting.get(group)!.size > 1) {
      identity = "linked";
      parts = [s.provider, s.source, group];
    }
    // Hashed, so the page can tell accounts apart without the provider's key leaving here.
    const id = `qac_${digest(["quota-account", identity, ...parts])}`;
    const account = accounts.get(id);
    if (account) account.samples.push(s);
    else accounts.set(id, { identity, provider: s.provider, samples: [s] });
  }

  return [...accounts]
    .map(([id, a]): QuotaAccount => {
      const windows = new Map<string, QuotaSample[]>();
      for (const s of a.samples) {
        const list = windows.get(s.key);
        if (list) list.push(s);
        else windows.set(s.key, [s]);
      }
      return {
        id,
        provider: a.provider,
        source: distinctReadings(a.samples).at(-1)!.source,
        hostIds: [...new Set(a.samples.map((s) => s.hostId))].sort(compare),
        identity: a.identity,
        windows: [...windows]
          .sort(([x], [y]) => compare(x, y))
          .map(([, list]) => forecastWindow(list, now)),
      };
    })
    .sort(
      (a, b) =>
        compare(a.provider, b.provider) ||
        compare(a.source, b.source) ||
        compare(a.hostIds.join("\n"), b.hostIds.join("\n")) ||
        compare(a.id, b.id),
    );
}
