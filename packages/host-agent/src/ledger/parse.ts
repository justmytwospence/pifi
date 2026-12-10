import type { ResolvedWorkRule } from "@pifi/adapter-sdk";
import type { LedgerRunFact, LedgerWorkFact } from "@pifi/protocol";

/** What a scan keeps of one Pi session file between passes (stored as JSON in `ledger_files.state`). */
export interface FileState {
  header: {
    nativeSessionId: string;
    cwd: string;
    startedAt: string;
    parentSessionFile: string | null;
  } | null;
  name: string | null;
  /** `pifi-human-input` markers not yet matched to a user message (several may be queued). */
  pendingHuman: number;
  sawMarker: boolean;
  open: LedgerRunFact | null;
  /** The thinking level last set in the file. */
  thinking?: string | null;
  /**
   * Session files this file's entries point at (a subagent's, recorded by whatever started it).
   * The scanner takes them after each pass; they are not kept.
   */
  refs?: string[];
  /** Plugin-declared work still running, by `${adapterId}\0${id the plugin gave it}`. */
  work?: Record<string, LedgerWorkFact>;
  /** The last work items that ended, so a late record of one does not reopen it. */
  closedWork?: string[];
  /** Recently evicted identities, retained for late completion records. */
  evictedWork?: Record<string, LedgerWorkFact>;
  /** Work items a pass touched; the scanner takes them after each pass, they are not kept. */
  touchedWork?: LedgerWorkFact[];
}

/** Agent-work rules by the `customType` of the entries they read. */
export type WorkRuleIndex = Map<string, ResolvedWorkRule[]>;
const EMPTY_RULES: WorkRuleIndex = new Map();

export function indexWorkRules(rules: ResolvedWorkRule[]): WorkRuleIndex {
  const out: WorkRuleIndex = new Map();
  for (const r of rules) {
    const list = out.get(r.customType);
    if (list) list.push(r);
    else out.set(r.customType, [r]);
  }
  return out;
}

const MAX_OPEN_WORK = 64;
const MAX_CLOSED_WORK = 256;

/** A value at a dotted path, through own properties of plain objects only. */
function at(obj: unknown, path: string): unknown {
  let cur = obj;
  for (const part of path.split(".")) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur) || !Object.hasOwn(cur, part))
      return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Epoch milliseconds, or an ISO string, as milliseconds; null for anything else or 0. */
function toMs(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null;
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isFinite(t) && t > 0 ? t : null;
  }
  return null;
}

function feedWork(state: FileState, rec: Rec, rules: WorkRuleIndex): void {
  if (typeof rec.customType !== "string") return;
  const list = rules.get(rec.customType);
  const data = rec.data;
  if (!list || !data || typeof data !== "object") return;
  if (typeof rec.timestamp !== "string" || typeof rec.id !== "string") return;
  for (const rule of list) {
    if (rule.where) {
      let ok = true;
      for (const [path, want] of Object.entries(rule.where))
        if (at(data, path) !== want) ok = false;
      if (!ok) continue;
    }
    const idRaw = at(data, rule.key);
    const dataKey =
      typeof idRaw === "string" || (typeof idRaw === "number" && Number.isFinite(idRaw))
        ? String(idRaw).slice(0, 200)
        : "";
    const start = toMs(at(data, rule.startedAt));
    if (!dataKey || start === null) continue;
    const ck = `${rule.adapterId}\0${dataKey}`;
    if (state.closedWork?.includes(ck)) continue;
    state.work ??= {};
    const open = state.work;
    let item = open[ck] ?? state.evictedWork?.[ck];
    const end = toMs(at(data, rule.endedAt));
    const label = rule.label ? String(at(data, rule.label) ?? "").slice(0, 200) : "";
    if (!item) {
      item = {
        key: `${rule.adapterId}/${rec.id}@${rec.timestamp}`.slice(0, 200),
        source: rule.adapterId,
        sourceLabel: rule.name,
        label,
        startedAt: new Date(start).toISOString(),
        endedAt: null,
        lastAt: rec.timestamp,
      };
    } else {
      item.startedAt = new Date(start).toISOString();
      if (label) item.label = label;
      item.lastAt = rec.timestamp;
    }
    if (state.evictedWork) delete state.evictedWork[ck];
    if (end === null) {
      if (!open[ck] && Object.keys(open).length >= MAX_OPEN_WORK) {
        const oldest = Object.keys(open).reduce((a, b) =>
          open[a]!.lastAt <= open[b]!.lastAt ? a : b,
        );
        state.evictedWork ??= {};
        state.evictedWork[oldest] = open[oldest]!;
        delete open[oldest];
        const keys = Object.keys(state.evictedWork);
        if (keys.length > MAX_CLOSED_WORK) delete state.evictedWork[keys[0]!];
      }
      open[ck] = item;
    }
    if (end !== null) {
      item.endedAt = new Date(Math.max(end, start)).toISOString();
      delete open[ck];
      state.closedWork ??= [];
      const closed = state.closedWork;
      closed.push(ck);
      if (closed.length > MAX_CLOSED_WORK) closed.splice(0, closed.length - MAX_CLOSED_WORK);
    }
    state.touchedWork ??= [];
    const touched = state.touchedWork;
    const i = touched.findIndex((t) => t.key === item.key);
    const copy = structuredClone(item);
    if (i >= 0) touched[i] = copy;
    else touched.push(copy);
  }
}

