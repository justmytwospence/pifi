import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const SCRIPT = new URL("./preview-seed.mjs", import.meta.url).pathname;
const run = (...args) => execFileSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
const tmp = () => mkdtempSync(join(tmpdir(), "preview-seed-"));

const COORDINATOR_TABLES = `
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE push_subscriptions (device_id TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, json TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE automations (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, enabled INTEGER NOT NULL, webhook_token_hash TEXT, json TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE projects (id TEXT PRIMARY KEY, repo_identity TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
`;

test("coordinator: no push, dispatch paused, automations off, projects inert", () => {
  const path = join(tmp(), "coordinator.db");
  const db = new DatabaseSync(path);
  db.exec(`
    ${COORDINATOR_TABLES}
    INSERT INTO settings VALUES ('dispatchPaused', 'false');
    INSERT INTO settings VALUES ('overseer.session', '"ses_real"');
    INSERT INTO settings VALUES ('overseer.chapters', '[]');
    INSERT INTO settings VALUES ('overseer', '{"revision":1}');
    INSERT INTO push_subscriptions VALUES ('d', 'https://push', '{}', 't');
    INSERT INTO automations VALUES ('a', 'p', 1, NULL, '{"enabled":true,"name":"x"}', 't');
    INSERT INTO automations VALUES ('w', 'p', 1, NULL, '{"enabled":true,"name":"watch","sources":[{"kind":"issues","statuses":["Todo"]}]}', 't');
    INSERT INTO projects VALUES ('p', 'r', '{"name":"p","ensureSessions":true,"removeLanded":true}', 't', 't');
  `);
  db.close();
  run("coordinator", path);
  const out = new DatabaseSync(path);
  assert.equal(out.prepare("SELECT count(*) AS n FROM push_subscriptions").get().n, 0);
  assert.equal(
    out.prepare("SELECT value FROM settings WHERE key = 'dispatchPaused'").get().value,
    "true",
  );
  // An automation that watches issues is switched off like any other: nothing polls in a copy.
  const w = out.prepare("SELECT enabled, json FROM automations WHERE id = 'w'").get();
  assert.equal(w.enabled, 0);
  assert.equal(JSON.parse(w.json).enabled, false);
  const a = out.prepare("SELECT enabled, json FROM automations WHERE id = 'a'").get();
  assert.equal(a.enabled, 0);
  assert.deepEqual(JSON.parse(a.json), { enabled: false, name: "x" });
  assert.deepEqual(JSON.parse(out.prepare("SELECT json FROM projects").get().json), {
    name: "p",
    ensureSessions: false,
    removeLanded: false,
  });
  // Ask PiFi starts its own conversation; its settings are kept.
  assert.deepEqual(
    out
      .prepare("SELECT key FROM settings WHERE key LIKE 'overseer%' ORDER BY key")
      .all()
      .map((r) => r.key),
    ["overseer"],
  );
  out.close();
});

test("coordinator: removes no worktrees, globally or by configuration", () => {
  const path = join(tmp(), "coordinator.db");
  const db = new DatabaseSync(path);
  db.exec(`
    ${COORDINATOR_TABLES}
    INSERT INTO settings VALUES ('workspaceRemoveLanded', 'true');
  `);
  db.close();
  run("coordinator", path);
  const out = new DatabaseSync(path);
  const setting = (key) => out.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value;
  assert.equal(setting("workspaceRemoveLanded"), "false");
  // Marked inert, so configuration cannot turn removal back on (packages/coordinator).
  assert.equal(setting("previewInert"), "true");
  out.close();
});

test("host: detaches terminals and quiets working sessions", () => {
  const path = join(tmp(), "host.db");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, json TEXT NOT NULL)");
  const put = db.prepare("INSERT INTO sessions VALUES (?, ?)");
  put.run(
    "a",
    JSON.stringify({ runtime: "running", terminal: { holder: "x" }, compacting: false }),
  );
  put.run("b", JSON.stringify({ runtime: "stopped", terminal: null }));
  db.close();
  run("host", path);
  const out = new DatabaseSync(path);
  const rows = Object.fromEntries(
    out
      .prepare("SELECT id, json FROM sessions")
      .all()
      .map((r) => [r.id, JSON.parse(r.json)]),
  );
  out.close();
  assert.deepEqual(rows.a, { runtime: "idle", terminal: null, compacting: false });
  assert.deepEqual(rows.b, { runtime: "stopped", terminal: null });
});

test("identity: the real host's credentials, dialing the preview", () => {
  const dir = tmp();
  const real = join(dir, "real.json");
  writeFileSync(
    real,
    JSON.stringify({
      coordinatorUrl: "https://pifi",
      hostId: "hst_1",
      credential: "c",
      name: "Mac",
    }),
  );
  const out = join(dir, "cfg", "host.json");
  run("identity", real, out, "https://pv.pifi-dev");
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), {
    coordinatorUrl: "https://pv.pifi-dev",
    hostId: "hst_1",
    credential: "c",
    name: "Mac",
  });
  assert.equal(statSync(out).mode & 0o777, 0o600);
});
