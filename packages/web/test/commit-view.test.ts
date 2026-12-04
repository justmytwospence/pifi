import type { GraphCommit, GraphResult } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  cherryPickPrompt,
  commitUrl,
  refChips,
  revertPrompt,
  upstreamText,
} from "../src/features/code/commitView";

const A = "a".repeat(40);
const B = "b".repeat(40);
const graph = (over: Partial<GraphResult> = {}): GraphResult => ({
  base: "main",
  mergeBase: null,
  head: { sha: A, branch: "dev" },
  upstream: null,
  refs: [],
  commits: [],
  truncated: false,
  uncommitted: 0,
  ...over,
});
const commit = (parents: string[] = []): GraphCommit => ({
  sha: A,
  parents,
  subject: "feat: thing",
  body: "",
  author: "Ada",
  authoredAt: "2026-01-01T00:00:00Z",
});

describe("refChips", () => {
  it("puts HEAD's branch first and merges it with its remote twin", () => {
    const g = graph({
      refs: [
        { name: "v1", kind: "tag", sha: A },
        { name: "origin/dev", kind: "remote", sha: A },
        { name: "other", kind: "branch", sha: A },
        { name: "dev", kind: "branch", sha: A },
      ],
    });
    expect(refChips(A, g)).toEqual([
      { label: "dev", kind: "head", synced: true },
      { label: "other", kind: "branch", synced: false },
      { label: "v1", kind: "tag", synced: false },
    ]);
  });
  it("keeps a remote at another commit separate", () => {
    const g = graph({
      refs: [
        { name: "dev", kind: "branch", sha: A },
        { name: "origin/dev", kind: "remote", sha: B },
      ],
    });
    expect(refChips(A, g).map((c) => c.synced)).toEqual([false]);
    expect(refChips(B, g)).toEqual([{ label: "origin/dev", kind: "remote", synced: false }]);
  });
});

describe("commitUrl", () => {
  it("builds the commit page from the repository identity", () => {
    expect(commitUrl("https://github.com/o/r", A)).toEqual({
      url: `https://github.com/o/r/commit/${A}`,
      authority: "github.com",
    });
    expect(commitUrl("not a url", A)).toBeNull();
    expect(commitUrl(undefined, A)).toBeNull();
  });
});

describe("prompts", () => {
  it("revert and cherry-pick name the commit, with -m 1 for a merge", () => {
    expect(revertPrompt(commit([B]))).toBe(
      `Revert commit ${A} ("feat: thing") on this branch with \`git revert --no-edit ${A}\`. If it conflicts, stop and tell me which files conflict.`,
    );
    expect(revertPrompt(commit([B, B]))).toContain(`--no-edit -m 1 ${A}`);
    expect(cherryPickPrompt(commit([B]))).toBe(
      `Cherry-pick commit ${A} ("feat: thing") onto this branch with \`git cherry-pick -x ${A}\`. If it conflicts, stop and tell me which files conflict.`,
    );
    expect(cherryPickPrompt(commit([B, B]))).toContain(`-x -m 1 ${A}`);
  });
});

describe("upstreamText", () => {
  it("describes ahead, behind, even and none", () => {
    const u = (ahead: number, behind: number) => ({ name: "origin/dev", sha: A, ahead, behind });
    expect(upstreamText(u(2, 1))).toBe("origin/dev, 2 ahead, 1 behind");
    expect(upstreamText(u(0, 0))).toBe("origin/dev, up to date");
    expect(upstreamText(u(0, 3))).toBe("origin/dev, 3 behind");
    expect(upstreamText(null)).toBe("No upstream");
  });
});
