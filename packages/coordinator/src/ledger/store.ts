import {
  type Interaction,
  type LedgerEvidenceEvent,
  type LedgerFacts,
  type LedgerSettings,
  PiFiError,
  type Presence,
  type QuotaLinksBody,
  type TrackerQuota,
} from "@pifi/protocol";
import type { Store } from "../store.js";
import {
  QUOTA_FUTURE_SKEW_MS,
  QUOTA_LOOKBACK_MS,
  QUOTA_VISIBLE_MS,
  type QuotaLink,
  type QuotaSample,
  quotaGroupId,
  quotaRevision,
} from "./quota.js";

export interface LedgerSessionRowDb {
  host_id: string;
  native_id: string;
  session_file: string;
  cwd: string;
  started_at: string;
  parent_file: string | null;
  root: string;
  name: string | null;
  session_id: string | null;
  project_id: string | null;
}
export interface LedgerRunRowDb {
  host_id: string;
  run_key: string;
  native_id: string;
  started_at: string;
  ended_at: string | null;
  last_at: string;
  outcome: string;
  origin: string;
  json: string;
}
export interface LedgerWorkRowDb {
  host_id: string;
  work_key: string;
  native_id: string;
  session_started_at: string;
  source: string;
  source_label: string;
  label: string;
  started_at: string;
  ended_at: string | null;
  last_at: string;
}
export interface LedgerEvidenceRowDb {
  id: number;
  source: string;
  kind: string;
  host_id: string | null;
  session_id: string | null;
  from_at: string;
  to_at: string;
  inputs: number;
  scrolls: number;
  focused: number | null;
}
export interface LedgerBlockRowDb {
  interaction_id: string;
  session_id: string;
  opened_at: string;
  closed_at: string | null;
}

export type ResolveSession = (
  hostId: string,
  cwd: string,
  sessionFile: string,
) => { sessionId: string | null; projectId: string | null };

const DAY = 86_400_000;
const VIEW_JOIN_MS = 60_000;
const ACTIVE_JOIN_MS = 30_000;
const QUOTA_RETENTION_MS = 35 * DAY;
const QUOTA_BUCKET_MS = 5 * 60_000;
const PLAN_FEES_KEY = "ledgerPlanFees";

/**
 * Rows of the Time ledger. `rev` changes on every write so derived results can be cached, except
 * for subscription limits: no cached result reads them, and they arrive every few minutes.
 */
export class LedgerStore {
  rev = 0;
  private lastResolve = Number.NEGATIVE_INFINITY;
  private resolveCursor: {
    updated_at: string;
    started_at: string;
    host_id: string;
    native_id: string;
  } | null = null;
  private lastView = new Map<string, { id: number; sessionId: string; toMs: number }>();
  private lastActive = new Map<
    string,
    { id: number; sessionId: string | null; toMs: number; interactedMs: number }
  >();

  constructor(private readonly store: Store) {}

  private get db() {
    return this.store.db;
  }

