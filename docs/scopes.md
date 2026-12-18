# Scopes and worktree rules

A scope is a named part of your work. Sessions and [the Board](board.md) can show one scope, and a terminal [client](clients.md) (herdr, tmux, Zellij or Rex) can mirror one. There are two kinds:

- **Projects you choose.** A set of projects (or every project), plus any session you pin. A scope can also hold only what you pin.
- **GitHub.** The scope has a GitHub **source**: the issues assigned to you in one owner, or every open issue on a Projects board. Its issues arrive on the Board, get a worktree and a session, and are cleaned up when they merge. The Git provider catalog supplies the active projects; the source selects which repositories' issues the scope follows.

A scope is not a permission: every signed-in client can open any session, whatever scope it shows.

```mermaid
flowchart LR
  accTitle: Where scopes sit
  accDescr: Sources such as GitHub issues and Projects boards annotate branches, and a branch has sessions. Scopes select sessions, and clients (the web app, the phone, and terminal multiplexers) show scopes. Sources and clients meet only at branches and sessions.
  sources["<b>Sources</b><br/>GitHub issues,<br/>Projects boards"]
  branch["<b>Branch</b><br/>project + branch,<br/>its worktrees"]
  sessions["<b>Sessions</b>"]
  scopes["<b>Scopes</b><br/>named parts<br/>of your work"]
  clients["<b>Clients</b><br/>web app, phone,<br/>terminal multiplexers"]
  sources -- annotate --> branch
  branch -- has --> sessions
  clients -- show --> scopes
  scopes -- select --> sessions
  classDef what fill:#3b82f61f,stroke:#3b82f6,stroke-width:1.5px
  classDef look fill:#f59e0b1f,stroke:#d97706,stroke-width:1.5px
  class sources,branch,sessions what
  class clients,scopes look
```

Sources and clients never talk to each other; both meet at branches and sessions. See [model.md](model.md) for the whole model.

| Concept | What it is | Who owns the truth |
|---|---|---|
| Scope | A name, a mode (matching sessions plus pins, or pins only), projects, pins, and optionally a source | PiFi |
| GitHub source | Open assigned issues for a GitHub connection's account in one GitHub owner (optionally some repositories), plus repositories of other owners you add, optionally with a Projects board. With `--follow board`: every open issue on its Projects board, assigned or not | GitHub owns issues, assignees and board columns |
| Issue (tracked issue) | One open issue a source follows: its title, board priority, parent and sub-issue count, linked branches, pull request and board column, and the branch and worktree PiFi works on | GitHub; PiFi keeps a snapshot |
| Keep a session in every worktree (project setting) | Every non-main worktree gets one session when it first appears | PiFi |
| Landed worktrees (project setting) | When a worktree's branch has landed (its pull request merged, or its commits are in the base on origin), archive its sessions and remove the worktree and its local branch: follow the setting for every project, always remove, or never remove (`keepLanded`) | GitHub (PR state) and host git |

## What a scope holds

- A scope of projects you choose holds every session in those projects, plus the sessions you pin. In pinned mode it holds only the pins.
- A GitHub scope holds the sessions on branches linked to its issues, in any state, plus any session in its repositories that is live right now. A stopped session with no issue is not in it; it is under Current.
- A pin is membership only: it does not keep a session from being archived, and archiving removes it.
- A scope does not depend on where a session was started: a Pi you start with `pifi run` in any terminal belongs to the scopes that hold its project.

## What happens in a GitHub scope

