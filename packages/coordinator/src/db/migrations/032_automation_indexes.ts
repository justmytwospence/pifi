/**
 * 032_automation_indexes: the engine reads items by state across automations and by project on
 * every tick; both were table scans.
 */
export const sql = `
CREATE INDEX automation_items_by_state ON automation_items(state);
CREATE INDEX automation_items_project ON automation_items(project_id);
`;
