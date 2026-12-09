# GitHub

## Repository catalog and connections

Connect GitHub in **Settings › Projects** using either of two coordinator-side connection kinds:

- **GitHub App (`PiFi App`):** Connect with 1-click Web OAuth (when `PIFI_GITHUB_APP_CLIENT_SECRET` is configured) or zero-config Device Flow, then install the app on your personal account and any organizations whose repositories you want to share. `PiFi App` requests `Contents: Read & write`, `Issues: Read & write`, `Pull requests: Read & write`, `Checks: Read-only`, `Actions: Read-only`, `Metadata: Read-only`, and `Projects: Read & write`.
- **Personal Access Token (`pat`):** Use **Connect work organizations without installing an app?** in Settings › Projects to paste a Classic PAT (`repo`, `read:org`, `project` scopes) or Fine-Grained PAT for organizations where you cannot install an app, then pick which organizations and individual repositories to include in PiFi. Use **Edit repositories** on the connection row to update the selection at any time.

GitHub Apps cannot read Projects boards owned by a personal account (organization boards work), whatever permissions the app has, so a scope that follows a board on your personal account needs a classic PAT connection with the `project` scope; with the app connection its sync fails with a message saying so.

One connection covers its selected repositories for the project catalog, pull requests, failed CI logs, squash merges, repository issues, linked branches, and GitHub Scopes / Projects v2 boards. When a repository appears in both a `github_app` and a `pat` connection, PiFi prefers `github_app`.

Everything runs directly through GitHub's REST and GraphQL APIs from the coordinator's catalog worker — **no `gh` binary is required on any host**, and PRs, issues, and scopes continue working even when workspace hosts are offline. Failed refreshes retain the last complete listing. A confirmed removal prevents new work but preserves history and local files. Existing projects that cannot be matched remain under previous projects; ambiguous history requires an explicit choice.

Preparing a checkout is a separate confirmation: PiFi reuses a verified checkout or offers to clone into the host's checkout location. The checkout location must already be a directory on the selected host. PiFi never clones during catalog sync. The clone grant is ephemeral and is not kept for later fetches, pushes, Git LFS, or Pi sessions.

Connection credentials (OAuth tokens and PATs) live separately from the database under `<dataDir>/catalog-secrets/`. Back up and restore that directory securely alongside the database; a database restored without its tokens requires reconnecting GitHub. Only `github.com` is supported, not GitHub Enterprise hosts. Revoke access in GitHub Applications or Tokens settings at any time.

## Pull requests

The workspace Inspector discovers a branch's PR directly through the repository's GitHub connection and displays its head, checks, unresolved review threads, merge state, and freshness — even when the workspace host is offline. Details retains discovery status and refresh even when there is no PR tab. Refresh is also triggered on idle; the visible, selected PR panel polls periodically. Partial, stale, unavailable, and ambiguous results are shown as such.

[Automations](automations.md) can open a pull request for an item they pushed, through the project's connection, so the connected account is its author (a draft by default, closing its issues), and read a commit's check rollup. They never merge.

The user can explicitly send failing CI or unresolved review comments to the agent (sending prompts to the agent still requires the workspace host to be online). CI prompts classify failures as real, flaky, or infrastructure and include available verified job log tails (up to 150 lines); review prompts ask for code changes without resolving GitHub threads or committing unless requested. Both treat external text as untrusted and report omissions. Refresh alone sends nothing.

Squash merge is a separate explicit confirmation against the displayed head SHA. PiFi rechecks PR identity, head, mergeability, checks, review, and snapshot completeness, and uses GitHub's SHA-guarded direct merge endpoint. Stale, incomplete, or ambiguous data blocks the action; a changed head requires refresh and a new confirmation. Auto-merge, merge queues, admin bypass, and branch deletion are not performed. If the outcome is unknown, refresh and reconcile rather than blindly retrying. Accepting a PiFi task does not merge it.

## Issues and boards

A scope with a GitHub source syncs open issues in one owner (assigned to the connected GitHub account, or a Projects v2 board's open issues) into tracked issues directly through its GitHub connection, creates worktrees for their branches on hosts, and can move their GitHub Projects cards. See [scopes.md](scopes.md).

## Tasks from issues

Create a task with a canonical `https://<host>/OWNER/REPO/issues/NUMBER` URL (no query, fragment, or trailing slash). The issue is not fetched at creation. An empty title defaults to `OWNER/REPO #NUMBER`. When attempt 1 is dispatched, the coordinator fetches the issue title and description through the matching GitHub connection (falling back to `Work on GitHub issue <url>.` if no connection covers the repository or the fetch fails) and freezes that prompt across attempt-1 retries and resends — no `gh` binary is needed on hosts.

Issue imports start with continuation disabled and human review required. Editing the task's objective or acceptance text later does not alter that first prompt; later attempts use current task details and review feedback.
