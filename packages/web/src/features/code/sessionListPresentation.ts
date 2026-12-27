import type { Session } from "@pifi/protocol";
import {
  outcomeStatus,
  REVIEW_STATUS,
  RUNTIME_STATUS,
  type StatusInfo,
  sessionRuntimeStatus,
} from "../../components/ui/StatusChip";
import type { useSessionBadges } from "../../sync/store";
import type { Waiting } from "../families/familyWaiting";
import {
  type NavFilter,
  type NavGrouping,
  type NavOutside,
  type NavRow,
  type NavSort,
  rowPreview,
  type StatusBucket,
} from "./model";
import type { HomeRow } from "./sessionHome";

/** The status each status group stands for: its heading's pill, and the native list's. */
export const BUCKET_STATUS: Record<StatusBucket, StatusInfo> = {
  needs_input: RUNTIME_STATUS.waiting_input,
  failed: RUNTIME_STATUS.failed,
  review: REVIEW_STATUS,
  running: RUNTIME_STATUS.running,
  idle: RUNTIME_STATUS.idle,
};

export interface NavPrefs {
  filter: NavFilter;
  query: string;
  groupBy: NavGrouping;
  sort: NavSort;
  showSubagents: boolean;
  needsInputFirst: boolean;
  /** 1 once the list has been changed since grouping by status became the default. */
  rev?: number;
}

export const FILTER_VALUES = ["active", "attention", "archived"] as const;

export function defaultPrefs(): NavPrefs {
  return {
    filter: "active",
    query: "",
    groupBy: "status",
    sort: "activity",
    showSubagents: false,
    needsInputFirst: true,
  };
}

export function shortActivity(iso: string, now: Date): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "—";
  const minutes = Math.floor((now.getTime() - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 8 * 1440) return `${Math.floor(minutes / 1440)}d`;
  const date = new Date(time);
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

/** List rows stay calm: only failed and needs input stand out; interrupted reads like stopped. */
export function rowStatus(session: Session): StatusInfo {
  const s = sessionRuntimeStatus(session);
  return session.runtime === "interrupted" ? { ...s, tone: "neutral" } : s;
}

export function rowStatusFor(row: NavRow): StatusInfo {
  if (row.bucket === "review") return REVIEW_STATUS;
  if (row.bucket === "failed") return RUNTIME_STATUS.failed;
  return outcomeStatus(row.session) ?? rowStatus(row.session);
}

export type SessionBadge = ReturnType<typeof useSessionBadges>[string][number];

export interface SessionRowPill {
  id: "no-issue" | "waiting" | "outside" | "badge";
  text: string;
  title?: string;
  tone?: string;
}

/** What a session row says, for the web's rows and the native app's. */
export interface SessionRowView {
  status: StatusInfo;
  title: string;
  /** The identity line: project, branch and issue (or "Subagent …"). */
  meta: string;
  /** The project whose avatar leads the identity line, if it shows one. */
  avatar: string | null;
  preview: string | null;
  /** A question or a failure: the preview takes the identity line's place. */
  previewOnLine2: boolean;
  previewTone: "warning" | "muted";
  /** The preview differs from the title, so it is worth showing. */
  showPreview: boolean;
  showWhere: boolean;
  time: string;
  pills: SessionRowPill[];
}

export function describeSessionRow(
  row: NavRow,
  o: {
    groupBy: NavGrouping;
    pending: string | null;
    waiting: Waiting | null;
    badges: readonly SessionBadge[];
    scopeName: string | null;
    outsideLabel: (r: NavOutside) => string;
    now: Date;
  },
): SessionRowView {
  const { session, where, issue, name } = row;
  // A home row carries what it waits on; the question leads and the session says where.
  const { wait, host } = row as Partial<HomeRow>;
  const question = wait?.kind === "input" ? wait.question : null;
  const local = wait?.local ? `Local Pi required · ${wait.local}` : null;
  const status = row.attention ? RUNTIME_STATUS.waiting_input : rowStatusFor(row);
  const branch = row.branch !== session.title && row.branch !== row.project ? row.branch : null;
  const identity =
    session.provenance === "subagent"
      ? ["Subagent", o.groupBy === "project" ? null : row.project, branch]
          .filter(Boolean)
          .join(" · ")
      : name.context;
  const meta = (
    question || local
      ? [host, row.project, row.branch, session.title].filter(
          (part, index, parts) => part && parts.indexOf(part) === index,
        )
      : [identity, issue ? `#${issue.number}` : null]
  )
    .filter(Boolean)
    .join(" · ");
  // A question or a failure is shown at every density; an ordinary reply from Standard up.
  const pending = question ? null : o.pending;
  const urgent = !!local || !!pending?.trim() || session.runtime === "failed";
  const preview = local ?? (question ? null : rowPreview(session, pending));
  const showPreview = !!preview && preview.trim() !== name.primary;
  const pills: SessionRowPill[] = [];
  if (row.leaves)
    pills.push({
      id: "no-issue",
      text: "No issue",
      title: `In ${o.scopeName ?? "this scope"} only while it is live. Pin it or link an issue to keep it.`,
    });
  if (o.waiting)
    pills.push({
      id: "waiting",
      text: `waiting on ${o.waiting.count}`,
      title: `Waiting on a reply from ${o.waiting.on}`,
    });
  if (row.outside)
    pills.push({
      id: "outside",
      text: o.outsideLabel(row.outside),
      title: "Listed because it is open",
    });
  for (const b of o.badges.slice(0, 2))
    pills.push({ id: "badge", text: b.text, title: b.text, tone: b.tone ?? "muted" });
  return {
    status,
    title: question ?? name.primary,
    meta,
    avatar:
      !question && !local && identity && row.project && o.groupBy !== "project"
        ? row.project
        : null,
    preview,
    previewOnLine2: urgent && showPreview,
    previewTone: local || pending?.trim() ? "warning" : "muted",
    showPreview,
    showWhere: !!where && (o.groupBy !== "host" || where.kind === "terminal"),
    time: shortActivity(session.lastActivityAt, o.now),
    pills,
  };
}

/** The title of an empty session list. */
export function emptyListTitle(o: {
  filter: NavFilter;
  query: string;
  whereName: string | null;
  scopeName: string | null;
}): string {
  if (o.query) return "No matches";
  const what = o.whereName ?? o.scopeName;
  const inWhat = what ? ` in ${what}` : "";
  return o.filter === "attention"
    ? `Nothing needs your input${inWhat}`
    : o.filter === "archived"
      ? `No archived sessions${inWhat}`
      : what
        ? `No sessions${inWhat}`
        : "No sessions yet";
}
