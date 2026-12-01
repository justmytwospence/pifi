#!/usr/bin/env node
// Fix-ups for refreshing the dev deployment from a copy of production (scripts/refresh-dev-data.sh).
// They only ever touch dev's copies, never production's files.
//   coordinator <dataDir>             keep dev's sign-ins, push and GitHub token over the restored copy
//   host <host.db>                    detach copied sessions from production's terminal holders,
//                                     and record the working ones as idle
//   identity <prod host.json> <dev>   give dev's host agent production's host identity
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function newestConnection(db, schema, kind, readyOnly) {
  const rows = db
    .prepare(`SELECT id, json FROM ${schema}catalog_connections`)
    .all()
    .map((r) => ({ id: r.id, json: JSON.parse(r.json) }))
    .filter((r) => (r.json.kind ?? "github_app") === kind)
    .filter((r) => !readyOnly || r.json.state === "ready");
  rows.sort((a, b) =>
    String(b.json.lastSyncedAt ?? "").localeCompare(String(a.json.lastSyncedAt ?? "")),
  );
  return rows[0]?.id ?? null;
}

function coordinator(dataDir) {
  const backups = existsSync(dataDir)
    ? readdirSync(dataDir)
        .filter((f) => f.startsWith("coordinator.db.bak-"))
        .sort()
    : [];
  const previous = backups.at(-1);
  if (!previous) fail("no previous dev database (coordinator.db.bak-*) in " + dataDir);
  const db = new DatabaseSync(join(dataDir, "coordinator.db"));
  const count = (sql) => db.prepare(sql).get().n;
  try {
    db.prepare("ATTACH DATABASE ? AS old").run(join(dataDir, previous));
    db.exec("BEGIN");
    db.exec(`
      DELETE FROM passkeys;
      INSERT OR IGNORE INTO passkeys (id, public_key, counter, transports, name, created_at, last_used_at)
        SELECT id, public_key, counter, transports, name, created_at, last_used_at FROM old.passkeys;
      INSERT OR IGNORE INTO devices (id, name, kind, credential_hash, is_admin, revoked_at, last_seen_at, json, created_at)
        SELECT id, name, kind, credential_hash, is_admin, revoked_at, last_seen_at, json, created_at
        FROM old.devices WHERE revoked_at IS NULL;
      DELETE FROM push_subscriptions;
      INSERT OR IGNORE INTO push_subscriptions (device_id, endpoint, json, created_at)
        SELECT device_id, endpoint, json, created_at FROM old.push_subscriptions;
    `);
    for (const key of ["vapid", "owner.webauthn_user_id"]) {
      db.prepare("DELETE FROM settings WHERE key = ?").run(key);
      db.prepare(
        "INSERT INTO settings (key, value) SELECT key, value FROM old.settings WHERE key = ?",
      ).run(key);
    }
    db.exec(
      "INSERT INTO settings (key, value) VALUES ('dispatchPaused', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
    const lines = [];
    for (const kind of ["github_app", "pat"]) {
      const source = newestConnection(db, "old.", kind, true);
      const target = newestConnection(db, "main.", kind, false);
      const token = source && join(dataDir, "catalog-secrets", source, "token.json");
      if (source && target && source !== target && existsSync(token)) {
        const dir = join(dataDir, "catalog-secrets", target);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        chmodSync(dir, 0o700);
        const dest = join(dir, "token.json");
        copyFileSync(token, dest);
        chmodSync(dest, 0o600);
        lines.push(`GitHub ${kind}: dev token under ${target}`);
      } else lines.push(`GitHub ${kind}: nothing to map`);
    }
    const devices = count("SELECT count(*) AS n FROM old.devices WHERE revoked_at IS NULL");
    const passkeys = count("SELECT count(*) AS n FROM old.passkeys");
    const push = count("SELECT count(*) AS n FROM old.push_subscriptions");
    db.exec("COMMIT");
    db.exec("DETACH DATABASE old");
    for (const l of lines) console.log(l);
    console.log(
      `Kept ${devices} dev devices, ${passkeys} passkeys, ${push} push subscriptions; dispatch paused`,
    );
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    fail(`refresh fix-up failed: ${err.message}`);
  } finally {
    db.close();
  }
}

function host(path) {
  if (!existsSync(path)) fail(`no host database at ${path}`);
  const db = new DatabaseSync(path);
  try {
    const r = db
      .prepare(
        "UPDATE sessions SET json = json_set(json, '$.terminal', json('null')) WHERE json_extract(json, '$.terminal') IS NOT NULL",
      )
      .run();
    console.log(`Detached ${r.changes} terminal sessions`);
    // A session that was working in production still is, there. Dev's copy has no Pi behind it,
    // and its agent would report it as cut off mid-turn and offer to continue it, which would
    // start a second Pi on production's session. Recorded as idle, it goes quietly to sleep.
    const q = db
      .prepare(
        "UPDATE sessions SET json = json_set(json, '$.runtime', 'idle', '$.compacting', json('false')) WHERE json_extract(json, '$.runtime') IN ('starting', 'running', 'waiting_input') OR json_extract(json, '$.compacting') = 1",
      )
      .run();
    console.log(`Quieted ${q.changes} sessions that were working in production`);
  } finally {
    db.close();
  }
}

function identity(prodPath, devPath) {
  const prod = JSON.parse(readFileSync(prodPath, "utf8"));
  if (!prod.hostId || !prod.credential) fail(`${prodPath} has no hostId and credential`);
  const dev = JSON.parse(readFileSync(devPath, "utf8"));
  const next = {
    ...dev,
    hostId: prod.hostId,
    credential: prod.credential,
    name: prod.name ?? dev.name,
  };
  const tmp = `${devPath}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, devPath);
  console.log(`Dev host is now ${next.name} (${next.hostId})`);
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "coordinator" && args.length === 1) coordinator(args[0]);
else if (cmd === "host" && args.length === 1) host(args[0]);
else if (cmd === "identity" && args.length === 2) identity(args[0], args[1]);
else
  fail(
    "usage: dev-refresh.mjs coordinator <dataDir> | host <host.db> | identity <prod host.json> <dev host.json>",
  );
