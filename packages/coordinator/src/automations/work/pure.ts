import type {
  AutomationItemState,
  Hours,
  HoursSpan,
  IssuesSource,
  RepoIssueItem,
} from "@pifi/protocol";
import { localParts } from "../../overseer/service.js";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether the local time (and the day it is) falls in one span of the hours. */
function inSpan(local: { time: string; weekday: number }, s: HoursSpan): boolean {
  const { time, weekday } = local;
  // A span across midnight belongs to the day it starts: its small hours are the next day's.
  let startedOn: number | null;
  if (s.end === "24:00") startedOn = time >= s.start ? weekday : null;
  else if (s.start < s.end) startedOn = time >= s.start && time < s.end ? weekday : null;
  else if (time >= s.start) startedOn = weekday;
  else startedOn = time < s.end ? (weekday + 6) % 7 : null;
  return startedOn !== null && (!s.days || s.days.includes(startedOn));
}

/** Whether `now` falls inside one of the spans of the hours, in their time zone. */
export function insideHours(now: Date, h: Hours): boolean {
  const local = localParts(now, h.timezone);
  return h.spans.some((s) => inSpan(local, s));
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Tue-Thu", "Mon, Wed, Fri", or "" for every day. */
export function describeDays(days: readonly number[] | undefined): string {
  if (!days || days.length === 0 || days.length === 7) return "";
  // Monday first, so a weekend reads Sat-Sun.
  const sorted = [...new Set(days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const runs: number[][] = [];
  for (const d of sorted) {
    const last = runs[runs.length - 1];
    if (last && (last[last.length - 1]! + 1) % 7 === d) last.push(d);
    else runs.push([d]);
  }
  return runs
    .map((r) =>
      r.length >= 3
        ? `${DAY_NAMES[r[0]!]}-${DAY_NAMES[r[r.length - 1]!]}`
        : r.map((d) => DAY_NAMES[d]).join(", "),
    )
    .join(", ");
}

/** "05:00-08:00", "Tue-Thu 05:00-08:00", or several of them joined by "; ". */
export function describeHours(h: Hours): string {
  return h.spans
    .map((s) => {
      const days = describeDays(s.days);
      return `${days ? `${days} ` : ""}${s.start}-${s.end}`;
    })
    .join("; ");
}

/** The instant a local date and time ("YYYY-MM-DD", "HH:MM") is in a time zone. */
function zonedInstant(date: string, hhmm: string, timeZone: string): Date {
  const want = Date.parse(`${date}T${hhmm}:00Z`);
  let t = want;
  // The zone's offset depends on the instant (daylight saving): correct the guess until it fits.
  for (let i = 0; i < 3; i++) {
    const local = localParts(new Date(t), timeZone);
    const got = Date.parse(`${local.date}T${local.time}:00Z`);
    if (got === want) break;
    t += want - got;
  }
  return new Date(t);
}

/** The next time one of the spans opens after `now` (within 8 days), or null. */
export function nextOpening(now: Date, h: Hours): Date | null {
  const today = localParts(now, h.timezone).date;
  let best: Date | null = null;
  for (let k = 0; k <= 8; k++) {
    const date = new Date(Date.parse(`${today}T12:00:00Z`) + k * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    for (const s of h.spans) {
      if (s.days && !s.days.includes(weekday)) continue;
      const at = zonedInstant(date, s.start, h.timezone);
      if (at.getTime() > now.getTime() && (!best || at < best)) best = at;
    }
    if (best) break;
  }
  return best;
}

/** "Tue 04:00": a moment as the day and time it is in a time zone. */
export function formatMoment(at: Date, timeZone: string): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(at);
  } catch {
    return formatMoment(at, "UTC");
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("weekday")} ${get("hour")}:${get("minute")}`;
}

/** When the hours next open, as "Starts Tue 04:00" would say it ("Tue 04:00"), or the hours. */
export function openingText(now: Date, h: Hours): string {
  const next = nextOpening(now, h);
  return next ? formatMoment(next, h.timezone) : describeHours(h);
}

/** Whether an open issue is opted in by an issues source. */
export function isCandidate(
  issue: Pick<RepoIssueItem, "status" | "assignees" | "labels">,
  boardStatus: string | null,
  s: Pick<IssuesSource, "statuses" | "assigned" | "labels">,
  account: string | null,
): boolean {
  const status = issue.status ?? boardStatus;
  const byStatus =
    status !== null && status !== undefined && s.statuses.some((x) => same(x, status));
  const byAssignment =
    s.assigned && account !== null && issue.assignees.some((a) => same(a, account));
  const labels = issue.labels ?? [];
  const byLabel = s.labels.some((want) => labels.some((l) => same(l, want)));
  // A status or assignment opts an issue in, and labels then narrow it; labels alone opt in too.
  if (s.statuses.length === 0 && !s.assigned) return byLabel;
  if (!byStatus && !byAssignment) return false;
  return s.labels.length === 0 || byLabel;
}

/** Work already exists for the issue: a branch, worktree, session or a pull request that is not closed. */
export function startedElsewhere(
  issue: Pick<RepoIssueItem, "branch" | "workspaceId" | "sessionId" | "pullRequest" | "branches">,
): boolean {
  return (
    !!issue.branch ||
    !!issue.workspaceId ||
    !!issue.sessionId ||
    (issue.pullRequest !== null && issue.pullRequest.state !== "CLOSED") ||
    issue.branches.length > 0
  );
}

/** Board priority first (missing last), then issue number. */
export function orderCandidates<T extends { rank: number | null; number: number }>(list: T[]): T[] {
  return [...list].sort(
    (a, b) =>
      (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) ||
      a.number - b.number,
  );
}

export function firstLines(body: string, n = 5): string {
  return body.split(/\r?\n/).slice(0, n).join("\n");
}

/** A plain branch name (the rule work branches follow): not a revision, a path or an option. */
function plainBranch(name: string): string | null {
  const plain =
    /^[A-Za-z0-9._/-]{1,200}$/.test(name) &&
    !name.includes("..") &&
    !name.startsWith("-") &&
    !name.startsWith("/") &&
    !name.endsWith("/") &&
    !name.endsWith(".lock");
  return plain ? name : null;
}

/** The branch an issue's first lines name (`**Branch:** \`name\``), if it is a plain name. */
export function declaredBranch(body: string): string | null {
  const m = /\*\*Branch:\*\*\s*`([^`\s]+)`/i.exec(firstLines(body));
  return m ? plainBranch(m[1]!) : null;
}

/** The branch an issue's first lines say to stack on (`**Base:** \`name\``), if a plain name. */
export function declaredBase(body: string): string | null {
  const m = /\*\*Base:\*\*\s*`([^`\s]+)`/i.exec(firstLines(body));
  return m ? plainBranch(m[1]!) : null;
}

/** The issue says in its first lines that it is not code work. */
export function isNotCode(body: string): boolean {
  return /\bnot code\b|\bno branch\b/i.test(firstLines(body));
}

/** Issues declaring the same branch form one group (lowest number first, at most 3). */
export function groupByBranch<T extends { declared: string | null; number: number }>(
  list: T[],
): T[][] {
  const groups: T[][] = [];
  const byBranch = new Map<string, T[]>();
  for (const x of list) {
    if (!x.declared) {
      groups.push([x]);
      continue;
    }
    const g = byBranch.get(x.declared);
    if (g && g.length < 3) g.push(x);
    else {
      const next = [x];
      byBranch.set(x.declared, next);
      groups.push(next);
    }
  }
  return groups.map((g) => [...g].sort((a, b) => a.number - b.number));
}

/** Oldest first, taking projects in turn. */
export function takeTurns<T extends { projectId: string; createdAt: string }>(items: T[]): T[] {
  const byProject = new Map<string, T[]>();
  for (const i of [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const list = byProject.get(i.projectId) ?? [];
    list.push(i);
    byProject.set(i.projectId, list);
  }
  const queues = [...byProject.values()];
  const out: T[] = [];
  for (let round = 0; out.length < items.length; round++) {
    for (const q of queues) if (q[round]) out.push(q[round]!);
  }
  return out;
}

/** A glob: `*` within a path segment, `**` across segments, a trailing `/` for a folder. */
export function matchesGlob(path: string, glob: string): boolean {
  const folder = glob.endsWith("/");
  const body = folder ? glob.slice(0, -1) : glob;
  let re = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === "*" && body[i + 1] === "*") {
      re += ".*";
      i++;
    } else if (c === "*") re += "[^/]*";
    else re += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}${folder ? "(/.*)?" : ""}$`).test(path);
}

