import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const SCRIPT = new URL("./dev-refresh.mjs", import.meta.url).pathname;
const run = (...args) => execFileSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
const tmp = () => mkdtempSync(join(tmpdir(), "dev-refresh-"));

const SCHEMA = `
CREATE TABLE passkeys (id TEXT PRIMARY KEY, public_key TEXT NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT);
CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, credential_hash TEXT NOT NULL UNIQUE, is_admin INTEGER NOT NULL DEFAULT 0, revoked_at TEXT, last_seen_at TEXT, json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE push_subscriptions (device_id TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE catalog_connections (id TEXT PRIMARY KEY, authority TEXT NOT NULL, account TEXT NOT NULL, json TEXT NOT NULL);
`;

function makeDb(path, { devices, passkeys, push, settings, connections }) {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  for (const d of devices)
    db.prepare("INSERT INTO devices VALUES (?, ?, 'browser', ?, 0, ?, NULL, '{}', 't')").run(
      d.id,
      d.id,
      `h_${d.id}`,
      d.revoked ?? null,
    );
  for (const p of passkeys)
    db.prepare("INSERT INTO passkeys VALUES (?, 'k', 0, '[]', 'n', 't', NULL)").run(p);
  for (const e of push)
    db.prepare("INSERT INTO push_subscriptions VALUES ('x', ?, '{}', 't')").run(e);
  for (const [k, v] of Object.entries(settings))
    db.prepare("INSERT INTO settings VALUES (?, ?)").run(k, JSON.stringify(v));
  for (const c of connections)
    db.prepare("INSERT INTO catalog_connections VALUES (?, 'github.com', ?, ?)").run(
      c.id,
      c.id,
      JSON.stringify(c.json),
    );
  db.close();
}

function fixture({ prodConnections, devConnections }) {
  const dir = tmp();
  makeDb(join(dir, "coordinator.db"), {
    devices: [{ id: "prodDevice" }],
    passkeys: ["prodKey"],
    push: ["prodEndpoint"],
    settings: { vapid: "prod", "owner.webauthn_user_id": "prod", dispatchPaused: false },
    connections: prodConnections,
  });
  makeDb(join(dir, "coordinator.db.bak-2026-01-01T00-00-00.000Z"), {
    devices: [{ id: "devDevice" }, { id: "revokedDevice", revoked: "2026-01-01" }],
    passkeys: ["devKey"],
    push: ["devEndpoint"],
    settings: { vapid: "dev", "owner.webauthn_user_id": "dev" },
    connections: devConnections,
  });
  return dir;
}

