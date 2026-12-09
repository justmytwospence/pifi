/**
 * 028_ledger: the Time page's tables. Run facts read from Pi session files, evidence of where the
 * owner's attention was (terminal focus and input, presence history), and dialog blocks. Visits,
 * sittings and waits are derived from these on demand and never stored.
 */
export const sql = `
CREATE TABLE ledger_sessions (
  host_id TEXT NOT NULL,
  native_id TEXT NOT NULL,
  session_file TEXT NOT NULL,
  cwd TEXT NOT NULL,
  started_at TEXT NOT NULL,
  parent_file TEXT,
  root TEXT NOT NULL,
  name TEXT,
  session_id TEXT,
  project_id TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (host_id, native_id)
);
CREATE INDEX ledger_sessions_session ON ledger_sessions(session_id);

CREATE TABLE ledger_runs (
  host_id TEXT NOT NULL,
  run_key TEXT NOT NULL,
  native_id TEXT NOT NULL,
  session_started_at TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  last_at TEXT NOT NULL,
  outcome TEXT NOT NULL,
  origin TEXT NOT NULL,
  json TEXT NOT NULL,
  PRIMARY KEY (host_id, run_key)
);
CREATE INDEX ledger_runs_started ON ledger_runs(started_at);

CREATE TABLE ledger_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  host_id TEXT,
  device_id TEXT,
  client_id TEXT,
  session_id TEXT,
  from_at TEXT NOT NULL,
  to_at TEXT NOT NULL,
  inputs INTEGER NOT NULL DEFAULT 0,
  scrolls INTEGER NOT NULL DEFAULT 0,
  focused INTEGER
);
CREATE INDEX ledger_evidence_to ON ledger_evidence(to_at);

CREATE TABLE ledger_blocks (
  interaction_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  state TEXT NOT NULL
);
CREATE INDEX ledger_blocks_opened ON ledger_blocks(opened_at);
`;