export type Brief = { change: string; defaults: string; blockers: string; followUp: string };

export function hasControlCharacters(text: string): boolean {
  return [...text].some((char) => {
    const code = char.codePointAt(0)!;
    return code < 32 || (code >= 127 && code <= 159);
  });
}

/** Parse JSON without accepting duplicate object keys (JSON.parse otherwise silently overwrites them). */
export function strictJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  const stack: { object: boolean; keys: Set<string>; key: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      const start = i++;
      while (i < text.length) {
        if (text[i] === "\\") i += 2;
        else if (text[i] === '"') break;
        else i++;
      }
      const top = stack.at(-1);
      if (top?.object && top.key) {
        const key = JSON.parse(text.slice(start, i + 1)) as string;
        if (top.keys.has(key)) throw new Error("Duplicate JSON key");
        top.keys.add(key);
        top.key = false;
      }
    } else if (c === "{" || c === "[")
      stack.push({ object: c === "{", keys: new Set(), key: c === "{" });
    else if (c === "}" || c === "]") stack.pop();
    else if (c === "," && stack.at(-1)?.object) stack.at(-1)!.key = true;
  }
  return value;
}

/** Whether a line is outside Markdown fenced code blocks. */
export function outsideFence(lines: string[], index: number, from: number): boolean {
  let fence: { char: string; length: number } | null = null;
  for (let i = from; i < index; i++) {
    const match = /^\s*(`{3,}|~{3,})/.exec(lines[i]!);
    if (!match) continue;
    const run = match[1]!;
    if (!fence) fence = { char: run[0]!, length: run.length };
    else if (run[0] === fence.char && run.length >= fence.length) fence = null;
  }
  return fence === null;
}

/** A single unquoted footer after quoted issue data, followed only by the other footer lines. */
export function parseBrief(text: string | null): Brief | null {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  const after = lines.reduce((n, line, i) => (line.includes("ISSUE>>>") ? i + 1 : n), 0);
  const markers = lines
    .slice(after)
    .map((line, i) => ({ line, i: i + after }))
    .filter(({ line }) => /^PIFI_BRIEF:/.test(line));
  if (markers.length !== 1) return null;
  const marker = markers[0]!;
  if (!outsideFence(lines, marker.i, after)) return null;
  if (
    !lines
      .slice(marker.i + 1)
      .every(
        (line) =>
          !line.trim() ||
          /^PIFI_COMBINE: .+$/.test(line) ||
          /^PIFI_OUTCOME: (ready|plan|no_change)$/.test(line) ||
          line === "PIFI: DONE",
      )
  )
    return null;
  try {
    const parsed = strictJson(marker.line.slice("PIFI_BRIEF:".length).trim());
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const keys = ["change", "defaults", "blockers", "followUp"] as const;
    if (
      Object.keys(obj).length !== keys.length ||
      keys.some(
        (k) =>
          typeof obj[k] !== "string" ||
          (obj[k] as string).length > 240 ||
          hasControlCharacters(obj[k] as string),
      )
    )
      return null;
    const result = Object.fromEntries(keys.map((k) => [k, (obj[k] as string).trim()])) as Brief;
    return result.change ? result : null;
  } catch {
    return null;
  }
}

const MARKER_LINE =
  /^(PIFI_BRIEF:.*|PIFI_COMBINE: .+|PIFI_OUTCOME: (ready|plan|no_change|implemented)|PIFI: DONE)$/;

/**
 * A reply as written, without the marker lines that close it (`PIFI_BRIEF`, `PIFI_COMBINE`,
 * `PIFI_OUTCOME`, `PIFI: DONE`). Only the unfenced block at the very end is removed; headings,
 * code and marker-like text elsewhere stay.
 */
export function assessmentText(reply: string | null): string | null {
  if (!reply) return null;
  const lines = reply.split(/\r?\n/);
  let start = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    if (!MARKER_LINE.test(line) || !outsideFence(lines, i, 0)) break;
    start = i;
  }
  const text = lines.slice(0, start).join("\n").trim();
  return text || null;
}

export function formatBrief(brief: Brief): string {
  return (
    [
      ["Change", brief.change],
      ["Assuming", brief.defaults],
      ["Needs your answer", brief.blockers],
      ["Later", brief.followUp],
    ] as const
  )
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`)
    .join("\n");
}

export type Outcome = "ready" | "implemented" | "plan" | "no_change";

const strip = (line: string) => line.trim().replace(/^[`*_>\s]+|[`*_\s]+$/g, "");

/** The last `PIFI_OUTCOME:` line of a reply. */
export function parseOutcome(text: string | null): Outcome | null {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^PIFI_OUTCOME:\s*(ready|implemented|plan|no_change)\b/i.exec(strip(lines[i]!));
    if (m) {
      const outcome = m[1]!.toLowerCase() as Outcome;
      return outcome === "ready" && parseBrief(text)?.blockers ? "plan" : outcome;
    }
  }
  return null;
}

