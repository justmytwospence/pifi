import {
  buildBranches,
  INPUT_ATTENTION_REASONS,
  isLiveRuntime,
  primarySession,
  type Session,
  type SessionLifecycleSettings,
  type UpdateSessionLifecycleSettings,
  workspaceLanded,
} from "@pifi/protocol";
import type { AttentionService } from "./attention.js";
import type { Store } from "./store.js";

export const DEFAULT_SESSION_LIFECYCLE: SessionLifecycleSettings = {
  archiveEndedAfterDays: 3,
  keepUnreadDays: 7,
  archiveWhenClosed: true,
  removeLandedWorktrees: false,
  sleepIdleAfterMinutes: 60,
};

export function sessionLifecycleSettings(store: Store): SessionLifecycleSettings {
  return {
    archiveEndedAfterDays: store.getSetting(
      "sessionArchiveDays",
      DEFAULT_SESSION_LIFECYCLE.archiveEndedAfterDays,
    ),
    keepUnreadDays: store.getSetting(
      "sessionArchiveUnreadDays",
      DEFAULT_SESSION_LIFECYCLE.keepUnreadDays,
    ),
    archiveWhenClosed: store.getSetting(
      "sessionArchiveOnLetGo",
      DEFAULT_SESSION_LIFECYCLE.archiveWhenClosed,
    ),
    removeLandedWorktrees: store.getSetting(
      "workspaceRemoveLanded",
      DEFAULT_SESSION_LIFECYCLE.removeLandedWorktrees,
    ),
    sleepIdleAfterMinutes: store.getSetting(
      "sessionSleepMinutes",
      DEFAULT_SESSION_LIFECYCLE.sleepIdleAfterMinutes,
    ),
  };
}

export function updateSessionLifecycleSettings(
  store: Store,
  patch: UpdateSessionLifecycleSettings,
): SessionLifecycleSettings {
  return store.tx(() => {
    if (patch.archiveEndedAfterDays !== undefined)
      store.setSetting("sessionArchiveDays", patch.archiveEndedAfterDays);
    if (patch.keepUnreadDays !== undefined)
      store.setSetting("sessionArchiveUnreadDays", patch.keepUnreadDays);
    if (patch.archiveWhenClosed !== undefined)
      store.setSetting("sessionArchiveOnLetGo", patch.archiveWhenClosed);
    if (patch.removeLandedWorktrees !== undefined)
      store.setSetting("workspaceRemoveLanded", patch.removeLandedWorktrees);
    if (patch.sleepIdleAfterMinutes !== undefined)
      store.setSetting("sessionSleepMinutes", patch.sleepIdleAfterMinutes);
    return sessionLifecycleSettings(store);
  });
}

export function sessionArchiveDays(store: Store): number {
  return sessionLifecycleSettings(store).archiveEndedAfterDays;
}

/**
 * Letting a session go archives it, except a task's session and the primary of a worktree branch
 * that has not landed: the branch keeps it until it lands or its worktree is removed.
 */
export function letGoArchives(store: Store, s: Session): boolean {
  if (!sessionLifecycleSettings(store).archiveWhenClosed) return false;
  if (s.taskId !== null || s.provenance === "subagent" || s.role === "overseer") return false;
  const ws = s.workspaceId ? store.workspaces.get(s.workspaceId) : undefined;
  if (!ws || ws.archivedAt || ws.provenance === "main") return true;
  if (workspaceLanded(ws)) return true;
  const tops = [
    ...store.sessions
      .list("workspace_id = ? AND archived_at IS NULL", [ws.id])
      .filter((x) => x.provenance !== "subagent" && x.id !== s.id),
    s,
  ];
  return primarySession(tops)?.id !== s.id;
}

/** Sessions with an open interaction: a pending one, or an unsupported one nobody resolved. */
export function sessionsWithOpenInteraction(store: Store): Set<string> {
  return new Set(
    store.interactions
      .list("state IN ('pending', 'unsupported')")
      .filter((i) => i.state === "pending" || i.resolution === null)
      .map((i) => i.sessionId),
  );
}

/**
 * Archive the ended sessions nobody will come back to:
 *
 * - sessions of a worktree that is gone, and of a branch whose pull request merged;
 * - an ended top-level session, idle for longer than the window (longer when unread), except the
 *   primary of a worktree branch that has not landed (the branch keeps it);
 * - an ended subagent idle for longer than the window, or whose parent is archived.
 *
 * Kept: live sessions, task sessions (the task owns them), sessions with an open interaction and
 * slept top-level sessions (sleep is not an ending: an idle session is never archived by age).
 * A pin is membership of a view only: it does not keep a session, and archiving removes it from
 * scopes. Archiving hides a session; it is unarchived when its Pi comes back, or by hand.
 */