const rows = (dir, sql) => {
  const db = new DatabaseSync(join(dir, "coordinator.db"), { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
};

test("coordinator keeps dev's sign-ins, push and settings and pauses dispatch", () => {
  const dir = fixture({ prodConnections: [], devConnections: [] });
  run("coordinator", dir);
  assert.deepEqual(
    rows(dir, "SELECT id FROM devices ORDER BY id").map((r) => r.id),
    ["devDevice", "prodDevice"],
  );
  assert.deepEqual(
    rows(dir, "SELECT id FROM passkeys").map((r) => r.id),
    ["devKey"],
  );
  assert.deepEqual(
    rows(dir, "SELECT endpoint FROM push_subscriptions").map((r) => r.endpoint),
    ["devEndpoint"],
  );
  const s = Object.fromEntries(
    rows(dir, "SELECT key, value FROM settings").map((r) => [r.key, JSON.parse(r.value)]),
  );
  assert.equal(s.vapid, "dev");
  assert.equal(s["owner.webauthn_user_id"], "dev");
  assert.equal(s.dispatchPaused, true);
});

test("coordinator maps dev's ready GitHub token onto the restored connection", () => {
  const dir = fixture({
    prodConnections: [
      { id: "cat_prodApp", json: { kind: "github_app", state: "ready", lastSyncedAt: "2" } },
      { id: "cat_prodPat", json: { kind: "pat", state: "ready", lastSyncedAt: "2" } },
    ],
    devConnections: [
      { id: "cat_devApp", json: { kind: "github_app", state: "ready", lastSyncedAt: "3" } },
      { id: "cat_devOld", json: { kind: "github_app", state: "stale", lastSyncedAt: "9" } },
      { id: "cat_prodPat", json: { kind: "pat", state: "ready", lastSyncedAt: "1" } },
    ],
  });
  mkdirSync(join(dir, "catalog-secrets", "cat_devApp"), { recursive: true });
  writeFileSync(join(dir, "catalog-secrets", "cat_devApp", "token.json"), '{"dev":true}');
  const out = run("coordinator", dir);
  const dest = join(dir, "catalog-secrets", "cat_prodApp", "token.json");
  assert.equal(readFileSync(dest, "utf8"), '{"dev":true}');
  assert.equal(statSync(dest).mode & 0o777, 0o600);
  assert.match(out, /GitHub github_app: dev token under cat_prodApp/);
  assert.match(out, /GitHub pat: nothing to map/);
  assert.equal(existsSync(join(dir, "catalog-secrets", "cat_prodPat")), false);
});

test("coordinator fails without a previous dev database", () => {
  const dir = tmp();
  makeDb(join(dir, "coordinator.db"), {
    devices: [],
    passkeys: [],
    push: [],
    settings: {},
    connections: [],
  });
  const r = spawnSync(process.execPath, [SCRIPT, "coordinator", dir], { encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no previous dev database/);
});

test("host detaches terminal sessions and quiets the working ones", () => {
  const dir = tmp();
  const path = join(dir, "host.db");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, json TEXT NOT NULL)");
  db.prepare("INSERT INTO sessions VALUES ('a', ?)").run(
    JSON.stringify({ id: "a", runtime: "running", terminal: { socketPath: "/x" } }),
  );
  db.prepare("INSERT INTO sessions VALUES ('b', ?)").run(
    JSON.stringify({ id: "b", runtime: "stopped", terminal: null }),
  );
  db.prepare("INSERT INTO sessions VALUES ('c', ?)").run(
    JSON.stringify({ id: "c", runtime: "idle", compacting: true, terminal: null }),
  );
  db.close();
  const out = run("host", path);
  assert.match(out, /Detached 1 terminal sessions/);
  assert.match(out, /Quieted 2 sessions/);
  const check = new DatabaseSync(path, { readOnly: true });
  const j = Object.fromEntries(
    check
      .prepare("SELECT id, json FROM sessions")
      .all()
      .map((r) => [r.id, JSON.parse(r.json)]),
  );
  check.close();
  assert.equal(j.a.terminal, null);
  assert.equal(j.a.id, "a");
  assert.equal(j.b.terminal, null);
  // Working copies read as idle, so dev's agent puts them to sleep instead of calling them cut off.
  assert.equal(j.a.runtime, "idle");
  assert.equal(j.c.compacting, false);
  assert.equal(j.b.runtime, "stopped");
});

test("identity gives dev production's host identity and keeps its other keys", () => {
  const dir = tmp();
  const prod = join(dir, "prod.json");
  const dev = join(dir, "dev.json");
  writeFileSync(
    prod,
    JSON.stringify({
      hostId: "hst_p",
      credential: "cred_p",
      name: "NUC",
      coordinatorUrl: "https://prod",
    }),
  );
  writeFileSync(
    dev,
    JSON.stringify({
      hostId: "hst_d",
      credential: "cred_d",
      name: "NUC-dev",
      coordinatorUrl: "https://dev",
      terminalSessions: true,
    }),
  );
  run("identity", prod, dev);
  const out = JSON.parse(readFileSync(dev, "utf8"));
  assert.deepEqual(out, {
    hostId: "hst_p",
    credential: "cred_p",
    name: "NUC",
    coordinatorUrl: "https://dev",
    terminalSessions: true,
  });
  assert.equal(statSync(dev).mode & 0o777, 0o600);
  writeFileSync(prod, JSON.stringify({ hostId: "hst_p" }));
  const r = spawnSync(process.execPath, [SCRIPT, "identity", prod, dev], { encoding: "utf8" });
  assert.notEqual(r.status, 0);
});
