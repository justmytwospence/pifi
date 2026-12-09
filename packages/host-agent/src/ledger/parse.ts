import type { LedgerRunFact } from "@pifi/protocol";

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
    const closed = feed(state, rec, root);
    if (closed) out.push(closed);
    return out;
  } catch {
    return [];
  }
}

function feed(state: FileState, rec: Rec, root: "sessions" | "extra"): LedgerRunFact | null {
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
