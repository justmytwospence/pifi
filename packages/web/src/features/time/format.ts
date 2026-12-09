/** "21h 40m", "4m 45s", "12s", "0m". */
export function fmtHm(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0m";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60)
    return s % 60 === 0 || m >= 10 ? `${m}m` : `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
}

/** "$412", "$6.10", "$0.42". */
export function fmtUsd(n: number): string {
  if (!Number.isFinite(n)) return "$0";
  const abs = Math.abs(n);
  if (abs >= 100) return `$${Math.round(n).toLocaleString("en-US")}`;
  return `$${n.toFixed(2)}`;
}

/** "1.84B", "62.4M", "12.3k", "850". */
export function fmtTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

/** "4.4×". */
export function fmtX(n: number): string {
  return Number.isFinite(n) ? `${n.toFixed(1)}\u00d7` : "\u2013";
}

/** "38%". */
export function fmtPct(n: number): string {
  return Number.isFinite(n) ? `${Math.round(n * 100)}%` : "\u2013";
}

/** `a / b`, or 0 when `b` is 0. */
export function ratio(a: number, b: number): number {
  return b > 0 ? a / b : 0;
}

/** A signed difference such as "+2h 10m" or "\u22121h 05m"; null when there is nothing to compare. */
export function fmtDelta(now: number, before: number): string | null {
  if (before <= 0 && now <= 0) return null;
  const d = now - before;
  return `${d < 0 ? "\u2212" : "+"}${fmtHm(Math.abs(d))}`;
}

/** Agent-hours per hour of attention; a dash when there was no attention to divide by. */
export function fmtLeverage(agentMs: number, attentionMs: number): string {
  return attentionMs > 0 ? fmtX(agentMs / attentionMs) : "\u2013";
}
