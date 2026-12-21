/** The diff viewer's model: hunks, collapsed gaps, word-level changes and rows (pure; no DOM). */
import type { DiffFile, DiffLine } from "../../components/intent/diff";
import type { Token } from "../../lib/highlight";

export type Range = readonly [number, number];

export interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  /** The `@@ -a,b +c,d @@ context` line. */
  header: string;
  /** What follows the closing `@@` (usually the enclosing function). */
  context: string;
  lines: DiffLine[];
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** A file's hunks; git header lines before the first hunk are dropped. */
export function hunksOf(file: DiffFile): Hunk[] {
  const hunks: Hunk[] = [];
  let cur: Hunk | null = null;
  for (const line of file.lines) {
    if (line.kind === "hunk") {
      const m = HUNK.exec(line.text);
      cur = {
        oldStart: m ? Number(m[1]) : 1,
        oldCount: m ? (m[2] === undefined ? 1 : Number(m[2])) : 0,
        newStart: m ? Number(m[3]) : 1,
        newCount: m ? (m[4] === undefined ? 1 : Number(m[4])) : 0,
        header: line.text,
        context: m ? (m[5] ?? "").trim() : "",
        lines: [],
      };
      hunks.push(cur);
    } else if (cur) cur.lines.push(line);
  }
  return hunks;
}

/** Unchanged lines between hunks (or before the first, or after the last). */
export interface Gap {
  id: string;
  /** First new-side line number of the gap. */
  newStart: number;
  /** Old line number minus new line number across the gap. */
  offset: number;
  /** Lines in the gap; null after the last hunk when the file's length is not known. */
  count: number | null;
  /** The hunk header that follows the gap (null for the trailing gap). */
  header: string | null;
  context: string;
}

const newBegin = (h: Hunk) => (h.newCount === 0 ? h.newStart + 1 : h.newStart);
const oldBegin = (h: Hunk) => (h.oldCount === 0 ? h.oldStart + 1 : h.oldStart);

export function gapsOf(hunks: Hunk[], totalNewLines: number | null): Gap[] {
  if (hunks.length === 0) return [];
  const gaps: Gap[] = hunks.map((h, i) => {
    const prev = hunks[i - 1];
    const start = prev ? newBegin(prev) + prev.newCount : 1;
    return {
      id: `gap:${i}`,
      newStart: start,
      offset: oldBegin(h) - newBegin(h),
      count: Math.max(0, newBegin(h) - start),
      header: h.header,
      context: h.context,
    };
  });
  const last = hunks[hunks.length - 1]!;
  const start = newBegin(last) + last.newCount;
  gaps.push({
    id: `gap:${hunks.length}`,
    newStart: start,
    offset: oldBegin(last) + last.oldCount - start,
    count: totalNewLines === null ? null : Math.max(0, totalNewLines - start + 1),
    header: null,
    context: "",
  });
  return gaps;
}

/** The unchanged lines of `gap` as context lines, read from the file's current `lines`. */
export function expandGap(gap: Gap, lines: string[]): DiffLine[] {
  const end = gap.count === null ? lines.length : gap.newStart + gap.count - 1;
  const out: DiffLine[] = [];
  for (let n = gap.newStart; n <= end && n <= lines.length; n++) {
    out.push({ kind: "context", text: lines[n - 1] ?? "", oldLine: n + gap.offset, newLine: n });
  }
  return out;
}

const isWord = (c: string | undefined) => c !== undefined && /[A-Za-z0-9_]/.test(c);

