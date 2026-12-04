import type { GitHubCheck, WorkspaceGitHub } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  checkDuration,
  checkSummary,
  groupChecks,
  mergeChip,
  prStateChip,
  reviewChip,
  threadsByFile,
} from "../src/features/code/prView";

type PR = NonNullable<WorkspaceGitHub["pullRequest"]>;
const pr = (over: Partial<PR> = {}): PR =>
  ({
    number: 1,
    url: "https://github.com/o/r/pull/1",
    title: "t",
    state: "OPEN",
    isDraft: false,
    headRefName: "b",
    headRefOid: "a".repeat(40),
    headRepository: "o/r",
    baseRefName: "dev",
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: null,
    mergeQueueEnabled: false,
    inMergeQueue: false,
    autoMergeEnabled: false,
    squashMergeAllowed: true,
    ...over,
  }) as PR;
const check = (name: string, bucket: GitHubCheck["bucket"], over: Partial<GitHubCheck> = {}) =>
  ({
    id: name,
    name,
    state: bucket,
    bucket,
    link: null,
    workflow: null,
    event: null,
    startedAt: null,
    completedAt: null,
    description: null,
    actionsJob: null,
    ...over,
  }) as GitHubCheck;

describe("PR chips", () => {
  it("names the state, review and merge state", () => {
    expect(prStateChip(pr()).label).toBe("Open");
    expect(prStateChip(pr({ isDraft: true })).label).toBe("Draft");
    expect(prStateChip(pr({ state: "MERGED" })).label).toBe("Merged");
    expect(reviewChip(pr({ reviewDecision: "CHANGES_REQUESTED" }))).toEqual({
      label: "Changes requested",
      tone: "danger",
    });
    expect(mergeChip(pr()).label).toBe("Ready to merge");
    expect(mergeChip(pr({ mergeable: "CONFLICTING", mergeStateStatus: "BLOCKED" })).label).toBe(
      "Has conflicts",
    );
    expect(mergeChip(pr({ mergeStateStatus: "WEIRD" })).label).toBe("Merge state unknown");
  });
});

describe("checks", () => {
  const checks = [
    check("b", "pass"),
    check("a", "pass"),
    check("x", "fail"),
    check("p", "pending"),
  ];
  it("groups problems first and sorts by name", () => {
    expect(groupChecks(checks).map((g) => [g.bucket, g.checks.map((c) => c.name)])).toEqual([
      ["fail", ["x"]],
      ["pending", ["p"]],
      ["pass", ["a", "b"]],
    ]);
    expect(checkSummary(checks)).toBe("1 failed · 1 running · 2 passed");
  });
  it("formats durations", () => {
    expect(
      checkDuration(
        check("a", "pass", {
          startedAt: "2026-01-01T00:00:00Z",
          completedAt: "2026-01-01T00:01:05Z",
        }),
      ),
    ).toBe("1m 5s");
    expect(checkDuration(check("a", "pending"))).toBeNull();
  });
});

describe("threadsByFile", () => {
  it("groups by path with unknown paths last and lines in order", () => {
    const t = (id: string, path: string | null, line: number | null) =>
      ({ id, path, line }) as WorkspaceGitHub["threads"][number];
    const groups = threadsByFile([
      t("1", "b.ts", 9),
      t("2", null, null),
      t("3", "b.ts", 2),
      t("4", "a.ts", 1),
    ]);
    expect(groups.map((g) => [g.path, g.threads.map((x) => x.id)])).toEqual([
      ["a.ts", ["4"]],
      ["b.ts", ["3", "1"]],
      ["", ["2"]],
    ]);
  });
});
