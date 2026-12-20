# PiFi: agent instructions

## Core, module and plugin ownership

Follow [the ownership contract](docs/plugin-boundaries.md). Every meaningful feature plan or PR identifies authoritative state, core/module/plugin/adapter placement, absent-module and absent-plugin behavior and compatibility tests. Do not add plugin-ID or module-kind conditionals to coordinator or web core, workflow reducers to adapters, fake prompts to invoke plugin actions, or security checks enforced only by optional plugins.

For plugin or adapter development, read [skills/pifi-plugin-development/SKILL.md](skills/pifi-plugin-development/SKILL.md) before implementation.

Build, test and release details are in [docs/development.md](docs/development.md). `raycast/` is a standalone npm project (the Raycast extension, [docs/development.md](docs/development.md#raycast-extension)): a protocol change it reads updates `raycast/src/lib/types.ts` in the same commit.

## Platforms

Desktop, mobile web, the PWA and the iOS app share one web core. Read [docs/platforms.md](docs/platforms.md) before adding breakpoints, device checks, gestures or native features: layout follows width, affordances follow input capability, and only `packages/web/src/native/native.ts` knows the platform. A change to what the bridge page or `Screen` sends updates [docs/native-bridge.md](docs/native-bridge.md) and `ios/PiFi/Bridge/Models.swift` in the same commit.

## Branches and worktrees

- `dev` is the working branch (and GitHub's default), checked out in the main checkout `~/Projects/pifi`. `main` is the stable web app: it moves only by `scripts/promote.sh`, never by a direct commit or push.
- Quick changes: commit on `dev`, push, run `scripts/deploy-dev.sh`, and have Spencer review on dev.pifi.
- Larger or parallel work: a branch in `.worktrees/<branch>` from `dev` (`git worktree add .worktrees/<branch> -b <branch> dev`, from the main checkout). Push it and review it on its preview (`scripts/preview.sh up`). When it is ready, rebase it onto `origin/dev`, `git push origin HEAD:dev` and run `scripts/deploy-dev.sh` from the worktree (it does not need the main checkout, so do not update the main checkout), then `scripts/preview.sh down` (or `prune`) and remove the worktree and branch.

## Testing: keep the local loop short

- The pre-push hook (about 10 s) is the whole local gate. Do not rerun it or its parts by hand, and do not run `pnpm build`, `pnpm test`, `pnpm test:slow`, whole `--project` runs or `pnpm test:e2e` as routine checks: CI runs all of them on every push in about 2.5 minutes.
- While working, run only the test files you changed or that cover what you changed. Run a slow (real-Pi) file or a browser spec only when you changed what it covers or are debugging its failure, one at a time ([docs/development.md](docs/development.md#tests-against-real-pi)).
- Do not wait for CI before `preview.sh up` or `deploy-dev.sh`: they deploy as soon as the image is pushed. Check CI's result afterwards; only `promote.sh` needs it green.
- Promoting to the main web app: only on explicit instruction. Once Spencer approves what is on dev.pifi, `scripts/promote.sh` fast-forwards `main` to it and moves https://pifi.spencerboucher.com. Every promotion is also a release, without asking: bump the version on `dev` first (minor when it brings features, else patch: every `package.json`, the pinned image tags in `deploy/`, README and docs/deployment.md, and `MARKETING_VERSION` in `ios/Config/Shared.xcconfig`, until `pnpm test:deploy` passes), promote, then push the `vX.Y.Z` tag on `main` (docs/development.md). The tag publishes npm and the image and deploys nothing at home; `release.yml` refuses tags that are not on `main`. After a tidy that rewrites `dev`, run `scripts/deploy-dev.sh` again so the backend runs the promoted revision.

## Anything for Spencer to review goes to a deployment

There is one PiFi backend, running `dev` with Spencer's real data (the NUC coordinator and host, and this Mac's host agent). Two web apps sit in front of it. Spencer reviews and tries changes on a deployment, never on a local `up --dev` or Vite server:

- **dev**: https://dev.pifi.spencerboucher.com serves `dev`'s web app. It is also the iOS app's staging: a push to `dev` that touches `ios/**` uploads PiFi Dev to TestFlight (the `ios` workflow), and that build starts on dev.pifi; say which build number to install. Push to `dev` and run `scripts/deploy-dev.sh` from any checkout at `origin/dev`. It waits for the `:dev` and `:web-dev` images (CI's tests keep running and gate `promote.sh`), backs up the database when the deploy brings migrations, recreates the backend and the dev web app on the NUC and checks their revisions, then builds that commit in its own directory and restarts the Mac's host agent on it. A deploy restarts the backend, so terminal sessions reattach and background sessions mid-turn are interrupted.
- **main**: https://pifi.spencerboucher.com serves `main`'s web app, Spencer's daily web app, against the same backend. `scripts/promote.sh` moves it. Keep every backend change compatible with that previous web app: bump `WEB_API_LEVEL`, or `MIN_WEB_API_LEVEL`, in `packages/protocol/src/index.ts` per their comments.
- **a branch**: push the branch and run `scripts/preview.sh up` from its worktree (`scripts/preview-slug.sh <branch>` gives the slug). A branch that changes only the web app or docs gets a frontend preview at https://<slug>.pifi.spencerboucher.com, against the real backend, already signed in; it acts on real data. Anything else gets a backend preview at https://<slug>.pifi-dev.spencerboucher.com: the branch's coordinator with pairing-only sign-in, seeded with a copy of the real data (projects, sessions, transcripts), and the NUC and this Mac as hosts on the branch's build under their real identities, so it shows Spencer's real sessions. The copy is inert (no push, dispatch paused, automations off, sessions working for real sleep); continue a session there only when it is not running in the real backend. `scripts/preview.sh reseed` copies the data again. The script prints a single-use sign-in link (`scripts/preview.sh pair` prints a new one). `--frontend` and `--backend` override the choice.

Then:

- Tell him what to check there, with the URL and the revision the script printed (and, for a backend preview, the sign-in link). Do not ask him to run local servers or deploy commands himself.
- If the deploy fails (CI red, revision mismatch, ssh unreachable), fix it or report it. Do not fall back to asking him to test locally.
- A plan's manual verification step is written as "on <url>, check ...", and comes after the deploy step.