  ingestFacts(hostId: string, facts: LedgerFacts, resolve: ResolveSession): void {
    const now = this.store.nowIso();
    this.store.tx(() => {
      const upSession = this.db.prepare(
        `INSERT INTO ledger_sessions (host_id, native_id, session_file, cwd, started_at, parent_file, root, name, session_id, project_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(host_id, native_id) DO UPDATE SET
           session_file = excluded.session_file, cwd = excluded.cwd, started_at = excluded.started_at,
           parent_file = excluded.parent_file, root = excluded.root, name = excluded.name,
           session_id = COALESCE(excluded.session_id, ledger_sessions.session_id),
           project_id = COALESCE(excluded.project_id, ledger_sessions.project_id),
           updated_at = excluded.updated_at`,
      );
      const upRun = this.db.prepare(
        `INSERT INTO ledger_runs (host_id, run_key, native_id, session_started_at, started_at, ended_at, last_at, outcome, origin, json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(host_id, run_key) DO UPDATE SET
           native_id = excluded.native_id, session_started_at = excluded.session_started_at,
           started_at = excluded.started_at, ended_at = excluded.ended_at, last_at = excluded.last_at,
           outcome = excluded.outcome, origin = excluded.origin, json = excluded.json
         WHERE excluded.session_started_at <= ledger_runs.session_started_at`,
      );
      const upWork = this.db.prepare(
        `INSERT INTO ledger_work (host_id, work_key, native_id, session_started_at, source, source_label, label, started_at, ended_at, last_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(host_id, work_key) DO UPDATE SET
           native_id = excluded.native_id, session_started_at = excluded.session_started_at,
           source = excluded.source, source_label = excluded.source_label, label = excluded.label,
           started_at = excluded.started_at, ended_at = excluded.ended_at, last_at = excluded.last_at
         WHERE excluded.session_started_at <= ledger_work.session_started_at`,
      );
      const deleteWork = this.db.prepare(
        "DELETE FROM ledger_work WHERE host_id = ? AND native_id = ? AND session_started_at = ? AND source = ?",
      );
      for (const s of facts.sessions) {
        for (const source of s.replaceWorkSources ?? []) {
          deleteWork.run(hostId, s.nativeSessionId, s.startedAt, source);
        }
        const r = resolve(hostId, s.cwd, s.sessionFile);
        upSession.run(
          hostId,
          s.nativeSessionId,
          s.sessionFile,
          s.cwd,
          s.startedAt,
          s.parentSessionFile,
          s.root,
          s.name,
          r.sessionId,
          r.projectId,
          now,
        );
        for (const run of s.runs) {
          if (this.seen) for (const u of run.usage) this.seen.add(u.provider);
          upRun.run(
            hostId,
            run.key,
            s.nativeSessionId,
            s.startedAt,
            run.startedAt,
            run.endedAt,
            run.lastAt,
            run.outcome,
            run.prompts[0]?.origin ?? "agent",
            JSON.stringify(run),
          );
        }
        for (const w of s.work ?? []) {
          upWork.run(
            hostId,
            w.key,
            s.nativeSessionId,
            s.startedAt,
            w.source,
            w.sourceLabel,
            w.label,
            w.startedAt,
            w.endedAt,
            w.lastAt,
          );
        }
      }
      this.rev++;
    });
  }

