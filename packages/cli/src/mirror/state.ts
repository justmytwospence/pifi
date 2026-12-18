import { basename } from "node:path";
import type {
  Checkout,
  Client,
  Host,
  Project,
  Scope,
  Session,
  TrackedIssue,
  Workspace,
} from "@pifi/protocol";
import { buildBranches, issueBranchSet, sessionInScope } from "@pifi/protocol";
import { PiFiClient } from "@pifi/terminal";
import { CliError, type ConnectionFlags, resolveConnection } from "../config.js";
import type { Ctx } from "../context.js";

/** How long a typed pane command may take to claim its pane before we try again. */
export const PENDING_MS = 15_000;
/** Marks the tab or window of a session that another session started. */
export const STARTED_MARK = "↳ ";

/** The mark for a session started by another session, else nothing. */
export function startedMark(s: Session): string {
  return s.startedBy?.kind === "session" ? STARTED_MARK : "";
}

/** A new session gets this long to be claimed by the tab that created it (the picker). */
export const NEW_SESSION_GRACE_MS = 5_000;
export interface MirrorState {
  sessions: Session[];
  workspaces: Workspace[];
  projects: Project[];
  hosts: Host[];
  checkouts: Checkout[];
  scopes: Scope[];
  /** Tracked issues (decide a GitHub scope's sessions); absent in older fixtures. */
  issues?: TrackedIssue[];
  /** Clients and their recorded bindings; absent in older fixtures. */
  clients?: Client[];
}

/** What a client mirrors: a scope, everything (null) or nothing ("off"). */
export type MirrorScope = Scope | null | "off";

export const LIVE_RUNTIMES: Session["runtime"][] = ["starting", "idle", "running", "waiting_input"];

/**
 * Sessions with a tab: not archived, not read-only subagent views, and with a Pi terminal now or
 * when resumed (their host runs terminal sessions, and they are not running headless); oldest
 * first. A starting session counts: its terminal flag is set once it has started.
 */