export const emptyState = (): FileState => ({
  header: null,
  name: null,
  pendingHuman: 0,
  sawMarker: false,
  open: null,
});

/**
 * A run whose next prompt (or a new session header) comes this long after its last entry was
 * interrupted (Pi was closed mid-turn); it ends at its last entry instead of absorbing the next
 * prompts. A late tool result or assistant message continues the run (a long tool call).
 */
export const INTERRUPTED_AFTER_MS = 3_600_000;

/** Lines longer than this are not parsed unless they are assistant messages (pasted images). */
const LONG_LINE = 262144;
const MESSAGE_PREFIX =
  /^\{"type":"message","id":"([^"]+)","parentId":(?:"[^"]*"|null),"timestamp":"([^"]+)","message":\{"role":"(\w+)"/;
const MAX_PROMPTS = 200;

type Rec = Record<string, unknown> & { message?: Record<string, unknown> };

const num = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
const str = (v: unknown, fallback: string): string =>
  typeof v === "string" && v.length > 0 ? v : fallback;

/** Queued markers; a state saved before the counter held a boolean. */
const pending = (state: FileState): number =>
  typeof state.pendingHuman === "number" ? state.pendingHuman : state.pendingHuman ? 1 : 0;

function parseLine(line: string): Rec | null {
  if (line.length > LONG_LINE) {
    const m = MESSAGE_PREFIX.exec(line);
    if (!m) return null;
    if (m[3] !== "assistant") {
      return { type: "message", id: m[1], timestamp: m[2], message: { role: m[3] } };
    }
  }
  try {
    const v: unknown = JSON.parse(line);
    return v && typeof v === "object" ? (v as Rec) : null;
  } catch {
    return null;
  }
}

/**
 * Feed one JSONL line of a Pi session file. Returns the runs this line closed (none, one, or an
 * interrupted one and the one it closes itself). Mutates `state`. Never throws.
 */
export function feedLine(
  state: FileState,
  line: string,
  root: "sessions" | "extra",
  rules: WorkRuleIndex = EMPTY_RULES,
): LedgerRunFact[] {
  try {
    const out: LedgerRunFact[] = [];
    const rec = parseLine(line);
    if (!rec) return out;
    const at = typeof rec.timestamp === "string" ? Date.parse(rec.timestamp) : Number.NaN;
    const open = state.open;
    const startsAnew =
      rec.type === "session" || (rec.type === "message" && rec.message?.role === "user");
    if (open && startsAnew && Number.isFinite(at)) {
      if (at - Date.parse(open.lastAt) > INTERRUPTED_AFTER_MS) {
        open.endedAt = open.lastAt;
        open.outcome = "aborted";
        state.open = null;
        out.push(open);
      }
    }
    const closed = feed(state, rec, root, rules);
    if (closed) out.push(closed);
    return out;
  } catch {
    return [];
  }
}

