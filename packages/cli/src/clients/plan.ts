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
  /** The pane each attached client focuses: never closed. */
  focusedPaneIds: string[];
  /** Session id -> when you closed its view (see `dismissal`). */
  dismissed: Map<string, Dismissal>;
  /** Sessions whose views the multiplexer restored but has not started: present, not opened again. */
  held?: Set<string>;
  /** Session id -> when the daemon opened a view for it that has not registered yet. */
  pending: Map<string, number>;
  /** Views the daemon is closing (pids it sent SIGTERM). */
  closing: Set<number>;
  /** pid -> session id of the views seen in the previous pass. */
  lastSeen: Map<number, string>;
  /** Whether the multiplexer answered in this pass: views gone while it does not were not closed by you. */
  reachable: boolean;
}

/** A view you closed: its session stays closed until it is unread after `at`. */
export interface Dismissal {
  at: string;
}

/** The dismissal of `s` now: its latest activity, on PiFi's clock. */
export function dismissal(s: Session): Dismissal {
  const at =
    s.unreadSince && Date.parse(s.unreadSince) > Date.parse(s.lastActivityAt)
      ? s.unreadSince
      : s.lastActivityAt;
  return { at };
}

/** A saved dismissal: `{ at }`, or the bare timestamp older daemons wrote. Null when unreadable. */
export function readDismissal(raw: unknown): Dismissal | null {
  if (typeof raw === "string") return { at: raw };
  if (raw && typeof raw === "object" && typeof (raw as Dismissal).at === "string")
    return { at: (raw as Dismissal).at };
  return null;
}

/** Whether a dismissed session became unread after you closed its view. */
function unreadAfter(s: Session, d: Dismissal): boolean {
  return !!s.unreadSince && Date.parse(s.unreadSince) > Date.parse(d.at);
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
 * it is unread after that.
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

  // Views you closed: every view gone while the multiplexer answers. Views gone while it does not
  // (it exited) are forgotten without dismissing anything.
  for (const [pid, sid] of i.lastSeen) {
    if (!i.reachable) break;
    if (i.closing.has(pid) || live.has(pid) || shown.has(sid)) continue;
    const s = exists(sid);
    if (!s || dismissed.has(sid)) continue;
    dismissed.set(sid, dismissal(s));
    plan.dismiss.push(sid);
  }
  // A dismissed session comes back once it is unread after you closed it, once it is gone, or once
  // you open it again. Activity alone does not: a running session would be back in seconds.
  for (const [sid, d] of dismissed) {
    const s = exists(sid);
    if (!s || unreadAfter(s, d) || shown.has(sid)) {
      dismissed.delete(sid);
      plan.undismiss.push(sid);
    }
  }

  for (const s of i.wanted) {
    if (shown.has(s.id) || i.held?.has(s.id) || dismissed.has(s.id)) continue;
    const p = i.pending.get(s.id);
    if (p !== undefined && i.now - p < PENDING_MS) continue;
    // A session just started from a picker is about to show in that picker's pane.
    if (i.now - Date.parse(s.createdAt) < NEW_SESSION_GRACE_MS) continue;
    plan.open.push(s);
  }

  const wanted = new Set(i.wanted.map((s) => s.id));
  const focused = new Set(i.focusedPaneIds);
  for (const v of i.here) {
    if (!v.auto || wanted.has(v.sessionId) || i.closing.has(v.pid)) continue;
    // Never the view someone is in, in any attached client.
    if (v.paneId !== null && focused.has(v.paneId)) continue;
    // A session another one started stays while it is active, even once its starter is no longer
    // shown here (it may come back in a moment).
    const s = i.sessions.get(v.sessionId);
    if (s && s.startedBy?.kind === "session" && isActive(s, i.now)) continue;
    plan.close.push(v);
  }

  // Only views the daemon opened: a tab or window you opened keeps the name you gave it.
  const renamed = new Set<string>();
  for (const v of i.here) {
    if (!v.auto || !v.paneId || renamed.has(v.paneId)) continue;
    const s = i.sessions.get(v.sessionId);
    if (!s) continue;
    renamed.add(v.paneId);
    plan.rename.push({ paneId: v.paneId, title: viewTitle(s) });
  }
  plan.shows = [...shown].sort();
  return plan;
}
