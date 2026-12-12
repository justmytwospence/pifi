import { createHash } from "node:crypto";
import {
  ConflictsResult,
  DiffResult,
  type Overlap,
  type Session,
  type Workspace,
} from "@pifi/protocol";
import type { MessageService } from "./agents/messages.js";
import type { CoordinatorContext } from "./context.js";
import type { SessionSettled } from "./event-hub.js";
import { LIVE_RUNTIMES } from "./sessions/service.js";
import type { Store } from "./store.js";
import { baseFor, refreshWorkspaceStatus } from "./workspaces.js";

/** Changed files older than this say nothing about a branch's current work. */
const FILES_TTL_MS = 24 * 3_600_000;
const MAX_STORED_FILES = 500;
const MAX_OVERLAP_FILES = 50;
const MAX_NOTICE_FILES = 20;

/** The files a workspace changes against its base, as of the last time one of its sessions settled. */
export interface WorkspaceFiles {
  head: string | null;
  files: string[];
  at: string;
  /** The base the files were measured against; a list against another base says nothing now. */
  base?: string | null;
}

function baseOf(store: Store, workspaceId: string): string | null {
  const ws = store.workspaces.get(workspaceId);
  if (!ws) return null;
  return ws.baseBranch ?? store.checkouts.get(ws.checkoutId)?.defaultBranch ?? null;
}

const filesKey = (workspaceId: string) => `overlap.files:${workspaceId}`;
const conflictsKey = (pair: string) => `overlap.conflicts:${pair}`;

/** What `git merge-tree` predicted for a pair, at the two heads it compared. */
interface PairConflicts {
  heads: [string, string];
  files: string[] | null;
  at: string;
}
const notifiedKey = (pair: string) => `overlap.notified:${pair}`;

export function overlapFiles(store: Store, workspaceId: string): WorkspaceFiles | null {
  const entry = store.getSetting<WorkspaceFiles | null>(filesKey(workspaceId), null);
  if (!entry) return null;
  // A list cut at the cap, or measured against a base the branch no longer has (or by a
  // coordinator that did not record it), is not the branch's own work: never report it.
  if (entry.files.length >= MAX_STORED_FILES || entry.base === undefined) return null;
  return entry.base === baseOf(store, workspaceId) ? entry : null;
}

function fresh(store: Store, workspaceId: string): WorkspaceFiles | null {
  const entry = overlapFiles(store, workspaceId);
  if (!entry) return null;
  return store.now().getTime() - Date.parse(entry.at) <= FILES_TTL_MS ? entry : null;
}

/** The directories above a path (`a/b/c.ts`: `a`, `a/b`). */
function ancestorsOf(path: string): string[] {
  const dirs: string[] = [];
  for (let i = path.indexOf("/"); i > 0; i = path.indexOf("/", i + 1)) dirs.push(path.slice(0, i));
  return dirs;
}

/** Every directory that holds one of the files. */
function dirsOf(files: readonly string[]): Set<string> {
  return new Set(files.flatMap(ancestorsOf));
}

interface Pair {
  key: string;
  projectId: string;
  a: Workspace;
  b: Workspace;
  files: string[];
  /** Files a merge would conflict in at the current heads; [] merges cleanly; null: not predicted. */
  conflicts: string[] | null;
  /** The pair's last prediction, current or not. */
  last: PairConflicts | null;
  /** Either side has uncommitted work, which no prediction sees. */
  dirty: boolean;
  at: string;
}

