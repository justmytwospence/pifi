import { basename } from "node:path";
import {
  LEDGER_HISTOGRAM_EDGES_MS,
  LEDGER_PARAMS_VERSION,
  type LedgerLane,
  type LedgerRunFact,
  type LedgerSessionRow,
  type LedgerSessions,
  type LedgerSummary,
  type LedgerTimeline,
  type LedgerTotals,
  type LedgerWaiting,
  PiFiError,
  type Scope,
} from "@pifi/protocol";
import type { Store } from "../store.js";
import {
  type DBlock,
  type DEvidence,
  type Derived,
  type DRun,
  type DSession,
  type DVisit,
  type DWait,
  type DWork,
  derive,
  PARAMS_V1,
  returnWaits,
} from "./derive.js";
import {
  clipIvs,
  clipPieces,
  type Iv,
  lengthIvs,
  median,
  mergeIvs,
  overlapMs,
  percentile,
  pieceBackground,
  pieceWeight,
  subtractIvs,
} from "./intervals.js";
import { LedgerStore, type ResolveSession } from "./store.js";

const DAY = 86_400_000;
/** How long a build is reused after something was written. */
const BUILD_TTL_MS = 20_000;
/** How long a build is reused at all: open waits and `now` move on even when nothing is written. */
const BUILD_MAX_AGE_MS = 60_000;
const PATHS_TTL_MS = 5_000;
const MONTH_MS = 30.4375 * DAY;
const iso = (ms: number) => new Date(ms).toISOString();

export interface Built {
  sessions: Map<string, DSession>;
  runs: DRun[];
  work: DWork[];
  runsBy: Map<string, DRun[]>;
  visitsBy: Map<string, DVisit[]>;
  waitsBy: Map<string, DWait[]>;
  derived: Derived;
  rev: number;
}

/** One provider's usage: its API-equivalent cost and its tokens. */
interface Use {
  cost: number;
  tokens: number;
}
const addUse = (m: Map<string, Use>, provider: string, cost: number, tokens: number) => {
  const u = m.get(provider);
  if (u) {
    u.cost += cost;
    u.tokens += tokens;
  } else m.set(provider, { cost, tokens });
};

interface Measure {
  composing: number;
  reviewing: number;
  deciding: number;
  watching: number;
  estimated: number;
  /** Where any agent ran: turns and declared background work. */
  agentIv: Iv[];
  /** Agent time, each stretch weighted by how many agents ran at once. */
  agentMs: number;
  /** The part of agentMs that declared background work added, and its sources by name. */
  backgroundMs: number;
  backgroundBySource: Map<string, number>;
  unattendedMs: number;
  modelMs: number;
  cost: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  costByProvider: Map<string, Use>;
  runs: number;
  contended: number;
  away: number;
  visits: number;
  measuredVisits: number;
  estimatedVisits: number;
  firstAt: number;
  lastAt: number;
}

export interface Filter {
  scope: Scope | null;
  /** Project key (`unassigned` for none) when the caller narrows to one project. */
  project?: string | null;
}

const emptyTokens = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const groupKeyOf = (s: DSession) => s.projectId ?? "unassigned";

export class LedgerService {
  readonly rows: LedgerStore;
  /** Recent builds, newest last. One that covers a later request and is still current is reused. */
  private cache: { from: number; to: number; at: number; built: Built }[] = [];
  /** Checkout and workspace paths per host, for resolving a session's project from its directory. */
  private paths = new Map<string, { at: number; list: { path: string; projectId: string }[] }>();

  constructor(private readonly store: Store) {
    this.rows = new LedgerStore(store);
    // Every path that opens or closes a dialog (host report, web answer, expiry) writes it here.
    store.onInteraction((i) => this.rows.noteInteraction(i, store.now()));
  }

  resolve: ResolveSession = (hostId, cwd, sessionFile) => {
    const s = this.store.sessionByNativeFile(hostId, sessionFile);
    if (s) {
      const projectId =
        s.projectId ?? (s.workspaceId ? this.store.workspaces.get(s.workspaceId)?.projectId : null);
      if (projectId) return { sessionId: s.id, projectId };
    }
    let best: { path: string; projectId: string } | null = null;
    const consider = (path: string, projectId: string) => {
      if (
        (cwd === path || cwd.startsWith(`${path}/`)) &&
        (!best || path.length > best.path.length)
      ) {
        best = { path, projectId };
      }
    };
    for (const p of this.pathsOf(hostId)) consider(p.path, p.projectId);
    const hit = best as { path: string; projectId: string } | null;
    return { sessionId: s?.id ?? null, projectId: hit?.projectId ?? null };
  };

  /** Forget cached attribution after a verified checkout or workspace association. */
  invalidateAttribution(hostId: string): void {
    this.paths.delete(hostId);
    this.cache = [];
    this.rows.invalidateResolution();
  }

  /** Resolve a bounded page using known sessions and host-local paths, without network calls. */
  resolveKnownPaths(): void {
    this.rows.resolveUnassigned(this.resolve);
  }

  inScope(
    scope: Scope | null,
    s: { projectId: string | null; sessionId: string | null; hostId: string },
  ): boolean {
    if (!scope) return true;
    if (s.sessionId && scope.sessionIds.includes(s.sessionId)) return true;
    if (scope.mode === "pinned") return false;
    if (scope.hostIds && !scope.hostIds.includes(s.hostId)) return false;
    if (scope.projectIds === null) return true;
    return s.projectId !== null && scope.projectIds.includes(s.projectId);
  }

