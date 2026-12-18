import type { Session } from "@pifi/protocol";
import { isActive, NEW_SESSION_GRACE_MS, PENDING_MS, startedMark } from "../mirror/state.js";
import type { View } from "./views.js";

const TITLE_MAX = 40;

export interface PlanInput {
  now: number;
  /** What the client should show: one session per active branch it mirrors, and followed ones. */
  wanted: Session[];
  /** Every known session by id (archived ones included). */
  sessions: Map<string, Session>;
  /** This client's live views. */
  here: View[];
  focusedPaneId: string | null;
  /** Session id -> its `lastActivityAt` when you closed its view. */
  dismissed: Map<string, string>;
  /** Session id -> when the daemon opened a view for it that has not registered yet. */
  pending: Map<string, number>;
  /** Views the daemon is closing (pids it sent SIGTERM). */
  closing: Set<number>;
  /** pid -> session id of the views seen in the previous pass. */
  lastSeen: Map<number, string>;
  /** Whether the multiplexer answered in this pass: views gone while it does not were not closed by you. */
  reachable: boolean;
}

export interface Plan {
  open: Session[];
  close: View[];
  dismiss: string[];
  undismiss: string[];
  rename: { paneId: string; title: string }[];
  /** The sessions this client shows, sorted. */
  shows: string[];
}

/**
 * A view's tab or window title: the session's, marked when another session started it. Every
 * driver gets it for opens and renames, so it is made safe once here: no control characters, one
 * space for any run of whitespace, no leading `-` or space (never read as an option), short.
 */
export function viewTitle(s: Session): string {
  const clean = s.title
    .replace(/\s+/g, " ")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are removed here.
    .replace(/[\x00-\x1f\x7f-\x9f]/g, "")
    .replace(/^[-\s]+/, "")
    .trimEnd();
  const t = `${startedMark(s)}${clean || "session"}`;
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1)}…` : t;
}

/**
 * What a client daemon changes. Pure. Closing a view never ends its session: a view you closed
 * (it is gone and the daemon did not close it) only keeps its session from opening again until
 * it has new activity.
 */
export function planViews(i: PlanInput): Plan {
  const plan: Plan = { open: [], close: [], dismiss: [], undismiss: [], rename: [], shows: [] };
  const live = new Set(i.here.map((v) => v.pid));
  const shown = new Set(i.here.map((v) => v.sessionId));
  const dismissed = new Map(i.dismissed);
  const exists = (sid: string) => {
    const s = i.sessions.get(sid);
    return s && s.archivedAt === null ? s : null;
  };

  // Views you closed. Not when the multiplexer does not answer, nor when every view of the client
  // (two or more) went at once: it exited, and they are forgotten without dismissing anything.
  const before = [...i.lastSeen].filter(([pid]) => !i.closing.has(pid));
  const allGone = before.length >= 2 && before.every(([pid]) => !live.has(pid));
  for (const [pid, sid] of before) {
    if (!i.reachable || allGone) break;
    if (live.has(pid) || shown.has(sid)) continue;
    const s = exists(sid);
    if (!s || dismissed.get(sid) === s.lastActivityAt) continue;
    dismissed.set(sid, s.lastActivityAt);
    plan.dismiss.push(sid);
  }
  // A dismissed session comes back with new activity, once it is gone, or once you open it again.
  for (const [sid, at] of dismissed) {
    const s = exists(sid);
    if (!s || s.lastActivityAt !== at || shown.has(sid)) {
      dismissed.delete(sid);
      plan.undismiss.push(sid);
    }
  }

  for (const s of i.wanted) {
    if (shown.has(s.id) || dismissed.has(s.id)) continue;
    const p = i.pending.get(s.id);
    if (p !== undefined && i.now - p < PENDING_MS) continue;
    // A session just started from a picker is about to show in that picker's pane.
    if (i.now - Date.parse(s.createdAt) < NEW_SESSION_GRACE_MS) continue;
    plan.open.push(s);
  }

  const wanted = new Set(i.wanted.map((s) => s.id));
  for (const v of i.here) {
    if (!v.auto || wanted.has(v.sessionId) || i.closing.has(v.pid)) continue;
    if (v.paneId !== null && v.paneId === i.focusedPaneId) continue;
    // A session another one started stays while it is active, even once its starter is no longer
    // shown here (it may come back in a moment).
    const s = i.sessions.get(v.sessionId);
    if (s && s.startedBy?.kind === "session" && isActive(s, i.now)) continue;
    plan.close.push(v);
  }

  const renamed = new Set<string>();
  for (const v of i.here) {
    if (!v.paneId || renamed.has(v.paneId)) continue;
    const s = i.sessions.get(v.sessionId);
    if (!s) continue;
    renamed.add(v.paneId);
    plan.rename.push({ paneId: v.paneId, title: viewTitle(s) });
  }
  plan.shows = [...shown].sort();
  return plan;
}
