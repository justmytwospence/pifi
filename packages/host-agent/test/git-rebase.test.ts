// @module-tag slow
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiFiError } from "@pifi/protocol";
import { makeRepo, type TempRepo } from "@pifi/test-fixtures";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pushBranch, rebaseBranch, restoreBranch } from "../src/git.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  }).trim();
}

describe("rebaseBranch", () => {
  let origin: string;
  let repo: TempRepo;

  const commit = (file: string, content: string, message = `feat: ${file}`) => {
    writeFileSync(join(repo.path, file), content);
    git(repo.path, ["add", file]);
    git(repo.path, ["commit", "-q", "-m", message]);
  };
  /** Advance origin/main by one commit without disturbing the current branch. */
  const advanceMain = (file: string, content: string) => {
    const start = git(repo.path, ["rev-parse", "--abbrev-ref", "HEAD"]);
    git(repo.path, ["checkout", "-q", "main"]);
    commit(file, content);
    git(repo.path, ["push", "-q", "origin", "main"]);
    git(repo.path, ["checkout", "-q", start]);
  };
  const remoteHead = (branch: string) => git(origin, ["rev-parse", `refs/heads/${branch}`]);
  const head = () => git(repo.path, ["rev-parse", "HEAD"]);

  beforeEach(() => {
    origin = realpathSync(mkdtempSync(join(tmpdir(), "pifi-origin-")));
    git(origin, ["init", "-q", "--bare", "-b", "main"]);
    repo = makeRepo({ remote: origin });
    git(repo.path, ["push", "-q", "origin", "main"]);
    git(repo.path, ["checkout", "-q", "-b", "7-fix"]);
    commit("a.txt", "a\n");
  });

  afterEach(() => {
    repo.cleanup();
    rmSync(origin, { recursive: true, force: true });
  });

  it("rebases a branch behind main, and a leased push replaces the remote branch", async () => {
    await pushBranch(repo.path, "7-fix");
    const oldRemote = remoteHead("7-fix");
    advanceMain("m.txt", "m\n");
    const before = head();
    const res = await rebaseBranch(repo.path, "7-fix", "main");
    expect(res.status).toBe("rebased");
    expect(res.before).toBe(before);
    expect(res.head).toBe(head());
    expect(res.head).not.toBe(before);
    expect(res.base).toBe(remoteHead("main"));
    expect(res.landed).toBe(false);
    expect(git(repo.path, ["merge-base", "HEAD", "origin/main"])).toBe(res.base);

    // A wrong lease is refused and leaves the remote alone.
    await expect(pushBranch(repo.path, "7-fix", "1".repeat(40))).rejects.toSatisfy(
      (e: unknown) => e instanceof PiFiError && e.code === "conflict",
    );
    expect(remoteHead("7-fix")).toBe(oldRemote);

    await pushBranch(repo.path, "7-fix", oldRemote);
    expect(remoteHead("7-fix")).toBe(res.head);
  });

  it("returns current when the branch already contains the base", async () => {
    const res = await rebaseBranch(repo.path, "7-fix", "main");
    expect(res.status).toBe("current");
    expect(res.head).toBe(head());
    expect(res.before).toBe(res.head);
    expect(res.base).toBe(remoteHead("main"));
    expect(res.landed).toBe(false);
  });

  it("follows the base the branch was built on when the local base has unpushed commits", async () => {
    // Local main gets a commit that is not pushed; the branch is built on it; then the remote moves.
    git(repo.path, ["checkout", "-q", "main"]);
    commit("local.txt", "local\n");
    git(repo.path, ["checkout", "-q", "-b", "8-stacked"]);
    commit("b.txt", "b\n");
    const other = realpathSync(mkdtempSync(join(tmpdir(), "pifi-other-")));
    git(other, ["clone", "-q", origin, "."]);
    writeFileSync(join(other, "m.txt"), "m\n");
    git(other, ["add", "m.txt"]);
    git(other, [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "-m",
      "feat: m",
    ]);
    git(other, ["push", "-q", "origin", "main"]);
    rmSync(other, { recursive: true, force: true });
    const before = head();
    const res = await rebaseBranch(repo.path, "8-stacked", "main");
    // Its base is local main, which it already contains: the remote moving does not rewrite it.
    expect(res.status).toBe("current");
    expect(res.base).toBe(git(repo.path, ["rev-parse", "main"]));
    expect(res.remote).toBe(remoteHead("main"));
    expect(res.remote).not.toBe(res.base);
    expect(head()).toBe(before);
    // Local main moves on (still unpushed): the branch follows it, not the remote.
    git(repo.path, ["checkout", "-q", "main"]);
    commit("local2.txt", "local2\n");
    git(repo.path, ["checkout", "-q", "8-stacked"]);
    const followed = await rebaseBranch(repo.path, "8-stacked", "main");
    expect(followed.status).toBe("rebased");
    expect(followed.base).toBe(git(repo.path, ["rev-parse", "main"]));
    expect(git(repo.path, ["merge-base", "HEAD", "main"])).toBe(followed.base);
    // A branch built on what the remote has follows the remote whatever local main holds.
    git(repo.path, ["checkout", "-q", "7-fix"]);
    const other7 = await rebaseBranch(repo.path, "7-fix", "main");
    expect(other7.status).toBe("rebased");
    expect(other7.base).toBe(remoteHead("main"));
    expect(other7.remote).toBe(other7.base);
  });

  it("does not pull unpushed local base commits into a branch built on the remote", async () => {
    // origin/main moves; local main has it plus an unpushed commit U the branch never saw.
    advanceMain("m.txt", "m\n");
    git(repo.path, ["checkout", "-q", "main"]);
    commit("private.txt", "unpushed\n");
    git(repo.path, ["checkout", "-q", "7-fix"]);
    const res = await rebaseBranch(repo.path, "7-fix", "main");
    expect(res.status).toBe("rebased");
    expect(res.base).toBe(remoteHead("main"));
    expect(res.remote).toBe(res.base);
    expect(git(repo.path, ["log", "--format=%s", "origin/main..HEAD"])).toBe("feat: a.txt");
    expect(existsSync(join(repo.path, "private.txt"))).toBe(false);
  });

  it("sees origin's moved base from a single-branch clone", async () => {
    await pushBranch(repo.path, "7-fix");
    const clone = realpathSync(mkdtempSync(join(tmpdir(), "pifi-single-")));
    try {
      git(clone, ["clone", "-q", "--single-branch", "-b", "7-fix", origin, "."]);
      git(clone, ["config", "user.name", "t"]);
      git(clone, ["config", "user.email", "t@example.com"]);
      // It has seen main once; its configured refspec only covers 7-fix.
      git(clone, ["fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
      advanceMain("m.txt", "m\n");
      const res = await rebaseBranch(clone, "7-fix", "main");
      expect(res.status).toBe("rebased");
      expect(res.remote).toBe(remoteHead("main"));
      expect(res.base).toBe(remoteHead("main"));
      expect(git(clone, ["rev-parse", "refs/remotes/origin/main"])).toBe(remoteHead("main"));
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  });

  it("aborts on a conflict and leaves the branch as it was", async () => {
    advanceMain("a.txt", "from main\n");
    const before = head();
    const res = await rebaseBranch(repo.path, "7-fix", "main");
    expect(res.status).toBe("conflict");
    expect(res.files).toEqual(["a.txt"]);
    expect(res.head).toBe(before);
    expect(head()).toBe(before);
    expect(existsSync(join(repo.path, ".git", "rebase-merge"))).toBe(false);
    expect(git(repo.path, ["status", "--porcelain"])).toBe("");
  });

  it("reports the fast-forwarded head on a conflict", async () => {
    await pushBranch(repo.path, "7-fix");
    const mine = head();
    commit("b.txt", "b\n");
    const ahead = head();
    await pushBranch(repo.path, "7-fix");
    git(repo.path, ["reset", "-q", "--hard", mine]);
    advanceMain("a.txt", "from main\n");
    const res = await rebaseBranch(repo.path, "7-fix", "main");
    expect(res.status).toBe("conflict");
    expect(res.before).toBe(mine);
    expect(head()).toBe(ahead);
    expect(res.head).toBe(ahead);
  });

  it("reports a dirty tree without touching it", async () => {
    writeFileSync(join(repo.path, "b.txt"), "b\n");
    const res = await rebaseBranch(repo.path, "7-fix", "main");
    expect(res).toEqual({
      status: "dirty",
      before: head(),
      head: head(),
      base: null,
      remote: null,
      files: [],
      landed: false,
    });
  });

  it("refuses when HEAD is another branch", async () => {
    await expect(rebaseBranch(repo.path, "other", "main")).rejects.toSatisfy(
      (e: unknown) => e instanceof PiFiError && /not other/.test(e.message),
    );
  });

  it("fast-forwards to a remote branch that moved ahead, then rebases", async () => {
    await pushBranch(repo.path, "7-fix");
    const mine = head();
    commit("b.txt", "b\n");
    const ahead = head();
    await pushBranch(repo.path, "7-fix");
    git(repo.path, ["reset", "-q", "--hard", mine]);
    const res = await rebaseBranch(repo.path, "7-fix", "main");
    expect(res.status).toBe("current");
    expect(res.before).toBe(mine);
    expect(head()).toBe(ahead);

    git(repo.path, ["reset", "-q", "--hard", mine]);
    advanceMain("m.txt", "m\n");
    const rebased = await rebaseBranch(repo.path, "7-fix", "main");
    expect(rebased.status).toBe("rebased");
    expect(git(repo.path, ["log", "--format=%s", "origin/main..HEAD"]).split("\n")).toEqual([
      "feat: b.txt",
      "feat: a.txt",
    ]);
  });

  it("reports diverged when local and remote branches both moved", async () => {
    await pushBranch(repo.path, "7-fix");
    const pushed = remoteHead("7-fix");
    git(repo.path, ["reset", "-q", "--hard", "main"]);
    commit("c.txt", "c\n");
    advanceMain("m.txt", "m\n");
    const mine = head();
    const res = await rebaseBranch(repo.path, "7-fix", "main");
    expect(res.status).toBe("diverged");
    expect(res.head).toBe(mine);
    expect(head()).toBe(mine);
    expect(remoteHead("7-fix")).toBe(pushed);
  });

  it("replays only the branch's own commits when the base was rewritten", async () => {
    // main gets a commit X; the branch is built on it; then main is rewritten without X.
    const root = git(repo.path, ["rev-parse", "main"]);
    git(repo.path, ["checkout", "-q", "main"]);
    commit("x.txt", "x\n");
    const oldBase = head();
    git(repo.path, ["checkout", "-q", "-B", "7-fix"]);
    commit("a.txt", "a\n");
    git(repo.path, ["checkout", "-q", "main"]);
    git(repo.path, ["reset", "-q", "--hard", root]);
    commit("y.txt", "y\n");
    git(repo.path, ["push", "-q", "--force", "origin", "main"]);
    git(repo.path, ["checkout", "-q", "7-fix"]);

    const res = await rebaseBranch(repo.path, "7-fix", "main", oldBase);
    expect(res.status).toBe("rebased");
    expect(git(repo.path, ["log", "--format=%s", "origin/main..HEAD"])).toBe("feat: a.txt");
    expect(existsSync(join(repo.path, "x.txt"))).toBe(false);
  });

  it("marks a branch landed once its patch is in the base", async () => {
    const mine = head();
    git(repo.path, ["checkout", "-q", "main"]);
    git(repo.path, ["cherry-pick", mine]);
    git(repo.path, ["push", "-q", "origin", "main"]);
    git(repo.path, ["checkout", "-q", "7-fix"]);
    const res = await rebaseBranch(repo.path, "7-fix", "main");
    expect(res.landed).toBe(true);
  });
});

describe("restoreBranch", () => {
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

  it("puts the branch back on its head from before a rebase", async () => {
    git(repo.path, ["checkout", "-q", "main"]);
    writeFileSync(join(repo.path, "m.txt"), "m\n");
    git(repo.path, ["add", "m.txt"]);
    git(repo.path, ["commit", "-q", "-m", "feat: m"]);
    git(repo.path, ["push", "-q", "origin", "main"]);
    git(repo.path, ["checkout", "-q", "7-fix"]);
    const res = await rebaseBranch(repo.path, "7-fix", "main");
    expect(res.status).toBe("rebased");
    expect(await restoreBranch(repo.path, "7-fix", res.before)).toEqual({ head: res.before });
    expect(git(repo.path, ["rev-parse", "HEAD"])).toBe(res.before);
  });

  it("refuses a dirty tree and keeps its uncommitted changes", async () => {
    const before = git(repo.path, ["rev-parse", "HEAD"]);
    writeFileSync(join(repo.path, "b.txt"), "b\n");
    git(repo.path, ["add", "b.txt"]);
    git(repo.path, ["commit", "-q", "-m", "feat: b"]);
    const committed = git(repo.path, ["rev-parse", "HEAD"]);
    writeFileSync(join(repo.path, "a.txt"), "edit in progress\n");
    await expect(restoreBranch(repo.path, "7-fix", before)).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof PiFiError && e.code === "conflict" && /Uncommitted changes/.test(e.message),
    );
    expect(git(repo.path, ["rev-parse", "HEAD"])).toBe(committed);
    expect(readFileSync(join(repo.path, "a.txt"), "utf8")).toBe("edit in progress\n");
  });

  it("aborts a rebase left in progress, then puts the branch back", async () => {
    writeFileSync(join(repo.path, "f.txt"), "branch\n");
    git(repo.path, ["add", "f.txt"]);
    git(repo.path, ["commit", "-q", "-m", "feat: f"]);
    const before = git(repo.path, ["rev-parse", "HEAD"]);
    git(repo.path, ["checkout", "-q", "main"]);
    writeFileSync(join(repo.path, "f.txt"), "main\n");
    git(repo.path, ["add", "f.txt"]);
    git(repo.path, ["commit", "-q", "-m", "feat: f on main"]);
    git(repo.path, ["checkout", "-q", "7-fix"]);
    expect(() => git(repo.path, ["rebase", "main"])).toThrow();
    expect(existsSync(join(repo.path, ".git", "rebase-merge"))).toBe(true);
    expect(await restoreBranch(repo.path, "7-fix", before)).toEqual({ head: before });
    expect(git(repo.path, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("7-fix");
    expect(existsSync(join(repo.path, ".git", "rebase-merge"))).toBe(false);
    expect(git(repo.path, ["status", "--porcelain"])).toBe("");
  });

  it("refuses an unknown commit", async () => {
    const before = git(repo.path, ["rev-parse", "HEAD"]);
    await expect(restoreBranch(repo.path, "7-fix", "2".repeat(40))).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof PiFiError &&
        e.code === "conflict" &&
        /is not in this repository/.test(e.message),
    );
    expect(git(repo.path, ["rev-parse", "HEAD"])).toBe(before);
  });

  it("refuses when HEAD is another branch", async () => {
    await expect(restoreBranch(repo.path, "other", "2".repeat(40))).rejects.toSatisfy(
      (e: unknown) => e instanceof PiFiError && /not other/.test(e.message),
    );
  });
});