/** Branches of a project (not its main checkout) that change at least one file in common. */
function pairsOf(store: Store, projectId: string): Pair[] {
  const workspaces = store.workspaces
    .list("project_id = ? AND archived_at IS NULL", [projectId])
    .filter((w) => w.provenance !== "main" && w.branch !== null)
    .sort((x, y) => x.id.localeCompare(y.id));
  const entries = new Map(workspaces.map((w) => [w.id, fresh(store, w.id)] as const));
  const pairs: Pair[] = [];
  for (let i = 0; i < workspaces.length; i++) {
    const a = workspaces[i]!;
    const ea = entries.get(a.id);
    if (!ea) continue;
    const inA = new Set(ea.files);
    const dirsA = dirsOf(ea.files);
    for (let j = i + 1; j < workspaces.length; j++) {
      const b = workspaces[j]!;
      const eb = entries.get(b.id);
      // Files measured against different bases (a stacked branch, a host whose default lags)
      // count different commits as each branch's own: their intersection means nothing.
      if (!eb || eb.base !== ea.base) continue;
      // The same path, or a file on one side where the other has a directory (both sides' paths).
      const inB = new Set(eb.files);
      const dirsB = dirsOf(eb.files);
      const clashes = (f: string, files: Set<string>, dirs: Set<string>) =>
        files.has(f) || dirs.has(f) || ancestorsOf(f).some((d) => files.has(d));
      const files = [
        ...new Set([
          ...eb.files.filter((f) => clashes(f, inA, dirsA)),
          ...ea.files.filter((f) => clashes(f, inB, dirsB)),
        ]),
      ].sort();
      if (files.length === 0) continue;
      const key = `${a.id}|${b.id}`;
      const predicted = store.getSetting<PairConflicts | null>(conflictsKey(key), null);
      // A prediction compares two commits: it says nothing once either tree has uncommitted work.
      const current =
        predicted &&
        !a.git.dirty &&
        !b.git.dirty &&
        ea.head !== null &&
        eb.head !== null &&
        predicted.heads[0] === ea.head &&
        predicted.heads[1] === eb.head;
      pairs.push({
        key,
        projectId,
        a,
        b,
        files,
        conflicts: current ? predicted.files : null,
        last: predicted,
        dirty: a.git.dirty || b.git.dirty,
        at: ea.at > eb.at ? ea.at : eb.at,
      });
    }
  }
  return pairs;
}

/** Overlaps in the given projects (every project when omitted). */
export function listOverlaps(store: Store, projectIds?: readonly string[]): Overlap[] {
  const ids = projectIds ?? store.projects.list().map((p) => p.id);
  return ids.flatMap((projectId) =>
    pairsOf(store, projectId).map(
      (p): Overlap => ({
        id: p.key,
        projectId,
        workspaceIds: [p.a.id, p.b.id],
        branches: [p.a.branch, p.b.branch],
        files: p.files.slice(0, MAX_OVERLAP_FILES),
        conflicts: p.conflicts ? p.conflicts.slice(0, MAX_OVERLAP_FILES) : p.conflicts,
        detectedAt: p.at,
      }),
    ),
  );
}

/**
 * What a pair's notice reports, or null when it needs none. Without a current prediction (a new
 * head not predicted yet or whose prediction failed, uncommitted work) the last predicted conflict
 * stands rather than flipping to an overlap notice and back on every measure; a pair last predicted
 * clean stays quiet until it has uncommitted work, which no prediction sees.
 */
function noticeOf(pair: Pair): { conflict: boolean; reported: string[] } | null {
  if (pair.conflicts !== null) {
    return pair.conflicts.length > 0 ? { conflict: true, reported: pair.conflicts } : null;
  }
  const last = pair.last?.files ?? null;
  if (last !== null && last.length > 0) return { conflict: true, reported: last };
  if (last !== null && !pair.dirty) return null;
  return { conflict: false, reported: pair.files };
}

function primaryLive(store: Store, workspaceId: string): Session | undefined {
  const live = store.sessions
    .list("workspace_id = ? AND archived_at IS NULL", [workspaceId])
    .filter((s) => LIVE_RUNTIMES.includes(s.runtime) && !s.readOnly);
  return (
    live.find((s) => s.primary) ??
    live.sort((x, y) => y.lastActivityAt.localeCompare(x.lastActivityAt))[0]
  );
}

/**
 * Tells sessions when their branch changes the same files as another branch of the project.
 * The files are measured once per settled session (`workspace.diff`), and a notice goes to each
 * side's primary live session through its inbox, once per distinct set of shared files.
 */
