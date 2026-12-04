/** Lane layout of a commit graph: pure, from each commit's parents, newest first. */

export interface GraphNodeInput {
  sha: string;
  parents: string[];
}

export interface GraphEdge {
  /** The upper or lower half of the row. */
  half: "top" | "bottom";
  from: number;
  to: number;
  color: number;
}

export interface GraphRow {
  sha: string;
  col: number;
  color: number;
  /** Lanes the row occupies, for the width of its cell. */
  width: number;
  edges: GraphEdge[];
  merge: boolean;
}

export const LANE_COLORS = [
  "var(--color-accent)",
  "var(--color-info)",
  "var(--color-success)",
  "var(--color-warning)",
  "var(--color-danger)",
  "var(--color-muted)",
];

export function laneColor(i: number): string {
  return LANE_COLORS[i % LANE_COLORS.length]!;
}

interface Slot {
  sha: string;
  color: number;
}

export function layoutGraph(commits: GraphNodeInput[]): GraphRow[] {
  const lanes: (Slot | null)[] = [];
  let nextColor = 0;
  const rows: GraphRow[] = [];
  for (const c of commits) {
    const before = lanes.slice();
    const idxs: number[] = [];
    before.forEach((s, i) => {
      if (s?.sha === c.sha) idxs.push(i);
    });
    let col: number;
    let color: number;
    if (idxs.length === 0) {
      const free = lanes.indexOf(null);
      col = free >= 0 ? free : lanes.length;
      color = nextColor++;
    } else {
      col = idxs[0]!;
      color = lanes[col]!.color;
    }
    const edges: GraphEdge[] = [];
    before.forEach((s, i) => {
      if (s) edges.push({ half: "top", from: i, to: s.sha === c.sha ? col : i, color: s.color });
    });
    for (const i of idxs) lanes[i] = null;
    while (lanes.length <= col) lanes.push(null);

    const [first, ...rest] = c.parents;
    if (first !== undefined) {
      const j = lanes.findIndex((s) => s?.sha === first);
      if (j >= 0) {
        edges.push({ half: "bottom", from: col, to: j, color: lanes[j]!.color });
      } else {
        lanes[col] = { sha: first, color };
        edges.push({ half: "bottom", from: col, to: col, color });
      }
    }
    for (const p of rest) {
      let j = lanes.findIndex((s) => s?.sha === p);
      if (j < 0) {
        j = lanes.indexOf(null);
        if (j < 0) {
          j = lanes.length;
          lanes.push(null);
        }
        lanes[j] = { sha: p, color: nextColor++ };
      }
      edges.push({ half: "bottom", from: col, to: j, color: lanes[j]!.color });
    }
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] && lanes[i] === before[i]) {
        edges.push({ half: "bottom", from: i, to: i, color: lanes[i]!.color });
      }
    }
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop();
    rows.push({
      sha: c.sha,
      col,
      color,
      width: Math.max(before.length, lanes.length, col + 1),
      edges,
      merge: c.parents.length > 1,
    });
  }
  return rows;
}

/** The listed commits reachable from `tips` (inclusive), following parents only inside the list. */
export function reachableFrom(
  tips: (string | null | undefined)[],
  commits: GraphNodeInput[],
): Set<string> {
  const byId = new Map(commits.map((c) => [c.sha, c] as const));
  const seen = new Set<string>();
  const stack = tips.filter((t): t is string => !!t && byId.has(t));
  while (stack.length > 0) {
    const sha = stack.pop()!;
    if (seen.has(sha)) continue;
    seen.add(sha);
    for (const p of byId.get(sha)!.parents) if (byId.has(p) && !seen.has(p)) stack.push(p);
  }
  return seen;
}

/**
 * The row for uncommitted work, drawn just above HEAD's row: every lane entering HEAD's row passes
 * through it, and its node sits in HEAD's column (the dashed link down to HEAD is drawn by the cell).
 */
export function uncommittedRow(head: GraphRow): GraphRow {
  const edges: GraphEdge[] = [];
  for (const e of head.edges) {
    if (e.half !== "top") continue;
    edges.push({ half: "top", from: e.from, to: e.from, color: e.color });
    edges.push({ half: "bottom", from: e.from, to: e.from, color: e.color });
  }
  return {
    sha: "uncommitted",
    col: head.col,
    color: head.color,
    width: head.width,
    edges,
    merge: false,
  };
}
