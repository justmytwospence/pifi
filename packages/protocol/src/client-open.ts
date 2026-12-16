import { z } from "zod";
import type { Session } from "./entities.js";

/**
 * Open once: show existing live terminal sessions in one chosen client (a herdr or tmux daemon)
 * without changing what it mirrors. Core picks the sessions and owns the preview and receipt;
 * the client decides where on its machine they go. See docs/clients.md.
 */

/** Most live sessions one confirmation may open. */
export const OPEN_MAX_SESSIONS = 100;
export const OPEN_TOO_MANY = "More than 100 live sessions. Choose a smaller collection.";
/** How long a preview may be confirmed. */
export const OPEN_PREVIEW_TTL_MS = 60_000;

const OpenId = z.string().min(1).max(200);
const Reason = z.string().max(240);

export const OpenTarget = z
  .object({ kind: z.enum(["project", "scope", "run", "session"]), id: OpenId })
  .strict();
export type OpenTarget = z.infer<typeof OpenTarget>;

/** A client that can be chosen in Open in…: `available` false says why not in `reason`. */
export const OpenDestination = z
  .object({
    clientId: OpenId,
    kind: z.string().min(1).max(40),
    name: z.string().min(1).max(200),
    machine: z.string().min(1).max(200),
    available: z.boolean(),
    reason: Reason.nullable(),
    /** Plain text, as the client describes its layout (`Repository → worktree → tab`). */
    layout: z.string().max(200).nullable(),
  })
  .strict();
export type OpenDestination = z.infer<typeof OpenDestination>;

/** Per-session status a client reports, in a preview (`open`, `already`, `unavailable`) or an open. */
export const OpenStatus = z.enum([
  "open",
  "already",
  "unavailable",
  "opened",
  "failed",
  "unconfirmed",
]);
export type OpenStatus = z.infer<typeof OpenStatus>;

export const OpenEntry = z
  .object({
    sessionId: OpenId,
    project: z.string().max(200).nullable(),
    branch: z.string().max(200).nullable(),
    title: z.string().max(500),
    status: OpenStatus,
    reason: Reason.optional(),
  })
  .strict();
export type OpenEntry = z.infer<typeof OpenEntry>;

export const OpenPreview = z
  .object({
    previewId: OpenId,
    clientId: OpenId,
    expiresAt: z.string(),
    entries: z.array(OpenEntry),
    /** Changes of a run that have no session yet. */
    notStarted: z.number().int().min(0),
    layout: z.string().max(200).nullable(),
    /** Sessions left out before asking the client (stopped, archived, offline host...), counted by reason. */
    excluded: z.array(z.object({ reason: Reason, count: z.number().int().min(1) }).strict()),
  })
  .strict();
export type OpenPreview = z.infer<typeof OpenPreview>;

export const OpenPreviewInput = z.object({ target: OpenTarget }).strict();
export type OpenPreviewInput = z.infer<typeof OpenPreviewInput>;

export const OpenConfirmInput = z
  .object({
    previewId: OpenId,
    sessionIds: z.array(OpenId).min(1).max(OPEN_MAX_SESSIONS),
  })
  .strict()
  .refine((v) => new Set(v.sessionIds).size === v.sessionIds.length, "Duplicate session ids");
export type OpenConfirmInput = z.infer<typeof OpenConfirmInput>;

export const OpenResult = z
  .object({
    requestId: OpenId,
    state: z.enum(["opening", "complete", "unknown"]),
    entries: z.array(OpenEntry),
  })
  .strict();
export type OpenResult = z.infer<typeof OpenResult>;

/** One row of a client's answer: no paths, commands or raw errors. */
export const OpenReportRow = z
  .object({ sessionId: OpenId, status: OpenStatus, reason: Reason.optional() })
  .strict();
export type OpenReportRow = z.infer<typeof OpenReportRow>;

const RUNNING_RUNTIMES = new Set(["idle", "running", "waiting_input"]);

/** A session whose held Pi terminal a client can attach to now. */
export function liveTerminal(
  s: Pick<Session, "archivedAt" | "readOnly" | "provenance" | "terminal" | "runtime"> & {
    external?: Session["external"];
  },
): boolean {
  return (
    s.archivedAt === null &&
    !s.readOnly &&
    s.provenance !== "subagent" &&
    !s.external &&
    s.terminal === true &&
    RUNNING_RUNTIMES.has(s.runtime)
  );
}
