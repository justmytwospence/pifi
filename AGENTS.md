# Switchyard: agent instructions

## Core, module and plugin ownership

Follow [the ownership contract](docs/plugin-boundaries.md). Every meaningful feature plan or PR identifies authoritative state, core/module/plugin/adapter placement, absent-module and absent-plugin behavior and compatibility tests. Do not add plugin-ID or module-kind conditionals to coordinator or web core, workflow reducers to adapters, fake prompts to invoke plugin actions, or security checks enforced only by optional plugins.

For plugin or adapter development, read [skills/switchyard-plugin-development/SKILL.md](skills/switchyard-plugin-development/SKILL.md) before implementation.

Build, test and release details are in [docs/development.md](docs/development.md).

## Branches and worktrees

- `dev` is the working branch (and GitHub's default), checked out in the main checkout `~/Projects/switchyard`. `main` is production: it moves only by `scripts/promote.sh`, never by a direct commit or push.
- Quick changes: commit on `dev`, push, run `scripts/deploy-dev.sh`, and have Spencer review on dev.switchyard.
- Larger or parallel work: a branch in `.worktrees/<branch>` from `dev` (`git worktree add .worktrees/<branch> -b <branch> dev`, from the main checkout). Push it and review it on its preview (`scripts/preview.sh up`). When it is ready, rebase it onto `origin/dev`, `git push origin HEAD:dev` and run `scripts/deploy-dev.sh` from the worktree (it does not need the main checkout, so do not update the main checkout), then `scripts/preview.sh down` (or `prune`) and remove the worktree and branch.

## Testing: keep the local loop short

- The pre-push hook (about 10 s) is the whole local gate. Do not rerun it or its parts by hand, and do not run `pnpm build`, `pnpm test`, `pnpm test:slow`, whole `--project` runs or `pnpm test:e2e` as routine checks: CI runs all of them on every push in about 2.5 minutes.
- While working, run only the test files you changed or that cover what you changed. Run a slow (real-Pi) file or a browser spec only when you changed what it covers or are debugging its failure, one at a time ([docs/development.md](docs/development.md#tests-against-real-pi)).
- Do not wait for CI before `preview.sh up` or `deploy-dev.sh`: they deploy as soon as the image is pushed. Check CI's result afterwards; only `promote.sh` needs it green.
- Production: only on explicit instruction. Once Spencer approves what is on dev.switchyard, `scripts/promote.sh` fast-forwards `main` to it, then tag `vX.Y.Z` on `main` per docs/development.md. `release.yml` refuses tags that are not on `main`.

## Anything for Spencer to review goes to a deployment

Spencer reviews and tries changes on a deployment, never on a local `up --dev` or Vite server:

- **dev**: https://dev.switchyard.spencerboucher.com (coordinator on `:dev`, with the NUC and this Mac as hosts). Push to `dev` and run `scripts/deploy-dev.sh` from any checkout at `origin/dev`. It waits for the `:dev` image (CI's tests keep running and gate `promote.sh`), redeploys the dev coordinator on the NUC and checks its revision, then builds that commit in its own directory and restarts the Mac's dev host agent on it. It refreshes dev from production's data once a day, so dev shows Spencer's real sessions.
- **a branch**: https://<slug>.switchyard-dev.spencerboucher.com (`scripts/preview-slug.sh <branch>` gives the slug). Push the branch and run `scripts/preview.sh up` from its worktree. It waits for the `:br-<slug>` image, starts a throwaway coordinator on the NUC with its own data and pairing-only sign-in, installs a host agent on this Mac running the worktree's build, and prints a single-use sign-in link (`scripts/preview.sh pair` prints a new one).

Then:

- Tell him what to check there, with the URL and the revision the script printed (and, for a preview, the sign-in link). Do not ask him to run local servers or deploy commands himself.
- If the deploy fails (CI red, revision mismatch, ssh unreachable), fix it or report it. Do not fall back to asking him to test locally.
- A plan's manual verification step is written as "on <url>, check ...", and comes after the deploy step.
