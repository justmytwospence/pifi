import type { Session } from "@pifi/protocol";

import {
  type AgentState,
  agentReport,
  agentState,
  followedSessions,
  LIVE_RUNTIMES,
  lingeringSessions,
  type MirrorScope,
  type MirrorState,
  mirroredSessions,
  NEW_SESSION_GRACE_MS,
  PENDING_MS,
  scopedSessions,
  spaceKey,
  spaceLabel,
  startedMark,
  wantedSessions,
} from "../mirror/state.js";

export type { AgentState, MirrorState };
export {
  agentReport,
  agentState,
  LIVE_RUNTIMES,
  mirroredSessions,
  NEW_SESSION_GRACE_MS,
  PENDING_MS,
  spaceKey,
  spaceLabel,
};

/** The herdr source (and agent name) this integration reports as. */
export const SOURCE = "pifi";
/** The pane token naming the session a pane shows (herdr keeps session refs only for its own integrations). */
export const SESSION_TOKEN = "pifi_session";
/**
 * The pane token marking a one-time view (Open once): the pane shows a session without the
 * mirror's lifecycle. Kept in herdr's pane metadata, so a daemon restart still knows it.
 */
export const VIEW_TOKEN = "pifi_view";
/** The `pane` option a one-time view runs with. */
export const VIEW_ONLY_FLAG = "--view-only-lifecycle";
const LABEL_MAX = 40;

export interface HerdrPane {
  pane_id: string;
  tab_id: string;
  workspace_id: string;
  cwd?: string | null;
  agent_session?: { source: string; agent: string; kind: string; value: string } | null;
  tokens?: Record<string, string> | null;
  /** The agent herdr shows in the pane; cleared once the pane is back at its shell. */
  agent?: string | null;
}

export interface HerdrTab {
  tab_id: string;
  workspace_id: string;
  label: string;
}

