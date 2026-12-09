import type { LedgerTimeline, LedgerVisit } from "@pifi/protocol";

/** The Timeline's data, parsed once to millisecond intervals so every slice is cheap. */
export type Iv = [number, number];

export interface Visit {
  id: string;
  laneKey: string;
  projectKey: string;
  from: number;
  to: number;
  estimated: boolean;
  /** Share of the visit that counts as attention (watching does not). */
  attentionShare: number;
  raw: LedgerVisit;
}

export interface Lane {
  key: string;
  title: string;
  projectKey: string;
  hostId: string;
  sessionId: string | null;
  subagent: boolean;
  runs: Iv[];
  waits: Iv[];
  blocks: Iv[];
  machine: Iv[];
  visits: Visit[];
  /** Sessions merged into this lane (1 for a session lane). */
  sessions: number;
}

export interface Model {
  from: number;
  to: number;
  lanes: Lane[];
  visits: Visit[];
  sittings: Iv[];
  bridges: { from: number; to: number; projectKey: string | null }[];
}

export const HOUR = 3_600_000;

export function mergeIvs(list: Iv[]): Iv[] {
  const sorted = list.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Iv[] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Length of `ivs` inside [from, to). */
export function overlap(ivs: Iv[], from: number, to: number): number {
  let n = 0;
  for (const [a, b] of ivs) {
    const lo = Math.max(a, from);
    const hi = Math.min(b, to);
    if (hi > lo) n += hi - lo;
  }
  return n;
}

/** Length of the intersection of two merged interval lists. */
export function overlapBoth(a: Iv[], b: Iv[], from: number, to: number): number {
  let n = 0;
  for (const [x, y] of a) n += overlap(b, Math.max(x, from), Math.min(y, to));
  return n;
}

const hits = (ivs: Iv[], from: number, to: number) => ivs.some(([a, b]) => b > from && a < to);

export function buildModel(data: LedgerTimeline): Model {
  const lanes = new Map<string, Lane>();
  for (const l of data.lanes) {
    const lane: Lane = {
      key: l.sessionKey,
      title: l.title,
      projectKey: l.projectId ?? "unassigned",
      hostId: l.hostId,
      sessionId: l.sessionId,
      subagent: l.subagent,
      runs: [],
      waits: [],
      blocks: [],
      machine: [],
      visits: [],
      sessions: 1,
    };
    for (const s of l.segments) {
      const iv: Iv = [Date.parse(s.from), Date.parse(s.to)];
      if (s.state === "run") lane.runs.push(iv);
      else if (s.state === "awaiting") lane.waits.push(iv);
      else if (s.state === "blocked") lane.blocks.push(iv);
      else if (s.state === "machine") lane.machine.push(iv);
    }
    lanes.set(lane.key, lane);
  }
  const visits: Visit[] = [];
  for (const v of data.visits) {
    const lane = lanes.get(v.sessionKey);
    if (!lane) continue;
    const from = Date.parse(v.from);
    const to = Date.parse(v.to);
    const estimated = v.confidence === "estimated";
    const counted = v.composingMs + v.reviewingMs + v.decidingMs;
    const visit: Visit = {
      id: v.id,
      laneKey: lane.key,
      projectKey: lane.projectKey,
      from,
      to,
      estimated,
      attentionShare: estimated || to <= from ? 1 : Math.min(1, counted / (to - from)),
      raw: v,
    };
    visits.push(visit);
    lane.visits.push(visit);
  }
  visits.sort((a, b) => a.from - b.from);
  return {
    from: Date.parse(data.from),
    to: Date.parse(data.to),
    lanes: [...lanes.values()],
    visits,
    sittings: data.sittings.map((s): Iv => [Date.parse(s.from), Date.parse(s.to)]),
    bridges: data.bridges.map((b) => ({
      from: Date.parse(b.from),
      to: Date.parse(b.to),
      projectKey: b.projectId,
    })),
  };
}

export interface Slice {
  project: string | null;
  subagents: boolean;
  onlyVisited: boolean;
}

/** The lanes with anything to show in [from, to), after the filters. */
export function lanesIn(m: Model, from: number, to: number, slice: Slice): Lane[] {
  return m.lanes.filter((l) => {
    if (!slice.subagents && l.subagent) return false;
    if (slice.project && l.projectKey !== slice.project) return false;
    const visited = l.visits.some((v) => v.to > from && v.from < to);
    if (slice.onlyVisited) return visited;
    return visited || hits(l.runs, from, to) || hits(l.waits, from, to) || hits(l.blocks, from, to);
  });
}

/** One lane per project: its sessions' runs and waits merged. */
export function projectLanes(lanes: Lane[], label: (key: string) => string): Lane[] {
  const by = new Map<string, Lane>();
  for (const l of lanes) {
    let p = by.get(l.projectKey);
    if (!p) {
      p = {
        key: `project:${l.projectKey}`,
        title: label(l.projectKey),
        projectKey: l.projectKey,
        hostId: "",
        sessionId: null,
        subagent: false,
        runs: [],
        waits: [],
        blocks: [],
        machine: [],
        visits: [],
        sessions: 0,
      };
      by.set(l.projectKey, p);
    }
    p.sessions += 1;
    p.runs.push(...l.runs);
    p.waits.push(...l.waits);
    p.blocks.push(...l.blocks);
    p.visits.push(...l.visits);
  }
  for (const p of by.values()) {
    p.runs = mergeIvs(p.runs);
    p.waits = mergeIvs(p.waits);
    p.blocks = mergeIvs(p.blocks);
    p.visits.sort((a, b) => a.from - b.from);
  }
  return [...by.values()];
}

export interface LaneStats {
  attentionMs: number;
  agentMs: number;
  waitMs: number;
  visits: number;
  firstAt: number;
}

export function laneStats(l: Lane, from: number, to: number): LaneStats {
  let attentionMs = 0;
  let visits = 0;
  let firstAt = Number.POSITIVE_INFINITY;
  for (const v of l.visits) {
    const lo = Math.max(v.from, from);
    const hi = Math.min(v.to, to);
    if (hi <= lo) continue;
    attentionMs += (hi - lo) * v.attentionShare;
    visits++;
    firstAt = Math.min(firstAt, lo);
  }
  for (const [a, b] of l.runs)
    if (b > from && a < to) firstAt = Math.min(firstAt, Math.max(a, from));
  return {
    attentionMs,
    agentMs: overlap(l.runs, from, to),
    waitMs: overlap(l.waits, from, to) + overlap(l.blocks, from, to),
    visits,
    firstAt,
  };
}

export type SortBy = "time" | "attention" | "agents" | "waiting";

export function sortLanes(lanes: Lane[], by: SortBy, from: number, to: number): Lane[] {
  const stats = new Map(lanes.map((l) => [l.key, laneStats(l, from, to)]));
  const s = (l: Lane) => stats.get(l.key)!;
  const cmp: Record<SortBy, (a: Lane, b: Lane) => number> = {
    time: (a, b) => s(a).firstAt - s(b).firstAt,
    attention: (a, b) => s(b).attentionMs - s(a).attentionMs,
    agents: (a, b) => s(b).agentMs - s(a).agentMs,
    waiting: (a, b) => s(b).waitMs - s(a).waitMs,
  };
  return [...lanes].sort((a, b) => cmp[by](a, b) || a.title.localeCompare(b.title));
}

export interface WindowStats {
  attentionMs: number;
  estimatedMs: number;
  bridgedMs: number;
  agentMs: number;
  agentWallMs: number;
  /** Agents waiting on you while you were in a sitting. */
  contendedWaitMs: number;
  awayWaitMs: number;
  visits: number;
  switches: number;
  sittings: number;
  peakRunning: number;
  byProject: { key: string; attentionMs: number; agentMs: number; waitMs: number }[];
}

export function windowStats(m: Model, lanes: Lane[], from: number, to: number): WindowStats {
  const keep = new Set(lanes.map((l) => l.key));
  const by = new Map<
    string,
    { key: string; attentionMs: number; agentMs: number; waitMs: number }
  >();
  const row = (key: string) => {
    let r = by.get(key);
    if (!r) {
      r = { key, attentionMs: 0, agentMs: 0, waitMs: 0 };
      by.set(key, r);
    }
    return r;
  };
  let attentionMs = 0;
  let estimatedMs = 0;
  let visits = 0;
  let switches = 0;
  let prev: Visit | null = null;
  for (const v of m.visits) {
    if (!keep.has(v.laneKey)) continue;
    const lo = Math.max(v.from, from);
    const hi = Math.min(v.to, to);
    if (hi <= lo) continue;
    const ms = (hi - lo) * v.attentionShare;
    if (v.estimated) estimatedMs += ms;
    else attentionMs += ms;
    row(v.projectKey).attentionMs += ms;
    visits++;
    if (prev && prev.laneKey !== v.laneKey && v.from - prev.to <= 5 * 60_000) switches++;
    prev = v;
  }
  let agentMs = 0;
  let contended = 0;
  let away = 0;
  const wall: Iv[] = [];
  for (const l of lanes) {
    const a = overlap(l.runs, from, to);
    agentMs += a;
    row(l.projectKey).agentMs += a;
    for (const [x, y] of l.runs)
      if (y > from && x < to) wall.push([Math.max(x, from), Math.min(y, to)]);
    const waits = mergeIvs([...l.waits, ...l.blocks]);
    const total = overlap(waits, from, to);
    const c = overlapBoth(waits, m.sittings, from, to);
    contended += c;
    away += total - c;
    row(l.projectKey).waitMs += c;
  }
  let bridgedMs = 0;
  for (const b of m.bridges) bridgedMs += Math.max(0, Math.min(b.to, to) - Math.max(b.from, from));
  const conc = concurrency(lanes, from, to);
  return {
    attentionMs,
    estimatedMs,
    bridgedMs,
    agentMs,
    agentWallMs: overlap(mergeIvs(wall), from, to),
    contendedWaitMs: contended,
    awayWaitMs: away,
    visits,
    switches,
    sittings: m.sittings.filter(([a, b]) => b > from && a < to).length,
    peakRunning: Math.max(0, ...conc.map((c) => c.running)),
    byProject: [...by.values()].sort(
      (a, b) => b.attentionMs - a.attentionMs || b.agentMs - a.agentMs,
    ),
  };
}

export interface Step {
  at: number;
  running: number;
  waiting: number;
}

/** How many agents were running and how many were waiting on you, as a step series over [from, to). */
export function concurrency(lanes: Lane[], from: number, to: number): Step[] {
  const ev: [number, number, number][] = [];
  const add = (ivs: Iv[], dr: number, dw: number) => {
    for (const [a, b] of ivs) {
      const lo = Math.max(a, from);
      const hi = Math.min(b, to);
      if (hi > lo) ev.push([lo, dr, dw], [hi, -dr, -dw]);
    }
  };
  for (const l of lanes) {
    add(l.runs, 1, 0);
    add(mergeIvs([...l.waits, ...l.blocks]), 0, 1);
  }
  ev.sort((a, b) => a[0] - b[0]);
  const out: Step[] = [{ at: from, running: 0, waiting: 0 }];
  let r = 0;
  let w = 0;
  for (const [t, dr, dw] of ev) {
    r += dr;
    w += dw;
    const last = out[out.length - 1]!;
    if (last.at === t) {
      last.running = r;
      last.waiting = w;
    } else out.push({ at: t, running: r, waiting: w });
  }
  return out;
}

export function atInstant(m: Model, lanes: Lane[], t: number) {
  const inside = (ivs: Iv[]) => ivs.some(([a, b]) => a <= t && t < b);
  const keep = new Set(lanes.map((l) => l.key));
  return {
    visit: m.visits.find((v) => keep.has(v.laneKey) && v.from <= t && t < v.to) ?? null,
    inSitting: inside(m.sittings),
    running: lanes.filter((l) => inside(l.runs)).length,
    waiting: lanes.filter((l) => inside(l.waits) || inside(l.blocks)).length,
  };
}

/** The hours of [from, to) that have anything in them, padded and at least six hours wide. */
export function activeWindow(m: Model, lanes: Lane[], from: number, to: number): Iv {
  let lo = Number.POSITIVE_INFINITY;
  let hi = 0;
  const see = (a: number, b: number) => {
    if (b <= from || a >= to) return;
    lo = Math.min(lo, Math.max(a, from));
    hi = Math.max(hi, Math.min(b, to));
  };
  const keep = new Set(lanes.map((l) => l.key));
  for (const v of m.visits) if (keep.has(v.laneKey)) see(v.from, v.to);
  for (const l of lanes) for (const [a, b] of l.runs) see(a, b);
  if (!Number.isFinite(lo)) return [from + 8 * HOUR, Math.min(to, from + 18 * HOUR)];
  let a = from + Math.floor((lo - from) / HOUR) * HOUR;
  let b = from + Math.ceil((hi - from) / HOUR) * HOUR;
  if (b - a < 6 * HOUR) {
    b = Math.min(to, a + 6 * HOUR);
    a = Math.max(from, b - 6 * HOUR);
  }
  return [a, b];
}
