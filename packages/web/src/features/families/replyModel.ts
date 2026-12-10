import type { CheckResult, SessionOutcomeSnapshot } from "@pifi/protocol";
import type { Tone } from "../../components/ui/Badge";

/** How the session's turn ended, in words that follow its title. */
export function outcomeWords(snapshot: Pick<SessionOutcomeSnapshot, "outcome" | "detail">): {
  text: string;
  /** A second muted line; a failure's detail is already in `text`. */
  detail: string | null;
} {
  const detail = snapshot.detail?.trim() || null;
  switch (snapshot.outcome) {
    case "replied":
      return { text: "replied", detail };
    case "aborted":
      return { text: "was interrupted before it finished", detail };
    case "failed":
      return { text: detail ? `failed: ${detail}` : "failed", detail: null };
    case "ended":
      return { text: "ended without replying", detail };
  }
}

/** What the reply answers: a message sent to the session, or the task it was started with. */
export function triggerWords(trigger: SessionOutcomeSnapshot["trigger"]): string {
  return trigger === "message" ? "to your message" : "to the task it was started with";
}

export interface ReplyChip {
  key: string;
  text: string;
  tone: Tone;
  /** An external link (the pull request). */
  href?: string;
}

export interface GateSummary {
  total: number;
  failed: CheckResult[];
  rounds: number;
}

/** The completion gate's last results, or null when no gate ran. */
export function gateSummary(evidence: SessionOutcomeSnapshot["evidence"]): GateSummary | null {
  if (!evidence.checks || evidence.checks.length === 0) return null;
  return {
    total: evidence.checks.length,
    failed: evidence.checks.filter((c) => c.exitCode !== 0),
    rounds: evidence.gateRounds,
  };
}

function checkCounts(c: { pass: number; fail: number; pending: number }): string {
  return [
    c.pass > 0 && `${c.pass} passed`,
    c.fail > 0 && `${c.fail} failed`,
    c.pending > 0 && `${c.pending} pending`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** The evidence chips that apply, in reading order; nothing is shown for what PiFi did not observe. */
export function evidenceChips(evidence: SessionOutcomeSnapshot["evidence"]): ReplyChip[] {
  const chips: ReplyChip[] = [];
  if (evidence.worktreeMissing === true) {
    // Its git fields are the last known state of a worktree that is gone: not "clean".
    chips.push({ key: "missing", text: "worktree missing", tone: "danger" });
  } else if (evidence.dirty === true) {
    const n = evidence.changedFiles;
    chips.push({
      key: "dirty",
      text:
        n && n > 0
          ? `uncommitted changes in ${n} ${n === 1 ? "file" : "files"}`
          : "uncommitted changes",
      tone: "warning",
    });
  } else if (evidence.dirty === false) {
    chips.push({ key: "clean", text: "clean tree", tone: "neutral" });
  }
  if (evidence.unmerged === true) {
    chips.push({ key: "unmerged", text: "commits not in its base", tone: "info" });
  }
  const ahead = evidence.ahead ?? 0;
  const behind = evidence.behind ?? 0;
  if (ahead > 0 || behind > 0) {
    chips.push({ key: "sync", text: `${ahead} ahead, ${behind} behind`, tone: "neutral" });
  }
  const pr = evidence.pullRequest;
  if (pr) {
    const counts = checkCounts(pr.checks);
    chips.push({
      key: "pr",
      text: `PR #${pr.number} ${pr.state.toLowerCase()}${counts ? `: ${counts}` : ""}`,
      tone: pr.checks.fail > 0 ? "danger" : "neutral",
      href: pr.url,
    });
  }
  if (evidence.needsInput) {
    chips.push({ key: "input", text: "waiting for input", tone: "warning" });
  }
  const gate = gateSummary(evidence);
  if (gate) {
    chips.push(
      gate.failed.length === 0
        ? { key: "gate", text: `checks passed (${gate.total})`, tone: "success" }
        : {
            key: "gate",
            text: `${gate.failed.length} of ${gate.total} checks failed after ${gate.rounds} fix ${gate.rounds === 1 ? "round" : "rounds"}`,
            tone: "danger",
          },
    );
  }
  return chips;
}
