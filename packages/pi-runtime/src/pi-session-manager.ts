import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { PiFiError, type TreeRow } from "@pifi/protocol";
import { resolvePiPackageRoot } from "./importable.js";

let managerPromise: Promise<any | null> | null = null;

/** Load Pi's `SessionManager` from the installed Pi, or null if unavailable. */
export function loadPiSessionManager(piBin = "pi"): Promise<any | null> {
  managerPromise ??= (async () => {
    const root = resolvePiPackageRoot(piBin);
    if (!root) return null;
    try {
      const mod: any = await import(pathToFileURL(join(root, "dist", "index.js")).href);
      return mod.SessionManager ?? null;
    } catch {
      return null;
    }
  })();
  return managerPromise;
}

function messageText(message: any): string {
  const c = message?.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c
    .filter((p: any) => p?.type === "text" && typeof p.text === "string")
    .map((p: any) => p.text)
    .join(" ");
}

const MAX_ROWS = 2000;

/** The conversation tree as rows of user and assistant messages. */
export function treeRows(sm: any, liveLeaf: string | null = null): TreeRow[] {
  // The running Pi's leaf can be ahead of the file's (a rewind only moves it in memory).
  if (liveLeaf && sm.getEntry?.(liveLeaf)) sm.branch?.(liveLeaf);
  const active = new Set<string>((sm.getBranch() ?? []).map((e: any) => e.id));
  const leafId: string | null = sm.getLeafId?.() ?? null;
  const rows: TreeRow[] = [];
  // Depth-first in document order, with an explicit stack: a long session is a chain thousands
  // of entries deep, which overflowed the call stack when this recursed.
  type Item = { node: any; depth: number; parentId: string | null };
  const stack: Item[] = [];
  const push = (nodes: any[], depth: number, parentId: string | null) => {
    for (let i = nodes.length - 1; i >= 0; i--) stack.push({ node: nodes[i], depth, parentId });
  };
  push(sm.getTree() ?? [], 0, null);
  for (let item = stack.pop(); item && rows.length < MAX_ROWS; item = stack.pop()) {
    const { node, depth, parentId } = item;
    const entry = node.entry;
    const role = entry?.message?.role;
    const shown = entry?.type === "message" && (role === "user" || role === "assistant");
    if (shown) {
      const raw = messageText(entry.message).replace(/\s+/g, " ").trim();
      const text = raw ? raw.slice(0, 160) : role === "assistant" ? "(tool calls)" : "";
      rows.push({
        entryId: entry.id,
        parentId,
        depth,
        role,
        text,
        activeBranch: active.has(entry.id),
        leaf: entry.id === leafId,
        label: node.label ?? null,
        at: typeof entry.timestamp === "string" ? entry.timestamp : null,
      });
      push(node.children ?? [], depth + 1, entry.id);
    } else {
      push(node.children ?? [], depth, parentId);
    }
  }
  if (!rows.some((r) => r.leaf)) {
    const last = [...rows].reverse().find((r) => r.activeBranch);
    if (last) last.leaf = true;
  }
  return rows;
}

/** Write a branched session file with Pi's own SessionManager. */
export async function branchSession(
  sessionFile: string,
  entryId: string | null,
  fork: boolean,
  piBin?: string,
  load: (piBin?: string) => Promise<any | null> = loadPiSessionManager,
  checkFile = true,
  liveLeaf: string | null = null,
): Promise<{ sessionFile: string | null; prefill: string | null }> {
  const SM = await load(piBin);
  if (!SM) {
    throw new PiFiError("invalid_request", "Pi's SessionManager could not be loaded on this host");
  }
  const sm = SM.open(sessionFile, dirname(sessionFile));
  let target: string | null;
  let prefill: string | null = null;
  if (fork) {
    const e = entryId ? sm.getEntry(entryId) : undefined;
    if (!e || e.type !== "message" || e.message?.role !== "user") {
      throw new PiFiError("invalid_request", "Pick one of your messages to fork from");
    }
    prefill = messageText(e.message);
    target = e.parentId ?? null;
    if (!target) return { sessionFile: null, prefill };
  } else {
    target = entryId ?? liveLeaf ?? sm.getLeafId();
    if (!target) {
      throw new PiFiError("invalid_request", "This session has nothing to branch yet");
    }
  }
  // Pi writes a branch file only once it holds a message; a branch of setup entries alone is empty.
  const hasMessages = (sm.getBranch(target) ?? []).some(
    (e: any) =>
      e?.type === "message" && (e.message?.role === "user" || e.message?.role === "assistant"),
  );
  if (!hasMessages) {
    if (fork) return { sessionFile: null, prefill };
    throw new PiFiError("invalid_request", "There is no conversation before that point");
  }
  const file = sm.createBranchedSession(target);
  if (!file || (checkFile && !existsSync(file))) {
    throw new PiFiError("invalid_request", "Pi did not write a branched session");
  }
  return { sessionFile: file, prefill };
}

/**
 * Copy a session's conversation (its current leaf) into a new Pi session for `cwd`, stored where
 * Pi keeps that folder's sessions, so a session started there continues it. The source is untouched.
 */
/**
 * Where a fork ends: the assistant message that made the tool call asking for it, so turns the
 * source took after the call (while the target worktree was being created) stay out. Without a
 * tool call (an older coordinator), the leaf.
 */
function forkPoint(sm: any, toolCallId: string | undefined): string | null {
  const leaf: string | null = sm.getLeafId?.() ?? null;
  if (!leaf || !toolCallId) return leaf;
  const find = (entries: any[]): string | null => {
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      const content = e?.type === "message" && e.message?.role === "assistant" && e.message.content;
      if (
        Array.isArray(content) &&
        content.some((b: any) => b?.type === "toolCall" && b.id === toolCallId) &&
        typeof e.id === "string"
      )
        return e.id;
    }
    return null;
  };
  // Usually on the current branch; once the source rewound past the call, on another one. The
  // leaf would then carry a context the call never saw.
  const found = find(sm.getBranch(leaf) ?? []) ?? find(sm.getEntries?.() ?? []);
  if (found) return found;
  throw new PiFiError(
    "invalid_request",
    "The message that asked for this fork is not in the session, so it cannot be forked from there",
  );
}

export async function forkSessionTo(
  sessionFile: string,
  cwd: string,
  piBin?: string,
  load: (piBin?: string) => Promise<any | null> = loadPiSessionManager,
  toolCallId?: string,
): Promise<{ sessionId: string; sessionFile: string }> {
  const SM = await load(piBin);
  if (!SM) {
    throw new PiFiError("invalid_request", "Pi's SessionManager could not be loaded on this host");
  }
  // Opening a missing path would create it: never let a fork write its source.
  if (!existsSync(sessionFile) || statSync(sessionFile).size === 0) {
    throw new PiFiError("invalid_request", "This session is not saved yet, so it cannot be forked");
  }
  const sm = SM.open(sessionFile, undefined, cwd);
  const leaf = forkPoint(sm, toolCallId);
  const hasMessages =
    !!leaf &&
    (sm.getBranch(leaf) ?? []).some(
      (e: any) =>
        e?.type === "message" && (e.message?.role === "user" || e.message?.role === "assistant"),
    );
  if (!hasMessages) {
    throw new PiFiError("invalid_request", "This session has nothing to fork yet");
  }
  const file = sm.createBranchedSession(leaf);
  if (!file || !existsSync(file)) {
    throw new PiFiError("invalid_request", "Pi did not write a forked session");
  }
  return { sessionId: sm.getSessionId(), sessionFile: file };
}