/** The changed middle of two lines, widened to whole words; null for a side with nothing changed. */
export function wordDiff(a: string, b: string): { a: Range | null; b: Range | null } {
  if (a === b) return { a: null, b: null };
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a[p] === b[p]) p++;
  let s = 0;
  while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  while (p > 0 && isWord(a[p - 1]) && (isWord(a[p]) || isWord(b[p]))) p--;
  while (
    s > 0 &&
    isWord(a[a.length - s]) &&
    (isWord(a[a.length - s - 1]) || isWord(b[b.length - s - 1]))
  ) {
    s--;
  }
  if (p === 0 && s === 0) return { a: null, b: null };
  const ra: Range = [p, a.length - s];
  const rb: Range = [p, b.length - s];
  return { a: ra[1] > ra[0] ? ra : null, b: rb[1] > rb[0] ? rb : null };
}

export interface Cell {
  line: DiffLine;
  emph: Range | null;
}

export type UnifiedRow =
  | { t: "gap"; key: string; gap: Gap }
  | { t: "line"; key: string; cell: Cell };

export type SplitRow =
  | { t: "gap"; key: string; gap: Gap }
  | { t: "pair"; key: string; left: Cell | null; right: Cell | null };

interface Run {
  dels: { line: DiffLine; at: number }[];
  adds: { line: DiffLine; at: number }[];
}

/** Walks a hunk's lines as plain lines and change runs (deletions, then additions). */
function walk(
  lines: DiffLine[],
  onLine: (line: DiffLine, at: number, after: "del" | "add" | null) => void,
  onRun: (run: Run) => void,
) {
  let i = 0;
  let after: "del" | "add" | null = null;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.kind === "del" || line.kind === "add") {
      const run: Run = { dels: [], adds: [] };
      while (i < lines.length && lines[i]!.kind === "del")
        run.dels.push({ line: lines[i]!, at: i++ });
      while (i < lines.length && lines[i]!.kind === "add")
        run.adds.push({ line: lines[i]!, at: i++ });
      onRun(run);
      after = run.adds.length > 0 ? "add" : "del";
      continue;
    }
    onLine(line, i, line.kind === "meta" ? after : null);
    if (line.kind !== "meta") after = null;
    i++;
  }
}

/** Emphasis ranges of the k-th deletion and addition of a run. */
function paired(run: Run, k: number): { del: Range | null; add: Range | null } {
  const d = run.dels[k];
  const a = run.adds[k];
  if (!d || !a) return { del: null, add: null };
  const w = wordDiff(d.line.text, a.line.text);
  return { del: w.a, add: w.b };
}

function gapMap(gaps: Gap[]): Map<string, Gap> {
  return new Map(gaps.map((g) => [g.id, g]));
}

export function unifiedRows(hunks: Hunk[], gaps: Gap[]): UnifiedRow[] {
  const byId = gapMap(gaps);
  const rows: UnifiedRow[] = [];
  const pushGap = (id: string) => {
    const gap = byId.get(id);
    if (gap) rows.push({ t: "gap", key: gap.id, gap });
  };
  hunks.forEach((h, hi) => {
    pushGap(`gap:${hi}`);
    walk(
      h.lines,
      (line, at) => rows.push({ t: "line", key: `l:${hi}:${at}`, cell: { line, emph: null } }),
      (run) => {
        for (const [k, d] of run.dels.entries()) {
          rows.push({
            t: "line",
            key: `l:${hi}:${d.at}`,
            cell: { line: d.line, emph: paired(run, k).del },
          });
        }
        for (const [k, a] of run.adds.entries()) {
          rows.push({
            t: "line",
            key: `l:${hi}:${a.at}`,
            cell: { line: a.line, emph: paired(run, k).add },
          });
        }
      },
    );
  });
  pushGap(`gap:${hunks.length}`);
  return rows;
}

