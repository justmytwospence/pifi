import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TempRepo {
  path: string;
  cleanup(): void;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "PiFi Test",
      GIT_AUTHOR_EMAIL: "test@pifi.invalid",
      GIT_COMMITTER_NAME: "PiFi Test",
      GIT_COMMITTER_EMAIL: "test@pifi.invalid",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
}

/** A temporary git repository with one commit on `main`, optionally with an `origin` remote. */
export function makeRepo(opts: { remote?: string } = {}): TempRepo {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "pifi-repo-")));
  git(path, ["init", "-q", "-b", "main"]);
  git(path, ["config", "user.name", "PiFi Test"]);
  git(path, ["config", "user.email", "test@pifi.invalid"]);
  git(path, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(path, "README.md"), "# test repo\n");
  git(path, ["add", "README.md"]);
  git(path, ["commit", "-q", "-m", "chore: initialize test repository"]);
  if (opts.remote) git(path, ["remote", "add", "origin", opts.remote]);
  return {
    path,
    cleanup() {
      // A host agent may still be writing into the repo while it is removed.
      rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
