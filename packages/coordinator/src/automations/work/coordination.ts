import { createHash } from "node:crypto";
import type { AutomationItem, CoordinationPlanning } from "@pifi/protocol";
import type { IssueBody } from "./prompts.js";
import { hasControlCharacters, outsideFence, strictJson } from "./pure.js";

export type CandidateSnapshot = CoordinationPlanning["candidates"][number];
export type Group = { issues: number[]; title: string; reason: string; after: number[] };

/** The shared display title for an automatically coordinated group. */
export function groupTitle(item: AutomationItem): string | null {
  if (item.coordination?.phase !== "grouped" || item.subject.kind !== "issue") return null;
  return `${[item.subject, ...item.subject.also].map((issue) => `#${issue.number}`).join(" + ")}: ${item.coordination.title}`;
}

/** Selection and cross-item claims are checked by the caller; this checks the item itself. */
export function eligible(item: AutomationItem): boolean {
  return (
    item.state === "queued" &&
    item.subject.kind === "issue" &&
    item.subject.also.length === 0 &&
    !item.taskId &&
    !item.decisionId &&
    !item.gateStage &&
    !item.coordination &&
    !item.declaredBranch &&
    !item.parent &&
    !item.hold &&
    !item.blocked &&
    !item.proposal &&
    item.combined.length === 0 &&
    !item.occurrenceId &&
    !item.sessionId &&
    !item.hostId &&
    !item.branch &&
    !item.base &&
    !item.head &&
    !item.pullRequest &&
    !item.startedAt
  );
}

export function snapshot(item: AutomationItem, body: IssueBody): CandidateSnapshot {
  if (item.subject.kind !== "issue") throw new Error("Expected an issue item");
  const { nodeId, number, title } = item.subject;
  const digest = createHash("sha256")
    .update(JSON.stringify([nodeId, number, title, body.body, body.truncated]))
    .digest("hex");
  return { id: item.id, number, nodeId, digest };
}

function plain(value: unknown, max: number): string | null {
  if (typeof value !== "string" || hasControlCharacters(value)) return null;
  const text = value.trim();
  if (
    !text ||
    text.length > max ||
    /`|https?:\/\/|(?:^|\s)(?:\.\.?\/|\/|~\/)|\b(?:npm|pnpm|yarn|git|curl|bash|sh)\s+\S/i.test(text)
  )
    return null;
  return text;
}

/** A partition is accepted only as one final, unquoted marker, never recovered from prose. */
export function parseGroups(reply: string | null, candidates: CandidateSnapshot[]): Group[] | null {
  if (!reply || candidates.length < 2 || candidates.length > 20) return null;
  const offered = new Set(candidates.map((c) => c.number));
  if (offered.size !== candidates.length) return null;
  const lines = reply.split(/\r?\n/);
  const after = lines.reduce((n, line, i) => (line.includes("ISSUE>>>") ? i + 1 : n), 0);
  const markers = lines
    .slice(after)
    .map((line, i) => ({ line, i: i + after }))
    .filter(({ line }) => /^PIFI_GROUPS:/.test(line));
  if (markers.length !== 1) return null;
  const marker = markers[0]!;
  if (!outsideFence(lines, marker.i, after)) return null;
  if (!lines.slice(marker.i + 1).every((line) => !line.trim() || line.trim() === "PIFI: DONE"))
    return null;
  if (
    lines.slice(marker.i + 1).filter((line) => line.trim() === "PIFI: DONE").length > 1 ||
    marker.line.length > 15000
  )
    return null;
  try {
    const data = strictJson(marker.line.slice("PIFI_GROUPS:".length).trim());
    if (!Array.isArray(data) || !data.length || data.length > candidates.length) return null;
    const seen = new Set<number>();
    const leaders = new Set<number>();
    const groups: Group[] = [];
    for (const raw of data as unknown[]) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      const obj = raw as Record<string, unknown>;
      if (
        Object.keys(obj).length !== 4 ||
        !["issues", "title", "reason", "after"].every((k) => Object.hasOwn(obj, k))
      )
        return null;
      const title = plain(obj.title, 120);
      const reason = plain(obj.reason, 300);
      if (
        !title ||
        !reason ||
        !Array.isArray(obj.issues) ||
        !obj.issues.length ||
        obj.issues.length > 6 ||
        !Array.isArray(obj.after) ||
        obj.after.length > 19
      )
        return null;
      const issues = obj.issues as unknown[];
      const deps = obj.after as unknown[];
      if (
        issues.some(
          (n) => !Number.isSafeInteger(n) || !offered.has(n as number) || seen.has(n as number),
        ) ||
        new Set(issues).size !== issues.length
      )
        return null;
      if (
        deps.some((n) => !Number.isSafeInteger(n) || !leaders.has(n as number)) ||
        new Set(deps).size !== deps.length
      )
        return null;
      if (!groups.length && (issues[0] !== candidates[0]!.number || deps.length)) return null;
      for (const n of issues) seen.add(n as number);
      leaders.add(issues[0] as number);
      groups.push({ issues: issues as number[], title, reason, after: deps as number[] });
    }
    return seen.size === offered.size ? groups : null;
  } catch {
    return null;
  }
}

const SUMMARY_MAX = 1200;

/**
 * The planner's overview of a partition: the opening prose paragraph before its marker (a leading
 * Markdown heading skipped), on one line, clipped at a word boundary. Empty when there is none,
 * or when it is quoted issue text, a fence or machine data rather than prose.
 */
export function planningSummary(reply: string): string {
  const lines = reply.split(/\r?\n/);
  let marker = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^PIFI_GROUPS:/.test(lines[i]!)) {
      marker = i;
      break;
    }
  }
  if (marker < 0) return "";
  const before = lines.slice(0, marker);
  let i = 0;
  while (i < before.length && !before[i]!.trim()) i++;
  if (i < before.length && /^#{1,6}\s/.test(before[i]!.trim())) {
    i++;
    while (i < before.length && !before[i]!.trim()) i++;
  }
  const paragraph: string[] = [];
  while (i < before.length && before[i]!.trim()) paragraph.push(before[i++]!.trim());
  if (!paragraph.length) return "";
  const raw = paragraph.join("\n");
  if (
    hasControlCharacters(raw.replace(/[\t\n]/g, " ")) ||
    /<<<|>>>|```|~~~/.test(raw) ||
    paragraph.some((line) => /^(?:PIFI[_:]|[[{]|#{1,6}\s)/.test(line)) ||
    !/[A-Za-z]{2,}/.test(raw)
  )
    return "";
  const text = raw.replace(/\s+/g, " ").trim();
  if (text.length <= SUMMARY_MAX) return text;
  const cut = text.slice(0, SUMMARY_MAX - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Missing or unsuccessful predecessors require review; successful ones no longer block. */
export function predecessorWait(item: AutomationItem, siblings: AutomationItem[]): string | null {
  if (item.coordination?.phase !== "grouped") return null;
  let waiting: string | null = null;
  for (const id of item.coordination.after) {
    const predecessor = siblings.find((s) => s.id === id);
    if (!predecessor) return "A predecessor did not land. Review the dependency before starting.";
    const label =
      predecessor.subject.kind === "issue" ? `#${predecessor.subject.number}` : predecessor.title;
    if (["failed", "rejected", "held"].includes(predecessor.state))
      return `${label} did not land. Review the dependency before starting.`;
    if (!["merged", "accepted", "no_change"].includes(predecessor.state))
      waiting ??= `Waiting for ${label} to land`;
  }
  return waiting;
}