export function mirroredSessions(st: MirrorState): Session[] {
  const terminalHosts = new Set(
    st.hosts.filter((h) => h.capabilities?.terminal === true).map((h) => h.id),
  );
  return st.sessions
    .filter((s) => s.archivedAt === null && !s.readOnly && terminalHosts.has(s.hostId))
    .filter(
      (s) => s.runtime === "starting" || !LIVE_RUNTIMES.includes(s.runtime) || s.terminal === true,
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** Connect a live client and read the mirror's view of PiFi. */
export async function loadMirrorState(
  ctx: Ctx,
  flags: ConnectionFlags,
  timeoutMs = 15_000,
): Promise<{ client: PiFiClient; state: () => MirrorState }> {
  const conn = resolveConnection(flags, ctx.env, ctx.paths);
  const client = new PiFiClient({ coordinatorUrl: conn.url, credential: conn.credential });
  client.connect();
  await new Promise<void>((resolve, reject) => {
    if (client.store.getState().synced) return resolve();
    const timer = setTimeout(() => {
      off();
      client.close();
      reject(new CliError("PiFi is not reachable"));
    }, timeoutMs);
    const off = client.onLive(() => {
      clearTimeout(timer);
      off();
      resolve();
    });
  });
  return { client, state: () => mirrorStateOf(client) };
}

export function mirrorStateOf(client: PiFiClient): MirrorState {
  const s = client.store.getState();
  return {
    sessions: Object.values(s.sessions),
    workspaces: Object.values(s.workspaces),
    projects: Object.values(s.projects),
    hosts: Object.values(s.hosts),
    checkouts: Object.values(s.checkouts),
    scopes: Object.values(s.scopes),
    issues: Object.values(s.issues ?? {}),
    clients: Object.values(s.clients ?? {}),
  };
}

/** `mirroredSessions` limited to a scope (all of them without one). */
export function scopedSessions(
  st: MirrorState,
  scope: MirrorScope,
  clientId: string | null = null,
): Session[] {
  const all = mirroredSessions(st);
  const followed = followedSessions(st, clientId);
  if (scope === null) return all;
  if (scope === "off") return all.filter((s) => followed.has(s.id));
  const workspaces = Object.fromEntries(st.workspaces.map((w) => [w.id, w]));
  const issueSet = issueBranchSet(scope, st.issues ?? []);
  return all.filter((s) => followed.has(s.id) || sessionInScope(scope, s, workspaces, issueSet));
}

/**
 * The sessions started, directly or through others, by a session whose Pi runs (or last ran) by
 * hand in this client: the client shows them whatever it mirrors.
 */
export function followedSessions(
  st: Pick<MirrorState, "sessions">,
  clientId: string | null,
): Set<string> {
  if (!clientId) return new Set();
  return startedFrom(st, (next) => placedIn(next) === clientId);
}

/**
 * The sessions started, directly or through others, by one of `roots` (the sessions a client shows):
 * the client shows them too, whatever it mirrors.
 */
export function followedFrom(st: Pick<MirrorState, "sessions">, roots: Set<string>): Set<string> {
  if (roots.size === 0) return new Set();
  return startedFrom(st, (next) => roots.has(next.id));
}

/** Sessions with an ancestor (at most 8 `startedBy` hops up) that `isRoot` accepts. */
function startedFrom(
  st: Pick<MirrorState, "sessions">,
  isRoot: (s: Session) => boolean,
): Set<string> {
  const out = new Set<string>();
  const byId = new Map(st.sessions.map((s) => [s.id, s]));
  for (const s of st.sessions) {
    const seen = new Set([s.id]);
    let cur = s;
    for (let hops = 0; hops < 8; hops++) {
      if (cur.startedBy?.kind !== "session") break;
      const next = byId.get(cur.startedBy.sessionId);
      if (!next || seen.has(next.id)) break;
      if (isRoot(next)) {
        out.add(s.id);
        break;
      }
      seen.add(next.id);
      cur = next;
    }
  }
  return out;
}

/** A stopped session counts as active for this long after its last activity. */
export const RECENT_MS = 48 * 60 * 60_000;

/** The client a session's Pi runs, or last ran, in by hand (an own pane), if any. */
export function placedIn(s: Pick<Session, "external" | "place">): string | null {
  return s.place?.terminalId ?? s.external?.client ?? null;
}

/** The live session whose Pi runs by hand in this client's `pane`, if any. */
export function paneSession(
  st: Pick<MirrorState, "sessions">,
  clientId: string,
  pane: string,
): string | null {
  const s = st.sessions.find(
    (x) =>
      x.archivedAt === null &&
      x.external?.client === clientId &&
      x.place?.pane === pane &&
      LIVE_RUNTIMES.includes(x.runtime),
  );
  return s?.id ?? null;
}

/**
 * Active: live (including waiting for input), unread, or active in the last 48 hours. Only active
 * branches get a tab opened for them. A pin is membership in a scope only, not activity.
 */
export function isActive(s: Session, now: number): boolean {
  return (
    LIVE_RUNTIMES.includes(s.runtime) ||
    !!s.unreadSince ||
    now - Date.parse(s.lastActivityAt) < RECENT_MS
  );
}

/**
 * The sessions a mirror opens a tab or window for: one per active branch in the scope (its primary,
 * or its latest session the scope holds when the primary is not in it); oldest first. Extras are opened on demand (the picker), and a session whose Pi runs by
 * hand in `clientId` (an own pane there) gets none.
 */
export function wantedSessions(
  st: MirrorState,
  scope: MirrorScope,
  now: number,
  clientId: string | null = null,
): Session[] {
  const kept = new Map(scopedSessions(st, scope, clientId).map((s) => [s.id, s]));
  const followed = followedSessions(st, clientId);
  const { branches } = buildBranches({
    workspaces: st.workspaces,
    sessions: st.sessions,
    issues: [],
  });
  const out = new Map<string, Session>();
  const add = (id: string | undefined) => {
    const s = id ? kept.get(id) : undefined;
    if (!s || (clientId && placedIn(s) === clientId)) return;
    if (isActive(s, now)) out.set(s.id, s);
  };
  const workspaces = Object.fromEntries(st.workspaces.map((w) => [w.id, w]));
  const issueSet = scope && scope !== "off" ? issueBranchSet(scope, st.issues ?? []) : null;
  const inScope = (x: Session) =>
    followed.has(x.id) ||
    (scope !== "off" && (!scope || sessionInScope(scope, x, workspaces, issueSet)));
  for (const b of branches) {
    // The primary; when the scope holds only other sessions of the branch (pins), its latest one.
    const rep = b.primary && inScope(b.primary) ? b.primary : b.extras.find(inScope);
    add(rep?.id);
  }
  return [...out.values()].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
}

const SPACE_LABEL_MAX = 40;

function capLabel(label: string): string {
  return label.length > SPACE_LABEL_MAX ? `${label.slice(0, SPACE_LABEL_MAX - 1)}…` : label;
}

/** The PiFi space a session belongs to: its workspace, else its host and cwd. */
export function spaceKey(s: Session): string {
  return s.workspaceId ?? `cwd:${s.hostId}:${s.cwd}`;
}

/** `<project>[ · <branch>][ · <host>]`, at most 40 characters. */
export function spaceLabel(key: string, st: MirrorState): string {
  const w = st.workspaces.find((x) => x.id === key);
  if (w) {
    const project = st.projects.find((p) => p.id === w.projectId)?.name ?? basename(w.path);
    let label = project;
    if (w.provenance !== "main") label += ` · ${w.branch ?? basename(w.path)}`;
    const hosts = new Set(
      st.checkouts.filter((c) => c.projectId === w.projectId).map((c) => c.hostId),
    );
    if (hosts.size >= 2) {
      const hostName = st.hosts.find((h) => h.id === w.hostId)?.name ?? w.hostId;
      label += ` · ${hostName}`;
    }
    return capLabel(label);
  }
  const cwd = key.split(":").slice(2).join(":");
  const s = st.sessions.find((x) => spaceKey(x) === key);
  const project = (s?.projectId && st.projects.find((p) => p.id === s.projectId)?.name) || null;
  return capLabel(`${project ?? basename(cwd)} · ${basename(cwd)}`);
}

/** A linked worktree on this machine, which herdr groups under its repository's space. */
export interface WorktreeTarget {
  /** The repository's main checkout. */
  root: string;
  /** The worktree's checkout. */
  path: string;
  branch: string;
}

/**
 * The PiFi workspace behind a space key, when it is a linked worktree of a checkout on this
 * machine's host (a path on another host means nothing here).
 */
export function worktreeOfKey(
  key: string,
  st: MirrorState,
  localHostId: string | null,
): WorktreeTarget | null {
  const w = st.workspaces.find((x) => x.id === key);
  if (!w?.branch || !localHostId || w.hostId !== localHostId) return null;
  const c = st.checkouts.find((x) => x.id === w.checkoutId);
  if (!c?.path || c.path === w.path) return null;
  return { root: c.path, path: w.path, branch: w.branch };
}

/** The project a space key belongs to, if any. */
export function projectOfKey(key: string, st: MirrorState): string | null {
  const w = st.workspaces.find((x) => x.id === key);
  if (w) return w.projectId;
  return st.sessions.find((s) => spaceKey(s) === key)?.projectId ?? null;
}
