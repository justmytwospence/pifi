import {
  PiFiError,
  type ReturnedReply,
  type SessionFamilies,
  type SessionWait,
} from "@pifi/protocol";
import type { FastifyInstance } from "fastify";
import type { CoordinatorContext } from "../context.js";
import { canWorkOnProject } from "../work-projects.js";

const MAX_OUTCOMES = 200;
/**
 * The list carries the start of each reply and the end of each check's output; a reply card
 * fetches the whole snapshot by id.
 */
const PREVIEW_CHARS = 300;

/**
 * The newest returned replies, cut down by SQLite to what the list needs, so a refresh does not
 * read and parse every whole reply and check output (up to 16,000 and 8 KiB each). `shortened`
 * says whether anything was cut. Lengths count characters, like the reply cap.
 */
const LIST_OUTCOMES = `
  WITH page AS (
    SELECT s.subscriber_id, o.session_id, o.snapshot_json AS j, o.created_at, o.id
    FROM session_outcomes o JOIN session_subscriptions s ON s.id = o.subscription_id
    WHERE s.subscriber_kind = 'session' ORDER BY o.created_at DESC, o.id DESC LIMIT ?
  )
  SELECT subscriber_id, session_id,
    json_set(j,
      '$.lastReply', CASE WHEN length(json_extract(j, '$.lastReply')) > ${PREVIEW_CHARS}
        THEN substr(json_extract(j, '$.lastReply'), 1, ${PREVIEW_CHARS}) || '…'
        ELSE json_extract(j, '$.lastReply') END,
      '$.evidence.checks', CASE WHEN json_type(j, '$.evidence.checks') = 'array' THEN json((
        SELECT json_group_array(json_set(c.value, '$.outputTail',
          CASE WHEN length(json_extract(c.value, '$.outputTail')) > ${PREVIEW_CHARS}
            THEN '…' || substr(json_extract(c.value, '$.outputTail'), -${PREVIEW_CHARS})
            ELSE json_extract(c.value, '$.outputTail') END))
        FROM json_each(j, '$.evidence.checks') c)) END
    ) AS snapshot_json,
    length(json_extract(j, '$.lastReply')) > ${PREVIEW_CHARS} OR EXISTS (
      SELECT 1 FROM json_each(j, '$.evidence.checks') c
      WHERE length(json_extract(c.value, '$.outputTail')) > ${PREVIEW_CHARS}
    ) AS shortened
  FROM page ORDER BY created_at DESC, id DESC`;

interface WaitRow {
  id: string;
  session_id: string;
  subscriber_id: string;
  trigger_kind: "launch" | "message";
  message_id: string | null;
  gate: "none" | "checks";
  gate_rounds: number;
  created_at: string;
}

/** What the web app shows of sessions that started, message and wait on each other. */
export function registerFamilyRoutes(app: FastifyInstance, ctx: CoordinatorContext): void {
  const visible = (sessionId: string) => {
    const projectId = ctx.store.sessions.get(sessionId)?.projectId;
    return !projectId || canWorkOnProject(ctx, projectId);
  };
  const reply = (row: { subscriber_id: string; snapshot_json: string }): ReturnedReply => ({
    subscriberSessionId: row.subscriber_id,
    snapshot: JSON.parse(row.snapshot_json),
  });

  /** Open waits between sessions and the newest returned replies. */
  app.get("/api/session-families", async (): Promise<SessionFamilies> => {
    const waits = (
      ctx.store.st
        .get(`SELECT id, session_id, subscriber_id, trigger_kind, message_id, gate, gate_rounds,
          created_at FROM session_subscriptions
          WHERE resolved_at IS NULL AND subscriber_kind = 'session' ORDER BY created_at, id`)
        .all() as unknown as WaitRow[]
    )
      .filter((row) => visible(row.session_id))
      .map(
        (row): SessionWait => ({
          id: row.id,
          sessionId: row.session_id,
          subscriberSessionId: row.subscriber_id,
          trigger: row.trigger_kind,
          messageId: row.message_id,
          gate: row.gate,
          gateRounds: row.gate_rounds,
          createdAt: row.created_at,
        }),
      );
    const outcomes = (
      ctx.store.st.get(LIST_OUTCOMES).all(MAX_OUTCOMES) as unknown as {
        subscriber_id: string;
        snapshot_json: string;
        session_id: string;
        shortened: number;
      }[]
    )
      .filter((row) => visible(row.session_id))
      .map(
        (row): ReturnedReply =>
          row.shortened ? { ...reply(row), replyPreview: true } : reply(row),
      );
    return { waits, outcomes };
  });

  /** One returned reply, for a transcript notice older than the newest ones. */
  app.get("/api/session-outcomes/:id", async (req): Promise<ReturnedReply> => {
    const { id } = req.params as { id: string };
    const row = ctx.store.st
      .get(`SELECT s.subscriber_id, o.snapshot_json, o.session_id FROM session_outcomes o
        JOIN session_subscriptions s ON s.id = o.subscription_id WHERE o.id = ?`)
      .get(id) as { subscriber_id: string; snapshot_json: string; session_id: string } | undefined;
    if (!row || !visible(row.session_id)) throw new PiFiError("not_found", "No such reply");
    return reply(row);
  });
}