  scopeById(id: string | undefined): Scope | null {
    if (!id) return null;
    const scope = this.store.scopes.get(id);
    if (!scope) throw new PiFiError("invalid_request", `Unknown scope ${id}`);
    return scope;
  }

  // ---- data ---------------------------------------------------------------------------------

  /** A host's checkout and workspace paths, read at most every few seconds. */
  private pathsOf(hostId: string): { path: string; projectId: string }[] {
    const now = Date.now();
    const hit = this.paths.get(hostId);
    if (hit && now - hit.at < PATHS_TTL_MS) return hit.list;
    const list = [
      ...this.store.workspaces.list("host_id = ?", [hostId]),
      ...this.store.checkouts.list("host_id = ?", [hostId]),
    ].map((x) => ({ path: x.path, projectId: x.projectId }));
    this.paths.set(hostId, { at: now, list });
    return list;
  }

  /**
   * Everything derived for a window. Deriving is the slow part of every request, so a build is
   * kept and reused by any request it covers (a week's summary covers its days, its waits and its
   * timeline) for as long as nothing was written, and for a few seconds after a write: presence
   * reports arrive every few seconds and would otherwise force a rebuild on every request. No
   * build is reused for more than a minute, so open waits and `now` keep moving.
   */
  private build(fromMs: number, toMs: number): Built {
    this.resolveKnownPaths();
    const now = this.store.now().getTime();
    const usable = (c: (typeof this.cache)[number]) =>
      now - c.at < BUILD_MAX_AGE_MS && (c.built.rev === this.rows.rev || now - c.at < BUILD_TTL_MS);
    // A build that can no longer be reused (stale or too old) is not kept.
    this.cache = this.cache.filter(usable);
    const hit = this.cache.find((c) => c.from <= fromMs && c.to >= toMs);
    if (hit) return hit.built;
    const loaded = this.rows.load(fromMs, toMs);
    // One read for the linked PiFi sessions' titles, instead of one parsed session per row.
    const linked = new Map<
      string,
      { projectId: string | null; title: string; provenance: string }
    >();
    for (const r of this.store.db
      .prepare(
        "SELECT id, project_id, json_extract(json, '$.title') AS title, json_extract(json, '$.provenance') AS provenance FROM sessions",
      )
      .all() as {
      id: string;
      project_id: string | null;
      title: string | null;
      provenance: string | null;
    }[]) {
      linked.set(r.id, {
        projectId: r.project_id,
        title: r.title ?? "",
        provenance: r.provenance ?? "",
      });
    }
    const sessions = new Map<string, DSession>();
    const byPi = new Map<string, { startedMs: number; key: string }[]>();
    for (const r of loaded.sessions) {
      const k = `${r.host_id}:${r.native_id}`;
      const pi = r.session_id ? linked.get(r.session_id) : undefined;
      sessions.set(k, {
        key: k,
        hostId: r.host_id,
        sessionId: r.session_id,
        projectId: pi?.projectId ?? r.project_id ?? null,
        title: pi?.title || r.name || basename(r.cwd) || "Session",
        subagent: r.root === "extra" || pi?.provenance === "subagent",
      });
      if (r.session_id) {
        const list = byPi.get(r.session_id) ?? [];
        list.push({ startedMs: Date.parse(r.started_at), key: k });
        byPi.set(r.session_id, list);
      }
    }
    for (const list of byPi.values()) list.sort((a, b) => a.startedMs - b.startedMs);
    const keyFor = (piId: string | null, at: number): string | null => {
      if (!piId) return null;
      const list = byPi.get(piId);
      if (list) {
        let pick = list[0]!;
        for (const e of list) if (e.startedMs <= at) pick = e;
        return pick.key;
      }
      const synthetic = `pifi:${piId}`;
      if (!sessions.has(synthetic)) {
        const pi = this.store.sessions.get(piId);
        if (!pi) return null;
        sessions.set(synthetic, {
          key: synthetic,
          hostId: pi.hostId,
          sessionId: pi.id,
          projectId: pi.projectId,
          title: pi.title || "Session",
          subagent: pi.provenance === "subagent",
        });
      }
      return synthetic;
    };
    const runs: DRun[] = [];
    for (const r of loaded.runs) {
      const fact = JSON.parse(r.json) as LedgerRunFact;
      runs.push({
        sessionKey: `${r.host_id}:${r.native_id}`,
        key: r.run_key,
        startMs: Date.parse(fact.startedAt),
        endMs: fact.endedAt ? Date.parse(fact.endedAt) : null,
        lastMs: Date.parse(fact.lastAt),
        outcome: fact.outcome,
        prompts: fact.prompts.map((p) => ({ atMs: Date.parse(p.at), origin: p.origin })),
        usage: fact.usage,
        firstCall: fact.firstCall,
        outputTokensLast: fact.outputTokensLast,
      });
    }
    const work: DWork[] = loaded.work.map((w) => ({
      sessionKey: `${w.host_id}:${w.native_id}`,
      key: w.work_key,
      source: w.source,
      sourceLabel: w.source_label,
      label: w.label,
      startMs: Date.parse(w.started_at),
      endMs: w.ended_at ? Date.parse(w.ended_at) : null,
      lastMs: Date.parse(w.last_at),
    }));
    const evidence: DEvidence[] = loaded.evidence.map((e) => {
      const fromMs = Date.parse(e.from_at);
      return {
        sessionKey: keyFor(e.session_id, fromMs),
        source: e.source as DEvidence["source"],
        kind: e.kind as DEvidence["kind"],
        fromMs,
        toMs: Date.parse(e.to_at),
        inputs: e.inputs,
        scrolls: e.scrolls,
        focused: e.focused === null ? null : e.focused === 1,
      };
    });
    const blocks: DBlock[] = [];
    for (const b of loaded.blocks) {
      const openedMs = Date.parse(b.opened_at);
      const k = keyFor(b.session_id, openedMs);
      if (k)
        blocks.push({
          sessionKey: k,
          openedMs,
          closedMs: b.closed_at ? Date.parse(b.closed_at) : null,
        });
    }
    const derived = derive({
      sessions: [...sessions.values()],
      runs,
      work,
      evidence,
      blocks,
      now: this.store.now().getTime(),
    });
    const group = <T>(list: T[], k: (t: T) => string) => {
      const m = new Map<string, T[]>();
      for (const t of list) {
        const key2 = k(t);
        const a = m.get(key2);
        if (a) a.push(t);
        else m.set(key2, [t]);
      }
      return m;
    };
    const built: Built = {
      sessions,
      runs,
      work,
      runsBy: group(runs, (r) => r.sessionKey),
      visitsBy: group(derived.visits, (v) => v.sessionKey),
      waitsBy: group(derived.waits, (w) => w.sessionKey),
      derived,
      rev: this.rows.rev,
    };
    this.cache = [
      ...this.cache.filter((c) => !(c.from >= fromMs && c.to <= toMs)).slice(-5),
      { from: fromMs, to: toMs, at: now, built },
    ];
    return built;
  }

