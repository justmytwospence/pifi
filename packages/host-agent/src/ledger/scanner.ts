import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, dirname, resolve, sep } from "node:path";
import type { LedgerWorkRuleSet } from "@pifi/adapter-sdk";
import { findJsonl } from "@pifi/pi-runtime";
import {
  LEDGER_FEATURE,
  LEDGER_WORK_FEATURE,
  type LedgerRunFact,
  type LedgerSessionFact,
} from "@pifi/protocol";
import type { HostDb } from "../db/index.js";
import type { CoordinatorLink } from "../link.js";
import type { Logger } from "../logger.js";
import { emptyState, type FileState, feedLine, indexWorkRules } from "./parse.js";

export interface LedgerScannerOptions {
  db: HostDb;
  link: Pick<CoordinatorLink, "emit" | "negotiatedFeatures">;
  log: Logger;
  sessionsRoot: string;
  /** The agent-work rules adapters declare; default none. */
  workRules?: () => Promise<LedgerWorkRuleSet>;
  intervalMs?: number;
  firstDelayMs?: number;
}

const ROOTS_META = "ledger.roots";
/** Bump when `parse.ts` changes what it reads from a file: every file is read again. */
const PARSER_META = "ledger.parser";
const PARSER_VERSION = "6";
/** The fingerprint of the agent-work rules the files were read with: new rules read every file again. */
const WORK_RULES_META = "ledger.workRules";
const MAX_WORK_PER_FACT = 200;
const MAX_ROOTS = 16;
const MAX_RUNS_PER_FACT = 100;
const FLUSH_RUNS = 100;
const FLUSH_SESSIONS = 20;

interface FileRow {
  path: string;
  root: string;
  size: number;
  mtime_ms: number;
  offset: number;
  state: string;
}

interface Pending {
  path: string;
  root: "sessions" | "extra";
  size: number;
  mtimeMs: number;
  offset: number;
  state: FileState;
}

/**
 * Reads Pi session files incrementally and sends their runs (prompts, usage, outcome) to the
 * coordinator as `ledger.facts`. The first pass reads every file, which is the history backfill.
 */
export class LedgerScanner {
  private timer: NodeJS.Timeout | null = null;
  private scanning = false;
  private stopped = false;

  constructor(private readonly opts: LedgerScannerOptions) {}

