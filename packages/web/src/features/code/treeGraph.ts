import type { TreeRow } from "@pifi/protocol";

/** Deepest lane drawn; deeper branches share the last one. */
export const MAX_LANE = 5;

/** One row of the drawn conversation tree. */
export interface TreeNode {
  /** The entry a pick or jump targets (the last entry of a folded reply). */
  id: string;
  role: TreeRow["role"];
  text: string;
  /** Pi entries folded into this row (a reply's tool steps), 1 when nothing was folded. */
  steps: number;
  activeBranch: boolean;
  leaf: boolean;
  label: string | null;
  at: string | null;
  lane: number;
  /** First row of a side branch: drawn with an elbow from the lane to its left. */
  forkStart: boolean;
  /** How many branches leave this row (0 or 1: none). */
  branches: number;
  /** Lanes left of this row's own lane whose rail passes through it, and whether that rail leads
   * on along the active conversation. */
  through: { lane: number; active: boolean }[];
  /** This row's own rail continues to a row below. */
  down: boolean;
  /** This row's own rail comes from the row above (not set for the first row or a branch start). */
  up: boolean;
}

/** A reply whose text is only tool calls (Pi's placeholder text). */
export function isToolOnly(text: string): boolean {
  return !text || text === "(tool calls)";
}

/**
 * The rows to draw for the full tree, like a commit graph: the active conversation runs
 * straight down the first lane, and each abandoned branch hangs one lane to the right, just
 * above where its sibling continues. A run of assistant entries that does not branch (one
 * reply's tool steps) folds into one row.
 */
export function buildTreeGraph(rows: TreeRow[]): TreeNode[] {
  const kids = new Map<string | null, TreeRow[]>();
  for (const r of rows) {
    const list = kids.get(r.parentId);
    if (list) list.push(r);
    else kids.set(r.parentId, [r]);
  }
  // Depth-first, main child last so its line continues below its side branches.
  const ordered: { row: TreeRow; lane: number; parentLane: number }[] = [];
  const stack: { row: TreeRow; lane: number; parentLane: number }[] = [];
  const pushChildren = (parentId: string | null, lane: number) => {
    const children = kids.get(parentId) ?? [];
    const main = children.find((c) => c.activeBranch) ?? children[0];
    const side = children.filter((c) => c !== main);
    // The stack pops in reverse: push the main child first so it comes out last.
    if (main) stack.push({ row: main, lane, parentLane: lane });
    for (let i = side.length - 1; i >= 0; i--) {
      stack.push({ row: side[i]!, lane: Math.min(lane + 1, MAX_LANE), parentLane: lane });
    }
  };
  pushChildren(null, 0);
  for (let item = stack.pop(); item; item = stack.pop()) {
    ordered.push(item);
    pushChildren(item.row.entryId, item.lane);
  }

  type Draft = Omit<TreeNode, "through" | "down" | "up"> & { parentLane: number };
  const drafts: Draft[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const { row: first, lane, parentLane } = ordered[i]!;
    let last = first;
    let steps = 1;
    let text = isToolOnly(first.text) ? "" : first.text;
    let leaf = first.leaf;
    if (first.role === "assistant") {
      while (i + 1 < ordered.length) {
        const next = ordered[i + 1]!.row;
        if (
          next.role !== "assistant" ||
          next.parentId !== last.entryId ||
          (kids.get(last.entryId)?.length ?? 0) !== 1
        )
          break;
        last = next;
        steps++;
        if (!isToolOnly(next.text)) text = next.text;
        leaf ||= next.leaf;
        i++;
      }
    }
    drafts.push({
      id: last.entryId,
      role: first.role,
      text,
      steps,
      activeBranch: last.activeBranch,
      leaf,
      label: last.label ?? first.label,
      at: first.at,
      lane,
      forkStart: lane > parentLane,
      branches: kids.get(last.entryId)?.length ?? 0,
      parentLane,
    });
  }

  // Rails, from the bottom up: `open[j]` is set when a row below reaches lane j without a row in
  // a lower lane in between, and says whether that row is on the active conversation.
  const out: TreeNode[] = new Array(drafts.length);
  const open: (boolean | undefined)[] = [];
  for (let i = drafts.length - 1; i >= 0; i--) {
    const { parentLane, ...d } = drafts[i]!;
    const through: TreeNode["through"] = [];
    for (let j = 0; j < d.lane; j++) {
      const reach = open[j];
      if (reach !== undefined) through.push({ lane: j, active: reach });
    }
    out[i] = { ...d, through, down: open[d.lane] !== undefined, up: i > 0 && !d.forkStart };
    open.length = d.lane + 1;
    // A side branch hangs from its parent's lane; its own rail starts here.
    if (d.forkStart) {
      open[d.lane] = undefined;
      open[parentLane] ??= d.activeBranch;
    } else {
      open[d.lane] = d.activeBranch;
    }
  }
  return out;
}