export function splitRows(hunks: Hunk[], gaps: Gap[]): SplitRow[] {
  const byId = gapMap(gaps);
  const rows: SplitRow[] = [];
  const pushGap = (id: string) => {
    const gap = byId.get(id);
    if (gap) rows.push({ t: "gap", key: gap.id, gap });
  };
  hunks.forEach((h, hi) => {
    pushGap(`gap:${hi}`);
    walk(
      h.lines,
      (line, at, after) => {
        const cell: Cell = { line, emph: null };
        if (line.kind === "meta") {
          rows.push({
            t: "pair",
            key: `l:${hi}:${at}`,
            left: after === "add" ? null : cell,
            right: after === "del" ? null : cell,
          });
        } else rows.push({ t: "pair", key: `l:${hi}:${at}`, left: cell, right: cell });
      },
      (run) => {
        const n = Math.max(run.dels.length, run.adds.length);
        for (let k = 0; k < n; k++) {
          const d = run.dels[k];
          const a = run.adds[k];
          const w = paired(run, k);
          rows.push({
            t: "pair",
            key: `l:${hi}:${(d ?? a)!.at}`,
            left: d ? { line: d.line, emph: w.del } : null,
            right: a ? { line: a.line, emph: w.add } : null,
          });
        }
      },
    );
  });
  pushGap(`gap:${hunks.length}`);
  return rows;
}

export interface SideTexts {
  oldText: string;
  newText: string;
  /** Line index (in `oldText` / `newText`) of each diff line, by identity. */
  oldIndex: Map<DiffLine, number>;
  newIndex: Map<DiffLine, number>;
}

/** The old and new side of the hunks as two texts, so each can be highlighted as code. */
export function sideTexts(hunks: Hunk[]): SideTexts {
  const oldLines: string[] = [];
  const newLines: string[] = [];
  const oldIndex = new Map<DiffLine, number>();
  const newIndex = new Map<DiffLine, number>();
  for (const h of hunks) {
    for (const l of h.lines) {
      if (l.kind === "del" || l.kind === "context") {
        oldIndex.set(l, oldLines.length);
        oldLines.push(l.text);
      }
      if (l.kind === "add" || l.kind === "context") {
        newIndex.set(l, newLines.length);
        newLines.push(l.text);
      }
    }
  }
  return { oldText: oldLines.join("\n"), newText: newLines.join("\n"), oldIndex, newIndex };
}

export interface Segment {
  text: string;
  style?: Record<string, string>;
  emph: boolean;
}

/** A line as styled pieces: the syntax tokens, cut at the edges of the emphasized range. */
export function segments(
  text: string,
  tokens: Token[] | null | undefined,
  emph: Range | null,
): Segment[] {
  if (text === "") return [];
  const base: Token[] =
    tokens && tokens.map((t) => t.content).join("") === text ? tokens : [{ content: text }];
  const out: Segment[] = [];
  let at = 0;
  for (const t of base) {
    const from = at;
    const to = at + t.content.length;
    at = to;
    if (t.content === "") continue;
    const cuts = [from];
    if (emph) for (const c of emph) if (c > from && c < to) cuts.push(c);
    cuts.push(to);
    cuts.sort((a, b) => a - b);
    for (let i = 0; i < cuts.length - 1; i++) {
      const a = cuts[i]!;
      const b = cuts[i + 1]!;
      if (b === a) continue;
      out.push({
        text: t.content.slice(a - from, b - from),
        style: t.style,
        emph: !!emph && a >= emph[0] && b <= emph[1],
      });
    }
  }
  return out;
}

/** GitHub-style squares showing the share of additions and deletions. */
export function diffstatBlocks(
  added: number,
  deleted: number,
  blocks = 5,
): ("add" | "del" | "none")[] {
  const total = added + deleted;
  if (total === 0) return Array.from({ length: blocks }, () => "none");
  const filled = Math.min(blocks, total);
  let add = Math.round((filled * added) / total);
  let del = filled - add;
  if (filled >= 2) {
    if (added > 0 && add === 0) {
      add = 1;
      del -= 1;
    } else if (deleted > 0 && del === 0) {
      del = 1;
      add -= 1;
    }
  }
  return [
    ...Array.from({ length: add }, () => "add" as const),
    ...Array.from({ length: del }, () => "del" as const),
    ...Array.from({ length: blocks - filled }, () => "none" as const),
  ];
}