function feed(
  state: FileState,
  rec: Rec,
  root: "sessions" | "extra",
  rules: WorkRuleIndex,
): LedgerRunFact | null {
  const type = rec.type;
  const timestamp = typeof rec.timestamp === "string" ? rec.timestamp : null;
  if (type === "session") {
    if (typeof rec.id === "string" && typeof rec.cwd === "string" && timestamp) {
      state.header = {
        nativeSessionId: rec.id,
        cwd: rec.cwd,
        startedAt: timestamp,
        parentSessionFile: typeof rec.parentSession === "string" ? rec.parentSession : null,
      };
    }
    return null;
  }
  if (type === "thinking_level_change") {
    if (typeof rec.thinkingLevel === "string") state.thinking = rec.thinkingLevel.slice(0, 32);
    return null;
  }
  if (type === "session_info") {
    if (typeof rec.name === "string") state.name = rec.name.slice(0, 300);
    return null;
  }
  if (type === "custom") {
    if (rec.customType === "pifi-human-input") {
      state.pendingHuman = pending(state) + 1;
      state.sawMarker = true;
    }
    const data = rec.data as { sessionFile?: unknown } | undefined;
    if (data && typeof data.sessionFile === "string" && data.sessionFile.endsWith(".jsonl")) {
      state.refs ??= [];
      if (state.refs.length < 64) state.refs.push(data.sessionFile);
    }
    feedWork(state, rec, rules);
    return null;
  }
  if (type !== "message" || !timestamp || !rec.message) return null;
  const message = rec.message;
  const role = message.role;
  const id = typeof rec.id === "string" ? rec.id : "?";

  if (role === "user") {
    const queued = pending(state);
    const origin =
      queued > 0 ? "human" : root === "extra" || state.sawMarker ? "agent" : "assumed_human";
    state.pendingHuman = Math.max(0, queued - 1);
    if (state.open) {
      if (state.open.prompts.length < MAX_PROMPTS)
        state.open.prompts.push({ at: timestamp, origin });
      state.open.lastAt = timestamp;
    } else {
      state.open = {
        key: `${id}@${timestamp}`,
        startedAt: timestamp,
        endedAt: null,
        lastAt: timestamp,
        outcome: "open",
        prompts: [{ at: timestamp, origin }],
        usage: [],
        firstCall: null,
        outputTokensLast: 0,
      };
    }
    return null;
  }

  if (role === "assistant") {
    if (!state.open) {
      const at =
        typeof message.timestamp === "number" && Number.isFinite(message.timestamp)
          ? new Date(message.timestamp).toISOString()
          : timestamp;
      state.open = {
        key: `${id}@${timestamp}`,
        startedAt: at,
        endedAt: null,
        lastAt: timestamp,
        outcome: "open",
        prompts: [{ at, origin: "agent" }],
        usage: [],
        firstCall: null,
        outputTokensLast: 0,
      };
    }
    const run = state.open;
    const u = message.usage as Record<string, unknown> | undefined;
    if (u && typeof u === "object") {
      const provider = str(message.provider, "unknown");
      const model = str(message.model, "unknown");
      const thinking = state.thinking || undefined;
      let row = run.usage.find(
        (r) => r.provider === provider && r.model === model && r.thinking === thinking,
      );
      if (!row) {
        row = {
          provider,
          model,
          calls: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          costUsd: 0,
          modelMs: 0,
          ...(thinking ? { thinking } : {}),
        };
        run.usage.push(row);
      }
      const cost = (u.cost ?? {}) as Record<string, unknown>;
      row.calls += 1;
      row.input += num(u.input);
      row.output += num(u.output);
      row.cacheRead += num(u.cacheRead);
      row.cacheWrite += num(u.cacheWrite);
      row.costUsd += typeof cost.total === "number" && cost.total > 0 ? cost.total : 0;
      row.modelMs += num(message.durationMs);
      if (!run.firstCall) {
        run.firstCall = {
          cacheRead: num(u.cacheRead),
          cacheWrite: num(u.cacheWrite),
          cacheWriteCostUsd:
            typeof cost.cacheWrite === "number" && cost.cacheWrite > 0 ? cost.cacheWrite : 0,
        };
      }
      run.outputTokensLast = num(u.output);
    }
    run.lastAt = timestamp;
    if (message.stopReason !== "toolUse") {
      run.endedAt = timestamp;
      run.outcome =
        message.stopReason === "aborted"
          ? "aborted"
          : message.stopReason === "error"
            ? "error"
            : "settled";
      state.open = null;
      return run;
    }
    return null;
  }

  if (state.open) state.open.lastAt = timestamp;
  return null;
}
