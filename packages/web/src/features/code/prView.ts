import type { GitHubCheck, WorkspaceGitHub } from "@pifi/protocol";

type PullRequest = NonNullable<WorkspaceGitHub["pullRequest"]>;
type Thread = WorkspaceGitHub["threads"][number];
export type Tone = "success" | "danger" | "warning" | "info" | "neutral";

export function prStateChip(pr: PullRequest): { label: string; tone: Tone } {
  if (pr.state === "MERGED") return { label: "Merged", tone: "info" };
  if (pr.state === "CLOSED") return { label: "Closed", tone: "danger" };
  if (pr.isDraft) return { label: "Draft", tone: "neutral" };
  return { label: "Open", tone: "success" };
}

export function reviewChip(pr: PullRequest): { label: string; tone: Tone } {
  switch (pr.reviewDecision) {
    case "APPROVED":
      return { label: "Approved", tone: "success" };
    case "CHANGES_REQUESTED":
      return { label: "Changes requested", tone: "danger" };
    case "REVIEW_REQUIRED":
      return { label: "Review required", tone: "warning" };
    default:
      return { label: "No review yet", tone: "neutral" };
  }
}

const MERGE_STATE: Record<string, { label: string; tone: Tone }> = {
  CLEAN: { label: "Ready to merge", tone: "success" },
  HAS_HOOKS: { label: "Ready to merge", tone: "success" },
  UNSTABLE: { label: "Mergeable, checks failing", tone: "warning" },
  BLOCKED: { label: "Blocked by branch rules", tone: "warning" },
  BEHIND: { label: "Behind the base branch", tone: "warning" },
  DIRTY: { label: "Has conflicts", tone: "danger" },
  DRAFT: { label: "Draft", tone: "neutral" },
};

/** GitHub's merge state in words; conflicts win over the merge state. */
export function mergeChip(pr: PullRequest): { label: string; tone: Tone } {
  if (pr.state !== "OPEN") return { label: prStateChip(pr).label, tone: "neutral" };
  if (pr.inMergeQueue) return { label: "In the merge queue", tone: "info" };
  if (pr.mergeable === "CONFLICTING") return { label: "Has conflicts", tone: "danger" };
  return MERGE_STATE[pr.mergeStateStatus] ?? { label: "Merge state unknown", tone: "neutral" };
}

export const CHECK_ORDER: GitHubCheck["bucket"][] = [
  "fail",
  "cancel",
  "pending",
  "pass",
  "skipping",
  "unknown",
];

export const CHECK_LABEL: Record<GitHubCheck["bucket"], string> = {
  fail: "Failed",
  cancel: "Cancelled",
  pending: "Running",
  pass: "Passed",
  skipping: "Skipped",
  unknown: "Unknown",
};

/** Checks grouped by outcome, problems first; empty groups left out. */
export function groupChecks(
  checks: readonly GitHubCheck[],
): { bucket: GitHubCheck["bucket"]; checks: GitHubCheck[] }[] {
  return CHECK_ORDER.map((bucket) => ({
    bucket,
    checks: checks.filter((c) => c.bucket === bucket).sort((a, b) => a.name.localeCompare(b.name)),
  })).filter((g) => g.checks.length > 0);
}

/** "2 failed · 1 running · 12 passed" */
export function checkSummary(checks: readonly GitHubCheck[]): string {
  return groupChecks(checks)
    .map((g) => `${g.checks.length} ${CHECK_LABEL[g.bucket].toLowerCase()}`)
    .join(" · ");
}

/** Seconds a check took, when it started and finished. */
export function checkDuration(c: GitHubCheck): string | null {
  if (!c.startedAt || !c.completedAt) return null;
  const s = Math.max(0, Math.round((Date.parse(c.completedAt) - Date.parse(c.startedAt)) / 1000));
  if (Number.isNaN(s)) return null;
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** Unresolved threads grouped by file, files in path order, threads by line. */
export function threadsByFile(threads: readonly Thread[]): { path: string; threads: Thread[] }[] {
  const map = new Map<string, Thread[]>();
  for (const t of threads) {
    const key = t.path ?? "";
    map.set(key, [...(map.get(key) ?? []), t]);
  }
  return [...map.entries()]
    .sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))
    .map(([path, ts]) => ({ path, threads: ts.sort((a, b) => (a.line ?? 0) - (b.line ?? 0)) }));
}
