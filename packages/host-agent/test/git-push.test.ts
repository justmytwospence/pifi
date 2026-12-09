// @module-tag slow
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiFiError } from "@pifi/protocol";
import { makeRepo, type TempRepo } from "@pifi/test-fixtures";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pushBranch } from "../src/git.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  }).trim();
}

describe("pushBranch", () => {
  let origin: string;
  let repo: TempRepo;

  beforeEach(() => {
    origin = realpathSync(mkdtempSync(join(tmpdir(), "pifi-origin-")));
    git(origin, ["init", "-q", "--bare", "-b", "main"]);
    repo = makeRepo({ remote: origin });
    git(repo.path, ["push", "-q", "origin", "main"]);
    git(repo.path, ["checkout", "-q", "-b", "7-fix"]);
    writeFileSync(join(repo.path, "a.txt"), "a\n");
    git(repo.path, ["add", "a.txt"]);
    git(repo.path, ["commit", "-q", "-m", "feat: a"]);
  });

  afterEach(() => {
    repo.cleanup();
    rmSync(origin, { recursive: true, force: true });
  });

  it("pushes a new branch and returns its head", async () => {
    const head = git(repo.path, ["rev-parse", "HEAD"]);
    expect(await pushBranch(repo.path, "7-fix")).toEqual({ head, branch: "7-fix" });
    expect(git(origin, ["rev-parse", "refs/heads/7-fix"])).toBe(head);
    expect(git(repo.path, ["rev-parse", "--abbrev-ref", "7-fix@{upstream}"])).toBe("origin/7-fix");
  });

  it("refuses a dirty tree", async () => {
    writeFileSync(join(repo.path, "b.txt"), "b\n");
    await expect(pushBranch(repo.path, "7-fix")).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof PiFiError && e.code === "conflict" && /uncommitted/.test(e.message),
    );
  });

  it("refuses when HEAD is another branch", async () => {
    await expect(pushBranch(repo.path, "other")).rejects.toSatisfy(
      (e: unknown) => e instanceof PiFiError && /not other/.test(e.message),
    );
  });

  it("never forces a push", async () => {
    await pushBranch(repo.path, "7-fix");
    const remoteHead = git(origin, ["rev-parse", "refs/heads/7-fix"]);
    git(repo.path, ["reset", "-q", "--hard", "main"]);
    writeFileSync(join(repo.path, "c.txt"), "c\n");
    git(repo.path, ["add", "c.txt"]);
    git(repo.path, ["commit", "-q", "-m", "feat: c"]);
    await expect(pushBranch(repo.path, "7-fix")).rejects.toSatisfy(
      (e: unknown) => e instanceof PiFiError && e.code === "conflict",
    );
    expect(git(origin, ["rev-parse", "refs/heads/7-fix"])).toBe(remoteHead);
  });
});
