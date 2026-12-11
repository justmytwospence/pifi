/**
 * 033_config_managed: what `pifi.yaml` declares, so the web app and API refuse to change it while
 * the file is in use (docs/configuration.md). One row per declared thing: `kind` is automation,
 * scope, profile, rule, project, host or settings; `entity_id` its id (a settings section by name);
 * `key` where the file declares it; `fields` the declared fields (JSON), or NULL for the whole
 * thing. Rows only matter while a configuration source is in use.
 */
export const sql = `
CREATE TABLE config_managed (
  kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  key TEXT NOT NULL,
  fields TEXT,
  PRIMARY KEY (kind, entity_id)
);
`;