  private filterFn(f: Filter): (s: DSession) => boolean {
    return (s) => {
      if (!this.inScope(f.scope, s)) return false;
      if (f.project !== undefined && f.project !== null) {
        return (s.projectId ?? "unassigned") === f.project;
      }
      return true;
    };
  }

  // ---- measures -----------------------------------------------------------------------------

  private measure(b: Built, key: string, from: number, to: number): Measure {
    const m: Measure = {
      composing: 0,
      reviewing: 0,
      deciding: 0,
      watching: 0,
      estimated: 0,
      agentIv: [],
      agentMs: 0,
      backgroundMs: 0,
      backgroundBySource: new Map(),
      unattendedMs: 0,
      modelMs: 0,
      cost: 0,
      tokens: emptyTokens(),
      costByProvider: new Map(),
      runs: 0,
      contended: 0,
      away: 0,
      visits: 0,
      measuredVisits: 0,
      estimatedVisits: 0,
      firstAt: Number.POSITIVE_INFINITY,
      lastAt: 0,
    };
    const visits = b.visitsBy.get(key) ?? [];
    for (const v of visits) {
      if (v.to <= from || v.from >= to) continue;
      if (v.from >= from) {
        m.visits++;
        if (v.confidence === "measured") m.measuredVisits++;
        else m.estimatedVisits++;
      }
      m.firstAt = Math.min(m.firstAt, Math.max(v.from, from));
      m.lastAt = Math.max(m.lastAt, Math.min(v.to, to));
      if (v.confidence === "estimated") {
        m.estimated += Math.min(v.to, to) - Math.max(v.from, from);
      } else {
        m.composing += lengthIvs(clipIvs(v.classes.composing, from, to));
        m.reviewing += lengthIvs(clipIvs(v.classes.reviewing, from, to));
        m.deciding += lengthIvs(clipIvs(v.classes.deciding, from, to));
        m.watching += lengthIvs(clipIvs(v.classes.watching, from, to));
      }
    }
    for (const r of b.runsBy.get(key) ?? []) {
      const end = b.derived.runEnd(r);
      if (r.startMs >= from && r.startMs < to) {
        m.runs++;
        for (const u of r.usage) {
          m.modelMs += u.modelMs;
          m.cost += u.costUsd;
          m.tokens.input += u.input;
          m.tokens.output += u.output;
          m.tokens.cacheRead += u.cacheRead;
          m.tokens.cacheWrite += u.cacheWrite;
          addUse(
            m.costByProvider,
            u.provider,
            u.costUsd,
            u.input + u.output + u.cacheRead + u.cacheWrite,
          );
        }
        m.firstAt = Math.min(m.firstAt, r.startMs);
        m.lastAt = Math.max(m.lastAt, Math.min(end, to));
      }
    }
    const visitIv = mergeIvs(visits.map((v): Iv => [v.from, v.to]));
    const pieces = clipPieces(b.derived.loadBy.get(key) ?? [], from, to);
    m.agentIv = mergeIvs(pieces.map((p): Iv => [p.from, p.to]));
    for (const piece of pieces) {
      const len = piece.to - piece.from;
      const weight = pieceWeight(piece);
      m.agentMs += len * weight;
      m.unattendedMs += lengthIvs(subtractIvs([[piece.from, piece.to]], visitIv)) * weight;
      for (const [src, ms] of Object.entries(pieceBackground(piece, len))) {
        m.backgroundMs += ms;
        m.backgroundBySource.set(src, (m.backgroundBySource.get(src) ?? 0) + ms);
      }
      m.firstAt = Math.min(m.firstAt, piece.from);
      m.lastAt = Math.max(m.lastAt, piece.to);
    }
    for (const w of b.waitsBy.get(key) ?? []) {
      const a = Math.max(w.from, from);
      const c = Math.min(w.to, to);
      if (c <= a) continue;
      const con = overlapMs(b.derived.sittings, a, c);
      m.contended += con;
      m.away += c - a - con;
    }
    return m;
  }

