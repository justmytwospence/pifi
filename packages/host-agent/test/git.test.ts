// @module-tag slow
import { execFileSync } from "node:child_process";
import {
  chmodSync,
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertLocalBranchAbsent,
  branchLanded,
  copyWorktreeIncludes,
  createWorktree,
  diffWorkspace,
  discoverWorktrees,
  graphWorkspace,
  inspectCheckout,
  logWorkspace,
  managedWorktreePath,
  normalizeRemote,
  parseWorktreePorcelain,
  pathsWorkspace,
  predictConflicts,
  prepareTrackingBranch,
  pushBranch,
  rebaseBranch,
  removeWorktree,
  runGit,
  runSetup,
  validateBranch,
  worktreeStatus,
} from "../src/git.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  });
}

async function expectCode(p: Promise<unknown>, code: string): Promise<PiFiError> {
  const err = await p.then(
    () => {
      throw new Error(`expected ${code}, but it succeeded`);
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(PiFiError);
  expect((err as PiFiError).code).toBe(code);
  return err as PiFiError;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function repo(opts: { remote?: string } = {}): TempRepo {
  const r = makeRepo(opts);
  cleanups.push(r.cleanup);
  return r;
}

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pifi-git-test-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("normalizeRemote", () => {
  it.each([
    ["git@GitHub.com:Me/Repo.git", "https://github.com/Me/Repo"],
    ["https://GitHub.com/Me/Repo.git", "https://github.com/Me/Repo"],
    ["https://github.com/Me/Repo/", "https://github.com/Me/Repo"],
    ["ssh://git@GitHub.com/Me/Repo.git", "https://github.com/Me/Repo"],
    ["ssh://git@github.com:22/Me/Repo", "https://github.com/Me/Repo"],
    ["https://user:token@github.com/Me/Repo.git", "https://github.com/Me/Repo"],
    ["github.com:Me/Repo", "https://github.com/Me/Repo"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeRemote(input)).toBe(expected);
  });
});

describe("parseWorktreePorcelain", () => {
  it("parses NUL-separated records", () => {
    const out =
      "worktree /r\0HEAD abc\0branch refs/heads/main\0\0" +
      "worktree /r/.worktrees/feat-x\0HEAD def\0branch refs/heads/feat/x\0locked reason here\0\0" +
      "worktree /gone\0HEAD 123\0detached\0prunable gitdir file points to non-existent location\0\0" +
      "worktree /bare\0bare\0\0";
    expect(parseWorktreePorcelain(out)).toEqual([
      {
        path: "/r",
        head: "abc",
        branch: "main",
        bare: false,
        detached: false,
        locked: false,
        prunable: false,
      },
      {
        path: "/r/.worktrees/feat-x",
        head: "def",
        branch: "feat/x",
        bare: false,
        detached: false,
        locked: true,
        prunable: false,
      },
      {
        path: "/gone",
        head: "123",
        branch: null,
        bare: false,
        detached: true,
        locked: false,
        prunable: true,
      },
      {
        path: "/bare",
        head: null,
        branch: null,
        bare: true,
        detached: false,
        locked: false,
        prunable: false,
      },
    ]);
  });
});

describe("inspectCheckout", () => {
  it("describes a local repository", async () => {
    const r = repo();
    const sha = git(r.path, ["rev-parse", "HEAD"]).trim();
    const info = await inspectCheckout(r.path);
    expect(info).toEqual({
      root: r.path,
      commonDir: join(r.path, ".git"),
      repoIdentity: `local:${sha}`,
      defaultBranch: "main",
    });
  });

  it("uses the normalized origin remote and resolves from a subdirectory", async () => {
    const r = repo({ remote: "git@GitHub.com:Me/Repo.git" });
    execFileSync("mkdir", ["-p", join(r.path, "sub")]);
    const info = await inspectCheckout(join(r.path, "sub"));
    expect(info.root).toBe(r.path);
    expect(info.repoIdentity).toBe("https://github.com/Me/Repo");
    expect(info.defaultBranch).toBe("main");
  });

  it("reads the default branch from origin/HEAD", async () => {
    const r = repo({ remote: "https://example.com/x/y.git" });
    git(r.path, ["update-ref", "refs/remotes/origin/trunk", "HEAD"]);
    git(r.path, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"]);
    expect((await inspectCheckout(r.path)).defaultBranch).toBe("trunk");
  });

  it("follows origin's default branch when asked, which git fetch never moves", async () => {
    const r = repo();
    const remote = tempDir();
    git(remote, ["init", "-q", "--bare", "-b", "main"]);
    git(r.path, ["remote", "add", "origin", remote]);
    git(r.path, ["push", "-q", "origin", "main", "main:dev"]);
    git(r.path, ["fetch", "-q", "origin"]);
    git(r.path, ["remote", "set-head", "origin", "main"]);
    // Upstream switches its default branch; a fetch leaves origin/HEAD where it was.
    git(remote, ["symbolic-ref", "HEAD", "refs/heads/dev"]);
    git(r.path, ["fetch", "-q", "origin"]);
    expect((await inspectCheckout(r.path)).defaultBranch).toBe("main");
    expect((await inspectCheckout(r.path, { refreshDefault: true })).defaultBranch).toBe("dev");
    expect(git(r.path, ["symbolic-ref", "refs/remotes/origin/HEAD"]).trim()).toBe(
      "refs/remotes/origin/dev",
    );
  });

  it("keeps the stored default when origin names a branch never fetched or cannot be reached", async () => {
    const r = repo();
    const remote = tempDir();
    git(remote, ["init", "-q", "--bare", "-b", "main"]);
    git(r.path, ["remote", "add", "origin", remote]);
    git(r.path, ["push", "-q", "origin", "main", "main:next"]);
    git(r.path, ["fetch", "-q", "origin"]);
    git(r.path, ["remote", "set-head", "origin", "main"]);
    git(r.path, ["update-ref", "-d", "refs/remotes/origin/next"]);
    git(remote, ["symbolic-ref", "HEAD", "refs/heads/next"]);
    expect((await inspectCheckout(r.path, { refreshDefault: true })).defaultBranch).toBe("main");
    const offline = repo();
    git(offline.path, ["remote", "add", "origin", join(tempDir(), "missing")]);
    git(offline.path, ["update-ref", "refs/remotes/origin/trunk", "HEAD"]);
    git(offline.path, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"]);
    expect((await inspectCheckout(offline.path, { refreshDefault: true })).defaultBranch).toBe(
      "trunk",
    );
  });

  it("rejects non-repositories and missing directories", async () => {
    const dir = tempDir();
    const err = await expectCode(inspectCheckout(dir), "not_a_git_repo");
    expect(err.message).toBe(`${dir} is not a git repository`);
    await expectCode(inspectCheckout(join(dir, "missing")), "not_a_git_repo");
  });
});

describe("validateBranch", () => {
  it("accepts valid names and rejects invalid ones", async () => {
    await validateBranch("feat/x");
    await validateBranch("main");
    for (const bad of ["bad..name", "-x", "", "a b", "x.lock", "x~1"]) {
      const err = await expectCode(validateBranch(bad), "branch_invalid");
      expect(err.message).toBe(`Invalid branch name: ${bad}`);
    }
  });
});

describe("worktrees", () => {
  let r: TempRepo;
  beforeEach(() => {
    r = repo();
  });

  it("creates a managed worktree that is ignored by the main checkout", async () => {
    const created = await createWorktree(r.path, "feat/x", "main");
    const expected = join(r.path, ".worktrees", "feat-x");
    expect(created).toEqual({
      path: expected,
      branch: "feat/x",
      baseBranch: "main",
      root: r.path,
    });
    expect(managedWorktreePath(r.path, "feat/x")).toBe(expected);
    expect(git(expected, ["branch", "--show-current"]).trim()).toBe("feat/x");
    const exclude = readFileSync(join(r.path, ".git", "info", "exclude"), "utf8");
    expect(exclude.split("\n")).toContain("/.worktrees/");
    expect(git(r.path, ["status", "--porcelain"])).toBe("");

    // A second worktree does not append the exclude line again.
    await createWorktree(r.path, "other", "main");
    const again = readFileSync(join(r.path, ".git", "info", "exclude"), "utf8");
    expect(again.split("\n").filter((l) => l === "/.worktrees/")).toHaveLength(1);
  });

  it("recreates a worktree whose folder was deleted by hand", async () => {
    const first = await createWorktree(r.path, "feat/x", "main");
    writeFileSync(join(first.path, "kept.txt"), "k\n");
    git(first.path, ["add", "kept.txt"]);
    git(first.path, ["commit", "-q", "-m", "test: kept"]);
    rmSync(first.path, { recursive: true, force: true });
    expect(git(r.path, ["worktree", "list", "--porcelain"])).toContain("prunable");
    const again = await createWorktree(r.path, "feat/x", "main");
    expect(again.path).toBe(first.path);
    expect(git(again.path, ["branch", "--show-current"]).trim()).toBe("feat/x");
    expect(existsSync(join(again.path, "kept.txt"))).toBe(true);
    expect(git(r.path, ["worktree", "list", "--porcelain"])).not.toContain("prunable");
  });

  it("still counts a locked worktree whose folder is missing", async () => {
    const first = await createWorktree(r.path, "feat/x", "main");
    git(r.path, ["worktree", "lock", first.path]);
    rmSync(first.path, { recursive: true, force: true });
    await expectCode(createWorktree(r.path, "feat/x", "main"), "path_collision");
  });

  describe(".worktreeinclude", () => {
    const setup = () => {
      writeFileSync(join(r.path, ".gitignore"), ".env\nnode_modules/\n.worktrees/\n");
      writeFileSync(join(r.path, ".worktreeinclude"), ".env\nnotignored.txt\n*.cfg\n");
      writeFileSync(join(r.path, ".env"), "SECRET=1\n");
      writeFileSync(join(r.path, "notignored.txt"), "x");
    };

    it("copies matching ignored files only", async () => {
      setup();
      const created = await createWorktree(r.path, "inc", "main");
      expect(readFileSync(join(created.path, ".env"), "utf8")).toBe("SECRET=1\n");
      expect(existsSync(join(created.path, "notignored.txt"))).toBe(false);
      expect(existsSync(join(created.path, ".worktrees"))).toBe(false);
    });

    it("copies nothing without a .worktreeinclude", async () => {
      writeFileSync(join(r.path, ".gitignore"), ".env\n");
      writeFileSync(join(r.path, ".env"), "x");
      const created = await createWorktree(r.path, "none", "main");
      expect(existsSync(join(created.path, ".env"))).toBe(false);
    });

    it("skips files already present in the destination", async () => {
      setup();
      const dest = tempDir();
      writeFileSync(join(dest, ".env"), "keep");
      expect(await copyWorktreeIncludes(r.path, dest, ".worktrees")).toBe(0);
      expect(readFileSync(join(dest, ".env"), "utf8")).toBe("keep");
    });

    it("fails over the limit and leaves no worktree or branch", async () => {
      setup();
      const dest = tempDir();
      await expect(copyWorktreeIncludes(r.path, dest, ".worktrees", 0)).rejects.toMatchObject({
        code: "invalid_request",
      });
    });
  });

  it("checks out an existing branch", async () => {
    git(r.path, ["branch", "existing"]);
    const created = await createWorktree(r.path, "existing", "main");
    expect(git(created.path, ["branch", "--show-current"]).trim()).toBe("existing");
  });

  it("refuses collisions", async () => {
    await createWorktree(r.path, "feat/x", "main");
    await expectCode(createWorktree(r.path, "feat/x", "main"), "path_collision");
    await expectCode(createWorktree(r.path, "feat-x", "main"), "path_collision");
  });

  it("refuses a branch that is checked out elsewhere", async () => {
    const err = await expectCode(createWorktree(r.path, "main", "main"), "path_collision");
    expect(err.message).toBe(`Branch main is already checked out at ${r.path}`);
  });

  it("refuses a slug collision with a worktree outside .worktrees", async () => {
    const ext = join(tempDir(), "ext");
    git(r.path, ["worktree", "add", ext, "-b", "feat-y"]);
    await expectCode(createWorktree(r.path, "feat/y", "main"), "path_collision");
  });

  it("refuses invalid branch names", async () => {
    await expectCode(createWorktree(r.path, "bad..name", "main"), "branch_invalid");
    await expectCode(createWorktree(r.path, "-x", "main"), "branch_invalid");
    expect(existsSync(join(r.path, ".worktrees"))).toBe(false);
  });

  it("discovers worktrees with provenance and status", async () => {
    const managed = await createWorktree(r.path, "feat/x", "main");
    const ext = join(tempDir(), "ext");
    git(r.path, ["worktree", "add", ext, "-b", "ext"]);
    writeFileSync(join(ext, "new.txt"), "hello\n");

    const found = await discoverWorktrees(r.path);
    const byPath = new Map(found.map((w) => [w.path, w]));
    expect(found).toHaveLength(3);
    expect(byPath.get(r.path)).toMatchObject({ provenance: "main", branch: "main" });
    expect(byPath.get(managed.path)).toMatchObject({
      provenance: "managed",
      branch: "feat/x",
      git: { dirty: false, changedFiles: 0, unmerged: false },
    });
    expect(byPath.get(ext)).toMatchObject({
      provenance: "discovered",
      branch: "ext",
      bare: false,
      detached: false,
      git: { dirty: true, changedFiles: 1 },
    });

    // Discovering from a linked worktree resolves the same root; status can be skipped.
    const noStatus = await discoverWorktrees(managed.path, { withStatus: false });
    expect(noStatus.every((w) => w.git === null)).toBe(true);
  });

  it("follows a project's worktree folder for the path, the exclude line and discovery", async () => {
    const created = await createWorktree(r.path, "feat/x", "main", "wt");
    const expected = join(r.path, "wt", "feat-x");
    expect(created.path).toBe(expected);
    expect(managedWorktreePath(r.path, "feat/x", "wt")).toBe(expected);
    const exclude = readFileSync(join(r.path, ".git", "info", "exclude"), "utf8").split("\n");
    expect(exclude).toContain("/wt/");
    expect(exclude).not.toContain("/.worktrees/");
    expect(git(r.path, ["status", "--porcelain"])).toBe("");
    expect(existsSync(join(r.path, ".worktrees"))).toBe(false);

    await createWorktree(r.path, "other", "main", "wt");
    const again = readFileSync(join(r.path, ".git", "info", "exclude"), "utf8").split("\n");
    expect(again.filter((l) => l === "/wt/")).toHaveLength(1);

    // Classification follows the folder: under wt/ is managed, the default folder is not.
    const legacy = await createWorktree(r.path, "legacy", "main");
    const found = await discoverWorktrees(r.path, { withStatus: false, worktreeDir: "wt" });
    const byPath = new Map(found.map((w) => [w.path, w.provenance]));
    expect(byPath.get(r.path)).toBe("main");
    expect(byPath.get(expected)).toBe("managed");
    expect(byPath.get(legacy.path)).toBe("discovered");
    const byDefault = await discoverWorktrees(r.path, { withStatus: false });
    expect(byDefault.find((w) => w.path === expected)?.provenance).toBe("discovered");
  });

  it("accepts a nested worktree folder", async () => {
    const created = await createWorktree(r.path, "feat/x", "main", ".git/worktrees-pifi");
    expect(created.path).toBe(join(r.path, ".git", "worktrees-pifi", "feat-x"));
    const found = await discoverWorktrees(r.path, {
      withStatus: false,
      worktreeDir: ".git/worktrees-pifi",
    });
    expect(found.find((w) => w.path === created.path)?.provenance).toBe("managed");
  });

  it("rejects worktree folders outside the checkout", async () => {
    for (const bad of ["../x", "/abs", "a/../../x", "", "wt\\x", "./wt", "wt/"]) {
      await expectCode(createWorktree(r.path, "feat/x", "main", bad), "invalid_request");
      await expectCode(discoverWorktrees(r.path, { worktreeDir: bad }), "invalid_request");
      expect(() => managedWorktreePath(r.path, "feat/x", bad)).toThrow(PiFiError);
    }
    expect(existsSync(join(r.path, ".worktrees"))).toBe(false);
  });

  it("reports dirty, changed files and unmerged commits", async () => {
    const { path } = await createWorktree(r.path, "feat/x", "main");
    expect(await worktreeStatus(path, null)).toEqual({
      dirty: false,
      changedFiles: 0,
      ahead: 0,
      behind: 0,
      unmerged: false,
      head: git(path, ["rev-parse", "HEAD"]).trim(),
      // Measured against the checkout's default branch, which it is on.
      mergeBase: git(path, ["rev-parse", "HEAD"]).trim(),
    });

    writeFileSync(join(path, "README.md"), "# changed\n");
    writeFileSync(join(path, "a.txt"), "a\n");
    const dirty = await worktreeStatus(path, null);
    expect(dirty).toMatchObject({ dirty: true, changedFiles: 2, unmerged: false });

    git(path, ["add", "-A"]);
    git(path, ["commit", "-q", "-m", "test: add work"]);
    expect(await worktreeStatus(path, "main")).toMatchObject({
      dirty: false,
      changedFiles: 0,
      unmerged: true,
    });
    // An unknown base is never "unmerged".
    expect((await worktreeStatus(path, "nope")).unmerged).toBe(false);
    expect(await worktreeStatus(path, "nope")).not.toHaveProperty("mergeBase");
  });

  it("reports where HEAD left its base", async () => {
    const { path } = await createWorktree(r.path, "feat/x", "main");
    const fork = git(r.path, ["rev-parse", "main"]).trim();
    for (const f of ["a.txt", "b.txt"]) {
      writeFileSync(join(path, f), `${f}\n`);
      git(path, ["add", f]);
      git(path, ["commit", "-q", "-m", `test: add ${f}`]);
    }
    expect((await worktreeStatus(path, "main")).mergeBase).toBe(fork);
    // main moves on: the branch still left it at the fork commit.
    writeFileSync(join(r.path, "m.txt"), "m\n");
    git(r.path, ["add", "m.txt"]);
    git(r.path, ["commit", "-q", "-m", "test: move main"]);
    expect(git(r.path, ["rev-parse", "main"]).trim()).not.toBe(fork);
    expect((await worktreeStatus(path, "main")).mergeBase).toBe(fork);
  });

  it("reports ahead/behind of the upstream", async () => {
    const { path } = await createWorktree(r.path, "feat/x", "main");
    git(path, ["branch", "--set-upstream-to", "main"]);
    writeFileSync(join(path, "a.txt"), "a\n");
    git(path, ["add", "a.txt"]);
    git(path, ["commit", "-q", "-m", "test: add change"]);
    expect(await worktreeStatus(path, "main")).toMatchObject({ ahead: 1, behind: 0 });
  });

  it("diffs committed, uncommitted and untracked changes against the merge base", async () => {
    const { path } = await createWorktree(r.path, "feat/x", "main");
    writeFileSync(join(path, "committed.txt"), "one\ntwo\n");
    git(path, ["add", "committed.txt"]);
    git(path, ["commit", "-q", "-m", "test: add committed file"]);
    // A later commit on main must not show up in the diff.
    writeFileSync(join(r.path, "main-only.txt"), "main\n");
    git(r.path, ["add", "main-only.txt"]);
    git(r.path, ["commit", "-q", "-m", "test: add main-only change"]);

    writeFileSync(join(path, "README.md"), "# test repo\nmore\n");
    writeFileSync(join(path, "untracked.txt"), "u1\nu2\nu3\n");
    writeFileSync(join(path, "blob.bin"), Buffer.from([0, 1, 2, 3]));

    const diff = await diffWorkspace(path, null, null);
    expect(diff.base).toBe("main");
    const files = new Map(diff.files.map((f) => [f.path, f]));
    expect(files.get("committed.txt")).toEqual({
      path: "committed.txt",
      oldPath: null,
      added: 2,
      deleted: 0,
      status: "added",
    });
    expect(files.get("README.md")).toEqual({
      path: "README.md",
      oldPath: null,
      added: 1,
      deleted: 0,
      status: "modified",
    });
    expect(files.get("untracked.txt")).toEqual({
      path: "untracked.txt",
      oldPath: null,
      added: 3,
      deleted: 0,
      status: "untracked",
    });
    expect(files.get("blob.bin")).toMatchObject({ status: "untracked", added: 0 });
    expect(files.has("main-only.txt")).toBe(false);

    expect(diff.patch).toContain("diff --git a/committed.txt b/committed.txt");
    expect(diff.patch).toContain("+more");
    expect(diff.patch).toContain(
      "diff --git a/untracked.txt b/untracked.txt\nnew file mode 100644\n--- /dev/null\n+++ b/untracked.txt\n@@ -0,0 +1,3 @@\n+u1\n+u2\n+u3\n",
    );
    expect(diff.patch).toContain("Binary files /dev/null and b/blob.bin differ");

    const one = await diffWorkspace(path, "main", "untracked.txt");
    expect(one.files).toHaveLength(diff.files.length);
    expect(one.patch).toContain("+++ b/untracked.txt");
    expect(one.patch).not.toContain("committed.txt");
    expect(one.files.find((f) => f.path === "untracked.txt")?.added).toBe(3);

    const readme = await diffWorkspace(path, "main", "README.md");
    expect(readme.patch).toContain("+more");
    expect(readme.patch).not.toContain("untracked.txt");
    expect(readme.files.find((f) => f.path === "untracked.txt")).toMatchObject({
      status: "untracked",
      added: 0,
    });
  });

  it("detects renames and binary changes", async () => {
    const { path } = await createWorktree(r.path, "feat/x", "main");
    git(path, ["mv", "README.md", "RENAMED.md"]);
    writeFileSync(join(path, "img.bin"), Buffer.from([0, 255, 0, 1]));
    git(path, ["add", "img.bin"]);
    git(path, ["commit", "-q", "-m", "test: rename file"]);
    const diff = await diffWorkspace(path, null, null);
    const files = new Map(diff.files.map((f) => [f.path, f]));
    expect(files.get("RENAMED.md")).toMatchObject({ oldPath: "README.md", status: "renamed" });
    expect(files.get("img.bin")).toMatchObject({ status: "binary", added: 0, deleted: 0 });
  });

  it("caps the full patch at 2 MB", async () => {
    const { path } = await createWorktree(r.path, "feat/x", "main");
    const big = `${"x".repeat(99)}\n`.repeat(25_000); // 2.5 MB
    writeFileSync(join(path, "big.txt"), big);
    git(path, ["add", "big.txt"]);
    git(path, ["commit", "-q", "-m", "test: add large file"]);
    const diff = await diffWorkspace(path, null, null);
    expect(diff.patch).toBeNull();
    expect(diff.files[0]).toMatchObject({ path: "big.txt", added: 25_000 });
  });

  it("lists the branch's commits since its base", async () => {
    const { path } = await createWorktree(r.path, "feat/x", "main");
    for (const n of ["one", "two"]) {
      writeFileSync(join(path, `${n}.txt`), `${n}\n`);
      git(path, ["add", `${n}.txt`]);
      git(path, ["commit", "-q", "-m", `test: add ${n}`]);
    }
    writeFileSync(join(r.path, "main-only.txt"), "main\n");
    git(r.path, ["add", "main-only.txt"]);
    git(r.path, ["commit", "-q", "-m", "test: main only"]);
    const log = await logWorkspace(path, null, 50);
    expect(log).toMatchObject({ base: "main", scope: "branch", truncated: false, uncommitted: 0 });
    expect(log.commits.map((c) => c.subject)).toEqual(["test: add two", "test: add one"]);
    expect(log.commits.every((c) => !c.pushed && /^[0-9a-f]{40}$/.test(c.sha))).toBe(true);
  });

  it("lists recent commits on the base branch", async () => {
    const log = await logWorkspace(r.path, null, 50);
    expect(log.scope).toBe("recent");
    expect(log.commits.length).toBeGreaterThan(0);
  });

  it("truncates and counts uncommitted files", async () => {
    const { path } = await createWorktree(r.path, "feat/x", "main");
    for (const n of ["a", "b", "c"]) {
      writeFileSync(join(path, `${n}.txt`), `${n}\n`);
      git(path, ["add", `${n}.txt`]);
      git(path, ["commit", "-q", "-m", `test: add ${n}`]);
    }
    writeFileSync(join(path, "a.txt"), "changed\n");
    writeFileSync(join(path, "new.txt"), "new\n");
    const log = await logWorkspace(path, null, 2);
    expect(log.commits.map((c) => c.subject)).toEqual(["test: add c", "test: add b"]);
    expect(log.truncated).toBe(true);
    expect(log.uncommitted).toBe(2);
  });

  it("marks pushed commits", async () => {
    const remote = tempDir();
    git(remote, ["init", "-q", "--bare", "-b", "main"]);
    git(r.path, ["remote", "add", "origin", remote]);
    const { path } = await createWorktree(r.path, "feat/x", "main");
    writeFileSync(join(path, "p.txt"), "p\n");
    git(path, ["add", "p.txt"]);
    git(path, ["commit", "-q", "-m", "test: pushed"]);
    git(path, ["push", "-q", "-u", "origin", "feat/x"]);
    writeFileSync(join(path, "l.txt"), "l\n");
    git(path, ["add", "l.txt"]);
    git(path, ["commit", "-q", "-m", "test: local"]);
    const log = await logWorkspace(path, null, 50);
    expect(log.commits.map((c) => [c.subject, c.pushed])).toEqual([
      ["test: local", false],
      ["test: pushed", true],
    ]);
  });

  it("diffs one commit and only uncommitted work", async () => {
    const { path } = await createWorktree(r.path, "feat/x", "main");
    writeFileSync(join(path, "committed.txt"), "one\n");
    git(path, ["add", "committed.txt"]);
    git(path, ["commit", "-q", "-m", "test: add committed file"]);
    const sha = git(path, ["rev-parse", "HEAD"]).trim();
    writeFileSync(join(path, "README.md"), "# test repo\nmore\n");
    writeFileSync(join(path, "untracked.txt"), "u\n");

    const one = await diffWorkspace(path, null, null, sha);
    expect(one.files.map((f) => f.path)).toEqual(["committed.txt"]);
    expect(one.base).toBe(`${sha.slice(0, 7)}^`);

    const open = await diffWorkspace(path, null, null, "uncommitted");
    expect(open.files.map((f) => f.path).sort()).toEqual(["README.md", "untracked.txt"]);
    expect(open.base).toBe("HEAD");

    writeFileSync(join(r.path, "main-only.txt"), "main\n");
    git(r.path, ["add", "main-only.txt"]);
    git(r.path, ["commit", "-q", "-m", "test: main only"]);
    const other = git(r.path, ["rev-parse", "HEAD"]).trim();
    const offBranch = await diffWorkspace(path, null, null, other);
    expect(offBranch.files.map((f) => f.path)).toEqual(["main-only.txt"]);
    const dangling = git(r.path, ["commit-tree", "HEAD^{tree}", "-m", "dangling"]).trim();
    await expectCode(diffWorkspace(path, null, null, dangling), "not_found");
  });

  it("graphs the branch, its upstream and its base", async () => {
    const remote = tempDir();
    git(remote, ["init", "-q", "--bare", "-b", "main"]);
    git(r.path, ["remote", "add", "origin", remote]);
    git(r.path, ["tag", "-a", "v1", "-m", "v1"]);
    const mainTip = git(r.path, ["rev-parse", "HEAD"]).trim();
    const { path } = await createWorktree(r.path, "feat/x", "main");
    writeFileSync(join(path, "g1.txt"), "1\n");
    git(path, ["add", "g1.txt"]);
    git(path, ["commit", "-q", "-m", "test: g1"]);
    git(path, ["push", "-q", "-u", "origin", "feat/x"]);
    writeFileSync(join(path, "g2.txt"), "2\n");
    git(path, ["add", "g2.txt"]);
    git(path, ["commit", "-q", "-m", "test: g2"]);
    writeFileSync(join(path, "dirty.txt"), "d\n");
    const g = await graphWorkspace(path, null, "branch", 50);
    expect(g.commits.map((c) => c.subject).slice(0, 2)).toEqual(["test: g2", "test: g1"]);
    expect(g.commits[0]!.parents).toEqual([g.commits[1]!.sha]);
    expect(g.head.branch).toBe("feat/x");
    expect(g.upstream).toMatchObject({ name: "origin/feat/x", ahead: 1, behind: 0 });
    expect(g.mergeBase).toBe(mainTip);
    expect(g.uncommitted).toBe(1);
    const refs = g.refs.map((x) => `${x.kind}:${x.name}`);
    expect(refs).toEqual(
      expect.arrayContaining(["branch:feat/x", "remote:origin/feat/x", "branch:main", "tag:v1"]),
    );
    expect(g.refs.find((x) => x.name === "v1")!.sha).toBe(mainTip);
  });

  it("graphs all branches and truncates", async () => {
    const { path } = await createWorktree(r.path, "feat/y", "main");
    git(r.path, ["switch", "-q", "-c", "other"]);
    writeFileSync(join(r.path, "o.txt"), "o\n");
    git(r.path, ["add", "o.txt"]);
    git(r.path, ["commit", "-q", "-m", "test: other"]);
    git(r.path, ["switch", "-q", "main"]);
    const branch = await graphWorkspace(path, null, "branch", 50);
    expect(branch.commits.map((c) => c.subject)).not.toContain("test: other");
    const all = await graphWorkspace(path, null, "all", 50);
    expect(all.commits.map((c) => c.subject)).toContain("test: other");
    const one = await graphWorkspace(path, null, "all", 1);
    expect(one.commits).toHaveLength(1);
    expect(one.truncated).toBe(true);
  });

  it("graphs one file's history", async () => {
    const { path } = await createWorktree(r.path, "feat/f", "main");
    writeFileSync(join(path, "f.txt"), "1\n");
    git(path, ["add", "f.txt"]);
    git(path, ["commit", "-q", "-m", "test: f one"]);
    writeFileSync(join(path, "other.txt"), "o\n");
    git(path, ["add", "other.txt"]);
    git(path, ["commit", "-q", "-m", "test: other"]);
    writeFileSync(join(path, "f.txt"), "2\n");
    git(path, ["commit", "-q", "-am", "test: f two"]);
    const g = await graphWorkspace(path, null, "branch", 50, "f.txt");
    expect(g.commits.map((c) => c.subject)).toEqual(["test: f two", "test: f one"]);
  });

  it("lists tracked and untracked files, not ignored ones", async () => {
    writeFileSync(join(r.path, ".gitignore"), "ignored.txt\n");
    writeFileSync(join(r.path, "ignored.txt"), "i\n");
    writeFileSync(join(r.path, "new.txt"), "n\n");
    const { paths, truncated } = await pathsWorkspace(r.path);
    expect(paths).toContain("README.md");
    expect(paths).toContain("new.txt");
    expect(paths).toContain(".gitignore");
    expect(paths).not.toContain("ignored.txt");
    expect(truncated).toBe(false);
  });

  it("graphs an empty repository", async () => {
    const dir = tempDir();
    git(dir, ["init", "-q", "-b", "main"]);
    const g = await graphWorkspace(dir, null, "branch", 50);
    expect(g.commits).toEqual([]);
    expect(g.head.sha).toBeNull();
  });

  it("prepares a local tracking branch for a remote-only branch", async () => {
    const remote = tempDir();
    git(remote, ["init", "-q", "--bare", "-b", "main"]);
    git(r.path, ["remote", "add", "origin", remote]);
    git(r.path, ["push", "-q", "origin", "main"]);
    git(r.path, ["switch", "-q", "-c", "feat/remote"]);
    writeFileSync(join(r.path, "r.txt"), "r\n");
    git(r.path, ["add", "r.txt"]);
    git(r.path, ["commit", "-q", "-m", "test: remote work"]);
    git(r.path, ["push", "-q", "origin", "feat/remote"]);
    const remoteHead = git(r.path, ["rev-parse", "HEAD"]).trim();
    git(r.path, ["switch", "-q", "main"]);
    git(r.path, ["branch", "-q", "-D", "feat/remote"]);

    await prepareTrackingBranch(r.path, "feat/remote");
    expect(git(r.path, ["rev-parse", "refs/heads/feat/remote"]).trim()).toBe(remoteHead);
    expect(git(r.path, ["config", "branch.feat/remote.remote"]).trim()).toBe("origin");
    // A second call keeps the local branch.
    await prepareTrackingBranch(r.path, "feat/remote");
    expect(git(r.path, ["rev-parse", "refs/heads/feat/remote"]).trim()).toBe(remoteHead);
  });

  it("strictly prepares only matching or explicitly tracking local branches", async () => {
    const remote = tempDir();
    git(remote, ["init", "-q", "--bare", "-b", "main"]);
    git(r.path, ["remote", "add", "origin", remote]);
    git(r.path, ["push", "-q", "origin", "main:refs/heads/feat/remote"]);
    git(r.path, ["push", "-q", "origin", "main:refs/heads/feat/new"]);
    await prepareTrackingBranch(r.path, "feat/new", true);
    expect(git(r.path, ["config", "branch.feat/new.merge"]).trim()).toBe("refs/heads/feat/new");
    git(r.path, ["branch", "feat/remote"]);
    await expectCode(assertLocalBranchAbsent(r.path, "feat/remote"), "conflict");
    await assertLocalBranchAbsent(r.path, "feat/absent");
    // Same tip is safe even without an upstream.
    await prepareTrackingBranch(r.path, "feat/remote", true);
    git(r.path, ["switch", "-q", "feat/remote"]);
    writeFileSync(join(r.path, "local.txt"), "local\n");
    git(r.path, ["add", "local.txt"]);
    git(r.path, ["commit", "-q", "-m", "test: local work"]);
    const local = git(r.path, ["rev-parse", "HEAD"]).trim();
    await expectCode(prepareTrackingBranch(r.path, "feat/remote", true), "conflict");
    expect(git(r.path, ["rev-parse", "HEAD"]).trim()).toBe(local);
    git(r.path, ["branch", "--set-upstream-to=origin/feat/remote", "feat/remote"]);
    await prepareTrackingBranch(r.path, "feat/remote", true);
    expect(git(r.path, ["rev-parse", "HEAD"]).trim()).toBe(local);
    // Legacy preparation still accepts divergent untracked branches.
    git(r.path, ["branch", "--unset-upstream", "feat/remote"]);
    await prepareTrackingBranch(r.path, "feat/remote");
  });

  it("deletes the local branch only when asked", async () => {
    const base = { checkoutPath: r.path, base: null, force: { dirty: false, unmerged: true } };
    const kept = await createWorktree(r.path, "keep", "main");
    await removeWorktree({ ...base, path: kept.path });
    expect(git(r.path, ["branch", "--list", "keep"]).trim()).toBe("keep");

    const gone = await createWorktree(r.path, "feat/gone", "main");
    writeFileSync(join(gone.path, "a.txt"), "a\n");
    git(gone.path, ["add", "a.txt"]);
    git(gone.path, ["commit", "-q", "-m", "test: add change"]);
    await removeWorktree({ ...base, path: gone.path, deleteBranch: true });
    expect(existsSync(gone.path)).toBe(false);
    expect(git(r.path, ["branch", "--list", "feat/gone"]).trim()).toBe("");
  });

  it("guards worktree removal", async () => {
    const { path } = await createWorktree(r.path, "feat/x", "main");
    const base = { checkoutPath: r.path, base: null };
    const noForce = { dirty: false, unmerged: false };

    await expectCode(
      removeWorktree({ ...base, path: r.path, force: { dirty: true, unmerged: true } }),
      "forbidden",
    );
    await expectCode(removeWorktree({ ...base, path: tempDir(), force: noForce }), "not_found");
    const active = await expectCode(
      removeWorktree({ ...base, path, force: noForce, hasActiveSession: (p) => p === path }),
      "workspace_active_sessions",
    );
    expect(active.message).toBe("Stop the sessions in this workspace before removing it");

    writeFileSync(join(path, "a.txt"), "a\n");
    await expectCode(removeWorktree({ ...base, path, force: noForce }), "workspace_dirty");
    git(path, ["add", "a.txt"]);
    git(path, ["commit", "-q", "-m", "test: add unmerged change"]);
    const unmerged = await expectCode(
      removeWorktree({ ...base, path, force: noForce }),
      "workspace_unmerged",
    );
    expect(unmerged.message).toBe("Workspace has commits not merged into main");

    writeFileSync(join(path, "b.txt"), "b\n");
    await removeWorktree({ ...base, path, force: { dirty: true, unmerged: true } });
    expect(existsSync(path)).toBe(false);
    expect(git(r.path, ["rev-parse", "--verify", "refs/heads/feat/x"]).trim()).toMatch(
      /^[0-9a-f]{40}$/,
    );
    expect((await discoverWorktrees(r.path, { withStatus: false })).map((w) => w.path)).toEqual([
      r.path,
    ]);
  });

  it("removeWorktree refuses a worktree in use", async () => {
    const { path } = await createWorktree(r.path, "busy", "main");
    const err = await expectCode(
      removeWorktree({
        path,
        checkoutPath: r.path,
        base: null,
        force: { dirty: false, unmerged: false },
        inUse: async () => "vim (pid 5)",
      }),
      "conflict",
    );
    expect(err.message).toBe("Workspace is in use by vim (pid 5)");
    expect(existsSync(path)).toBe(true);
    await removeWorktree({
      path,
      checkoutPath: r.path,
      base: null,
      force: { dirty: false, unmerged: false },
      inUse: async () => null,
    });
    expect(existsSync(path)).toBe(false);
  });

  it("removes a clean merged worktree without force", async () => {
    const { path } = await createWorktree(r.path, "clean", "main");
    await removeWorktree({
      path,
      checkoutPath: r.path,
      base: null,
      force: { dirty: false, unmerged: false },
    });
    expect(existsSync(path)).toBe(false);
  });

  function commitIn(cwd: string, file: string): string {
    writeFileSync(join(cwd, file), `${file}\n`);
    git(cwd, ["add", file]);
    git(cwd, ["commit", "-q", "-m", `test: add ${file}`]);
    return git(cwd, ["rev-parse", "HEAD"]).trim();
  }

  it("refuses when HEAD moved", async () => {
    const { path } = await createWorktree(r.path, "feat/moved", "main");
    const seen = commitIn(path, "a.txt");
    const later = commitIn(path, "b.txt");
    const opts = {
      path,
      checkoutPath: r.path,
      base: null,
      force: { dirty: false, unmerged: true },
      deleteBranch: true,
    };
    const err = await expectCode(removeWorktree({ ...opts, expectHead: seen }), "conflict");
    expect(err.message).toBe("Workspace HEAD moved");
    expect(existsSync(path)).toBe(true);
    expect(git(r.path, ["rev-parse", "refs/heads/feat/moved"]).trim()).toBe(later);
    await removeWorktree({ ...opts, expectHead: later });
    expect(existsSync(path)).toBe(false);
    expect(git(r.path, ["branch", "--list", "feat/moved"]).trim()).toBe("");
  });

  it("deletes the branch only at the expected head", async () => {
    const { path } = await createWorktree(r.path, "feat/raced", "main");
    const seen = commitIn(path, "a.txt");
    const main = git(r.path, ["rev-parse", "main"]).trim();
    // A git that moves the branch while the worktree is removed, as another program could.
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const bin = tempDir();
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\n"${realGit}" "$@"; code=$?\nif [ "$1" = worktree ] && [ "$2" = remove ]; then "${realGit}" update-ref refs/heads/feat/raced ${main}; fi\nexit $code\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
    try {
      await removeWorktree({
        path,
        checkoutPath: r.path,
        base: null,
        force: { dirty: false, unmerged: true },
        deleteBranch: true,
        expectHead: seen,
      });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(existsSync(path)).toBe(false);
    expect(git(r.path, ["rev-parse", "refs/heads/feat/raced"]).trim()).toBe(main);
  });
});

describe("branchLanded", () => {
  let r: TempRepo;
  let remote: string;
  beforeEach(() => {
    r = repo();
    remote = tempDir();
    git(remote, ["init", "-q", "--bare", "-b", "main"]);
    git(r.path, ["remote", "add", "origin", remote]);
    git(r.path, ["push", "-q", "origin", "main"]);
  });

  function commit(cwd: string, file: string): void {
    writeFileSync(join(cwd, file), `${file}\n`);
    git(cwd, ["add", file]);
    git(cwd, ["commit", "-q", "-m", `test: add ${file}`]);
  }

  /** Push a commit to origin's main from a second clone, so r's tracking ref does not move. */
  function advanceRemoteElsewhere(file: string): void {
    const other = join(tempDir(), "other");
    git(tempDir(), ["clone", "-q", remote, other]);
    git(other, ["config", "user.email", "t@example.com"]);
    git(other, ["config", "user.name", "T"]);
    commit(other, file);
    git(other, ["push", "-q", "origin", "main"]);
  }

  it("branchLanded: a branch with commits contained in origin's base is landed", async () => {
    const { path } = await createWorktree(r.path, "feat/l", "main");
    commit(path, "l.txt");
    expect(await branchLanded(path, null, { fetch: false })).toBe(false);
    git(path, ["push", "-q", "origin", "feat/l:main"]);
    expect(await branchLanded(path, null, { fetch: false })).toBe(true);
  });

  it("a base given as origin/<base> is the same base", async () => {
    const { path } = await createWorktree(r.path, "feat/o", "main");
    commit(path, "o.txt");
    git(path, ["push", "-q", "origin", "feat/o:main"]);
    expect(await branchLanded(path, "origin/main", { fetch: false })).toBe(true);
  });

  it("the default branch is never landed", async () => {
    commit(r.path, "d.txt");
    git(r.path, ["push", "-q", "origin", "main"]);
    expect(await branchLanded(r.path, null, { fetch: false })).toBe(false);
  });

  it("the base branch is never landed", async () => {
    const { path } = await createWorktree(r.path, "release", "main");
    commit(path, "r.txt");
    git(path, ["push", "-q", "origin", "release"]);
    expect(await branchLanded(path, "release", { fetch: false })).toBe(false);
    expect(await branchLanded(path, "origin/release", { fetch: false })).toBe(false);
  });

  it("a fresh branch with no commits of its own is not landed", async () => {
    const { path } = await createWorktree(r.path, "feat/fresh", "main");
    expect(await branchLanded(path, null, { fetch: false })).toBe(false);
  });

  it("a branch only brought up to date is not landed", async () => {
    const { path } = await createWorktree(r.path, "feat/utd", "main");
    advanceRemoteElsewhere("up.txt");
    git(path, ["fetch", "-q", "origin"]);
    git(path, ["merge", "-q", "--ff-only", "origin/main"]);
    expect(await branchLanded(path, null, { fetch: false })).toBe(false);
  });

  it("no remote base ref gives undefined", async () => {
    const local = repo();
    expect(await branchLanded(local.path, null, { fetch: true })).toBeUndefined();
  });

  it("the base is fetched at most every five minutes", async () => {
    const { path } = await createWorktree(r.path, "feat/f", "main");
    const other = await createWorktree(r.path, "feat/g", "main");
    const tip = () => git(r.path, ["rev-parse", "refs/remotes/origin/main"]).trim();
    const first = tip();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      await branchLanded(path, null, { fetch: true });
      advanceRemoteElsewhere("one.txt");
      await branchLanded(path, null, { fetch: true });
      expect(tip()).toBe(first);
      // Per repository: another worktree of it shares the fetch.
      await branchLanded(other.path, "origin/main", { fetch: true });
      expect(tip()).toBe(first);
      vi.setSystemTime(Date.now() + 301_000);
      await branchLanded(path, null, { fetch: true });
      expect(tip()).not.toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("runSetup", () => {
  it("captures output and succeeds", async () => {
    const dir = tempDir();
    const result = await runSetup(dir, "echo hello; echo oops 1>&2; pwd");
    expect(result.state).toBe("succeeded");
    expect(result.log).toContain("hello");
    expect(result.log).toContain("oops");
    expect(result.log).toContain(dir);
  });

  it("fails with the exit code", async () => {
    const dir = tempDir();
    const result = await runSetup(dir, "echo boom; exit 3");
    expect(result.state).toBe("failed");
    expect(result.log).toBe("boom\nexit code 3");
  });

  it("fails on timeout", async () => {
    const dir = tempDir();
    const started = Date.now();
    const result = await runSetup(dir, "sleep 30", { timeoutMs: 200 });
    expect(result.state).toBe("failed");
    expect(result.log).toContain("timed out after 200 ms");
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});

describe("base resolution", () => {
  let r: TempRepo;
  let remote: string;
  beforeEach(() => {
    r = repo();
    remote = tempDir();
    git(remote, ["init", "-q", "--bare", "-b", "main"]);
    git(r.path, ["remote", "add", "origin", remote]);
    git(r.path, ["push", "-q", "origin", "main"]);
  });

  /** Commit a file on main and push it, leaving the local main behind origin/main. */
  function advanceRemoteMain(): void {
    git(r.path, ["checkout", "-q", "-b", "scratch"]);
    writeFileSync(join(r.path, "upstream.txt"), "u\n");
    git(r.path, ["add", "upstream.txt"]);
    git(r.path, ["commit", "-q", "-m", "test: upstream work"]);
    git(r.path, ["push", "-q", "origin", "scratch:main"]);
    git(r.path, ["checkout", "-q", "main"]);
    git(r.path, ["branch", "-q", "-D", "scratch"]);
    git(r.path, ["fetch", "-q", "origin"]);
  }

  it("measures a branch at origin/main against origin/main, not a stale local main", async () => {
    advanceRemoteMain();
    const { path } = await createWorktree(r.path, "feat/x", "main");
    // The new branch starts at origin/main, without an upstream.
    expect(git(path, ["rev-parse", "HEAD"]).trim()).toBe(
      git(r.path, ["rev-parse", "origin/main"]).trim(),
    );
    expect(git(path, ["for-each-ref", "--format=%(upstream)", "refs/heads/feat/x"]).trim()).toBe(
      "",
    );
    const diff = await diffWorkspace(path, "main", null);
    expect(diff.files).toEqual([]);
    expect(diff.base).toBe("main");
    expect((await worktreeStatus(path, "main")).unmerged).toBe(false);
  });

  it("uses the local base when it is ahead of origin", async () => {
    const { path } = await createWorktree(r.path, "feat/x", "main");
    writeFileSync(join(r.path, "local.txt"), "l\n");
    git(r.path, ["add", "local.txt"]);
    git(r.path, ["commit", "-q", "-m", "test: unpushed base work"]);
    git(path, ["merge", "-q", "--ff-only", "main"]);
    expect((await diffWorkspace(path, "main", null)).files).toEqual([]);
  });

  it("keeps a base that already names a remote-tracking branch", async () => {
    advanceRemoteMain();
    const { path } = await createWorktree(r.path, "feat/x", "origin/main");
    expect(git(path, ["rev-parse", "HEAD"]).trim()).toBe(
      git(r.path, ["rev-parse", "origin/main"]).trim(),
    );
    expect((await diffWorkspace(path, "origin/main", null)).files).toEqual([]);
    expect((await worktreeStatus(path, "origin/main")).unmerged).toBe(false);
  });

  it("keeps a fork's own base when it has diverged from the remote", async () => {
    // A fork: local main carries a patch on top of an upstream that has moved since.
    writeFileSync(join(r.path, "patch.txt"), "ours\n");
    git(r.path, ["add", "patch.txt"]);
    git(r.path, ["commit", "-q", "-m", "feat: our patch"]);
    const upstream = tempDir();
    git(upstream, ["clone", "-q", remote, "."]);
    writeFileSync(join(upstream, "theirs.txt"), "t\n");
    git(upstream, ["add", "theirs.txt"]);
    git(upstream, [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "-m",
      "test: upstream moves",
    ]);
    git(upstream, ["push", "-q", "origin", "HEAD:main"]);
    git(r.path, ["fetch", "-q", "origin"]);

    // A new worktree starts from the fork's main, patch included.
    const { path } = await createWorktree(r.path, "feat/x", "main");
    expect(existsSync(join(path, "patch.txt"))).toBe(true);
    expect(existsSync(join(path, "theirs.txt"))).toBe(false);
    writeFileSync(join(path, "work.txt"), "w\n");
    git(path, ["add", "work.txt"]);
    git(path, ["commit", "-q", "-m", "test: work"]);
    // Its own change is one file, not the patch stack too.
    expect((await diffWorkspace(path, "main", null)).files.map((f) => f.path)).toEqual([
      "work.txt",
    ]);
    // A branch merged into the fork's main is not reported as unmerged.
    git(r.path, ["merge", "-q", "--ff-only", "feat/x"]);
    expect((await worktreeStatus(path, "main")).unmerged).toBe(false);

    // A branch cut from the remote side of the divergence is measured against the remote.
    git(r.path, [
      "worktree",
      "add",
      "-q",
      "--no-track",
      "-b",
      "up",
      join(r.path, ".worktrees", "up"),
      "origin/main",
    ]);
    const up = join(r.path, ".worktrees", "up");
    writeFileSync(join(up, "u.txt"), "u\n");
    git(up, ["add", "u.txt"]);
    git(up, ["commit", "-q", "-m", "test: on upstream"]);
    expect((await diffWorkspace(up, "main", null)).files.map((f) => f.path)).toEqual(["u.txt"]);
  });

  it("measures against the base's configured upstream, not a remote that happens to be origin", async () => {
    // origin is the upstream project; the fork's main tracks the remote named fork.
    const mine = tempDir();
    git(mine, ["init", "-q", "--bare", "-b", "main"]);
    git(r.path, ["remote", "add", "fork", mine]);
    writeFileSync(join(r.path, "patch.txt"), "ours\n");
    git(r.path, ["add", "patch.txt"]);
    git(r.path, ["commit", "-q", "-m", "feat: our patch"]);
    git(r.path, ["push", "-q", "-u", "fork", "main"]);
    const { path } = await createWorktree(r.path, "feat/y", "main");
    writeFileSync(join(path, "work.txt"), "w\n");
    git(path, ["add", "work.txt"]);
    git(path, ["commit", "-q", "-m", "test: work"]);
    expect((await diffWorkspace(path, "main", null)).files.map((f) => f.path)).toEqual([
      "work.txt",
    ]);
  });

  it("uses the local branch without a remote", async () => {
    git(r.path, ["remote", "remove", "origin"]);
    const { path } = await createWorktree(r.path, "feat/x", "main");
    writeFileSync(join(path, "mine.txt"), "m\n");
    git(path, ["add", "mine.txt"]);
    git(path, ["commit", "-q", "-m", "test: mine"]);
    expect((await diffWorkspace(path, "main", null)).files.map((f) => f.path)).toEqual([
      "mine.txt",
    ]);
    expect((await worktreeStatus(path, "main")).unmerged).toBe(true);
  });
});

describe("a branch that exists on the remote only", () => {
  let r: TempRepo;
  let remote: string;
  beforeEach(() => {
    r = repo();
    remote = tempDir();
    git(remote, ["init", "-q", "--bare", "-b", "main"]);
    git(r.path, ["remote", "add", "origin", remote]);
    git(r.path, ["push", "-q", "origin", "main"]);
  });

  /** Someone else pushes `name` with one commit; this checkout has not fetched it. */
  function pushedElsewhere(name: string): string {
    const other = tempDir();
    git(other, ["clone", "-q", remote, "."]);
    git(other, ["checkout", "-q", "-b", name]);
    writeFileSync(join(other, "theirs.txt"), "t\n");
    git(other, ["add", "theirs.txt"]);
    git(other, [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "-m",
      "test: pushed work",
    ]);
    git(other, ["push", "-q", "origin", name]);
    return git(other, ["rev-parse", "HEAD"]).trim();
  }

  it("is checked out and tracked, not recreated from the base", async () => {
    const tip = pushedElsewhere("pr-1");
    const { path } = await createWorktree(r.path, "pr-1", "main");
    expect(git(path, ["rev-parse", "HEAD"]).trim()).toBe(tip);
    expect(existsSync(join(path, "theirs.txt"))).toBe(true);
    expect(
      git(path, ["for-each-ref", "--format=%(upstream:short)", "refs/heads/pr-1"]).trim(),
    ).toBe("origin/pr-1");
  });

  it("starts from the base when origin cannot confirm an old fetch's tracking ref", async () => {
    // The remote deletes the branch (a merged pull request), then becomes unreachable.
    pushedElsewhere("old");
    git(r.path, ["fetch", "-q", "origin"]);
    git(remote, ["branch", "-q", "-D", "old"]);
    git(r.path, ["remote", "set-url", "origin", join(tempDir(), "gone.git")]);
    const { path } = await createWorktree(r.path, "old", "main");
    expect(git(path, ["rev-parse", "HEAD"]).trim()).toBe(git(r.path, ["rev-parse", "main"]).trim());
    expect(existsSync(join(path, "theirs.txt"))).toBe(false);
    expect(git(path, ["for-each-ref", "--format=%(upstream)", "refs/heads/old"]).trim()).toBe("");
    // A branch that must be new is still refused on that tracking ref.
    git(r.path, ["update-ref", "refs/remotes/origin/other", "main"]);
    await expectCode(
      createWorktree(r.path, "other", "main", undefined, { requireNew: true }),
      "branch_exists",
    );
  });

  it("refuses a branch named after a remote, which would shadow the remote branch", async () => {
    const tip = pushedElsewhere("pr");
    git(r.path, ["fetch", "-q", "origin"]);
    git(r.path, ["remote", "add", "upstream", remote]);
    for (const name of ["origin/pr", "upstream/pr"]) {
      const err = await expectCode(createWorktree(r.path, name, "main"), "branch_invalid");
      expect(err.message).toContain("use pr");
    }
    expect(git(r.path, ["branch", "--list", "origin/*", "upstream/*"]).trim()).toBe("");
    // origin/pr still names the remote branch, and pr checks it out.
    expect(git(r.path, ["rev-parse", "origin/pr"]).trim()).toBe(tip);
    const { path } = await createWorktree(r.path, "pr", "main");
    expect(git(path, ["rev-parse", "HEAD"]).trim()).toBe(tip);
  });

  it("starts from the base when the remote branch is gone, whatever an old fetch left behind", async () => {
    pushedElsewhere("gone");
    git(r.path, ["fetch", "-q", "origin"]);
    git(remote, ["branch", "-q", "-D", "gone"]);
    const { path } = await createWorktree(r.path, "gone", "main");
    expect(git(path, ["rev-parse", "HEAD"]).trim()).toBe(git(r.path, ["rev-parse", "main"]).trim());
    expect(git(path, ["for-each-ref", "--format=%(upstream)", "refs/heads/gone"]).trim()).toBe("");
  });
});

describe("requireNew", () => {
  let r: TempRepo;
  beforeEach(() => {
    r = repo();
  });

  it("refuses a branch that exists only as a local branch", async () => {
    git(r.path, ["branch", "local-only"]);
    const err = await expectCode(
      createWorktree(r.path, "local-only", "main", undefined, { requireNew: true }),
      "branch_exists",
    );
    expect(err.message).toContain("local-only");
    expect(existsSync(join(r.path, ".worktrees", "local-only"))).toBe(false);
    // Without the option the same branch is checked out, as before.
    const { path } = await createWorktree(r.path, "local-only", "main");
    expect(git(path, ["branch", "--show-current"]).trim()).toBe("local-only");
  });

  it("refuses a branch that already has a worktree", async () => {
    await createWorktree(r.path, "feat/x", "main");
    await expectCode(
      createWorktree(r.path, "feat/x", "main", undefined, { requireNew: true }),
      "branch_exists",
    );
    await expectCode(
      createWorktree(r.path, "main", "main", undefined, { requireNew: true }),
      "branch_exists",
    );
  });

  it("refuses a branch that exists on the remote only, and creates a new one", async () => {
    const remote = tempDir();
    git(remote, ["init", "-q", "--bare", "-b", "main"]);
    git(r.path, ["remote", "add", "origin", remote]);
    git(r.path, ["push", "-q", "origin", "main:refs/heads/pr-1"]);
    await expectCode(
      createWorktree(r.path, "pr-1", "main", undefined, { requireNew: true }),
      "branch_exists",
    );
    expect(git(r.path, ["branch", "--list", "pr-1"]).trim()).toBe("");
    const { path } = await createWorktree(r.path, "fresh", "main", undefined, {
      requireNew: true,
    });
    expect(git(path, ["branch", "--show-current"]).trim()).toBe("fresh");
  });
});

describe("network git", () => {
  /** An ssh stand-in that logs each connection, then runs `then`. */
  function fakeSsh(then: string): { script: string; log: string } {
    const dir = tempDir();
    const log = join(dir, "log");
    const script = join(dir, "ssh");
    writeFileSync(script, `#!/bin/sh\necho "$$" >> '${log}'\n${then}\n`);
    chmodSync(script, 0o755);
    return { script, log };
  }
  const lines = (log: string) =>
    existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  const saved = process.env.GIT_SSH_COMMAND;
  afterEach(() => {
    if (saved === undefined) delete process.env.GIT_SSH_COMMAND;
    else process.env.GIT_SSH_COMMAND = saved;
  });

  it("kills a timed-out git together with the ssh it started", async () => {
    const r = repo({ remote: "ssh://example.invalid/x.git" });
    const ssh = fakeSsh("exec sleep 30");
    const started = Date.now();
    const res = await runGit(r.path, ["fetch", "origin", "main"], {
      allowFail: true,
      timeoutMs: 500,
      env: { GIT_SSH_COMMAND: ssh.script },
    });
    expect(res.code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(5_000);
    await vi.waitFor(() => expect(lines(ssh.log)).not.toHaveLength(0));
    const pid = Number(lines(ssh.log)[0]);
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    await vi.waitFor(() => expect(alive()).toBe(false), { timeout: 3_000 });
  });

  it("stops a timed-out git with SIGTERM first, so it and its ssh can clean up", async () => {
    const r = repo({ remote: "ssh://example.invalid/x.git" });
    const ssh = fakeSsh(`trap 'echo term >> "$(dirname "$0")/log"; exit 1' TERM\nsleep 30 &\nwait`);
    const res = await runGit(r.path, ["fetch", "origin", "main"], {
      allowFail: true,
      timeoutMs: 500,
      env: { GIT_SSH_COMMAND: ssh.script },
    });
    expect(res.code).not.toBe(0);
    await vi.waitFor(() => expect(lines(ssh.log)).toContain("term"));
  });

  it("ends at its timeout when a descendant that left the group holds its pipes", async () => {
    // Like an ssh master that daemonizes (ControlPersist): a new session, stderr kept open.
    const dir = tempDir();
    const pidFile = join(dir, "daemon.pid");
    cleanups.push(() => {
      try {
        process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
      } catch {
        // already gone
      }
    });
    const daemon = `!perl -MPOSIX -e 'if (fork) { exit 0 } POSIX::setsid(); open(my $f, ">", "${pidFile}"); print $f $$; close($f); sleep 30'`;
    const started = Date.now();
    const res = await runGit(dir, ["-c", `alias.detach=${daemon}`, "detach"], {
      allowFail: true,
      timeoutMs: 1_000,
    });
    expect(Date.now() - started).toBeLessThan(4_000);
    // git itself finished: its result stands.
    expect(res.code).toBe(0);
  });

  it("fetches through the repository's own ssh command", async () => {
    // origin is reached over ssh through core.sshCommand (a deploy key, say); the stand-in runs
    // the remote command locally. A branch pushed there only is checked out, not recreated.
    delete process.env.GIT_SSH_COMMAND;
    const remote = tempDir();
    git(remote, ["init", "-q", "--bare", "-b", "main"]);
    const r = repo();
    git(r.path, ["push", "-q", remote, "main", "main:pr-1"]);
    git(r.path, ["remote", "add", "origin", `ssh://example.invalid${remote}`]);
    git(r.path, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    const ssh = fakeSsh(
      'echo "$@" >> "$(dirname "$0")/log"\nfor last; do :; done\nexec sh -c "$last"',
    );
    git(r.path, ["config", "core.sshCommand", `${ssh.script} -i deploy-key`]);
    const { path } = await createWorktree(r.path, "pr-1", "main");
    expect(
      git(path, ["for-each-ref", "--format=%(upstream:short)", "refs/heads/pr-1"]).trim(),
    ).toBe("origin/pr-1");
    const used = lines(ssh.log).filter((l) => l !== String(Number(l)));
    expect(used[0]).toContain("-i deploy-key");
    expect(used[0]).toContain("ConnectTimeout=5");
  });

  it("pushes and updates a branch through the repository's own ssh command", async () => {
    delete process.env.GIT_SSH_COMMAND;
    const remote = tempDir();
    git(remote, ["init", "-q", "--bare", "-b", "main"]);
    const r = repo();
    git(r.path, ["push", "-q", remote, "main"]);
    git(r.path, ["remote", "add", "origin", `ssh://example.invalid${remote}`]);
    git(r.path, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    const ssh = fakeSsh(
      'echo "$@" >> "$(dirname "$0")/log"\nfor last; do :; done\nexec sh -c "$last"',
    );
    git(r.path, ["config", "core.sshCommand", `${ssh.script} -i deploy-key`]);
    git(r.path, ["checkout", "-q", "-b", "work"]);
    writeFileSync(join(r.path, "w.txt"), "w\n");
    git(r.path, ["add", "w.txt"]);
    git(r.path, ["commit", "-q", "-m", "feat: w"]);
    const pushed = await pushBranch(r.path, "work");
    expect(git(remote, ["rev-parse", "refs/heads/work"]).trim()).toBe(pushed.head);
    expect((await rebaseBranch(r.path, "work", "main")).status).toBe("current");
    const used = lines(ssh.log).filter((l) => l !== String(Number(l)));
    expect(used.length).toBeGreaterThanOrEqual(2);
    for (const l of used) expect(l).toContain("-i deploy-key");
  });

  it("fetches a new branch's base only when origin has it and answered", async () => {
    const r = repo({ remote: "ssh://example.invalid/x.git" });
    git(r.path, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(r.path, ["branch", "topic"]);
    const ssh = fakeSsh("exit 1");
    process.env.GIT_SSH_COMMAND = ssh.script;
    // A local-only base: only the new branch itself is looked up on origin.
    await createWorktree(r.path, "feat/a", "topic");
    expect(lines(ssh.log)).toHaveLength(1);
    // A base origin has, but origin did not answer the first fetch: not asked again.
    await createWorktree(r.path, "feat/b", "main");
    expect(lines(ssh.log)).toHaveLength(2);
  });
});

describe("predictConflicts", () => {
  it("names the files a merge would conflict in, [] for a clean merge, null for an unknown commit", async () => {
    const r = repo();
    const branch = (name: string, file: string, text: string) => {
      git(r.path, ["checkout", "-q", "-b", name, "main"]);
      writeFileSync(join(r.path, file), text);
      git(r.path, ["add", file]);
      git(r.path, ["commit", "-q", "-m", `test: ${name}`]);
      return git(r.path, ["rev-parse", "HEAD"]).trim();
    };
    const one = branch("one", "README.md", "# one\n");
    const two = branch("two", "README.md", "# two\n");
    const three = branch("three", "other.txt", "x\n");
    git(r.path, ["checkout", "-q", "main"]);
    expect(await predictConflicts(r.path, one, two)).toEqual(["README.md"]);
    expect(await predictConflicts(r.path, one, three)).toEqual([]);
    expect(await predictConflicts(r.path, one, "f".repeat(40))).toBeNull();
  });
});
