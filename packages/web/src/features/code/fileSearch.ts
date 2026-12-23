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

/** `query` must be lower case and free of whitespace. */
function scoreTerm(path: string, query: string): FileMatch | null {
  const lower = path.toLowerCase();
  const nameStart = path.lastIndexOf("/") + 1;
  // Match from the end so the file name gets the characters it can take.
  const hits: number[] = [];
  let j = query.length - 1;
  for (let i = lower.length - 1; i >= 0 && j >= 0; i--) {
    if (lower[i] === query[j]) {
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
  if (name === query) score += 50;
  else if (name.startsWith(query)) score += 25;
  score -= path.length / 100;
  return { path, score, hits };
}

/**
 * Match `query` as a subsequence of `path` (case-insensitive; spaces ignored), preferring matches
 * in the file name, at word boundaries and in runs. Null when it does not match.
 */
export function matchFile(path: string, query: string): FileMatch | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  return q ? scoreTerm(path, q) : null;
}

/**
 * Split a quick-open query into its terms and the line asked for, as in "git status.ts:40".
 * Anything that is not a positive line number after a path stays part of what is searched for.
 */
export function parseFileQuery(query: string): { terms: string[]; line: number | null } {
  let text = query.trim();
  let line: number | null = null;
  const suffix = /^(.*\S):(\d+)$/.exec(text);
  const asked = Number(suffix?.[2]);
  if (suffix && Number.isSafeInteger(asked) && asked > 0) {
    text = suffix[1]!;
    line = asked;
  }
  return { terms: text.split(/\s+/).filter(Boolean), line };
}

/** Every term must match on its own, so words can be typed in any order. */
function matchTerms(path: string, terms: readonly string[]): FileMatch | null {
  let score = 0;
  const hits = new Set<number>();
  for (const term of terms) {
    const m = matchFile(path, term);
    if (!m) return null;
    score += m.score;
    for (const i of m.hits) hits.add(i);
  }
  return { path, score, hits: [...hits].sort((a, b) => a - b) };
}

/** The best `limit` matches, best first; ties go to the shorter, then alphabetical, path. */
export function searchFiles(paths: readonly string[], query: string, limit = 200): FileMatch[] {
  const { terms } = parseFileQuery(query);
  if (!terms.length) return [];
  const out: FileMatch[] = [];
  for (const p of paths) {
    const m = matchTerms(p, terms);
    if (m) out.push(m);
  }
  out.sort(
    (a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path),
  );
  return out.slice(0, limit);
}