  private totalsOf(
    parts: { s: DSession; m: Measure }[],
    bridged: number,
    sub: (use: Map<string, Use>) => number,
  ): LedgerTotals {
    const t: LedgerTotals = {
      attentionMs: 0,
      estimatedAttentionMs: 0,
      bridgedMs: bridged,
      watchingMs: 0,
      agentMs: 0,
      agentWallMs: 0,
      modelMs: 0,
      unattendedAgentMs: 0,
      contendedWaitMs: 0,
      awayWaitMs: 0,
      apiCostUsd: 0,
      subscriptionCostUsd: 0,
      tokens: emptyTokens(),
      runs: 0,
      sessions: 0,
      backgroundAgentMs: 0,
      backgroundAgentMsBySource: {},
    };
    const bySource = new Map<string, number>();
    const ivs: Iv[] = [];
    const cost = new Map<string, Use>();
    for (const { m } of parts) {
      t.attentionMs += m.composing + m.reviewing + m.deciding;
      t.estimatedAttentionMs += m.estimated;
      t.watchingMs += m.watching;
      t.agentMs += m.agentMs;
      t.backgroundAgentMs! += m.backgroundMs;
      for (const [src, ms] of m.backgroundBySource)
        bySource.set(src, (bySource.get(src) ?? 0) + ms);
      t.modelMs += m.modelMs;
      t.unattendedAgentMs += m.unattendedMs;
      t.contendedWaitMs += m.contended;
      t.awayWaitMs += m.away;
      t.apiCostUsd += m.cost;
      t.runs += m.runs;
      t.tokens.input += m.tokens.input;
      t.tokens.output += m.tokens.output;
      t.tokens.cacheRead += m.tokens.cacheRead;
      t.tokens.cacheWrite += m.tokens.cacheWrite;
      ivs.push(...m.agentIv);
      for (const [p, u] of m.costByProvider) addUse(cost, p, u.cost, u.tokens);
      t.sessions++;
    }
    t.agentWallMs = lengthIvs(mergeIvs(ivs));
    t.backgroundAgentMs = Math.round(t.backgroundAgentMs!);
    t.backgroundAgentMsBySource = Object.fromEntries(
      [...bySource].map(([k, v]) => [k, Math.round(v)]),
    );
    t.subscriptionCostUsd = sub(cost);
    return t;
  }

  /**
   * The plan fee of a range, split by usage. A provider's fee is divided by API-equivalent cost;
   * a provider Pi has no prices for (every call costs 0) is divided by tokens instead.
   */
  private subscriptionFn(b: Built, from: number, to: number) {
    const fees = this.rows.getPlanFees();
    const denom = new Map<string, Use>();
    for (const r of b.runs) {
      if (r.startMs < from || r.startMs >= to) continue;
      for (const u of r.usage) {
        addUse(denom, u.provider, u.costUsd, u.input + u.output + u.cacheRead + u.cacheWrite);
      }
    }
    const period = (p: string) => ((fees[p] ?? 0) * (to - from)) / MONTH_MS;
    return {
      fees,
      period,
      allocate: (use: Map<string, Use>) => {
        let n = 0;
        for (const [p, u] of use) {
          const d = denom.get(p);
          if (!fees[p] || !d) continue;
          if (d.cost > 0) n += (period(p) * u.cost) / d.cost;
          else if (d.tokens > 0) n += (period(p) * u.tokens) / d.tokens;
        }
        return n;
      },
    };
  }

  private parts(b: Built, filter: (s: DSession) => boolean, from: number, to: number) {
    const out: { s: DSession; m: Measure }[] = [];
    for (const s of b.sessions.values()) {
      if (!filter(s)) continue;
      const m = this.measure(b, s.key, from, to);
      if (
        m.runs > 0 ||
        m.agentMs > 0 ||
        m.visits > 0 ||
        m.composing + m.reviewing + m.deciding + m.estimated + m.watching > 0 ||
        m.contended + m.away > 0
      ) {
        out.push({ s, m });
      }
    }
    return out;
  }

  private bridgedMs(
    b: Built,
    from: number,
    to: number,
    ok: (projectId: string | null) => boolean,
  ): number {
    let n = 0;
    for (const br of b.derived.bridges) {
      if (!ok(br.projectId)) continue;
      n += Math.max(0, Math.min(br.to, to) - Math.max(br.from, from));
    }
    return n;
  }

  // ---- queries ------------------------------------------------------------------------------

