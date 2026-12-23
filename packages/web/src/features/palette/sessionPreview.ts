import type { AttentionItem, Host, Interaction, Project, Session, Workspace } from "@pifi/protocol";
import { sessionsNeedingAttention } from "../../sync/selectors";
import { isLive, rowPreview, sessionTitleFallback, statusBucket } from "../code/model";

/** Where a session goes in the switcher, most urgent first. */
export type SessionGroup = "needs_you" | "unread" | "working" | "idle";

export const SESSION_GROUPS: { value: SessionGroup; label: string }[] = [
  { value: "needs_you", label: "Needs you" },
  { value: "unread", label: "Finished, unread" },
  { value: "working", label: "Working" },
  { value: "idle", label: "Idle" },
];

export interface SessionResult {
  id: string;
  session: Session;
  group: SessionGroup;
  /** Why it is in its group, in a word or two. */
  reason: string;
  /** When it got there: the question's time, the unread reply's, else its last activity. */
  since: string;
  title: string;
  project: string | null;
  branch: string | null;
  host: string | null;
  /** Title of the session it runs under, for a subagent. */
  parent: string | null;
}

export interface SessionPreviewState {
  sessions: Record<string, Session>;
  projects: Record<string, Project>;
  workspaces: Record<string, Workspace>;
  hosts: Record<string, Host>;
  attention: Record<string, AttentionItem>;
  interactions: Record<string, Interaction>;
}

export const PREVIEW_MAX = 1200;

const KIND_LABEL = { question: "Question", approval: "Approval", plan: "Plan to review" } as const;

/** The oldest question a session waits on. */
function pendingOf(
  sessionId: string,
  interactions: Record<string, Interaction>,
): Interaction | null {
  let oldest: Interaction | null = null;
  for (const i of Object.values(interactions)) {
    if (i.sessionId !== sessionId || i.state !== "pending") continue;
    if (!oldest || i.createdAt < oldest.createdAt) oldest = i;
  }
  return oldest;
}

function describe(
  s: Session,
  needsYou: boolean,
  pending: Interaction | undefined,
): { group: SessionGroup; reason: string; since: string } {
  switch (statusBucket(s, needsYou)) {
    case "needs_input":
      return {
        group: "needs_you",
        reason: pending
          ? pending.kind
            ? KIND_LABEL[pending.kind]
            : "Waiting for an answer"
          : isLive(s) && s.terminalWait
            ? "Waiting in the terminal"
            : "Needs input",
        since: pending?.createdAt ?? s.unreadSince ?? s.lastActivityAt,
      };
    case "failed":
      return { group: "unread", reason: "Failed", since: s.unreadSince ?? s.lastActivityAt };
    case "review":
      return { group: "unread", reason: "Finished", since: s.unreadSince ?? s.lastActivityAt };
    case "running":
      return {
        group: "working",
        reason: s.compacting ? "Compacting" : "Working",
        since: s.lastActivityAt,
      };
    default:
      return { group: "idle", reason: "Idle", since: s.lastActivityAt };
  }
}

const RANK: Record<SessionGroup, number> = { needs_you: 0, unread: 1, working: 2, idle: 3 };

/**
 * The open sessions in the order you would deal with them: the longest wait first, then the
 * newest unread result, then what is working and idle. Every word of `query` must appear
 * somewhere in the title, project, branch, host or parent, in any order.
 */
export function sessionResults(state: SessionPreviewState, query: string): SessionResult[] {
  const needsYou = sessionsNeedingAttention(state.attention, state.interactions);
  const pending = new Map<string, Interaction>();
  for (const i of Object.values(state.interactions)) {
    if (i.state !== "pending") continue;
    const cur = pending.get(i.sessionId);
    if (!cur || i.createdAt < cur.createdAt) pending.set(i.sessionId, i);
  }
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const out: SessionResult[] = [];
  for (const s of Object.values(state.sessions)) {
    if (s.archivedAt !== null || s.role === "overseer") continue;
    const ws = s.workspaceId ? state.workspaces[s.workspaceId] : undefined;
    const projectId = s.projectId ?? ws?.projectId;
    const parent = s.parentSessionId ? state.sessions[s.parentSessionId] : undefined;
    const row: SessionResult = {
      id: s.id,
      session: s,
      ...describe(s, needsYou.has(s.id), pending.get(s.id)),
      title: sessionTitleFallback(s).primary,
      project: (projectId && state.projects[projectId]?.name) || null,
      branch: ws?.branch ?? null,
      host: state.hosts[s.hostId]?.name ?? null,
      parent: parent ? sessionTitleFallback(parent).primary : null,
    };
    if (words.length > 0) {
      const hay = [row.title, row.project, row.branch, row.host, row.parent]
        .filter(Boolean)
        .join("\n")
        .toLowerCase();
      if (!words.every((t) => hay.includes(t))) continue;
    }
    out.push(row);
  }
  return out.sort(
    (a, b) =>
      RANK[a.group] - RANK[b.group] ||
      (a.group === "needs_you" ? a.since.localeCompare(b.since) : b.since.localeCompare(a.since)) ||
      a.id.localeCompare(b.id),
  );
}

/**
 * What the session last said or asks, as plain text for the preview. Only what its row may
 * already say (`rowPreview`), at more length: never a form's fields, an answer or tool output.
 */
export function previewText(s: Session, interactions: Record<string, Interaction>): string {
  const clip = (t: string) => (t.length > PREVIEW_MAX ? `${t.slice(0, PREVIEW_MAX - 1)}…` : t);
  const pending = pendingOf(s.id, interactions);
  if (pending?.title.trim())
    return clip(
      pending.kind
        ? `${KIND_LABEL[pending.kind]}: ${pending.title.trim()}`
        : `Asks: ${pending.title.trim()}`,
    );
  const reply = s.lastAssistantText?.trim();
  const line = rowPreview(s, null);
  // The row's line is a state (a wait, a failure) unless it comes from the reply itself.
  const fromReply = reply ? rowPreview({ ...s, ...REPLY_ONLY }, null) : null;
  if (line && line !== fromReply) return clip(line);
  return reply ? clip(reply) : "No preview yet";
}

/** A session with nothing to report but its reply. */
const REPLY_ONLY = {
  runtime: "idle",
  runtimeDetail: null,
  compacting: false,
  terminalWait: null,
  runError: null,
} as const;