export type ChangeMark = "add" | "mod" | "del";

/** Gutter marks for a file's current lines: added, modified, and where lines were removed. */
export function changeMarks(file: DiffFile): Map<number, ChangeMark> {
  const marks = new Map<number, ChangeMark>();
  const lines = file.lines;
  let lastNew: number | null = null;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.kind === "hunk") lastNew = null;
    if (line.kind === "del" || line.kind === "add") {
      let dels = 0;
      while (i < lines.length && lines[i]!.kind === "del") {
        dels++;
        i++;
      }
      let adds = 0;
      while (i < lines.length && lines[i]!.kind === "add") {
        const n = lines[i]!.newLine;
        if (n !== null) {
          marks.set(n, adds < dels ? "mod" : "add");
          lastNew = n;
        }
        adds++;
        i++;
      }
      if (adds === 0 && dels > 0) {
        const next = lines[i];
        const at =
          next && next.newLine !== null ? Math.max(1, next.newLine - 1) : Math.max(1, lastNew ?? 1);
        if (!marks.has(at)) marks.set(at, "del");
      }
      continue;
    }
    if (line.newLine !== null) lastNew = line.newLine;
    i++;
  }
  return marks;
}

/* ---- Review comments on a diff that may have moved -------------------------------------- */

/** The side a line belongs to: the new file for added and unchanged lines, the old for deleted. */
export function sideOf(l: DiffLine): "old" | "new" {
  return l.newLine !== null ? "new" : "old";
}

/** A line's identity on screen (both numbers), stable across renders of the same diff. */
export function diffLineKey(l: DiffLine): string {
  return `${l.oldLine ?? ""}:${l.newLine ?? ""}`;
}

/** What placement reads of a review comment. */
export interface PlaceableComment {
  id: string;
  line: number | null;
  side?: "old" | "new";
  excerpt: string | null;
}

const commentable = (l: DiffLine) => l.kind === "add" || l.kind === "del" || l.kind === "context";

/**
 * Where line comments show in a diff that may have changed since they were written. A comment
 * shows at its side's exact line number when that line's text still matches its excerpt; if the
 * line moved, at the one line of that side with the same non-blank text. Anything else (no side
 * recorded and no exact match, the text gone or changed, several equal lines, a hunk that is not
 * shown) is outdated: listed apart with its excerpt, never shifted onto another line. File-level
 * comments (no line) are neither.
 */
export function placeReviewComments<C extends PlaceableComment>(
  comments: readonly C[],
  lines: readonly DiffLine[],
): { placed: Map<string, C[]>; outdated: C[] } {
  const placed = new Map<string, C[]>();
  const outdated: C[] = [];
  const candidates = lines.filter(commentable);
  const put = (l: DiffLine, c: C) => {
    const k = diffLineKey(l);
    placed.set(k, [...(placed.get(k) ?? []), c]);
  };
  for (const c of comments) {
    if (c.line === null) continue;
    const textOk = (l: DiffLine) => c.excerpt === null || l.text === c.excerpt;
    const side = c.side;
    const exact = candidates.find((l) =>
      side
        ? (side === "new" ? l.newLine : l.oldLine) === c.line &&
          (side === "new" ? l.kind !== "del" : l.kind !== "add") &&
          textOk(l)
        : (l.newLine ?? l.oldLine) === c.line && textOk(l),
    );
    if (exact) {
      put(exact, c);
      continue;
    }
    if (side && c.excerpt?.trim()) {
      const moved = candidates.filter(
        (l) =>
          l.text === c.excerpt &&
          (side === "new" ? l.kind !== "del" : l.kind !== "add") &&
          (side === "new" ? l.newLine : l.oldLine) !== null,
      );
      if (moved.length === 1) {
        put(moved[0]!, c);
        continue;
      }
    }
    outdated.push(c);
  }
  return { placed, outdated };
}
