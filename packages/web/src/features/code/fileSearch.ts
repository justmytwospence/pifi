/** Fuzzy file search over workspace-relative paths, like an editor's quick open. */

export interface FileMatch {
  path: string;
  score: number;
  /** Indices of the matched characters in `path`, for highlighting. */
  hits: number[];
}

const isBoundary = (path: string, i: number) =>
  i === 0 ||
  "/._- ".includes(path[i - 1]!) ||
  (/[a-z]/.test(path[i - 1]!) && /[A-Z]/.test(path[i]!));

/**
 * Match `query` as a subsequence of `path` (case-insensitive; spaces ignored), preferring matches
 * in the file name, at word boundaries and in runs. Null when it does not match.
 */
export function matchFile(path: string, query: string): FileMatch | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return null;
  const lower = path.toLowerCase();
  const nameStart = path.lastIndexOf("/") + 1;
  // Match from the end so the file name gets the characters it can take.
  const hits: number[] = [];
  let j = q.length - 1;
  for (let i = lower.length - 1; i >= 0 && j >= 0; i--) {
    if (lower[i] === q[j]) {
      hits.push(i);
      j--;
    }
  }
  if (j >= 0) return null;
  hits.reverse();
  let score = 0;
  for (let k = 0; k < hits.length; k++) {
    const i = hits[k]!;
    score += 1;
    if (i >= nameStart) score += 2;
    if (isBoundary(path, i)) score += 3;
    if (k > 0 && hits[k - 1] === i - 1) score += 4;
  }
  const name = lower.slice(nameStart);
  if (name === q) score += 50;
  else if (name.startsWith(q)) score += 25;
  score -= path.length / 100;
  return { path, score, hits };
}

/** The best `limit` matches, best first; ties go to the shorter, then alphabetical, path. */
export function searchFiles(paths: readonly string[], query: string, limit = 200): FileMatch[] {
  const out: FileMatch[] = [];
  for (const p of paths) {
    const m = matchFile(p, query);
    if (m) out.push(m);
  }
  out.sort(
    (a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path),
  );
  return out.slice(0, limit);
}
