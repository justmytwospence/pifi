/** Half-open millisecond intervals [from, to). Sets are sorted and merged unless a name says otherwise. */
export type Iv = [number, number];

export function mergeIvs(list: readonly Iv[], gap = 0): Iv[] {
  const sorted = list.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: Iv[] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + gap) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export function intersectIvs(a: readonly Iv[], b: readonly Iv[]): Iv[] {
  const out: Iv[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i]![0], b[j]![0]);
    const hi = Math.min(a[i]![1], b[j]![1]);
    if (hi > lo) out.push([lo, hi]);
    if (a[i]![1] < b[j]![1]) i++;
    else j++;
  }
  return out;
}

export function subtractIvs(a: readonly Iv[], b: readonly Iv[]): Iv[] {
  const out: Iv[] = [];
  let j = 0;
  for (const [a0, a1] of a) {
    let cur = a0;
    while (j < b.length && b[j]![1] <= cur) j++;
    let k = j;
    while (k < b.length && b[k]![0] < a1) {
      const [b0, b1] = b[k]!;
      if (b0 > cur) out.push([cur, b0]);
      cur = Math.max(cur, b1);
      if (cur >= a1) break;
      k++;
    }
    if (cur < a1) out.push([cur, a1]);
  }
  return out;
}

export function lengthIvs(a: readonly Iv[]): number {
  let n = 0;
  for (const [x, y] of a) n += y - x;
  return n;
}

export function clipIvs(a: readonly Iv[], from: number, to: number): Iv[] {
  const out: Iv[] = [];
  for (const [x, y] of a) {
    const lo = Math.max(x, from);
    const hi = Math.min(y, to);
    if (hi > lo) out.push([lo, hi]);
    if (x >= to) break;
  }
  return out;
}

/** Length of `a` inside [from, to); `a` must be sorted and merged. */
export function overlapMs(a: readonly Iv[], from: number, to: number): number {
  if (to <= from || a.length === 0) return 0;
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid]![1] <= from) lo = mid + 1;
    else hi = mid;
  }
  let n = 0;
  for (let i = lo; i < a.length && a[i]![0] < to; i++) {
    n += Math.min(a[i]![1], to) - Math.max(a[i]![0], from);
  }
  return n;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((x, y) => x - y);
  return s[Math.floor((s.length - 1) / 2)]!;
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!;
}

/**
 * A stretch of one session's agent load: whether a turn ran (`run`) and how many declared
 * background items ran, per source name (`work`).
 */
export interface LoadPiece {
  from: number;
  to: number;
  run: 0 | 1;
  work: Record<string, number>;
}

const sumWork = (w: Record<string, number>) => {
  let n = 0;
  for (const k in w) n += w[k]!;
  return n;
};

/** Agents running at once in a piece: the larger of the turn and its background work. */
export const pieceWeight = (p: LoadPiece): number => Math.max(p.run, sumWork(p.work));

/** How much of a piece's agent time (`len * weight`) background work added, by source. */
export function pieceBackground(p: LoadPiece, len: number): Record<string, number> {
  const total = sumWork(p.work);
  const bg = Math.max(0, total - p.run);
  const out: Record<string, number> = {};
  if (bg === 0 || total === 0) return out;
  for (const k in p.work) out[k] = (len * bg * p.work[k]!) / total;
  return out;
}

/**
 * Sweep a session's turns and background work into pieces where something ran. Turns are merged
 * first (they do not overlap within a session); work items may overlap freely.
 */
export function loadPieces(
  runs: readonly Iv[],
  work: readonly { from: number; to: number; source: string }[],
): LoadPiece[] {
  const events: { at: number; run: number; source: string | null; d: number }[] = [];
  for (const [a, b] of mergeIvs(runs)) {
    events.push({ at: a, run: 1, source: null, d: 1 }, { at: b, run: 1, source: null, d: -1 });
  }
  for (const w of work) {
    if (w.to <= w.from) continue;
    events.push(
      { at: w.from, run: 0, source: w.source, d: 1 },
      { at: w.to, run: 0, source: w.source, d: -1 },
    );
  }
  events.sort((x, y) => x.at - y.at);
  const out: LoadPiece[] = [];
  let run = 0;
  const counts: Record<string, number> = {};
  let prev = 0;
  let i = 0;
  while (i < events.length) {
    const at = events[i]!.at;
    if (at > prev && (run > 0 || sumWork(counts) > 0)) {
      const w: Record<string, number> = {};
      for (const k in counts) if (counts[k]! > 0) w[k] = counts[k]!;
      out.push({ from: prev, to: at, run: run > 0 ? 1 : 0, work: w });
    }
    while (i < events.length && events[i]!.at === at) {
      const e = events[i]!;
      if (e.source === null) run += e.d;
      else counts[e.source] = (counts[e.source] ?? 0) + e.d;
      i++;
    }
    prev = at;
  }
  return out;
}

export function clipPieces(ps: readonly LoadPiece[], from: number, to: number): LoadPiece[] {
  const out: LoadPiece[] = [];
  for (const p of ps) {
    if (p.from >= to) break;
    const lo = Math.max(p.from, from);
    const hi = Math.min(p.to, to);
    if (hi > lo) out.push({ ...p, from: lo, to: hi });
  }
  return out;
}
