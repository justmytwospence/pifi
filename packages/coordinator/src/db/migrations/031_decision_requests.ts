/**
 * 031_decision_requests: decisions something asks of you (an automation item at a gate today),
 * with the choices offered and your answer. Keyed by requester, never tied to one kind.
 */
export const sql = `
CREATE TABLE decision_requests (
  id TEXT PRIMARY KEY,
  requester_kind TEXT NOT NULL,
  requester_id TEXT NOT NULL,
  project_id TEXT,
  state TEXT NOT NULL,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX decision_requests_state ON decision_requests(state, created_at);
CREATE INDEX decision_requests_requester ON decision_requests(requester_kind, requester_id);
`;