  summary(q: { bounds: number[]; scopeId?: string; project?: string }): LedgerSummary {
    const from = q.bounds[0]!;
    const to = q.bounds[q.bounds.length - 1]!;
    const span = to - from;
    const b = this.build(from - span, to);
    const scope = this.scopeById(q.scopeId);
    const filter = this.filterFn({ scope, project: q.project ?? null });
    const sub = this.subscriptionFn(b, from, to);
    const parts = this.parts(b, filter, from, to);
    const bridgeOk = (p: string | null) =>
      this.inScope(scope, { projectId: p, sessionId: null, hostId: "" }) ||
      (scope?.hostIds ? false : p === null);
    const totals = this.totalsOf(parts, this.bridgedMs(b, from, to, bridgeOk), sub.allocate);

    const prevSub = this.subscriptionFn(b, from - span, from);
    const prevParts = this.parts(b, filter, from - span, from);
    const previous = this.totalsOf(
      prevParts,
      this.bridgedMs(b, from - span, from, bridgeOk),
      prevSub.allocate,
    );

    const byGroup = new Map<string, { s: DSession; m: Measure }[]>();
    for (const p of parts) {
      const k = groupKeyOf(p.s);
      const a = byGroup.get(k);
      if (a) a.push(p);
      else byGroup.set(k, [p]);
    }
    const groups = [...byGroup.entries()]
      .map(([key, list]) => ({
        key,
        totals: this.totalsOf(
          list,
          this.bridgedMs(b, from, to, (p) => (p ?? "unassigned") === key),
          sub.allocate,
        ),
      }))
      .sort(
        (x, y) =>
          y.totals.attentionMs +
          y.totals.estimatedAttentionMs -
          (x.totals.attentionMs + x.totals.estimatedAttentionMs),
      );

    // Buckets.
    const bounds = q.bounds;
    const n = bounds.length - 1;
    const buckets: LedgerSummary["buckets"] = Array.from({ length: n }, (_, i) => ({
      from: iso(bounds[i]!),
      to: iso(bounds[i + 1]!),
      attentionMs: {} as Record<string, number>,
      estimatedAttentionMs: {} as Record<string, number>,
      agentMs: 0,
      agentMsByGroup: {} as Record<string, number>,
      agentWallMs: 0,
      agentWallMsByGroup: {} as Record<string, number>,
      backgroundAgentMs: 0,
      contendedWaitMs: 0,
      apiCostUsd: 0,
      costByModel: {} as Record<string, number>,
      costByEffort: {} as Record<string, number>,
      costByGroup: {} as Record<string, number>,
      tokens: emptyTokens(),
      tokensByGroup: {} as Record<string, number>,
      tokensByModel: {} as Record<string, number>,
    }));
    // Run intervals per bucket and per project in it, merged into wall-clock below.
    const runIvs: Map<string, Iv[]>[] = Array.from({ length: n }, () => new Map());
    const idx = (t: number): number => {
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (bounds[mid]! <= t) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    const keep = new Set(parts.map((p) => p.s.key));
    for (const { s } of parts) {
      const g = groupKeyOf(s);
      for (const v of b.visitsBy.get(s.key) ?? []) {
        if (v.to <= from || v.from >= to) continue;
        const att: Iv[] =
          v.confidence === "estimated"
            ? [[v.from, v.to]]
            : [...v.classes.composing, ...v.classes.reviewing, ...v.classes.deciding];
        for (let i = idx(Math.max(v.from, from)); i <= idx(Math.min(v.to, to) - 1); i++) {
          const len = lengthIvs(clipIvs(att, bounds[i]!, bounds[i + 1]!));
          if (len <= 0) continue;
          const rec =
            v.confidence === "estimated"
              ? buckets[i]!.estimatedAttentionMs
              : buckets[i]!.attentionMs;
          rec[g] = (rec[g] ?? 0) + len;
        }
      }
      // Agent time: each stretch of the session's load, weighted by how many agents ran at once.
      for (const piece of clipPieces(b.derived.loadBy.get(s.key) ?? [], from, to)) {
        const weight = pieceWeight(piece);
        for (let i = idx(piece.from); i <= idx(piece.to - 1); i++) {
          const lo = Math.max(piece.from, bounds[i]!);
          const hi = Math.min(piece.to, bounds[i + 1]!);
          if (hi <= lo) continue;
          const bk = buckets[i]!;
          bk.agentMs += (hi - lo) * weight;
          bk.agentMsByGroup[g] = (bk.agentMsByGroup[g] ?? 0) + (hi - lo) * weight;
          for (const ms of Object.values(pieceBackground(piece, hi - lo)))
            bk.backgroundAgentMs = (bk.backgroundAgentMs ?? 0) + ms;
          const ivs = runIvs[i]!.get(g) ?? [];
          ivs.push([lo, hi]);
          runIvs[i]!.set(g, ivs);
        }
      }
      for (const r of b.runsBy.get(s.key) ?? []) {
        if (r.startMs >= from && r.startMs < to) {
          const bk = buckets[idx(r.startMs)]!;
          for (const u of r.usage) {
            bk.apiCostUsd += u.costUsd;
            const mk = `${u.provider}/${u.model}`;
            bk.costByModel[mk] = (bk.costByModel[mk] ?? 0) + u.costUsd;
            const ek = u.thinking ?? "unknown";
            bk.costByEffort![ek] = (bk.costByEffort![ek] ?? 0) + u.costUsd;
            bk.costByGroup![g] = (bk.costByGroup![g] ?? 0) + u.costUsd;
            bk.tokens!.input += u.input;
            bk.tokens!.output += u.output;
            bk.tokens!.cacheRead += u.cacheRead;
            bk.tokens!.cacheWrite += u.cacheWrite;
            const n = u.input + u.output + u.cacheRead + u.cacheWrite;
            bk.tokensByGroup![g] = (bk.tokensByGroup![g] ?? 0) + n;
            bk.tokensByModel![mk] = (bk.tokensByModel![mk] ?? 0) + n;
          }
        }
      }
    }
    for (const { s } of parts) {
      for (const w of b.waitsBy.get(s.key) ?? []) {
        if (w.to <= from || w.from >= to) continue;
        for (let i = idx(Math.max(w.from, from)); i <= idx(Math.min(w.to, to) - 1); i++) {
          buckets[i]!.contendedWaitMs += overlapMs(
            b.derived.sittings,
            Math.max(w.from, bounds[i]!),
            Math.min(w.to, bounds[i + 1]!),
          );
        }
      }
    }
    for (const bk of buckets) {
      bk.contendedWaitMs = Math.round(bk.contendedWaitMs);
      bk.backgroundAgentMs = Math.round(bk.backgroundAgentMs ?? 0);
    }
    runIvs.forEach((byGroup, i) => {
      const bk = buckets[i]!;
      const all: Iv[] = [];
      for (const [g, ivs] of byGroup) {
        const merged = mergeIvs(ivs);
        bk.agentWallMsByGroup![g] = lengthIvs(merged);
        // A loop, not a spread: a bucket can hold more runs than a call's arguments allow.
        for (const iv of merged) all.push(iv);
      }
      bk.agentWallMs = lengthIvs(mergeIvs(all));
    });

    const mix = { composingMs: 0, reviewingMs: 0, decidingMs: 0, watchingMs: 0, estimatedMs: 0 };
    for (const { m } of parts) {
      mix.composingMs += m.composing;
      mix.reviewingMs += m.reviewing;
      mix.decidingMs += m.deciding;
      mix.watchingMs += m.watching;
      mix.estimatedMs += m.estimated;
    }
    const inRange = b.derived.sittings.filter(([a]) => a >= from && a < to);
    const fv = b.derived.visits.filter((v) => {
      const s = b.sessions.get(v.sessionKey);
      return s && filter(s) && v.from >= from && v.from < to;
    });
    const allVisits = b.derived.visits;
    let switches = 0;
    for (let i = 0; i + 1 < allVisits.length; i++) {
      const x = allVisits[i]!;
      const y = allVisits[i + 1]!;
      if (
        x.from >= from &&
        x.from < to &&
        x.sessionKey !== y.sessionKey &&
        y.from - x.to <= PARAMS_V1.bridgeLimitMs
      )
        switches++;
    }
    const sittingHours = overlapSum(b.derived.sittings, from, to) / 3_600_000;

    const models = new Map<string, LedgerSummary["models"][number]>();
    const efforts = new Map<string, NonNullable<LedgerSummary["modelEfforts"]>[number]>();
    for (const r of b.runs) {
      if (r.startMs < from || r.startMs >= to || !keep.has(r.sessionKey)) continue;
      for (const u of r.usage) {
        const k = `${u.provider}/${u.model}`;
        const e = models.get(k) ?? {
          provider: u.provider,
          model: u.model,
          apiCostUsd: 0,
          tokens: emptyTokens(),
        };
        e.apiCostUsd += u.costUsd;
        e.tokens.input += u.input;
        e.tokens.output += u.output;
        e.tokens.cacheRead += u.cacheRead;
        e.tokens.cacheWrite += u.cacheWrite;
        models.set(k, e);
        const thinking = u.thinking ?? "unknown";
        const ek = `${k}|${thinking}`;
        const f = efforts.get(ek) ?? {
          provider: u.provider,
          model: u.model,
          thinking,
          apiCostUsd: 0,
          calls: 0,
          tokens: emptyTokens(),
        };
        f.apiCostUsd += u.costUsd;
        f.calls += u.calls;
        f.tokens.input += u.input;
        f.tokens.output += u.output;
        f.tokens.cacheRead += u.cacheRead;
        f.tokens.cacheWrite += u.cacheWrite;
        efforts.set(ek, f);
      }
    }
    const providerUse = new Map<string, Use>();
    for (const m of models.values()) {
      const t = m.tokens;
      addUse(
        providerUse,
        m.provider,
        m.apiCostUsd,
        t.input + t.output + t.cacheRead + t.cacheWrite,
      );
    }

    return {
      paramsVersion: LEDGER_PARAMS_VERSION,
      generatedAt: this.store.nowIso(),
      coverage: {
        reportingHostIds: this.rows.reportingHostIds(),
        measuredVisits: fv.filter((v) => v.confidence === "measured").length,
        estimatedVisits: fv.filter((v) => v.confidence === "estimated").length,
      },
      totals,
      previous,
      groups,
      buckets,
      mix,
      sittings: {
        count: inRange.length,
        medianMs: Math.round(median(inRange.map(([a, c]) => c - a))),
      },
      visits: {
        count: fv.length,
        medianMs: Math.round(median(fv.map((v) => v.to - v.from))),
        sessions: new Set(fv.map((v) => v.sessionKey)).size,
      },
      switchesPerHour: sittingHours > 0 ? switches / sittingHours : 0,
      models: [...models.values()].sort((x, y) => y.apiCostUsd - x.apiCostUsd),
      modelEfforts: [...efforts.values()].sort((x, y) => y.apiCostUsd - x.apiCostUsd),
      subscription: Object.entries(sub.fees)
        .filter(([, fee]) => fee > 0)
        .map(([provider, fee]) => ({
          provider,
          monthlyFeeUsd: fee,
          periodFeeUsd: sub.period(provider),
          allocatedUsd: sub.allocate(
            new Map([[provider, providerUse.get(provider) ?? { cost: 0, tokens: 0 }]]),
          ),
        })),
    };
  }

  timeline(q: { from: number; to: number; scopeId?: string }): LedgerTimeline {
    if (q.to - q.from > 8 * DAY)
      throw new PiFiError("invalid_request", "Range is longer than 8 days");
    const b = this.build(q.from, q.to);
    const scope = this.scopeById(q.scopeId);
    const filter = this.filterFn({ scope });
    const visits = b.derived.visits.filter((v) => {
      const s = b.sessions.get(v.sessionKey);
      return s && filter(s) && v.to > q.from && v.from < q.to;
    });
    const lanes: LedgerLane[] = [];
    for (const s of b.sessions.values()) {
      if (!filter(s)) continue;
      const segs = (b.derived.segments.get(s.key) ?? [])
        // Parked time is the absence of anything; clients draw nothing for it.
        .filter((x) => x.state !== "parked" && x.to > q.from && x.from < q.to)
        .map((x) => ({
          state: x.state,
          from: iso(Math.max(x.from, q.from)),
          to: iso(Math.min(x.to, q.to)),
        }));
      const lv = visits.filter((v) => v.sessionKey === s.key);
      if (segs.length === 0 && lv.length === 0) continue;
      const m = this.measure(b, s.key, q.from, q.to);
      lanes.push({
        sessionKey: s.key,
        sessionId: s.sessionId,
        title: s.title,
        projectId: s.projectId,
        hostId: s.hostId,
        subagent: s.subagent,
        segments: segs,
        load: clipPieces(b.derived.loadBy.get(s.key) ?? [], q.from, q.to).map((x) => ({
          from: iso(x.from),
          to: iso(x.to),
          agents: pieceWeight(x),
          background: pieceWeight(x) - x.run,
        })),
        attentionMs: Math.round(m.composing + m.reviewing + m.deciding + m.estimated),
        agentMs: Math.round(m.agentMs),
        contendedWaitMs: Math.round(m.contended),
        apiCostUsd: m.cost,
        runs: m.runs,
        visits: lv.length,
      });
    }
    const first = (l: LedgerLane) =>
      l.segments.find((x) => x.state !== "parked")?.from ?? l.segments[0]?.from ?? "";
    lanes.sort((x, y) => first(x).localeCompare(first(y)));
    return {
      from: iso(q.from),
      to: iso(q.to),
      sittings: b.derived.sittings
        .filter(([a, c]) => c > q.from && a < q.to)
        .map(([a, c]) => ({ from: iso(a), to: iso(c) })),
      bridges: b.derived.bridges
        .filter((x) => x.to > q.from && x.from < q.to)
        .map((x) => ({ from: iso(x.from), to: iso(x.to), projectId: x.projectId })),
      visits: visits.map((v) => ({
        id: v.id,
        sessionKey: v.sessionKey,
        from: iso(v.from),
        to: iso(v.to),
        confidence: v.confidence,
        endedBy: v.endedBy,
        source: v.source,
        composingMs: lengthIvs(v.classes.composing),
        reviewingMs: v.confidence === "estimated" ? v.to - v.from : lengthIvs(v.classes.reviewing),
        decidingMs: lengthIvs(v.classes.deciding),
        watchingMs: lengthIvs(v.classes.watching),
        inputs: v.inputs,
      })),
      lanes,
    };
  }

  sessions(q: { from: number; to: number; scopeId?: string; project?: string }): LedgerSessions {
    const b = this.build(q.from - (q.to - q.from), q.to);
    const scope = this.scopeById(q.scopeId);
    const filter = this.filterFn({ scope, project: q.project ?? null });
    const rows: LedgerSessionRow[] = [];
    for (const { s, m } of this.parts(b, filter, q.from, q.to)) {
      rows.push({
        sessionKey: s.key,
        sessionId: s.sessionId,
        title: s.title,
        projectId: s.projectId,
        hostId: s.hostId,
        subagent: s.subagent,
        visits: m.visits,
        attentionMs: Math.round(m.composing + m.reviewing + m.deciding),
        estimatedAttentionMs: Math.round(m.estimated),
        agentMs: Math.round(m.agentMs),
        backgroundAgentMs: Math.round(m.backgroundMs),
        backgroundAgentMsBySource: Object.fromEntries(
          [...m.backgroundBySource].map(([k, v]) => [k, Math.round(v)]),
        ),
        contendedWaitMs: Math.round(m.contended),
        awayWaitMs: Math.round(m.away),
        apiCostUsd: m.cost,
        tokens: { ...m.tokens },
        firstAt: iso(Number.isFinite(m.firstAt) ? m.firstAt : q.from),
        lastAt: iso(m.lastAt || q.from),
      });
    }
    rows.sort((x, y) => y.lastAt.localeCompare(x.lastAt));
    return { sessions: rows.slice(0, 500) };
  }

  waiting(q: { bounds: number[]; scopeId?: string; project?: string }): LedgerWaiting {
    const bounds = q.bounds;
    const from = bounds[0]!;
    const to = bounds[bounds.length - 1]!;
    // The window a summary of this range builds, so the two share one build.
    const b = this.build(from - (to - from), to);
    const scope = this.scopeById(q.scopeId);
    const filter = this.filterFn({ scope, project: q.project ?? null });
    const ws = b.derived.waits.filter((w) => {
      const s = b.sessions.get(w.sessionKey);
      return s && filter(s) && w.to > from && w.from < to;
    });
    const sittings = b.derived.sittings;
    let contended = 0;
    let away = 0;
    const clipped = ws.map((w) => {
      const a = Math.max(w.from, from);
      const c = Math.min(w.to, to);
      const con = overlapMs(sittings, a, c);
      contended += con;
      away += c - a - con;
      return { w, a, c, con };
    });
    const started = ws.filter((w) => w.from >= from && w.from < to);
    // Return statistics: waits that began inside a sitting and took any time to come back to.
    const returned = returnWaits(started, sittings);
    const awaitingReturns = returned.filter((w) => w.kind === "awaiting").map((w) => w.returnMs!);
    const blockedReturns = started
      .filter((w) => w.kind === "blocked" && w.returnMs !== null)
      .map((w) => w.returnMs!);
    const parts = this.parts(b, filter, from, to);
    const agentMs = parts.reduce((n, p) => n + p.m.agentMs, 0);
    const cacheWaits = started.filter((w) => w.cacheCostUsd > 0);

    // Queue depth.
    const events: [number, number][] = [];
    for (const { a, c } of clipped) {
      if (c > a) {
        events.push([a, 1], [c, -1]);
      }
    }
    events.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const queue: LedgerWaiting["queue"] = [];
    let depth = 0;
    const steps: [number, number][] = [];
    for (const [t, d] of events) {
      depth += d;
      steps.push([t, depth]);
    }
    if (to - from <= 36 * 3_600_000) {
      queue.push({ at: iso(from), depth: 0 });
      for (const [t, d] of steps) queue.push({ at: iso(t), depth: d });
    }
    const buckets: LedgerWaiting["buckets"] = [];
    for (let i = 0; i + 1 < bounds.length; i++) {
      const a = bounds[i]!;
      const c = bounds[i + 1]!;
      let con = 0;
      let aw = 0;
      for (const x of clipped) {
        const lo = Math.max(x.a, a);
        const hi = Math.min(x.c, c);
        if (hi <= lo) continue;
        const k = overlapMs(sittings, lo, hi);
        con += k;
        aw += hi - lo - k;
      }
      let cur = 0;
      for (const [t, d] of events) {
        if (t >= a) break;
        cur += d;
      }
      let max = cur;
      for (const [t, d] of events) {
        if (t < a) continue;
        if (t >= c) break;
        cur += d;
        max = Math.max(max, cur);
      }
      buckets.push({
        from: iso(a),
        to: iso(c),
        contendedMs: Math.round(con),
        awayMs: Math.round(aw),
        maxDepth: max,
      });
    }

    const edges = LEDGER_HISTOGRAM_EDGES_MS;
    const blockedH = new Array<number>(edges.length + 1).fill(0);
    const awaitingH = new Array<number>(edges.length + 1).fill(0);
    for (const w of returned) {
      let k = edges.findIndex((e) => w.returnMs! < e);
      if (k < 0) k = edges.length;
      (w.kind === "blocked" ? blockedH : awaitingH)[k]!++;
    }

    // Displacement by project.
    const keyOf = (sk: string) => b.sessions.get(sk)?.projectId ?? "unassigned";
    const perKey = new Map<string, number>();
    for (const x of clipped)
      perKey.set(keyOf(x.w.sessionKey), (perKey.get(keyOf(x.w.sessionKey)) ?? 0) + x.con);
    const keys = [...perKey.entries()]
      .sort((x, y) => y[1] - x[1])
      .slice(0, 8)
      .map(([k]) => k);
    const pos = new Map(keys.map((k, i) => [k, i]));
    const matrix = keys.map(() => keys.map(() => 0));
    const between = keys.map(() => 0);
    const visitsSorted = b.derived.visits;
    for (const x of clipped) {
      const i = pos.get(keyOf(x.w.sessionKey));
      if (i === undefined || x.con <= 0) continue;
      let seen = 0;
      for (const v of visitsSorted) {
        if (v.from >= x.c) break;
        if (v.to <= x.a) continue;
        const ov = Math.min(v.to, x.c) - Math.max(v.from, x.a);
        if (ov <= 0) continue;
        seen += ov;
        const j = pos.get(keyOf(v.sessionKey));
        if (j !== undefined) matrix[i]![j]! += ov;
      }
      between[i]! += Math.max(0, x.con - seen);
    }

    return {
      totals: {
        contendedMs: Math.round(contended),
        awayMs: Math.round(away),
        medianReturnMs: Math.round(median(awaitingReturns)),
        p90ReturnMs: Math.round(percentile(awaitingReturns, 0.9)),
        medianBlockedMs: Math.round(median(blockedReturns)),
        utilization: agentMs + contended > 0 ? agentMs / (agentMs + contended) : 1,
        cacheCostUsd: cacheWaits.reduce((n, w) => n + w.cacheCostUsd, 0),
        cacheReturns: cacheWaits.length,
        abandoned: b.derived.abandoned.filter(
          (x) => x.at >= from && x.at < to && filter(b.sessions.get(x.sessionKey)!),
        ).length,
        open: ws.filter((w) => w.endedBy === "open").length,
      },
      queue,
      buckets,
      histogram: { edgesMs: [...edges], blocked: blockedH, awaiting: awaitingH },
      displacement: {
        keys,
        matrix: matrix.map((r) => r.map(Math.round)),
        between: between.map(Math.round),
      },
    };
  }
}

function overlapSum(a: readonly Iv[], from: number, to: number): number {
  return overlapMs(a, from, to);
}
