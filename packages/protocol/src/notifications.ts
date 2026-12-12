import type { AttentionItem, AttentionReason, Project, Session, Task } from "./entities.js";
import { isLiveRuntime } from "./scopes.js";

/**
 * What is waiting on you, one notice per session (else per task): the single source for OS
 * notifications (coordinator) and the app icon badge (web). Attention stays authoritative;
 * notifications are projections of these notices. The app icon badge is the `waiting` count.
 */

export type NoticeKind =
  | "needs_input"
  | "failed"
  | "ready_for_review"
  | "finished"
  | "cache_expiring";

export interface Notice {
  /** `session-<id>`, else `task-<id>`, else `attention-<id>`. */
  tag: string;
  sessionId: string | null;
  /** An attention id, or `unread:<sessionId>:<unreadSince>`; a new id is a new wait. */
  id: string;
  kind: NoticeKind;
  title: string;
  body: string;
  url: string;
  /** When the wait began. */
  at: string;
}

export interface NoticeSources {
  attention: Iterable<AttentionItem>;
  sessions: Iterable<Session>;
  session(id: string): Session | undefined;
  task(id: string): Task | undefined;
  project(id: string): Project | undefined;
}

const RANK: Record<NoticeKind, number> = {
  needs_input: 0,
  failed: 1,
  ready_for_review: 2,
  finished: 3,
  cache_expiring: 4,
};

const KIND: Record<AttentionReason, NoticeKind> = {
  needs_input: "needs_input",
  unsupported_interaction: "needs_input",
  failed: "failed",
  host_unreachable: "failed",
  ready_for_review: "ready_for_review",
  cache_expiring: "cache_expiring",
};

export function noticeTag(i: {
  sessionId: string | null;
  taskId: string | null;
  id: string;
}): string {
  if (i.sessionId) return `session-${i.sessionId}`;
  if (i.taskId) return `task-${i.taskId}`;
  return `attention-${i.id}`;
}

/** The first non-empty line as plain text (Markdown markers removed), clipped to `max`. */
export function plainLine(text: string | null | undefined, max = 160): string | null {
  for (const raw of (text ?? "").split("\n")) {
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, "")
      .replace(/[*_`]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (line && !/^[-=|:\s]+$/.test(line)) {
      return line.length > max ? `${line.slice(0, max - 1)}…` : line;
    }
  }
  return null;
}

function labelled(label: string, line: string | null): string {
  return line ? `${label}: ${line}` : label;
}

/** The longest starter title shown in a notice, so the suffix cannot crowd out the question. */
const STARTER_TITLE_MAX = 40;

/** " · Started by <title>" for a session another session started, else "". */
function startedBySuffix(session: Session | undefined, src: NoticeSources): string {
  if (session?.startedBy?.kind !== "session") return "";
  const title = src.session(session.startedBy.sessionId)?.title?.trim();
  if (!title) return " · Started by another session";
  const clipped =
    title.length > STARTER_TITLE_MAX ? `${title.slice(0, STARTER_TITLE_MAX - 1)}…` : title;
  return ` · Started by ${clipped}`;
}

export function waitingNotices(src: NoticeSources): Notice[] {
  const out: Notice[] = [];
  const titleOf = (projectId: string | null, session?: Session, task?: Task): string => {
    const name = session?.title || task?.title || "PiFi";
    const project = projectId ? src.project(projectId) : undefined;
    return project ? `${project.name} · ${name}` : name;
  };

  for (const a of src.attention) {
    if (a.resolvedAt || a.acknowledgedAt) continue;
    const session = a.sessionId ? src.session(a.sessionId) : undefined;
    if (session?.archivedAt) continue;
    const task = a.taskId ? src.task(a.taskId) : undefined;
    const kind = KIND[a.reason];
    const summary = plainLine(a.summary);
    let body: string;
    switch (a.reason) {
      case "needs_input":
        body = labelled("Needs input", summary);
        break;
      case "unsupported_interaction":
        body = labelled("Needs input in the terminal", summary);
        break;
      case "failed":
        body = labelled("Failed", summary);
        break;
      case "host_unreachable":
        body = labelled("Host unreachable", summary);
        break;
      case "ready_for_review":
        body = labelled("Ready for review", plainLine(session?.lastAssistantText));
        break;
      default:
        body = summary ?? "Prompt cache expiring";
    }
    out.push({
      tag: noticeTag(a),
      sessionId: a.sessionId,
      id: a.id,
      kind,
      title: titleOf(a.projectId ?? session?.projectId ?? task?.projectId ?? null, session, task),
      body: `${body}${startedBySuffix(session, src)}`,
      url: a.deepLink,
      at: a.createdAt,
    });
  }

  for (const s of src.sessions) {
    // Ask PiFi's replies are ambient (its dot in the app); its approvals notify as attention.
    if (!s.unreadSince || s.archivedAt || s.taskId || s.role === "overseer") continue;
    if (s.runtime === "running" || s.runtime === "starting") continue;
    // A run that ended with an error fails too, though its Pi is still there.
    const runFailed = s.runtime !== "failed" && isLiveRuntime(s.runtime) && !!s.runError;
    const failed = s.runtime === "failed" || runFailed;
    out.push({
      tag: `session-${s.id}`,
      sessionId: s.id,
      id: `unread:${s.id}:${s.unreadSince}`,
      kind: failed ? "failed" : "finished",
      title: titleOf(s.projectId, s),
      body: runFailed
        ? labelled("Failed", plainLine(s.runError) ?? "The run ended with an error")
        : failed
          ? labelled("Failed", plainLine(s.runtimeDetail) ?? "Pi exited with an error")
          : labelled("Finished", plainLine(s.lastAssistantText)),
      url: `/code/${s.id}`,
      at: s.unreadSince,
    });
  }

  const best = new Map<string, Notice>();
  for (const n of out) {
    const cur = best.get(n.tag);
    if (
      !cur ||
      RANK[n.kind] < RANK[cur.kind] ||
      (RANK[n.kind] === RANK[cur.kind] && n.at > cur.at)
    ) {
      best.set(n.tag, n);
    }
  }
  return [...best.values()].sort((a, b) => RANK[a.kind] - RANK[b.kind] || b.at.localeCompare(a.at));
}

export interface NoticeCounts {
  waiting: number;
  done: number;
}

/** waiting: needs_input and failed; done: ready_for_review and finished; cache_expiring: neither. */
export function noticeCounts(notices: readonly Notice[]): NoticeCounts {
  const c: NoticeCounts = { waiting: 0, done: 0 };
  for (const n of notices) {
    if (n.kind === "needs_input" || n.kind === "failed") c.waiting++;
    else if (n.kind === "ready_for_review" || n.kind === "finished") c.done++;
  }
  return c;
}

/**
 * The app icon number: every session that needs a look (waiting on you, or finished and unread).
 * Running sessions are not in it, so a number on the icon always means something to open. The
 * coordinator's pushed badge and the open app both use this, so they cannot disagree.
 */
export function iconBadgeCount(c: NoticeCounts): number {
  return c.waiting + c.done;
}

/** "2 waiting on you · 3 finished", "2 waiting on you", "Nothing waiting on you · 3 finished". */
export function noticeSummary(c: NoticeCounts): string {
  const head = c.waiting > 0 ? `${c.waiting} waiting on you` : "Nothing waiting on you";
  return c.done > 0 ? `${head} · ${c.done} finished` : head;
}
