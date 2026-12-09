/**
 * 030_automation_items: the items automations work through (one row per attempt at a piece of
 * work: an issue, or one project of a firing), each started item running as a board task.
 */
export const sql = `
CREATE TABLE automation_items (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL,
  key TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  project_id TEXT NOT NULL,
  task_id TEXT,
  state TEXT NOT NULL,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (automation_id, key, attempt)
);
CREATE INDEX automation_items_task ON automation_items(task_id);
CREATE INDEX automation_items_state ON automation_items(automation_id, state);
CREATE INDEX automation_items_updated ON automation_items(updated_at);
`;