export class OverlapService {
  private readonly onSettled = (event: SessionSettled) => {
    void this.measure(event.session).catch((err) => {
      this.ctx.log.debug({ err, sessionId: event.session.id }, "overlap check failed");
    });
  };

  constructor(
    private readonly ctx: CoordinatorContext,
    private readonly messages: MessageService,
  ) {}

  start(): void {
    this.ctx.hub.on("session.settled", this.onSettled);
  }

  stop(): void {
    this.ctx.hub.off("session.settled", this.onSettled);
  }

  list(projectIds?: readonly string[]): Overlap[] {
    return listOverlaps(this.ctx.store, projectIds);
  }

  /** Measure the session's workspace, then notify. Exposed for tests. */
  async measure(session: Session): Promise<void> {
    const { store, hostHub } = this.ctx;
    if (!session.workspaceId || !session.projectId) return;
    const stored = store.workspaces.get(session.workspaceId);
    if (!stored || stored.archivedAt || stored.provenance === "main") return;
    // The stored git state is as old as the last scan: the session that just settled may have
    // committed or left work uncommitted, and the prediction below depends on both.
    const ws = await refreshWorkspaceStatus(this.ctx, stored).catch(() => stored);
    // The base the files are measured against, read once: the checkout's default can move while
    // the diff runs, and the stored list must name the base it was measured against.
    const base = baseFor(this.ctx, ws);
    const raw = await hostHub.request<unknown>(ws.hostId, {
      type: "workspace.diff",
      path: ws.path,
      base,
      file: null,
    });
    const diff = DiffResult.parse(raw);
    // A rename touches its old path too: another branch editing or deleting it conflicts.
    const paths = [
      ...new Set(diff.files.flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path]))),
    ];
    if (paths.length > MAX_STORED_FILES) {
      store.deleteSetting(filesKey(ws.id));
      this.notify(ws.projectId);
      return;
    }
    const entry: WorkspaceFiles = {
      head: ws.git.head ?? null,
      files: paths,
      at: store.nowIso(),
      base,
    };
    store.setSetting(filesKey(ws.id), entry);
    await this.predict(ws);
    this.notify(ws.projectId);
  }

  /**
   * Predict with `git merge-tree` whether this branch and each branch it overlaps would conflict,
   * for clean worktrees of one checkout (committed heads say all there is). Others stay unpredicted.
   */
  private async predict(ws: Workspace): Promise<void> {
    const { store, hostHub } = this.ctx;
    if (!hostHub.supportsGitConflicts(ws.hostId)) return;
    const todo: { key: string; heads: [string, string] }[] = [];
    for (const pair of pairsOf(store, ws.projectId)) {
      if (pair.a.id !== ws.id && pair.b.id !== ws.id) continue;
      const a = store.workspaces.get(pair.a.id);
      const b = store.workspaces.get(pair.b.id);
      if (!a || !b || a.checkoutId !== b.checkoutId || a.git.dirty || b.git.dirty) continue;
      const ha = overlapFiles(store, a.id)?.head ?? null;
      const hb = overlapFiles(store, b.id)?.head ?? null;
      if (!ha || !hb) continue;
      const known = store.getSetting<PairConflicts | null>(conflictsKey(pair.key), null);
      if (known && known.heads[0] === ha && known.heads[1] === hb) continue;
      todo.push({ key: pair.key, heads: [ha, hb] });
    }
    if (todo.length === 0) return;
    try {
      const raw = await hostHub.request(ws.hostId, {
        type: "workspace.conflicts",
        checkoutPath: store.checkouts.require(ws.checkoutId).path,
        pairs: todo.slice(0, 50).map((t) => ({ ours: t.heads[0], theirs: t.heads[1] })),
      });
      const { results } = ConflictsResult.parse(raw);
      const at = store.nowIso();
      todo.slice(0, 50).forEach((t, i) => {
        const r = results[i];
        if (!r || r.ours !== t.heads[0] || r.theirs !== t.heads[1]) return;
        store.setSetting(conflictsKey(t.key), {
          heads: t.heads,
          files: r.conflicts,
          at,
        } satisfies PairConflicts);
      });
    } catch (err) {
      this.ctx.log.debug({ err, workspaceId: ws.id }, "conflict prediction failed");
    }
  }

  /** Send a notice for every pair whose shared files changed since the last one. */
  notify(projectId: string): void {
    const { store } = this.ctx;
    const pairs = pairsOf(store, projectId);
    let sent = false;
    for (const pair of pairs) {
      const notice = noticeOf(pair);
      const stored = store.getSetting<string | null>(notifiedKey(pair.key), null);
      if (!notice) {
        // A pair that merges cleanly needs no coordination, and a conflict that comes back later
        // (even the same one) is news again. An overlap already told stays told.
        if (stored !== null && !stored.startsWith("overlap:")) {
          store.deleteSetting(notifiedKey(pair.key));
        }
        continue;
      }
      const { conflict, reported } = notice;
      const kind = conflict ? "conflict" : "overlap";
      const hash = createHash("sha256")
        .update(`${pair.key}\n${kind}\n${reported.join("\n")}`)
        .digest("hex");
      // Older coordinators stored the bare hash.
      if (stored === `${kind}:${hash}` || stored === hash) continue;
      store.tx(() => {
        let delivered = false;
        for (const [mine, other] of [
          [pair.a, pair.b],
          [pair.b, pair.a],
        ] as const) {
          const recipient = primaryLive(store, mine.id);
          if (!recipient) continue;
          const peer = primaryLive(store, other.id);
          const who = `${other.branch ?? "(detached)"}${peer ? ` (session ${peer.id})` : ""}`;
          const text = [
            conflict ? "[PiFi conflict notice]" : "[PiFi overlap notice]",
            conflict
              ? `Merging branch ${who} with your branch would conflict in:`
              : `Branch ${who} changes the same files as your branch:`,
            ...reported.slice(0, MAX_NOTICE_FILES),
            ...(reported.length > MAX_NOTICE_FILES
              ? [`... and ${reported.length - MAX_NOTICE_FILES} more`]
              : []),
            conflict
              ? "Coordinate with pifi_send before either branch lands."
              : "Coordinate with pifi_peers and pifi_send before editing them.",
          ].join("\n");
          const id = `ovl_${createHash("sha256")
            .update(`${pair.key}\n${recipient.id}\n${store.nowIso()}\n${text}`)
            .digest("hex")
            .slice(0, 32)}`;
          this.messages.captureCompletion({
            id,
            senderSessionId: null,
            recipientSessionId: recipient.id,
            body: {
              type: conflict ? "conflict" : "overlap",
              workspaceIds: [pair.a.id, pair.b.id],
              files: reported,
            },
            text,
            createdAt: store.nowIso(),
            wake: "warm",
          });
          sent = true;
          delivered = true;
        }
        // Remember only what reached someone: a pair with no live session notifies later.
        if (delivered) store.setSetting(notifiedKey(pair.key), `${kind}:${hash}`);
      });
    }
    // A pair that stopped overlapping is forgotten (what it was told and its last prediction), so
    // a new collision notifies again and is not mistaken for an old conflict.
    const current = new Set(pairs.map((p) => p.key));
    const ids = new Set(store.workspaces.list("project_id = ?", [projectId]).map((w) => w.id));
    const remembered = store.st
      .get(
        "SELECT key FROM settings WHERE key LIKE 'overlap.notified:%' OR key LIKE 'overlap.conflicts:%'",
      )
      .all() as { key: string }[];
    for (const { key } of remembered) {
      const pair = key.slice(key.indexOf(":") + 1);
      const [a, b] = pair.split("|");
      if (a && b && ids.has(a) && ids.has(b) && !current.has(pair)) store.deleteSetting(key);
    }
    if (sent) this.messages.wake();
  }
}
