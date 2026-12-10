import type { LedgerUsage } from "@pifi/protocol";
import {
  type Iv,
  intersectIvs,
  type LoadPiece,
  loadPieces,
  mergeIvs,
  subtractIvs,
} from "./intervals.js";

/** Parameters of the derivation (`LEDGER_PARAMS_VERSION` 1). Tune here only; history is recomputed. */
export const PARAMS_V1 = {
  /** Quiet time inside a focused stretch that ends a visit. */
  idleLimitMs: 120_000,
  /** Reading allowance per output token of the reply a visit arrives to. */
  readingMsPerToken: 200,
  readingCapMs: 600_000,
  /** A visit extends this far after its last input, and this far before its first. */
  tailMs: 30_000,
  leadMs: 10_000,
  minVisitMs: 3_000,
  /** Visits closer than this form one sitting; the gap between is bridged time. */
  bridgeLimitMs: 300_000,
  /** An estimated visit starts at most this long before its prompt. */
  backfillCapMs: 300_000,
  minEstimatedMs: 15_000,
  /** A wait counts for at most this long; after it the session is parked, not waiting on you. */
  waitCapMs: 1_800_000,
  /** A wait that nobody returned to for this long is also reported as abandoned. */
  abandonAfterMs: 14 * 86_400_000,
  /** A run with no activity for this long is not running any more. */
  openRunFreshMs: 600_000,
  /** An item of plugin-declared work no end was recorded for stops counting this long after its last record. */
  openWorkMaxMs: 6 * 3_600_000,
  /** An active burst with at least this many non-scroll inputs is typing. */
  typingChunks: 3,
  webViewGraceMs: 25_000,
  clientViewGraceMs: 20_000,
  /** The prompt cache expires after this long without a call. */
  cacheGapMs: 300_000,
  /** A prompt this close to a measured visit adds no estimated visit. */
  estimatedNearMs: 60_000,
};
export type Params = typeof PARAMS_V1;

export interface DSession {
  key: string;
  hostId: string;
  sessionId: string | null;
  projectId: string | null;
  title: string;
  subagent: boolean;
}
export interface DRun {
  sessionKey: string;
  key: string;
  startMs: number;
  endMs: number | null;
  lastMs: number;
  outcome: "settled" | "aborted" | "error" | "open";
  prompts: { atMs: number; origin: "human" | "agent" | "assumed_human" }[];
  usage: LedgerUsage[];
  firstCall: { cacheRead: number; cacheWrite: number; cacheWriteCostUsd: number } | null;
  outputTokensLast: number;
}
/** Agent work a plugin declared (a background job), kept apart from the runs. */
export interface DWork {
  sessionKey: string;
  key: string;
  source: string;
  sourceLabel: string;
  label: string;
  startMs: number;
  endMs: number | null;
  lastMs: number;
}
export interface DEvidence {
  sessionKey: string | null;
  source: "terminal" | "web" | "client";
  kind: "focus" | "active" | "view";
  fromMs: number;
  toMs: number;
  inputs: number;
  scrolls: number;
  focused: boolean | null;
}
export interface DBlock {
  sessionKey: string;
  openedMs: number;
  closedMs: number | null;
}
export interface DVisit {
  id: string;
  sessionKey: string;
  from: number;
  to: number;
  confidence: "measured" | "estimated";
  endedBy: "focus_out" | "idle" | "switch" | "prompt";
  source: "terminal" | "web" | "client" | "prompt";
  inputs: number;
  /** Measured visits only; estimated visits count wholly as estimated attention. */
  classes: { composing: Iv[]; deciding: Iv[]; watching: Iv[]; reviewing: Iv[] };
}
export interface DWait {
  sessionKey: string;
  kind: "awaiting" | "blocked";
  from: number;
  to: number;
  endedBy: "visit" | "prompt" | "open" | "close";
  returnMs: number | null;
  cacheCostUsd: number;
}
export interface DSegment {
  state: "run" | "awaiting" | "blocked" | "machine" | "parked" | "work";
  from: number;
  to: number;
}
export interface Derived {
  visits: DVisit[];
  sittings: Iv[];
  bridges: { from: number; to: number; projectId: string | null }[];
  waits: DWait[];
  abandoned: { sessionKey: string; at: number }[];
  segments: Map<string, DSegment[]>;
  /** Run end after the open-run rule. */
  runEnd(run: DRun): number;
  /** Work end after the open-work rule. */
  workEnd(work: DWork): number;
  /** Per session, where agents ran: its turns and its declared work, as pieces. */
  loadBy: Map<string, LoadPiece[]>;
}
export interface DeriveInput {
  sessions: DSession[];
  runs: DRun[];
  /** Plugin-declared agent work; none when absent. */
  work?: DWork[];
  evidence: DEvidence[];
  blocks: DBlock[];
  now: number;
  params?: Params;
}