1. **An issue is assigned to you** in the source's owner: it appears in the Board's Not started column, under the scope. With `--follow board` an issue appears once it is on the board and outside the backlog columns. Issues in repositories that have no project in PiFi are counted in the scope's sync error, which names the repositories.
2. **Work starts** when the issue has a branch: a linked branch (the issue's Development sidebar) or the head branch of an open pull request that closes it. **Start session** on the Board or in New session → From an issue creates the linked branch (`<number>-<title>`) directly through the GitHub connection when there is no existing link, fetches it into a worktree on the project's default host (or any connected host with a checkout), and opens an idle session titled `#<number> <title>`. A branch that already exists gets its worktree on its own at the next sync, or the worktree you already have is linked.
3. **The pull request opens**: the branch moves to In review on the Board. **It merges**: the branch moves to Merged (Landed when its commits reached the base without a merged pull request), and when the project removes landed worktrees, about ten minutes after it lands, once no session there is running and nothing but PiFi's own idle sessions and shells is in the worktree, its sessions are archived and the worktree and local branch removed.
4. **The issue closes, is unassigned, leaves the board or returns to a backlog column with no branch or pull request**: it disappears from the scope. The branch, its worktree and its sessions stay.

**Browse before starting.** On the Board, use **Issue list**, or choose **From an issue** in New session. In a scope with a source, both show its tracked issues; picking a repository only narrows that list. Under All work or a scope of projects you choose, selecting one GitHub repository shows its open issues, including unassigned and off-board issues. A single-repository scope skips the redundant selector. Select a title to read it without starting anything. The original GitHub link still works if PiFi cannot load the description. Start session does not send the description to Pi.

Repository browsing loads one repository at a time. **Load more** retrieves the next page; search is limited to loaded issues until all pages arrive. A failed board sync is shown as stale, not as an empty board or a repository-wide list. A repo issue and the same issue on a board share their branch and session. Starting directly from the repo creates a GitHub-linked branch when there is no existing link and requires write access for that action. It neither assigns the issue nor moves a card.

**Link by hand.** When you already started work in a worktree, open its session's menu and choose **Link to issue…**: it lists the project's issues that have no branch yet. The branch becomes the issue's branch, so its sessions stay in the issue's scope, and with write-back the card moves to the `--on-start` column at the next sync. A main checkout cannot be linked; pin the session to the scope instead. **Unlink from #N** undoes a link GitHub does not know about. Once GitHub links a branch to the issue (its Development sidebar, or a pull request that closes it), GitHub's link is used.

Scopes create no tasks. Tasks are for automations ([spec.md](spec.md)).

## Setting up

A scope of projects you choose needs only a name:

```sh
pifi scopes create scratch --mode pinned
pifi scopes create apps --project web --project api
```

A GitHub source uses a GitHub connection from Settings › Projects (either a GitHub App or a Personal Access Token), with no `gh` CLI required on any host. For a Projects board, the connection needs Projects permission (built into `PiFi`, or the `project` scope on a Classic PAT). Work runs on each project's default host (or whichever connected host has a checkout).

1. Connect GitHub in Settings › Projects so the repositories appear as projects, and turn on the two project settings if you want them.
2. Create the scope in Settings › Scopes (New scope, then GitHub issues), or with the CLI:

   ```sh
   pifi scopes create work --github-connection my-account --owner acme
   pifi scopes create customers --github-connection my-account --owner acme-customers \
     --board 3 --on-start "In progress" --on-review "In review" --write-back
   ```

   `--github-connection <id|account>` selects the GitHub connection. `--repo owner/name` (repeatable) limits it to some repositories. `--status-field` names the board's status field (default `Status`). `--also owner/name` (repeatable) adds a repository of another owner, for work that lives outside the organization: its project joins the scope and your assigned issues there are tracked too. An issue belongs to one scope, so do not cover the same repository with two GitHub scopes.
3. `pifi scopes sync <name>` syncs now; otherwise every GitHub scope syncs every two minutes. `pifi scopes list` shows the last sync and error.

`pifi scopes edit <name>` changes either part. On a scope of projects you choose, `--github-connection` with `--owner` adds a source (in the web app: Edit, then GitHub issues); `--no-github` removes one: its issues leave the Board and the scope keeps its current projects as your own list.

### Following a board

For a personal board where issues are triaged by column and not assigned, follow the board instead of your assignments:

```sh
pifi scopes create personal --github-connection my-account --owner your-login \
  --board 4 --follow board --backlog Backlog --priority-field Priority \
  --on-start "In progress" --on-review "In review" --write-back
```

- `--follow board` tracks every open issue on the board, whoever is assigned; `--follow assigned` (the default) tracks issues assigned to you. It needs `--board`.
- `--backlog <column>` (repeatable; `--no-backlog` on edit) names columns whose cards are not tracked until GitHub shows a branch or closing pull request for them, so a long backlog stays out of Not started. Move an issue to Ready (or any other column) to plan it.
- `--priority-field <name>` (`--no-priority-field` on edit) names a single-select field such as Priority. Cards show its value; choose **Source priority** to sort by it in Issue list and New session. Those lists default to repository and issue number. Link to issue still lists by priority first. A board without the field has no priority.
- Sub-issues: a sub-issue's card says "Part of #N" and a parent shows "N/M sub-issues"; a parent stays an ordinary issue you can start.
- GitHub's own project workflows (new items to Backlog, merged pull requests to Done, auto-archive) keep working; PiFi moves a card at most once per column.

### In the web app

Settings > Scopes shows each scope as a card: what it contains, where it is mirrored, and links that select it on Sessions or the Board.

- A GitHub scope adds its owner and repositories, the GitHub connection, the board and how it moves cards, the last sync with the issue count and any error. Under Projects it lists the projects it covers, each with the two worktree switches. **Sync now** syncs at once.
- **Delete** removes the scope; for a GitHub scope, also its issues.

**New scope** and **Edit** open one form: a name and what the scope contains (projects you choose, pins only, or GitHub issues). Choosing GitHub issues on an existing scope connects it; choosing another option on a GitHub scope disconnects it, which removes its issues from the Board and keeps the scope. The scope selector on Sessions and the Board marks a GitHub scope, such as `work · GitHub`; the pencil beside it opens the same form, and the Sessions menu ends with "New scope…". With a GitHub scope selected, the Board can show the Projects board's own columns instead of stages. Deleting a scope does not touch its sessions; clients that mirrored it mirror nothing until you bind them again.

## Watching only

When something else already starts and finishes your work (for example pi-issues' `issue` tool, which links a branch, makes the worktree and sets the board status, and a multiplexer tool that removes worktrees once their branch lands), let PiFi watch instead of act, so two tools never move the same card or remove the same worktree:

- create the scope without `--write-back` and with `--no-worktrees` (or `pifi scopes edit <name> --no-write-back --no-worktrees`), so it neither moves cards nor makes a worktree for an issue branch that has none;
- leave "Keep a session in every worktree" off for its projects, and set their "Landed worktrees" to Never remove (`keepLanded`), so the setting for every project does not remove them either;
- start work your usual way. The Pi you start is adopted ([terminal-sessions.md](terminal-sessions.md#sessions-you-start-yourself)), its worktree is found, and a branch GitHub links to an issue shows that issue, its pull request and its board column.

Start session on the Board still works when you want it.

## Board write-back

With `--write-back`, PiFi moves a card to the `--on-start` column once its worktree exists, and to the `--on-review` column once a pull request is open, at most once per column, so a card you move back stays where you put it. On the Board, with the scope's board columns shown, you can also drag a card to another column. Every move is verified against GitHub first, and skipped when:

- the card is assigned to someone else and not to the source's user (following a board, a card assigned to nobody is moved);
- someone else is assigned too and `--no-move-shared` is set (shared cards move by default);
- the card is no longer in the column PiFi last saw (refresh and try again).

Only the status field is ever written. Draft items (not issues) are ignored.

## Limits

- Polling only (every two minutes); no webhooks. github.com only, and GitHub is the only source.
- At most 200 tracked issues per scope; following a board reads its first 500 open issues. Beyond that, nothing is removed until the list fits again.
- Board columns are not stages: stages (Not started, Working, In review, Merged) come from the branch and its pull request.
- Landed means, for ten minutes with the same HEAD: the tree is clean and either the pull request is merged and the worktree's HEAD is the merged head, or HEAD is contained in the base branch on origin and the branch has commits of its own (a fresh branch, or one only brought up to date, does not count). That second rule applies only to worktrees PiFi made or ones in the project's worktree folder, never to the base or default branch itself. A squash-merged branch with local commits added afterwards is kept, as is a subagent's worktree (`subagent-*`). Once the ten minutes have passed, the worktree is removed when no session there (on its own host) is running, no session there belongs to a task, and nothing but PiFi's own idle sessions and idle shells has it as its working directory: PiFi's own Pi, the programs it runs and the holder of its terminal are left out of that check, so an idle session does not keep its worktree, but an editor, a dev server or a Pi you started outside PiFi does. A host agent that cannot see every process keeps every worktree: on Linux it needs the host's pid namespace (in a container, `pid: host`); processes whose working directory it may not read are ignored, whoever owns them (other users' processes, and its own user's that the kernel shields from it, such as `systemd --user` or a non-dumpable ssh-agent). Removal stops if HEAD moves meanwhile, and the local branch is deleted only at the head that was checked. A backend preview removes none.
- Removal is `git worktree remove` and a branch delete: files git ignores (build output, `node_modules`, local `.env` files) go with the worktree, and the branch's reflog with the branch.
- Each project chooses in Settings › Projects › Landed worktrees: follow "Remove landed worktrees in every project" in Settings > Sessions (the default), always remove (`removeLanded`), or never remove (`keepLanded`, which wins over the setting for every project). The switch on a scope's project shows whether the project's worktrees are removed: turning it off while the setting for every project is on sets Never remove. `pifi workspaces remove-landed` removes them now, without the ten minutes, in every project that does not keep them (`--project` names one, whatever its setting).
- A landed worktree that is kept shows why under its branch in Settings › Projects (`Landed; kept: <reason>`, the workspace's `landedNote`): a running session, a task session, a program in the worktree, or a removal the host refused. It clears once the worktree is removed, no longer landed, or its project stops removing landed worktrees. The coordinator also logs `landed removal: kept workspace` at info with the reason (and a host agent too old to check) once each time the reason changes.
- If the GitHub connection has expired or lacks access, a scope reports the error and nothing else changes.

## From 0.20

Until 0.20 a scope was two things: a **view** (the filter) and a **tracker** (the GitHub side), which kept a view of its own name. They are one thing now.

- Every view is a scope. A tracker and its view became one GitHub scope, with the view's name, mode and pins. It has the tracker's id, so nothing is re-synced and no card moves twice.
- `pifi views`, `pifi trackers` and `--view` still work and print a notice; they will be removed. `scopes create --github-connection` replaces the older `--github-host` and `trackers create --host` flags (in `scopes`, `--host` limits a scope to a host, as it did in `views`). `trackers delete` removed the tracker and kept its view: that is `scopes edit <name> --no-github` now, and `scopes delete` removes the scope.
- Settings > Trackers is Settings > Scopes, and lists every scope.
- A browser that had a tracker's view selected shows All sessions once; select the scope again.
- The upgrade is one-way: back up the coordinator first ([operations.md](operations.md#upgrading)).
