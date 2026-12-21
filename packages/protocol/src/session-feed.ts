import { z } from "zod";

// The protocol builds without DOM or Node types; every runtime that loads it has both.
declare const TextEncoder: { new (): { encode(input: string): Uint8Array } };
declare const URL: {
  new (
    input: string,
  ): {
    protocol: string;
    username: string;
    password: string;
    hostname: string;
    pathname: string;
    search: string;
    hash: string;
    origin: string;
  };
};

/**
 * Sessions another runtime owns (a Pi Roam server on a host), shown read-only beside PiFi's own: a provider on the
 * host writes a local snapshot, the host agent forwards it on its link (`sessionFeed` frames, `sessionFeed.v1`), and
 * the coordinator keeps only the latest per connection, in memory. PiFi never acts on these sessions; opening one
 * opens it in its own runtime. Core knows this shape, never a provider's name.
 */

/** Host feature: the host sends `sessionFeed` frames. */
export const SESSION_FEED_FEATURE = "sessionFeed.v1";
/** A snapshot older than this, by the coordinator's own clock since it arrived, is shown no more. */
export const SESSION_FEED_TTL_MS = 35_000;
export const SESSION_FEED_MAX_ROWS = 200;
export const SESSION_FEED_MAX_BYTES = 128 * 1024;

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const display = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => !CONTROL.test(s) && s.trim().length > 0, "a one-line text");

/** A source's name: an ASCII slug. */
export const SessionFeedSourceId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
/** A session's id in its runtime: one URL-safe path segment, never `.` or `..`. */
export const SessionFeedExternalId = z
  .string()
  .regex(/^[A-Za-z0-9._~-]{1,128}$/)
  .refine((s) => s !== "." && s !== "..", "not a dot segment");

const Timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const SessionFeedRow = z.strictObject({
  id: SessionFeedExternalId,
  title: display(160),
  status: z.enum(["working", "idle", "failed", "stopped", "unread"]),
  touchedAt: Timestamp,
  /** Open requests waiting on the owner; `null` when the provider could not read them all. */
  waiting: z.number().int().min(0).max(1000).nullable(),
});
export type SessionFeedRow = z.infer<typeof SessionFeedRow>;

const rowsOf = (rows: z.ZodType<SessionFeedRow[]>) =>
  rows.refine((list) => new Set(list.map((r) => r.id)).size === list.length, "unique ids");

/** The provider's snapshot on disk (what the host agent reads). */
export const SessionFeed = z
  .strictObject({
    v: z.literal(1),
    sourceId: SessionFeedSourceId,
    label: display(48),
    generatedAt: Timestamp,
    partial: z.boolean(),
    rows: rowsOf(z.array(SessionFeedRow).max(SESSION_FEED_MAX_ROWS)),
  })
  .refine((f) => byteLength(f) <= SESSION_FEED_MAX_BYTES, "at most 128 KiB");
export type SessionFeed = z.infer<typeof SessionFeed>;

/**
 * Where a session opens: an HTTPS origin the person's devices reach (no credentials, path, query or fragment, never a
 * loopback name), or `null` when the runtime is only on its machine. Set by the host's owner, never by the snapshot.
 */
export const SessionFeedOrigin = z
  .string()
  .nullable()
  .refine((o) => o === null || canonicalOrigin(o) === o, "a canonical https origin");

/** An absolute path prefix ending in `/`, of safe segments (Pi Roam's arrival address is `/at/w/`). */
export const SessionFeedPrefix = z
  .string()
  .max(200)
  .regex(/^\/(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*\/)*$/)
  .refine((p) => !p.split("/").some((s) => s === "." || s === ".."), "no dot segments");

/** One host's source as the host sends it (its id comes from the authenticated link, never the frame). */
export const HostSessionFeed = z.strictObject({
  sourceId: SessionFeedSourceId,
  label: display(48),
  origin: SessionFeedOrigin,
  arrivalPrefix: SessionFeedPrefix,
  generatedAt: Timestamp,
  partial: z.boolean(),
  rows: rowsOf(z.array(SessionFeedRow).max(SESSION_FEED_MAX_ROWS)),
});
export type HostSessionFeed = z.infer<typeof HostSessionFeed>;

/** A source as clients read it (`GET /api/session-feeds`). */
export const HostFeed = HostSessionFeed.extend({ hostId: z.string().min(1) });
export type HostFeed = z.infer<typeof HostFeed>;

export const SessionFeedsResponse = z.strictObject({ feeds: z.array(HostFeed) });
export type SessionFeedsResponse = z.infer<typeof SessionFeedsResponse>;

function byteLength(v: unknown): number {
  return new TextEncoder().encode(JSON.stringify(v)).length;
}

const LOOPBACK = /^(localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0)$/i;

/** `s` as a canonical https origin, or null when it is not one a link may use. */
export function canonicalOrigin(s: string): string | null {
  if (/[\\%]/.test(s)) return null;
  let u: InstanceType<typeof URL>;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  if (u.pathname !== "/" || u.search || u.hash || s.endsWith("/")) return null;
  if (LOOPBACK.test(u.hostname) || u.hostname.endsWith(".localhost")) return null;
  return u.origin;
}

/** PiFi's own page for an external session: the only address PiFi shares. */
export function sessionFeedPath(hostId: string, sourceId: string, id: string): string {
  return `/code/external/${encodeURIComponent(hostId)}/${encodeURIComponent(sourceId)}/${encodeURIComponent(id)}`;
}

/** Where the session opens in its runtime, or null without an origin (only on its machine). */
export function sessionFeedUrl(feed: Pick<HostFeed, "origin" | "arrivalPrefix">, id: string) {
  if (feed.origin === null) return null;
  return `${feed.origin}${feed.arrivalPrefix}${encodeURIComponent(id)}`;
}
