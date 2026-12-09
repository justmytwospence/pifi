import { createHash } from "node:crypto";
import { DiffResult, type Overlap, type Session, type Workspace } from "@pifi/protocol";
import type { MessageService } from "./agents/messages.js";
import type { CoordinatorContext } from "./context.js";
import type { SessionSettled } from "./event-hub.js";
import { LIVE_RUNTIMES } from "./sessions/service.js";
import type { Store } from "./store.js";
import { baseFor } from "./workspaces.js";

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
}

const filesKey = (workspaceId: string) => `overlap.files:${workspaceId}`;
const notifiedKey = (pair: string) => `overlap.notified:${pair}`;

export function overlapFiles(store: Store, workspaceId: string): WorkspaceFiles | null {
  return store.getSetting<WorkspaceFiles | null>(filesKey(workspaceId), null);
}

function fresh(store: Store, workspaceId: string): WorkspaceFiles | null {
  const entry = overlapFiles(store, workspaceId);
  // A list cut at the cap is not a branch's own work (a stale base); never compare it.
  if (!entry || entry.files.length >= MAX_STORED_FILES) return null;
  return store.now().getTime() - Date.parse(entry.at) <= FILES_TTL_MS ? entry : null;
}

interface Pair {
  key: string;
  projectId: string;
  a: Workspace;
  b: Workspace;
  files: string[];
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
    for (let j = i + 1; j < workspaces.length; j++) {
      const b = workspaces[j]!;
      const eb = entries.get(b.id);
      if (!eb) continue;
      const files = eb.files.filter((f) => inA.has(f)).sort();
      if (files.length === 0) continue;
      pairs.push({
        key: `${a.id}|${b.id}`,
        projectId,
        a,
        b,
        files,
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
        detectedAt: p.at,
      }),
    ),
  );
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
    const ws = store.workspaces.get(session.workspaceId);
    if (!ws || ws.archivedAt || ws.provenance === "main") return;
    const raw = await hostHub.request<unknown>(ws.hostId, {
      type: "workspace.diff",
      path: ws.path,
      base: baseFor(this.ctx, ws),
      file: null,
    });
    const diff = DiffResult.parse(raw);
    if (diff.files.length > MAX_STORED_FILES) {
      store.deleteSetting(filesKey(ws.id));
      this.notify(ws.projectId);
      return;
    }
    const entry: WorkspaceFiles = {
      head: ws.git.head ?? null,
      files: diff.files.map((f) => f.path).slice(0, MAX_STORED_FILES),
      at: store.nowIso(),
    };
    store.setSetting(filesKey(ws.id), entry);
    this.notify(ws.projectId);
  }

  /** Send a notice for every pair whose shared files changed since the last one. */
  notify(projectId: string): void {
    const { store } = this.ctx;
    const pairs = pairsOf(store, projectId);
    let sent = false;
    for (const pair of pairs) {
      const hash = createHash("sha256")
        .update(`${pair.key}\n${pair.files.join("\n")}`)
        .digest("hex");
      if (store.getSetting<string | null>(notifiedKey(pair.key), null) === hash) continue;
      store.tx(() => {
        let delivered = false;
        for (const [mine, other] of [
          [pair.a, pair.b],
          [pair.b, pair.a],
        ] as const) {
          const recipient = primaryLive(store, mine.id);
          if (!recipient) continue;
          const peer = primaryLive(store, other.id);
          const text = [
            "[PiFi overlap notice]",
            `Branch ${other.branch ?? "(detached)"}${peer ? ` (session ${peer.id})` : ""} changes the same files as your branch:`,
            ...pair.files.slice(0, MAX_NOTICE_FILES),
            ...(pair.files.length > MAX_NOTICE_FILES
              ? [`... and ${pair.files.length - MAX_NOTICE_FILES} more`]
              : []),
            "Coordinate with pifi_peers and pifi_send before editing them.",
          ].join("\n");
          const id = `ovl_${createHash("sha256")
            .update(`${pair.key}\n${recipient.id}\n${store.nowIso()}\n${text}`)
            .digest("hex")
            .slice(0, 32)}`;
          this.messages.captureCompletion({
            id,
            senderSessionId: null,
            recipientSessionId: recipient.id,
            body: { type: "overlap", workspaceIds: [pair.a.id, pair.b.id], files: pair.files },
            text,
            createdAt: store.nowIso(),
          });
          sent = true;
          delivered = true;
        }
        // Remember only what reached someone: a pair with no live session notifies later.
        if (delivered) store.setSetting(notifiedKey(pair.key), hash);
      });
    }
    // A pair that stopped overlapping is forgotten, so a new collision notifies again.
    const current = new Set(pairs.map((p) => p.key));
    const ids = new Set(store.workspaces.list("project_id = ?", [projectId]).map((w) => w.id));
    const notified = store.st
      .get("SELECT key FROM settings WHERE key LIKE 'overlap.notified:%'")
      .all() as { key: string }[];
    for (const { key } of notified) {
      const pair = key.slice("overlap.notified:".length);
      const [a, b] = pair.split("|");
      if (a && b && ids.has(a) && ids.has(b) && !current.has(pair)) store.deleteSetting(key);
    }
    if (sent) this.messages.wake();
  }
}