/**
 * The issues a reply proposes to take into the same change (`PIFI_COMBINE: #12 #15`), with why.
 * A quoted line, or one in or before quoted issue text, is not the agent's own proposal.
 */
export function parseCombine(text: string | null): { numbers: number[]; reason: string } | null {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  let after = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.includes("ISSUE>>>")) {
      after = i + 1;
      break;
    }
  }
  for (let i = lines.length - 1; i >= after; i--) {
    if (/^\s*>/.test(lines[i]!)) continue;
    const m = /^PIFI_COMBINE:\s*(.+)$/i.exec(strip(lines[i]!));
    if (!m) continue;
    const numbers = [...m[1]!.matchAll(/#(\d+)/g)].map((x) => Number(x[1]));
    if (numbers.length === 0) return null;
    const reason = m[1]!
      .replace(/#\d+/g, "")
      .replace(/^[\s,;:.-]+|[\s,;:-]+$/g, "")
      .slice(0, 1000);
    return { numbers: [...new Set(numbers)], reason };
  }
  return null;
}

/** The pull request title and body a reply gives. */
export function parsePullRequestText(text: string | null): { title: string | null; body: string } {
  if (!text) return { title: null, body: "" };
  const lines = text.split(/\r?\n/);
  let title: string | null = null;
  for (const line of lines) {
    const m = /^PIFI_PR_TITLE:\s*(.+)$/.exec(strip(line));
    if (m) title = strip(m[1]!).slice(0, 256) || null;
  }
  const begin = lines.findIndex((l) => strip(l) === "PIFI_PR_BODY_BEGIN");
  const end =
    begin >= 0 ? lines.findIndex((l, i) => i > begin && strip(l) === "PIFI_PR_BODY_END") : -1;
  const body =
    begin >= 0 && end > begin
      ? lines
          .slice(begin + 1, end)
          .join("\n")
          .trim()
      : "";
  return { title, body };
}

const RETRY_GAP_MS = 20 * 3_600_000;

/**
 * Whether a key may get a new attempt: `retry` when its latest attempt ended at least 20 hours ago;
 * `never` once something merged, was accepted or was found to need no change; `blocked` when two
 * attempts failed or were rejected. Both count only since `retryAfter` (when Spencer last allowed
 * another attempt). Else `wait`.
 */
export function mayRetry(
  attempts: { state: AutomationItemState; endedAt: string | null }[],
  now: Date,
  retryAfter: string | null,
): "retry" | "wait" | "blocked" | "never" {
  if (attempts.length === 0) return "retry";
  const since = retryAfter ? Date.parse(retryAfter) : Number.NEGATIVE_INFINITY;
  const finished = attempts.some(
    (a) =>
      (a.state === "merged" || a.state === "accepted" || a.state === "no_change") &&
      (a.endedAt === null || Date.parse(a.endedAt) >= since),
  );
  if (finished) return "never";
  const bad = attempts.filter(
    (a) =>
      (a.state === "rejected" || a.state === "failed") &&
      a.endedAt !== null &&
      Date.parse(a.endedAt) >= since,
  ).length;
  if (bad >= 2) return "blocked";
  const latest = attempts
    .map((a) => (a.endedAt ? Date.parse(a.endedAt) : Number.POSITIVE_INFINITY))
    .reduce((m, t) => Math.max(m, t), Number.NEGATIVE_INFINITY);
  if (since >= latest) return "retry";
  return now.getTime() - latest >= RETRY_GAP_MS ? "retry" : "wait";
}