  start(): void {
    this.stopped = false;
    const schedule = (ms: number) => {
      this.timer = setTimeout(() => {
        void this.scan()
          .catch((err: unknown) =>
            this.opts.log.warn({ err: (err as Error).message }, "ledger scan failed"),
          )
          .finally(() => {
            if (!this.stopped) schedule(this.opts.intervalMs ?? 60_000);
          });
      }, ms);
      this.timer.unref?.();
    };
    schedule(this.opts.firstDelayMs ?? 10_000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private roots(): string[] {
    try {
      const raw = this.opts.db.getMeta(ROOTS_META);
      const v: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  /**
   * Learn the directory of a session file that is not under the sessions root (subagents). Only a
   * directory under Pi's agent directory is learned: a reported or referenced path is data, not an
   * instruction to read anywhere on the disk.
   */
  noteSessionFile(path: string): void {
    const dir = dirname(resolve(path));
    const root = resolve(this.opts.sessionsRoot);
    const agentDir = dirname(root);
    if (!dir.startsWith(agentDir + sep)) return;
    if (dir === root || dir.startsWith(root + sep)) return;
    const known = this.roots();
    if (known.includes(dir) || known.length >= MAX_ROOTS) return;
    this.opts.db.setMeta(ROOTS_META, JSON.stringify([...known, dir]));
  }

  async scan(): Promise<{ files: number; runs: number }> {
    const none = { files: 0, runs: 0 };
    if (this.scanning || !this.opts.link.negotiatedFeatures.has(LEDGER_FEATURE)) return none;
    this.scanning = true;
    try {
      const roots = this.roots().length;
      const first = await this.pass();
      // A pass that learned a new directory reads it at once instead of a minute later.
      if (this.roots().length === roots) return first;
      const second = await this.pass();
      return { files: first.files + second.files, runs: first.runs + second.runs };
    } finally {
      this.scanning = false;
    }
  }

  private async pass(): Promise<{ files: number; runs: number }> {
    const { db, log } = this.opts;
    const supportsWork = this.opts.link.negotiatedFeatures.has(LEDGER_WORK_FEATURE);
    let available = true;
    let set: LedgerWorkRuleSet = { rules: [], fingerprint: "" };
    try {
      if (supportsWork && this.opts.workRules) set = await this.opts.workRules();
    } catch (err) {
      available = false;
      log.warn({ err: (err as Error).message }, "ledger work rules unavailable");
    }
    const fingerprint = supportsWork ? `work:${set.fingerprint}` : "legacy";
    if (
      db.getMeta(PARSER_META) !== PARSER_VERSION ||
      (available && db.getMeta(WORK_RULES_META) !== fingerprint)
    ) {
      db.tx(() => {
        db.run("DELETE FROM ledger_files");
        db.setMeta(PARSER_META, PARSER_VERSION);
        db.setMeta(WORK_RULES_META, available ? fingerprint : "invalidated");
      });
    }
    const rules = indexWorkRules(set.rules);
    const found: { path: string; root: "sessions" | "extra" }[] = [];
    const main: string[] = [];
    await findJsonl(this.opts.sessionsRoot, 2, main);
    for (const path of main) found.push({ path, root: "sessions" });
    for (const dir of this.roots()) {
      const extra: string[] = [];
      await findJsonl(dir, 0, extra);
      for (const path of extra) found.push({ path, root: "extra" });
    }
    found.sort((a, b) => basename(a.path).localeCompare(basename(b.path)));

    let files = 0;
    let runs = 0;
    let facts: LedgerSessionFact[] = [];
    let cursors: Pending[] = [];
    let bufferedRuns = 0;
    const flush = () => {
      if (cursors.length === 0) return;
      if (
        this.opts.link.negotiatedFeatures.has(LEDGER_WORK_FEATURE) !== supportsWork ||
        !this.opts.link.negotiatedFeatures.has(LEDGER_FEATURE)
      ) {
        facts = [];
        cursors = [];
        return;
      }
      const sessions = facts;
      const rows = cursors;
      facts = [];
      cursors = [];
      bufferedRuns = 0;
      db.tx(() => {
        const now = new Date().toISOString();
        for (const c of rows) {
          db.run(
            `INSERT INTO ledger_files (path, root, size, mtime_ms, offset, state, scanned_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(path) DO UPDATE SET root = excluded.root, size = excluded.size,
               mtime_ms = excluded.mtime_ms, offset = excluded.offset, state = excluded.state,
               scanned_at = excluded.scanned_at`,
            [c.path, c.root, c.size, c.mtimeMs, c.offset, JSON.stringify(c.state), now],
          );
        }
        for (let i = 0; i < sessions.length; i += 100) {
          this.opts.link.emit({
            type: "ledger.facts",
            data: { v: 1, sessions: sessions.slice(i, i + 100) },
          });
        }
      });
    };

    for (const file of found) {
      if (this.stopped) break;
      try {
        const st = await stat(file.path);
        const row = db.get<FileRow>("SELECT * FROM ledger_files WHERE path = ?", [file.path]);
        if (row && row.size === st.size && row.mtime_ms === Math.floor(st.mtimeMs)) continue;
        let offset = row?.offset ?? 0;
        let state: FileState = row ? (JSON.parse(row.state) as FileState) : emptyState();
        if (!row || st.size < offset) {
          offset = 0;
          state = emptyState();
        }
        const replay = offset === 0 && supportsWork && available;
        const closed: LedgerRunFact[] = [];
        offset = await readFrom(file.path, offset, (line) => {
          closed.push(...feedLine(state, line, file.root, rules));
        });
        for (const ref of state.refs ?? []) this.noteSessionFile(ref);
        delete state.refs;
        const work = state.touchedWork ?? [];
        delete state.touchedWork;
        const all = state.open ? [...closed, structuredClone(state.open)] : closed;
        // A missing header cannot identify a session for reconciliation; retry from zero later.
        if (!state.header) continue;
        cursors.push({
          path: file.path,
          root: file.root,
          size: st.size,
          mtimeMs: Math.floor(st.mtimeMs),
          offset,
          state,
        });
        files++;
        const sources = replay ? [...new Set(set.rules.map((r) => r.adapterId))] : [];
        if (state.header && (all.length > 0 || work.length > 0 || sources.length > 0)) {
          let w = 0;
          for (let i = 0; i < Math.max(all.length, 1); i += MAX_RUNS_PER_FACT) {
            const chunk = work.slice(w, w + MAX_WORK_PER_FACT);
            w += chunk.length;
            facts.push({
              nativeSessionId: state.header.nativeSessionId,
              sessionFile: file.path,
              cwd: state.header.cwd,
              startedAt: state.header.startedAt,
              parentSessionFile: state.header.parentSessionFile,
              root: file.root,
              name: state.name,
              runs: all.slice(i, i + MAX_RUNS_PER_FACT),
              ...(chunk.length > 0 ? { work: chunk } : {}),
              ...(i === 0 && sources.length > 0 ? { replaceWorkSources: sources } : {}),
            });
          }
          // Work beyond the runs' chunks goes in facts of its own.
          while (w < work.length) {
            const chunk = work.slice(w, w + MAX_WORK_PER_FACT);
            w += chunk.length;
            facts.push({
              nativeSessionId: state.header.nativeSessionId,
              sessionFile: file.path,
              cwd: state.header.cwd,
              startedAt: state.header.startedAt,
              parentSessionFile: state.header.parentSessionFile,
              root: file.root,
              name: state.name,
              runs: [],
              work: chunk,
            });
          }
          runs += all.length;
          bufferedRuns += all.length + work.length;
        }
        if (bufferedRuns >= FLUSH_RUNS || facts.length >= FLUSH_SESSIONS) flush();
      } catch (err) {
        log.debug({ path: file.path, err: (err as Error).message }, "ledger scan skipped a file");
      }
      await new Promise((r) => setImmediate(r));
    }
    flush();
    if (!available && supportsWork) db.setMeta(WORK_RULES_META, "invalidated");
    if (runs > 0) log.info({ files, runs }, "ledger scan");
    return { files, runs };
  }
}

/** Read complete lines from `start`; resolves with the byte offset after the last complete line. */
function readFrom(path: string, start: number, onLine: (line: string) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    let consumed = start;
    let rest: Buffer = Buffer.alloc(0);
    const stream = createReadStream(path, { start });
    stream.on("data", (chunk) => {
      const buf = rest.length ? Buffer.concat([rest, chunk as Buffer]) : (chunk as Buffer);
      let from = 0;
      for (;;) {
        const nl = buf.indexOf(0x0a, from);
        if (nl < 0) break;
        const line = buf.subarray(from, nl).toString("utf8");
        if (line.length > 0) onLine(line);
        consumed += nl + 1 - from;
        from = nl + 1;
      }
      rest = from < buf.length ? Buffer.from(buf.subarray(from)) : Buffer.alloc(0);
    });
    stream.on("end", () => resolve(consumed));
    stream.on("error", reject);
  });
}
