/**
 * 029_session_subscriptions: who waits on a session's reply (`session_subscriptions`: a session it
 * started, or one it messaged with a reply awaited), and the outcome each wait resolved to
 * (`session_outcomes`, one per subscription, with the frozen snapshot its notice was built from).
 */
export const sql = `
CREATE TABLE session_subscriptions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  subscriber_kind TEXT NOT NULL,
  subscriber_id TEXT NOT NULL,
  trigger_kind TEXT NOT NULL CHECK(trigger_kind IN ('launch','message')),
  message_id TEXT UNIQUE,
  chain_id TEXT,
  depth INTEGER NOT NULL DEFAULT 0,
  gate TEXT NOT NULL DEFAULT 'none' CHECK(gate IN ('none','checks')),
  gate_rounds INTEGER NOT NULL DEFAULT 0,
  gate_message_id TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX session_subscriptions_open ON session_subscriptions(session_id) WHERE resolved_at IS NULL;
CREATE INDEX session_subscriptions_subscriber ON session_subscriptions(subscriber_kind, subscriber_id);
CREATE TABLE session_outcomes (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL UNIQUE,
  session_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('replied','aborted','failed','ended')),
  snapshot_json TEXT NOT NULL,
  notice_message_id TEXT,
  created_at TEXT NOT NULL
);
`;
