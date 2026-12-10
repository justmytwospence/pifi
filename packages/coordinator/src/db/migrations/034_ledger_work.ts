/**
 * 034_ledger_work: agent work that plugins declare in their adapter manifests (a background job a
 * plugin records in the session file), read by the host's ledger scanner. The Time page counts it
 * as agent time next to the runs in `ledger_runs`.
 */
export const sql = `
CREATE TABLE ledger_work (
  host_id TEXT NOT NULL,
  work_key TEXT NOT NULL,
  native_id TEXT NOT NULL,
  session_started_at TEXT NOT NULL,
  source TEXT NOT NULL,
  source_label TEXT NOT NULL,
  label TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  last_at TEXT NOT NULL,
  PRIMARY KEY (host_id, work_key)
);
CREATE INDEX ledger_work_started ON ledger_work(started_at);
`;
