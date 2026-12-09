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