export interface HerdrWorkspace {
  workspace_id: string;
  label: string;
  number: number;
  /** herdr's view of the checkout a space is in; absent for a space outside a repository. */
  worktree?: { checkout_path: string; is_linked_worktree: boolean } | null;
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

export interface HerdrSnapshot {
  workspaces: HerdrWorkspace[];
  tabs: HerdrTab[];
  panes: HerdrPane[];
  /** The tab herdr has focused. */
  focusedTabId?: string | null;
}

export interface SpaceRecord {
  key: string;
  label: string;
}

/** A tab Open once created for one session (persisted, never one of the mirror's own tabs). */
export interface ViewerRecord {
  sessionId: string;
  tabId: string;
  workspaceId: string;
  clientId: string;
  /** When it was created (ms). */
  at: number;
}

/** A space Open once created: a repository's (a plain shell) or a worktree's. Never the mirror's. */
export interface ViewSpaceRecord {
  /** The PiFi space key (workspace id) it was opened for, or `checkout:<root>` for a repository. */
  key: string;
  /** The space it was grouped under, if any. */
  parent: string | null;
}

export interface MirrorMemory {
  /** herdr workspace id -> the PiFi space it mirrors (persisted). */
  spaces: Record<string, SpaceRecord>;
  /** herdr tab id -> session id, for tabs the mirror created (persisted). */
  ownTabs: Record<string, string>;
  /** session id -> a pane command typed but not yet claimed. */
  pending: Record<string, { tabId: string; at: number }>;
  /** Tabs where the new-session picker was typed, or that must never get it. */
  offered: Set<string>;
  /** session id -> title just requested from a tab rename. */
  titleOverrides: Record<string, string>;
  /** session id -> its `lastActivityAt` when you closed its tab: not reopened until it changes. */
  hidden: Record<string, string>;
  /** pane id -> a one-time view (persisted apart from `ownTabs`). */
  viewers: Record<string, ViewerRecord>;
  /** herdr workspace id -> a space Open once created (persisted apart from `spaces`). */
  viewSpaces: Record<string, ViewSpaceRecord>;
}

export interface MirrorPlan {
  closeTabs: { tabId: string; sessionId: string }[];
  moves: { paneId: string; sessionId: string; toWorkspaceId: string | null; label: string }[];
  createSpaces: {
    key: string;
    label: string;
    cwd: string | null;
    firstSessionId: string;
    firstTabLabel: string;
    insertIndex: number | null;
    /** A local linked worktree: the new space joins herdr's group under its repository. */
    worktree: WorktreeTarget | null;
  }[];
  createTabs: { workspaceId: string; sessionId: string; label: string; cwd: string | null }[];
  restarts: { paneId: string; sessionId: string }[];
  renameTabs: { tabId: string; label: string }[];
  renameSpaces: { workspaceId: string; label: string }[];
  closeSpaces: string[];
  reports: {
    paneId: string;
    sessionId: string;
    state: AgentState;
    message: string;
    displayAgent: string;
    /** A one-time view: its resume command keeps the view-only lifecycle. */
    viewOnly?: boolean;
  }[];
  offers: { tabId: string; paneId: string; workspaceKey: string | null }[];
  spaces: Record<string, SpaceRecord>;
}

export function emptyMemory(): MirrorMemory {
  return {
    spaces: {},
    ownTabs: {},
    pending: {},
    offered: new Set(),
    titleOverrides: {},
    hidden: {},
    viewers: {},
    viewSpaces: {},
  };
}

/** Whether a pane is a one-time view: recorded by this daemon, or marked in its metadata. */
export function isViewerPane(p: HerdrPane, mem: Pick<MirrorMemory, "viewers">): boolean {
  return mem.viewers[p.pane_id] !== undefined || !!p.tokens?.[VIEW_TOKEN];
}

/** The `pane` arguments of a session's pane command (and herdr resume command). */
export function paneArgs(sessionId: string, viewOnly = false): string[] {
  return viewOnly ? ["pane", sessionId, VIEW_ONLY_FLAG] : ["pane", sessionId];
}

function cap(label: string): string {
  return label.length > LABEL_MAX ? `${label.slice(0, LABEL_MAX - 1)}…` : label;
}

function hostName(st: MirrorState, hostId: string): string {
  return st.hosts.find((h) => h.id === hostId)?.name ?? hostId;
}

/** The project a space key belongs to, if any. */
export function projectOfKey(key: string, st: MirrorState): string | null {
  const w = st.workspaces.find((x) => x.id === key);
  if (w) return w.projectId;
  return st.sessions.find((s) => spaceKey(s) === key)?.projectId ?? null;
}

/** The session's title; a session started by another session is marked, so its tab reads as a child. */
export function tabLabel(s: Session, overrides: Record<string, string> = {}): string {
  return cap(`${startedMark(s)}${overrides[s.id] ?? s.title}`);
}

export function claimedSession(p: HerdrPane): string | null {
  const token = p.tokens?.[SESSION_TOKEN];
  if (token) return token;
  return p.agent_session?.source === SOURCE ? p.agent_session.value : null;
}

/**
 * Compare PiFi with the paired herdr session and say what to change. Pure. Tabs are opened
 * for `wantedSessions` (active branches); a tab showing any other session in the scope stays
 * while it exists, unless the mirror opened it and its branch is no longer active.
 */
export function planMirror(
  st: MirrorState,
  h: HerdrSnapshot,
  mem: MirrorMemory,
  now: number,
  scope: MirrorScope = null,
  clientId: string | null = null,
): MirrorPlan {
  const plan: MirrorPlan = {
    closeTabs: [],
    moves: [],
    createSpaces: [],
    createTabs: [],
    restarts: [],
    renameTabs: [],
    renameSpaces: [],
    closeSpaces: [],
    reports: [],
    offers: [],
    spaces: {},
  };
  const localHost = st.clients?.find((c) => c.id === clientId)?.hostId ?? null;
  // A local worktree's space is named by its branch, as herdr names its worktree spaces.
  const labelOf = (key: string) => worktreeOfKey(key, st, localHost)?.branch ?? spaceLabel(key, st);
  // A client that mirrors nothing acts only on the sessions started from its own panes, and on
  // the spaces it opened for them.
  const followed = scope === "off" ? followedSessions(st, clientId) : null;
  const M = new Map(scopedSessions(st, scope, clientId).map((s) => [s.id, s]));
  const W = new Map(wantedSessions(st, scope, now, clientId).map((s) => [s.id, s]));
  const linger = lingeringSessions(st, scope);
  const workspaces = [...h.workspaces].sort((a, b) => a.number - b.number);
  const present = new Set(workspaces.map((w) => w.workspace_id));
  const tabsPresent = new Set(h.tabs.map((t) => t.tab_id));
  const panesOfTab = new Map<string, HerdrPane[]>();
  for (const p of h.panes) panesOfTab.set(p.tab_id, [...(panesOfTab.get(p.tab_id) ?? []), p]);
  // One-time views (Open once): their claims count against duplicates, nothing else. The mirror
  // never closes, moves, restarts, renames or offers in them, and they never make a space its own.
  const viewerPane = (p: HerdrPane) => isViewerPane(p, mem);
  const viewerTabs = new Set(h.panes.filter(viewerPane).map((p) => p.tab_id));
  for (const v of Object.values(mem.viewers)) viewerTabs.add(v.tabId);
  const viewSpaces = new Set(Object.keys(mem.viewSpaces));

  // 1-2. Claims and space keys.
  const claimedPanes = new Map<string, HerdrPane[]>(); // session id -> panes
  const keyVotes = new Map<string, Map<string, number>>(); // workspace -> key -> votes
  const firstKey = new Map<string, string>();
  for (const p of h.panes) {
    const sid = claimedSession(p);
    if (!sid) continue;
    claimedPanes.set(sid, [...(claimedPanes.get(sid) ?? []), p]);
    const s = M.get(sid);
    if (!s || viewerPane(p)) continue;
    const key = spaceKey(s);
    const votes = keyVotes.get(p.workspace_id) ?? new Map<string, number>();
    votes.set(key, (votes.get(key) ?? 0) + 1);
    keyVotes.set(p.workspace_id, votes);
    if (!firstKey.has(p.workspace_id)) firstKey.set(p.workspace_id, key);
  }
  const keyOfSpace = new Map<string, string>();
  for (const w of workspaces) {
    const votes = keyVotes.get(w.workspace_id);
    if (votes && votes.size > 0) {
      let best = firstKey.get(w.workspace_id)!;
      for (const [k, n] of votes) if (n > (votes.get(best) ?? 0)) best = k;
      keyOfSpace.set(w.workspace_id, best);
    } else if (mem.spaces[w.workspace_id]) {
      keyOfSpace.set(w.workspace_id, mem.spaces[w.workspace_id]!.key);
    }
  }
  const spaceOfKey = new Map<string, string>();
  for (const w of workspaces) {
    const k = keyOfSpace.get(w.workspace_id);
    if (k && !spaceOfKey.has(k)) spaceOfKey.set(k, w.workspace_id);
  }

  // 3. Tabs of sessions that are gone.
  for (const t of h.tabs) {
    const panes = panesOfTab.get(t.tab_id) ?? [];
    if (panes.length === 0 || viewerTabs.has(t.tab_id)) continue;
    const owners = new Set(panes.map(claimedSession));
    if (owners.size !== 1) continue;
    const sid = [...owners][0];
    if (!sid) continue;
    if (followed && !followed.has(sid)) continue;
    // A tab the mirror opened goes once its branch is no longer active; one you opened stays.
    const inactive = M.has(sid) && !W.has(sid) && mem.ownTabs[t.tab_id] === sid;
    if (M.has(sid) && !inactive) continue;
    // A session that stopped out of the scope or went inactive keeps the tab you are in until you leave it.
    if (t.tab_id === h.focusedTabId && (inactive || linger.has(sid))) continue;
    plan.closeTabs.push({ tabId: t.tab_id, sessionId: sid });
  }

  // 4. Panes in the wrong space.
  const movingTo = new Set<string>();
  for (const [sid, panes] of claimedPanes) {
    const s = M.get(sid);
    if (!s) continue;
    const key = spaceKey(s);
    for (const p of panes) {
      if (viewerPane(p)) continue;
      // Only the first space with a key is that key's space; duplicates merge into it.
      const target = spaceOfKey.get(key) ?? null;
      if (target === p.workspace_id) continue;
      if (target === null) {
        if (movingTo.has(key)) continue; // one new space per key; the rest follow next time
        movingTo.add(key);
      }
      plan.moves.push({
        paneId: p.pane_id,
        sessionId: sid,
        toWorkspaceId: target,
        label: target === null ? labelOf(key) : tabLabel(s, mem.titleOverrides),
      });
    }
  }

  // 5-7. Spaces and tabs for sessions without a pane.
  // A one-time view just opened counts before its pane claims the session.
  const panesPresent = new Set(h.panes.map((p) => p.pane_id));
  const viewing = new Set(
    Object.entries(mem.viewers)
      .filter(([pane]) => panesPresent.has(pane))
      .map(([, v]) => v.sessionId),
  );
  const fresh = (sid: string) => {
    const p = mem.pending[sid];
    return (p !== undefined && now - p.at < PENDING_MS) || viewing.has(sid);
  };
  const createdKeys = new Set<string>();
  for (const s of W.values()) {
    if (claimedPanes.has(s.id) || fresh(s.id)) continue;
    if (mem.hidden[s.id] === s.lastActivityAt) continue;
    if (now - Date.parse(s.createdAt) < NEW_SESSION_GRACE_MS) continue;
    const key = spaceKey(s);
    const space = spaceOfKey.get(key);
    if (!space) {
      if (movingTo.has(key) || createdKeys.has(key)) continue;
      createdKeys.add(key);
      const w = st.workspaces.find((x) => x.id === key);
      const cwd = w ? w.path : key.startsWith("cwd:") ? key.split(":").slice(2).join(":") : null;
      const project = projectOfKey(key, st);
      let insertIndex: number | null = null;
      if (project) {
        workspaces.forEach((ws, i) => {
          const k = keyOfSpace.get(ws.workspace_id);
          if (k && projectOfKey(k, st) === project) insertIndex = i + 1;
        });
      }
      plan.createSpaces.push({
        key,
        label: labelOf(key),
        cwd,
        firstSessionId: s.id,
        firstTabLabel: tabLabel(s, mem.titleOverrides),
        insertIndex,
        worktree: worktreeOfKey(key, st, localHost),
      });
      continue;
    }
    const ownTab = Object.entries(mem.ownTabs).find(
      ([tabId, sid]) => sid === s.id && tabsPresent.has(tabId),
    );
    if (ownTab) {
      const pane = panesOfTab.get(ownTab[0])?.[0];
      if (pane) plan.restarts.push({ paneId: pane.pane_id, sessionId: s.id });
      continue;
    }
    const w = st.workspaces.find((x) => x.id === key);
    plan.createTabs.push({
      workspaceId: space,
      sessionId: s.id,
      label: tabLabel(s, mem.titleOverrides),
      cwd: w ? w.path : null,
    });
  }

  // A pane whose session token outlived its pane process (killed, crashed): run it again.
  for (const [sid, panes] of claimedPanes) {
    if (!M.has(sid) || fresh(sid)) continue;
    for (const p of panes) {
      if (viewerPane(p)) continue;
      if (p.tokens?.[SESSION_TOKEN] && p.agent !== SOURCE) {
        plan.restarts.push({ paneId: p.pane_id, sessionId: sid });
      }
    }
  }

  // 8. Tab labels follow session titles.
  for (const t of h.tabs) {
    if (viewerTabs.has(t.tab_id)) continue;
    const owners = new Set((panesOfTab.get(t.tab_id) ?? []).map(claimedSession).filter(Boolean));
    if (owners.size !== 1) continue;
    const s = M.get([...owners][0] as string);
    if (!s) continue;
    const label = tabLabel(s, mem.titleOverrides);
    if (t.label !== label) plan.renameTabs.push({ tabId: t.tab_id, label });
  }

  // 9. Space labels change only when PiFi's label changes.
  for (const w of workspaces) {
    const key = keyOfSpace.get(w.workspace_id);
    if (!key || viewSpaces.has(w.workspace_id)) continue;
    const computed = labelOf(key);
    const last = mem.spaces[w.workspace_id]?.label;
    if (last !== computed && w.label !== computed) {
      plan.renameSpaces.push({ workspaceId: w.workspace_id, label: computed });
    }
    plan.spaces[w.workspace_id] = { key, label: computed };
  }

  // 10. Own spaces with nothing left to show.
  const followedKeys = new Set(
    followed ? st.sessions.filter((s) => followed.has(s.id)).map(spaceKey) : [],
  );
  const liveKeys = new Set(
    [...W.values(), ...[...claimedPanes.keys()].flatMap((sid) => M.get(sid) ?? [])].map(spaceKey),
  );
  const claimedSpaces = new Set(
    h.panes.filter((p) => claimedSession(p) !== null).map((p) => p.workspace_id),
  );
  // A space of the mirror's that Open once grouped worktree spaces under stays while they do.
  const parents = new Set(
    Object.entries(mem.viewSpaces)
      .filter(([id, v]) => present.has(id) && v.parent !== null)
      .map(([, v]) => v.parent),
  );
  for (const [id, rec] of Object.entries(mem.spaces)) {
    if (!present.has(id)) continue;
    if (parents.has(id)) {
      plan.spaces[id] ??= rec;
      continue;
    }
    if (followed && !followedKeys.has(rec.key)) {
      plan.spaces[id] ??= rec;
      continue;
    }
    if (claimedSpaces.has(id) || liveKeys.has(rec.key)) {
      plan.spaces[id] ??= rec;
      continue;
    }
    plan.closeSpaces.push(id);
    delete plan.spaces[id];
  }

  // 11. State for each claimed pane.
  // One-time views report whatever the mirror shows.
  const all = new Map(mirroredSessions(st).map((s) => [s.id, s]));
  for (const [sid, panes] of claimedPanes) {
    for (const p of panes) {
      const viewOnly = viewerPane(p);
      const s = viewOnly ? all.get(sid) : M.get(sid);
      if (!s) continue;
      const { state, message } = agentReport(s);
      plan.reports.push({
        paneId: p.pane_id,
        sessionId: sid,
        state,
        message,
        displayAgent: `pi · ${hostName(st, s.hostId)}`,
        ...(viewOnly ? { viewOnly } : {}),
      });
    }
  }

  // 12. New tabs someone opened: offer the new-session picker.
  for (const t of h.tabs) {
    if (followed) break; // offered only where the client mirrors something
    const panes = panesOfTab.get(t.tab_id) ?? [];
    if (panes.length !== 1) continue;
    if (claimedSession(panes[0]!) !== null) continue;
    if (mem.ownTabs[t.tab_id] !== undefined || mem.offered.has(t.tab_id)) continue;
    if (viewerTabs.has(t.tab_id) || viewSpaces.has(t.workspace_id)) continue;
    const key = keyOfSpace.get(t.workspace_id);
    // Only spaces the mirror owns: in a mixed session, your own spaces stay plain shells.
    if (key === undefined) continue;
    plan.offers.push({
      tabId: t.tab_id,
      paneId: panes[0]!.pane_id,
      workspaceKey: key && !key.startsWith("cwd:") ? key : null,
    });
  }
  return plan;
}