  addTerminalEvidence(hostId: string, sessionId: string, events: LedgerEvidenceEvent[]): void {
    const ins = this.db.prepare(
      `INSERT INTO ledger_evidence (source, kind, host_id, session_id, from_at, to_at, inputs, scrolls, focused)
       VALUES ('terminal', ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.store.tx(() => {
      for (const e of events) {
        if (e.k === "focus") {
          const at = new Date(e.at).toISOString();
          ins.run("focus", hostId, sessionId, at, at, 0, 0, e.focused ? 1 : 0);
        } else {
          ins.run(
            "active",
            hostId,
            sessionId,
            new Date(e.from).toISOString(),
            new Date(e.to).toISOString(),
            e.inputs,
            e.scrolls,
            null,
          );
        }
      }
    });
    this.rev++;
  }

  /** A presence report from a web app or a herdr/tmux client daemon. */
  notePresence(deviceId: string, p: Presence, now: Date): void {
    const client = p.clientId ?? p.terminalId ?? "";
    const source = client ? "client" : "web";
    const nowMs = now.getTime();
    const sessionId = p.foreground ? (p.viewing?.sessionId ?? null) : null;
    let wrote = false;
    if (sessionId && (source === "client" || p.focused !== false)) {
      const k = `${source}|${deviceId}|${client}`;
      const last = this.lastView.get(k);
      const iso = now.toISOString();
      if (last && last.sessionId === sessionId && last.toMs >= nowMs - VIEW_JOIN_MS) {
        this.db.prepare("UPDATE ledger_evidence SET to_at = ? WHERE id = ?").run(iso, last.id);
        last.toMs = nowMs;
      } else {
        const r = this.db
          .prepare(
            `INSERT INTO ledger_evidence (source, kind, device_id, client_id, session_id, from_at, to_at)
             VALUES (?, 'view', ?, ?, ?, ?, ?)`,
          )
          .run(source, deviceId, client, sessionId, iso, iso);
        this.lastView.set(k, { id: Number(r.lastInsertRowid), sessionId, toMs: nowMs });
      }
      wrote = true;
    }
    if (source === "web" && p.interactedAt) {
      const at = Date.parse(p.interactedAt);
      const last = this.lastActive.get(deviceId);
      if (Number.isFinite(at) && at <= nowMs + 5000 && (!last || at > last.interactedMs)) {
        const iso = new Date(at).toISOString();
        if (last && last.sessionId === sessionId && last.toMs >= at - ACTIVE_JOIN_MS) {
          this.db
            .prepare("UPDATE ledger_evidence SET to_at = ?, inputs = inputs + 1 WHERE id = ?")
            .run(iso, last.id);
          last.toMs = at;
          last.interactedMs = at;
        } else {
          const r = this.db
            .prepare(
              `INSERT INTO ledger_evidence (source, kind, device_id, client_id, session_id, from_at, to_at, inputs)
               VALUES ('web', 'active', ?, '', ?, ?, ?, 1)`,
            )
            .run(deviceId, sessionId, iso, iso);
          this.lastActive.set(deviceId, {
            id: Number(r.lastInsertRowid),
            sessionId,
            toMs: at,
            interactedMs: at,
          });
        }
        wrote = true;
      }
    }
    if (wrote) this.rev++;
  }

  /** A dialog that waits on the owner: when it opened and when it stopped waiting. */
  noteInteraction(i: Interaction, now: Date): void {
    if (i.permission?.kind === "policy") return;
    const closed = i.resolution?.at ?? (i.state === "pending" ? null : now.toISOString());
    this.db
      .prepare(
        `INSERT INTO ledger_blocks (interaction_id, session_id, opened_at, closed_at, state)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(interaction_id) DO UPDATE SET
           closed_at = COALESCE(ledger_blocks.closed_at, excluded.closed_at), state = excluded.state`,
      )
      .run(i.id, i.sessionId, i.createdAt, closed, i.state);
    this.rev++;
  }

  load(fromMs: number, toMs: number) {
    const from = new Date(fromMs - 14 * DAY).toISOString();
    const to = new Date(toMs + 14 * DAY).toISOString();
    const runs = this.db
      .prepare(
        "SELECT * FROM ledger_runs WHERE started_at >= ? AND started_at < ? ORDER BY started_at",
      )
      .all(from, to) as unknown as LedgerRunRowDb[];
    const work = this.db
      .prepare(
        `SELECT * FROM ledger_work WHERE started_at < ? AND
         (ended_at > ? OR (ended_at IS NULL AND last_at >= ?)) ORDER BY started_at`,
      )
      .all(
        new Date(toMs).toISOString(),
        new Date(fromMs).toISOString(),
        from,
      ) as unknown as LedgerWorkRowDb[];
    const sessions = this.db
      .prepare("SELECT * FROM ledger_sessions")
      .all() as unknown as LedgerSessionRowDb[];
    const evidence = this.db
      .prepare("SELECT * FROM ledger_evidence WHERE to_at >= ? AND from_at < ? ORDER BY from_at")
      .all(new Date(fromMs - DAY).toISOString(), to) as unknown as LedgerEvidenceRowDb[];
    const blocks = this.db
      .prepare("SELECT * FROM ledger_blocks WHERE opened_at >= ? AND opened_at < ?")
      .all(from, to) as unknown as LedgerBlockRowDb[];
    return { sessions, runs, work, evidence, blocks };
  }

  reportingHostIds(): string[] {
    return (
      this.db.prepare("SELECT DISTINCT host_id FROM ledger_sessions").all() as { host_id: string }[]
    ).map((r) => r.host_id);
  }

  unassignedPaths(): { hostId: string; cwd: string; updatedAt: string }[] {
    const rows = this.db
      .prepare(
        `SELECT host_id, cwd, MAX(updated_at) AS updated_at FROM ledger_sessions
       WHERE project_id IS NULL AND cwd IS NOT NULL AND trim(cwd) != ''
       GROUP BY host_id, cwd ORDER BY host_id, cwd`,
      )
      .all() as { host_id: string; cwd: string; updated_at: string }[];
    return rows.map((r) => ({ hostId: r.host_id, cwd: r.cwd, updatedAt: r.updated_at }));
  }

  fillProject(hostId: string, cwd: string, projectId: string): number {
    const result = this.db
      .prepare(
        `UPDATE ledger_sessions SET project_id = ?
       WHERE host_id = ? AND cwd = ? AND project_id IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM ledger_sessions AS l
         LEFT JOIN sessions AS s ON s.host_id = l.host_id
           AND (s.id = l.session_id OR s.native_session_file = l.session_file)
         LEFT JOIN workspaces AS w ON w.id = s.workspace_id
         WHERE l.host_id = ? AND l.cwd = ?
           AND ((l.project_id IS NOT NULL AND l.project_id != ?)
             OR (COALESCE(s.project_id, w.project_id) IS NOT NULL
               AND COALESCE(s.project_id, w.project_id) != ?))
       )`,
      )
      .run(projectId, hostId, cwd, hostId, cwd, projectId, projectId);
    const changed = Number(result.changes);
    if (changed) this.rev++;
    return changed;
  }

  invalidateResolution(): void {
    this.lastResolve = Number.NEGATIVE_INFINITY;
  }

  /**
   * Link sessions and projects that were not known when their facts arrived, newest first. At most
   * once a minute; writes (and bumps `rev`) only for a row whose link actually changes.
   */
  resolveUnassigned(resolve: ResolveSession): void {
    const t = this.store.now().getTime();
    if (t - this.lastResolve < 60_000) return;
    this.lastResolve = t;
    const query = (cursor: typeof this.resolveCursor) =>
      this.db
        .prepare(
          `SELECT host_id, native_id, session_file, cwd, session_id, project_id, updated_at, started_at
       FROM ledger_sessions WHERE (project_id IS NULL OR session_id IS NULL)
       ${
         cursor
           ? `AND (updated_at < ? OR (updated_at = ? AND started_at < ?)
         OR (updated_at = ? AND started_at = ? AND host_id > ?)
         OR (updated_at = ? AND started_at = ? AND host_id = ? AND native_id > ?))`
           : ""
       }
       ORDER BY updated_at DESC, started_at DESC, host_id, native_id LIMIT 500`,
        )
        .all(
          ...(cursor
            ? [
                cursor.updated_at,
                cursor.updated_at,
                cursor.started_at,
                cursor.updated_at,
                cursor.started_at,
                cursor.host_id,
                cursor.updated_at,
                cursor.started_at,
                cursor.host_id,
                cursor.native_id,
              ]
            : []),
        ) as {
        updated_at: string;
        started_at: string;
        host_id: string;
        native_id: string;
        session_file: string;
        cwd: string;
        session_id: string | null;
        project_id: string | null;
      }[];
    let rows = query(this.resolveCursor);
    if (rows.length === 0 && this.resolveCursor) rows = query(null);
    this.resolveCursor = rows.length === 500 ? rows[rows.length - 1]! : null;
    const up = this.db.prepare(
      "UPDATE ledger_sessions SET session_id = ?, project_id = ? WHERE host_id = ? AND native_id = ?",
    );
    let changed = false;
    this.store.tx(() => {
      for (const r of rows) {
        const x = resolve(r.host_id, r.cwd, r.session_file);
        const sessionId = x.sessionId ?? r.session_id;
        const projectId = r.project_id ?? x.projectId;
        if (sessionId === r.session_id && projectId === r.project_id) continue;
        up.run(sessionId, projectId, r.host_id, r.native_id);
        changed = true;
      }
    });
    if (changed) this.rev++;
  }

  private seen: Set<string> | null = null;

  /** Every model provider the ledger has usage for, in any range. */
  providers(): string[] {
    if (!this.seen) {
      this.seen = new Set(
        (
          this.db
            .prepare(
              "SELECT DISTINCT json_extract(u.value, '$.provider') AS p FROM ledger_runs, json_each(ledger_runs.json, '$.usage') AS u",
            )
            .all() as { p: string | null }[]
        )
          .map((r) => r.p)
          .filter((p): p is string => typeof p === "string"),
      );
    }
    return [...this.seen].sort();
  }

  getPlanFees(): LedgerSettings["planFees"] {
    return this.store.getSetting<LedgerSettings["planFees"]>(PLAN_FEES_KEY, {});
  }

  setPlanFees(fees: LedgerSettings["planFees"]): void {
    this.store.setSetting(PLAN_FEES_KEY, fees);
    this.rev++;
  }

  /**
   * Keep a host's readings of its subscription limits: the newest per limit and five minutes, for
   * 35 days. A reading from the future or older than that is dropped, not corrected.
   */
  recordQuota(hostId: string, quota: TrackerQuota, now: number): void {
    const oldest = now - QUOTA_RETENTION_MS;
    const windows = quota.windows.filter(
      (w) => w.observedAt >= oldest && w.observedAt <= now + QUOTA_FUTURE_SKEW_MS,
    );
    if (windows.length === 0) return;
    const stream =
      "host_id = ? AND provider = ? AND source = ? AND account_key = ? AND window_key = ?";
    const newer = this.db.prepare(
      `SELECT 1 FROM quota_samples WHERE ${stream} AND observed_at > ? AND observed_at < ?`,
    );
    const older = this.db.prepare(
      `DELETE FROM quota_samples WHERE ${stream} AND observed_at >= ? AND observed_at < ?`,
    );
    const up = this.db.prepare(
      `INSERT INTO quota_samples (host_id, provider, source, account_key, window_key, label, observed_at, reset_at, used_pct)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(host_id, provider, source, account_key, window_key, observed_at) DO UPDATE SET
         label = excluded.label, reset_at = excluded.reset_at, used_pct = excluded.used_pct`,
    );
    this.store.tx(() => {
      for (const w of windows) {
        const id = [hostId, quota.provider, quota.source, quota.accountKey ?? "", w.key] as const;
        const bucket = Math.floor(w.observedAt / QUOTA_BUCKET_MS) * QUOTA_BUCKET_MS;
        if (newer.get(...id, w.observedAt, bucket + QUOTA_BUCKET_MS)) continue;
        older.run(...id, bucket, w.observedAt);
        up.run(...id, w.label, w.observedAt, w.resetAt ?? null, w.usedPct);
      }
      // The index on observed_at makes this touch only the rows that expire.
      this.db.prepare("DELETE FROM quota_samples WHERE observed_at < ?").run(oldest);
    });
  }

  /**
   * What a forecast needs from hosts that are not revoked: every reading a rate may use, and each
   * limit's last one while it is recent enough to show.
   */
  quotaSamples(now: number): QuotaSample[] {
    const rows = this.db
      .prepare(
        `SELECT s.* FROM quota_samples s JOIN hosts h ON h.id = s.host_id AND h.revoked_at IS NULL
         WHERE s.observed_at >= ? AND (s.observed_at >= ? OR NOT EXISTS (
           SELECT 1 FROM quota_samples n
           WHERE n.host_id = s.host_id AND n.provider = s.provider AND n.source = s.source
             AND n.account_key = s.account_key AND n.window_key = s.window_key
             AND n.observed_at > s.observed_at))
         ORDER BY s.observed_at, s.host_id, s.provider, s.source, s.account_key, s.window_key`,
      )
      .all(now - QUOTA_VISIBLE_MS, now - QUOTA_LOOKBACK_MS) as unknown as {
      host_id: string;
      provider: string;
      source: string;
      account_key: string;
      window_key: string;
      label: string;
      observed_at: number;
      reset_at: number | null;
      used_pct: number;
    }[];
    return rows.map((r) => ({
      hostId: r.host_id,
      provider: r.provider,
      source: r.source,
      accountKey: r.account_key || null,
      key: r.window_key,
      label: r.label,
      usedPct: r.used_pct,
      observedAt: r.observed_at,
      resetAt: r.reset_at,
    }));
  }

  quotaLinks(): QuotaLink[] {
    const rows = this.db
      .prepare(
        "SELECT provider, source, host_id, group_id FROM quota_links ORDER BY provider, source, host_id",
      )
      .all() as { provider: string; source: string; host_id: string; group_id: string }[];
    return rows.map((r) => ({
      provider: r.provider,
      source: r.source,
      hostId: r.host_id,
      groupId: r.group_id,
    }));
  }

  /**
   * Replace every link, if `revision` still names the ones the person was looking at. Only hosts
   * that reported an unnamed account can be linked: a named one already says which account it is.
   */
  setQuotaLinks(revision: string, groups: QuotaLinksBody["groups"]): void {
    const reported = this.db.prepare(
      "SELECT 1 FROM quota_samples WHERE host_id = ? AND provider = ? AND source = ? AND account_key = '' LIMIT 1",
    );
    const insert = this.db.prepare(
      "INSERT INTO quota_links (provider, source, host_id, group_id) VALUES (?, ?, ?, ?)",
    );
    this.store.tx(() => {
      const before = this.quotaLinks();
      if (revision !== quotaRevision(before)) {
        throw new PiFiError("conflict", "The host links changed; reload and try again");
      }
      this.db.exec("DELETE FROM quota_links");
      const memberKey = (provider: string, source: string, hostId: string) =>
        JSON.stringify([provider, source, hostId]);
      // Kept links are not checked again: a host that is away must not block another's change.
      const known = new Set(before.map((l) => memberKey(l.provider, l.source, l.hostId)));
      const seen = new Set<string>();
      for (const { provider, source, hostIds } of groups) {
        const groupId = quotaGroupId(provider, source, hostIds);
        for (const hostId of hostIds) {
          const member = memberKey(provider, source, hostId);
          if (!known.has(member)) {
            const host = this.store.hosts.require(hostId);
            if (host.revokedAt) throw new PiFiError("forbidden", `Host ${host.name} was revoked`);
            if (!reported.get(hostId, provider, source)) {
              throw new PiFiError(
                "invalid_request",
                `Host ${host.name} has no unnamed ${provider} account from ${source} to link`,
              );
            }
          }
          if (seen.has(member)) {
            const name = this.store.hosts.get(hostId)?.name ?? hostId;
            throw new PiFiError("invalid_request", `Host ${name} is linked more than once`);
          }
          seen.add(member);
          insert.run(provider, source, hostId, groupId);
        }
      }
    });
  }
}