interface Pt {
  from: number;
  to: number;
  kind: "arrive" | "active" | "prompt";
  source: "terminal" | "web" | "client" | "prompt";
  inputs: number;
}

function groupBy<T>(list: readonly T[], key: (t: T) => string | null): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const t of list) {
    const k = key(t);
    if (k === null) continue;
    const a = out.get(k);
    if (a) a.push(t);
    else out.set(k, [t]);
  }
  return out;
}

export function derive(input: DeriveInput): Derived {
  const p = input.params ?? PARAMS_V1;
  const now = input.now;
  const sessions = new Map(input.sessions.map((s) => [s.key, s]));
  const runsBy = groupBy(input.runs, (r) => r.sessionKey);
  for (const list of runsBy.values()) list.sort((a, b) => a.startMs - b.startMs);
  const evBy = groupBy(input.evidence, (e) => e.sessionKey);
  const blocksBy = groupBy(input.blocks, (b) => b.sessionKey);

  const runEnd = (r: DRun): number => {
    if (r.endMs !== null) return r.endMs;
    return now - r.lastMs < p.openRunFreshMs ? now : r.lastMs;
  };
  const workEnd = (w: DWork): number =>
    Math.max(w.startMs, w.endMs ?? Math.min(now, w.lastMs + p.openWorkMaxMs));
  const workBy = groupBy(input.work ?? [], (w) => w.sessionKey);
  const workIvBy = new Map<string, Iv[]>();
  for (const [k, list] of workBy)
    workIvBy.set(k, mergeIvs(list.map((w): Iv => [w.startMs, workEnd(w)])));
  const blockIvs = (key: string): Iv[] =>
    mergeIvs(
      (blocksBy.get(key) ?? []).map((b): Iv => {
        let end = b.closedMs;
        if (end === null) {
          const run = (runsBy.get(key) ?? []).find(
            (r) => r.startMs <= b.openedMs && b.openedMs <= runEnd(r),
          );
          end = run ? runEnd(run) : now;
        }
        return [b.openedMs, Math.max(end, b.openedMs)];
      }),
    );

  const keys = new Set<string>([...runsBy.keys(), ...evBy.keys(), ...workBy.keys()]);
  const measured: DVisit[] = [];
  const humanPrompts: { key: string; t: number }[] = [];

  for (const key of keys) {
    const runs = runsBy.get(key) ?? [];
    const ev = evBy.get(key) ?? [];
    const termFocus = ev
      .filter((e) => e.source === "terminal" && e.kind === "focus")
      .sort((a, b) => a.fromMs - b.fromMs);
    const hasTerminal = termFocus.length > 0;

    const focus: Iv[] = [];
    // A focus-in nothing closed (a bridge that died) lasts until the session's last evidence and
    // one idle limit more, not for ever.
    const lastEvidence = ev.reduce((t, e) => Math.max(t, e.toMs), Number.NEGATIVE_INFINITY);
    termFocus.forEach((e, i) => {
      if (e.focused)
        focus.push([
          e.fromMs,
          termFocus[i + 1]?.fromMs ?? Math.min(now, lastEvidence + p.idleLimitMs),
        ]);
    });
    const pts: Pt[] = [];
    for (const e of termFocus) {
      if (e.focused)
        pts.push({ from: e.fromMs, to: e.fromMs, kind: "arrive", source: "terminal", inputs: 0 });
    }
    for (const e of ev) {
      if (e.kind === "view") {
        if (e.source === "web") focus.push([e.fromMs, e.toMs + p.webViewGraceMs]);
        else if (e.source === "client" && !hasTerminal)
          focus.push([e.fromMs, e.toMs + p.clientViewGraceMs]);
        else continue;
        pts.push({ from: e.fromMs, to: e.fromMs, kind: "arrive", source: e.source, inputs: 0 });
      } else if (e.kind === "active") {
        focus.push([e.fromMs, e.toMs]);
        pts.push({
          from: e.fromMs,
          to: e.toMs,
          kind: "active",
          source: e.source,
          inputs: e.inputs,
        });
      }
    }
    for (const r of runs) {
      for (const pr of r.prompts) {
        if (pr.origin === "agent") continue;
        humanPrompts.push({ key, t: pr.atMs });
        pts.push({ from: pr.atMs, to: pr.atMs, kind: "prompt", source: "prompt", inputs: 0 });
      }
    }
    const focusM = mergeIvs(focus.map(([a, b]): Iv => [a, Math.min(b, now)]));
    pts.sort((a, b) => a.from - b.from);

    let lastEnd = Number.NEGATIVE_INFINITY;
    const reading = (t: number): number => {
      let best: DRun | null = null;
      for (const r of runs) {
        const e = runEnd(r);
        if (e <= t && e > lastEnd && (!best || e > runEnd(best))) best = r;
      }
      return best ? Math.min(p.readingCapMs, p.readingMsPerToken * best.outputTokensLast) : 0;
    };

    for (const [a, b] of focusM) {
      const inside = pts.filter((pt) => pt.from >= a && pt.from <= b);
      let i = 0;
      while (i < inside.length) {
        const group = [inside[i]!];
        let gTo = inside[i]!.to;
        i++;
        while (i < inside.length) {
          const nx = inside[i]!;
          const prev = group[group.length - 1]!;
          if (nx.from - gTo <= p.idleLimitMs + reading(prev.to)) {
            group.push(nx);
            gTo = Math.max(gTo, nx.to);
            i++;
          } else break;
        }
        const first = group[0]!;
        const last = group[group.length - 1]!;
        const lead = first.kind === "arrive" ? 0 : p.leadMs;
        const tail = last.kind === "arrive" ? p.idleLimitMs + reading(last.from) : p.tailMs;
        const from = Math.max(a, first.from - lead);
        const to = Math.min(b, gTo + tail);
        if (to > from) {
          measured.push({
            id: `${key}:${from}`,
            sessionKey: key,
            from,
            to,
            confidence: "measured",
            endedBy: to === b && b < now ? "focus_out" : "idle",
            source: first.kind === "prompt" ? "prompt" : first.source,
            inputs: group.reduce((n, g) => n + g.inputs, 0),
            classes: { composing: [], deciding: [], watching: [], reviewing: [] },
          });
          lastEnd = to;
        }
      }
    }
  }

  // Estimated visits: a human prompt with no measured visit near it.
  const measuredBy = groupBy(measured, (v) => v.sessionKey);
  const ends = measured.map((v) => v.to).sort((a, b) => a - b);
  const promptTimes = humanPrompts.map((h) => h.t).sort((a, b) => a - b);
  const before = (sorted: number[], t: number): number => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid]! < t) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 ? sorted[lo - 1]! : Number.NEGATIVE_INFINITY;
  };
  const estimated: DVisit[] = [];
  for (const { key, t } of humanPrompts) {
    const near = (measuredBy.get(key) ?? []).some(
      (v) => t >= v.from - p.estimatedNearMs && t <= v.to + p.estimatedNearMs,
    );
    if (near) continue;
    const prev = Math.max(before(promptTimes, t), before(ends, t));
    const start = Math.min(Math.max(t - p.backfillCapMs, prev), t - p.minEstimatedMs);
    estimated.push({
      id: `${key}:e${t}`,
      sessionKey: key,
      from: start,
      to: t,
      confidence: "estimated",
      endedBy: "prompt",
      source: "prompt",
      inputs: 0,
      classes: { composing: [], deciding: [], watching: [], reviewing: [] },
    });
  }

  // Overlaps: a visit ends where the next visit on another session begins.
  const all = [...measured, ...estimated].sort((a, b) => a.from - b.from || a.to - b.to);
  for (let i = 0; i < all.length; i++) {
    const v = all[i]!;
    for (let j = i + 1; j < all.length && all[j]!.from < v.to; j++) {
      if (all[j]!.sessionKey !== v.sessionKey) {
        v.to = all[j]!.from;
        v.endedBy = "switch";
        break;
      }
    }
  }
  const visits = all.filter((v) =>
    v.confidence === "measured" ? v.to - v.from >= p.minVisitMs : v.to > v.from,
  );

  // Classes of a measured visit.
  const typingBy = new Map<string, Iv[]>();
  const blocksIvBy = new Map<string, Iv[]>();
  const runsIvBy = new Map<string, Iv[]>();
  for (const key of keys) {
    typingBy.set(
      key,
      mergeIvs(
        (evBy.get(key) ?? [])
          .filter((e) => e.kind === "active" && e.inputs - e.scrolls >= p.typingChunks)
          .map((e): Iv => [e.fromMs, e.toMs]),
      ),
    );
    blocksIvBy.set(key, blockIvs(key));
    runsIvBy.set(key, mergeIvs((runsBy.get(key) ?? []).map((r): Iv => [r.startMs, runEnd(r)])));
  }
  for (const v of visits) {
    if (v.confidence !== "measured") continue;
    const V: Iv[] = [[v.from, v.to]];
    const D = intersectIvs(V, blocksIvBy.get(v.sessionKey) ?? []);
    const C = subtractIvs(intersectIvs(V, typingBy.get(v.sessionKey) ?? []), D);
    const W = subtractIvs(subtractIvs(intersectIvs(V, runsIvBy.get(v.sessionKey) ?? []), D), C);
    const R = subtractIvs(subtractIvs(subtractIvs(V, D), C), W);
    v.classes = { composing: C, deciding: D, watching: W, reviewing: R };
  }

  // Sittings and bridges.
  const sittings: Iv[] = [];
  const bridges: Derived["bridges"] = [];
  let curStart = 0;
  let curEnd = 0;
  let endVisit: DVisit | null = null;
  for (const v of visits) {
    if (!endVisit) {
      curStart = v.from;
      curEnd = v.to;
      endVisit = v;
      continue;
    }
    const gap = v.from - curEnd;
    if (gap <= p.bridgeLimitMs) {
      if (gap > 0) {
        const a = sessions.get(endVisit.sessionKey)?.projectId ?? null;
        const b = sessions.get(v.sessionKey)?.projectId ?? null;
        bridges.push({ from: curEnd, to: v.from, projectId: a !== null && a === b ? a : null });
      }
      if (v.to > curEnd) {
        curEnd = v.to;
        endVisit = v;
      }
    } else {
      sittings.push([curStart, curEnd]);
      curStart = v.from;
      curEnd = v.to;
      endVisit = v;
    }
  }
  if (endVisit) sittings.push([curStart, curEnd]);

  // Waits and per-session segments.
  const waits: DWait[] = [];
  const abandoned: Derived["abandoned"] = [];
  const segments = new Map<string, DSegment[]>();
  const seg = (key: string, s: DSegment) => {
    if (s.to <= s.from) return;
    const list = segments.get(key);
    if (list) list.push(s);
    else segments.set(key, [s]);
  };
  const measuredVisits = visits.filter((v) => v.confidence === "measured");
  const mvBy = groupBy(measuredVisits, (v) => v.sessionKey);
  const loadBy = new Map<string, LoadPiece[]>();
  for (const key of keys) {
    const runs = runsBy.get(key) ?? [];
    const s = sessions.get(key);
    const bIv = blocksIvBy.get(key) ?? [];
    const workIv = workIvBy.get(key) ?? [];
    const runIv = mergeIvs(runs.map((r): Iv => [r.startMs, runEnd(r)]));
    loadBy.set(
      key,
      loadPieces(
        runIv,
        (workBy.get(key) ?? []).map((w) => ({
          from: w.startMs,
          to: workEnd(w),
          source: w.sourceLabel,
        })),
      ),
    );
    // Where the session's declared work has finished by `t`, or `t` when none was running.
    const free = (t: number): number => workIv.find(([a, b]) => a <= t && t < b)?.[1] ?? t;
    // Where the work ran and no turn did: those stretches are work, not waiting or parked.
    const carveWork = () => {
      const workOnly = subtractIvs(workIv, runIv);
      if (workOnly.length === 0) return;
      const out: DSegment[] = [];
      for (const sg of segments.get(key) ?? []) {
        if (sg.state === "machine" || sg.state === "awaiting" || sg.state === "parked") {
          for (const [a, b] of subtractIvs([[sg.from, sg.to]], workOnly))
            out.push({ state: sg.state, from: a, to: b });
        } else out.push(sg);
      }
      for (const [a, b] of workOnly) out.push({ state: "work", from: a, to: b });
      segments.set(key, out);
    };
    for (const r of runs) {
      for (const [a, b] of subtractIvs([[r.startMs, runEnd(r)]], bIv))
        seg(key, { state: "run", from: a, to: b });
    }
    if (!s || s.subagent) {
      carveWork();
      continue;
    }
    const mv = (mvBy.get(key) ?? []).sort((a, b) => a.from - b.from);
    runs.forEach((r, idx) => {
      if (r.outcome === "open") return;
      const end = runEnd(r);
      const n = runs[idx + 1];
      if (n && n.prompts[0]!.origin === "agent") {
        seg(key, { state: "machine", from: end, to: n.startMs });
        return;
      }
      // The turn is over, but declared background work may still be running: the agent is not
      // waiting on you until it has finished, and not at all if it runs to the next prompt.
      const w0 = free(end);
      if (w0 >= (n ? n.startMs : now)) return;
      const v = mv.find((x) => x.to > w0 && (!n || x.from < n.startMs));
      let wait: DWait | null = null;
      const cap = w0 + p.waitCapMs;
      const make = (trueTo: number, endedBy: DWait["endedBy"], returnMs: number | null): DWait => ({
        sessionKey: key,
        kind: "awaiting",
        from: w0,
        to: Math.min(trueTo, cap),
        endedBy,
        returnMs,
        cacheCostUsd: 0,
      });
      if (v) {
        const trueTo = Math.max(w0, v.from);
        wait = make(trueTo, "visit", trueTo - w0);
        if (wait.to < trueTo) seg(key, { state: "parked", from: wait.to, to: trueTo });
        seg(key, { state: "parked", from: v.to, to: n ? Math.max(v.to, n.startMs) : now });
      } else if (n) {
        wait = make(n.startMs, "prompt", n.startMs - w0);
        if (wait.to < n.startMs) seg(key, { state: "parked", from: wait.to, to: n.startMs });
      } else {
        wait = make(now, now - w0 <= p.waitCapMs ? "open" : "close", null);
        if (wait.to < now) seg(key, { state: "parked", from: wait.to, to: now });
        if (now - w0 > p.abandonAfterMs) abandoned.push({ sessionKey: key, at: w0 });
      }
      if (wait) {
        const fc = n?.firstCall;
        if (
          n &&
          fc &&
          (wait.endedBy === "visit" || wait.endedBy === "prompt") &&
          fc.cacheRead === 0 &&
          fc.cacheWrite > 0 &&
          n.startMs - end > p.cacheGapMs
        ) {
          wait.cacheCostUsd = fc.cacheWriteCostUsd;
        }
        waits.push(wait);
        seg(key, { state: "awaiting", from: wait.from, to: wait.to });
      }
    });
    // Blocked: a dialog was open and nobody was looking.
    const visitIv = mergeIvs(mv.map((v): Iv => [v.from, v.to]));
    for (const b of blocksBy.get(key) ?? []) {
      const [iv] = blockIvs0(b, runs, runEnd, now);
      if (!iv || iv[1] <= iv[0]) continue;
      seg(key, { state: "blocked", from: iv[0], to: iv[1] });
      const pieces = subtractIvs([[iv[0], Math.min(iv[1], iv[0] + p.waitCapMs)]], visitIv);
      const fv = mv.find((x) => x.to > iv[0] && x.from < iv[1]);
      const ret = fv ? Math.max(0, fv.from - iv[0]) : iv[1] - iv[0];
      pieces.forEach(([a, c], i) => {
        waits.push({
          sessionKey: key,
          kind: "blocked",
          from: a,
          to: c,
          endedBy: fv ? "visit" : "close",
          returnMs: i === 0 ? ret : null,
          cacheCostUsd: 0,
        });
      });
    }
    carveWork();
  }
  for (const list of segments.values()) list.sort((a, b) => a.from - b.from);
  return { visits, sittings, bridges, waits, abandoned, segments, runEnd, workEnd, loadBy };
}

/**
 * The waits return statistics (median and p90 return, the return histogram) are taken over: ones
 * that began while the owner was at the desk (inside a sitting) and took any time to return to.
 * A wait that began while they were away measures their absence, not how fast they came back,
 * and one they were already looking at when it began has no return at all.
 */
export function returnWaits<W extends Pick<DWait, "from" | "returnMs">>(
  waits: readonly W[],
  sittings: readonly Iv[],
): W[] {
  return waits.filter(
    (w) =>
      w.returnMs !== null && w.returnMs > 0 && sittings.some(([a, b]) => a <= w.from && w.from < b),
  );
}

function blockIvs0(b: DBlock, runs: DRun[], runEnd: (r: DRun) => number, now: number): Iv[] {
  let end = b.closedMs;
  if (end === null) {
    const run = runs.find((r) => r.startMs <= b.openedMs && b.openedMs <= runEnd(r));
    end = run ? runEnd(run) : now;
  }
  return [[b.openedMs, Math.max(end, b.openedMs)]];
}
