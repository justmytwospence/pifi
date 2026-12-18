#!/usr/bin/env node
// Fix-ups for seeding a backend preview from copies of the real backend's data (scripts/preview.sh).
// They only ever touch the preview's copies, never the real files.
//   coordinator <coordinator.db>              keep the copy from acting on its own: no push, dispatch
//                                             paused, automations off, no session creation by
//                                             projects, no worktree removal (by projects, the
//                                             global setting or configuration: the copy is marked
//                                             inert), and Ask PiFi starts its own conversation
//   host <host.db>                            detach copied sessions from their terminal holders, and
//                                             record the working ones as idle
//   identity <real host.json> <out> <url>     the real host's identity, dialing the preview at <url>
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function coordinator(path) {
  if (!existsSync(path)) fail(`no coordinator database at ${path}`);
  const db = new DatabaseSync(path);
  try {
    db.exec("BEGIN");
    // The real coordinator already notifies these browsers; the preview must not as well.
    const push = db.prepare("DELETE FROM push_subscriptions").run().changes;
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('dispatchPaused', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run();
    const automations = db
      .prepare(
        "UPDATE automations SET enabled = 0, json = json_set(json, '$.enabled', json('false')) WHERE enabled != 0 OR json_extract(json, '$.enabled') = 1",
      )
      .run().changes;
    // Both act on the real checkouts: starting sessions in new worktrees, removing landed ones.
    // Removal is also off globally, and the copy is marked inert so that configuration
    // (settings.sessions.removeLandedWorktrees) cannot turn it back on.
    const upsert = db.prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
    upsert.run("workspaceRemoveLanded", "false");
    upsert.run("previewInert", "true");
    const projects = db
      .prepare(
        "UPDATE projects SET json = json_set(json, '$.ensureSessions', json('false'), '$.removeLanded', json('false')) WHERE json_extract(json, '$.ensureSessions') = 1 OR json_extract(json, '$.removeLanded') = 1",
      )
      .run().changes;
    // Ask PiFi's conversation is the real backend's Pi session file: the preview starts its own.
    const ask = db
      .prepare("DELETE FROM settings WHERE key IN ('overseer.session', 'overseer.chapters')")
      .run().changes;
    db.exec("COMMIT");
    console.log(
      `Removed ${push} push subscriptions; dispatch paused; ${automations} automations off; ${projects} projects stop starting sessions or removing worktrees; no worktree removal${ask ? "; Ask PiFi starts its own conversation" : ""}`,
    );
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    fail(`coordinator fix-up failed: ${err.message}`);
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
    // A session that is working in the real backend still is, there. The preview's copy has no Pi
    // behind it, and its agent would report it as cut off mid-turn and offer to continue it, which
    // would start a second Pi on the same session file. Recorded as idle, it goes quietly to sleep.
    const q = db
      .prepare(
        "UPDATE sessions SET json = json_set(json, '$.runtime', 'idle', '$.compacting', json('false')) WHERE json_extract(json, '$.runtime') IN ('starting', 'running', 'waiting_input') OR json_extract(json, '$.compacting') = 1",
      )
      .run();
    console.log(`Quieted ${q.changes} sessions that are working in the real backend`);
  } finally {
    db.close();
  }
}

function identity(realPath, outPath, url) {
  const real = JSON.parse(readFileSync(realPath, "utf8"));
  if (!real.hostId || !real.credential) fail(`${realPath} has no hostId and credential`);
  const next = { ...real, coordinatorUrl: url };
  mkdirSync(dirname(outPath), { recursive: true, mode: 0o700 });
  const tmp = `${outPath}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, outPath);
  console.log(`Preview host is ${next.name ?? next.hostId} (${next.hostId}) at ${url}`);
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "coordinator" && args.length === 1) coordinator(args[0]);
else if (cmd === "host" && args.length === 1) host(args[0]);
else if (cmd === "identity" && args.length === 3) identity(args[0], args[1], args[2]);
else
  fail(
    "usage: preview-seed.mjs coordinator <coordinator.db> | host <host.db> | identity <real host.json> <out host.json> <coordinator url>",
  );