export function archiveEndedSessions(
  store: Store,
  settings: SessionLifecycleSettings = sessionLifecycleSettings(store),
): Session[] {
  return store.tx(() => {
    const now = store.nowIso();
    const nowMs = Date.parse(now);
    const days = settings.archiveEndedAfterDays;
    const unreadDays = Math.max(days, settings.keepUnreadDays);
    // The Desk keeps its own chapters; retention never archives them.
    const sessions = store.sessions
      .list("archived_at IS NULL")
      .filter((s) => s.role !== "overseer");
    const active = store.workspaces.list("archived_at IS NULL");
    const activeIds = new Set(active.map((w) => w.id));
    const waiting = sessionsWithOpenInteraction(store);
    const { branches } = buildBranches({ workspaces: active, sessions, issues: [] });
    const expired = (s: Session) =>
      days > 0 &&
      Date.parse(s.lastActivityAt) < nowMs - (s.unreadSince ? unreadDays : days) * 86_400_000;
    const orphan = (s: Session) => s.workspaceId !== null && !activeIds.has(s.workspaceId);
    const archived = new Map<string, Session>();
    const archive = (s: Session) => {
      archived.set(s.id, store.putSession({ ...s, archivedAt: now }));
    };
    for (const b of branches) {
      const worktree = b.kind === "branch" && !b.main;
      const landed = worktree && b.stage === "merged";
      for (const s of [b.primary, ...b.extras]) {
        if (!s || isLiveRuntime(s.runtime) || s.taskId !== null || waiting.has(s.id)) continue;
        if (orphan(s) || landed) archive(s);
        else if (worktree && s === b.primary) continue;
        // Sleep only freed its process: it must not start an archive clock idle sessions never had.
        else if (expired(s) && s.endedBy !== "slept") archive(s);
      }
    }
    const known = new Map(sessions.map((s) => [s.id, s]));
    for (const b of branches) {
      for (const s of b.subagents) {
        if (isLiveRuntime(s.runtime) || waiting.has(s.id)) continue;
        const parentGone =
          !!s.parentSessionId && (archived.has(s.parentSessionId) || !known.has(s.parentSessionId));
        if (parentGone || orphan(s) || expired(s)) archive(s);
      }
    }
    return [...archived.values()];
  });
}

/**
 * Clear state left behind by older releases, at startup and with each retention sweep:
 *
 * - questions of sessions whose Pi is gone (a terminal-only dialog open when Pi exited, a question
 *   an adapter raised): their interactions expire and their input attention is resolved, so they
 *   no longer show "Needs input" or keep the session under Active or out of retention;
 * - pins of archived (or deleted) sessions.
 *
 * Idempotent; writes go through the store, so clients see them as ordinary updates.
 */
export function sweepStaleSessionState(
  store: Store,
  attention: AttentionService,
): { sessions: number; pins: number } {
  return store.tx(() => {
    const ids = new Set<string>();
    const reasons = INPUT_ATTENTION_REASONS.map(() => "?").join(", ");
    for (const a of store.attention.list(
      `resolved_at IS NULL AND session_id IS NOT NULL AND reason IN (${reasons})`,
      [...INPUT_ATTENTION_REASONS],
    ))
      ids.add(a.sessionId!);
    for (const i of store.interactions.list("state IN ('pending', 'unsupported')"))
      if (i.state === "pending" || i.resolution === null) ids.add(i.sessionId);
    let sessions = 0;
    for (const id of ids) {
      const s = store.sessions.get(id);
      if (s && isLiveRuntime(s.runtime)) continue;
      const r = attention.endSessionInput(id);
      if (r.interactions + r.attention > 0) sessions++;
    }
    let pins = 0;
    for (const v of store.scopes.list()) {
      const kept = v.sessionIds.filter((id) => {
        const s = store.sessions.get(id);
        return !!s && s.archivedAt === null;
      });
      if (kept.length === v.sessionIds.length) continue;
      pins += v.sessionIds.length - kept.length;
      store.putScope({ ...v, sessionIds: kept, updatedAt: store.nowIso() });
    }
    return { sessions, pins };
  });
}
