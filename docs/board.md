# The Board

The Board is where work lives before, during and after a session. A card is a **branch** (a project on a branch, with its worktree and sessions) or an **issue** that has no branch yet, so an issue assigned to you is on the Board before anything runs. [The model](model.md) defines the words; [scopes](scopes.md) say where issues come from.

## Columns

The default layout has one column per stage:

| Column | Holds |
|---|---|
| **Not started** | Tracked issues with no branch or session yet. Start one with the play button, or from the Issue list. |
| **Working** | Branches that exist, with no open or merged pull request |
| **In review** | Branches whose pull request is open |
| **Merged** | Branches whose pull request merged, until their worktree is cleaned up. The column reads **Landed** when none of its branches has a merged pull request (their commits reached the base branch on origin without one) |

With a GitHub Projects board attached to the scope, the columns can follow its Status field instead, and moving a card writes the status back ([board write-back](scopes.md#board-write-back)).

A card shows its title, project, branch or issue number, a status mark (working, asking, ready for review), and the time it last moved. The mark of a session that asks a question is the amber question mark, and a failure shows its reason on the card. Columns fold to a narrow strip; the toolbar filters by scope and repository and searches branches and issues.

On a phone the columns become tabs you swipe between, under a title bar with search and View options.

## Layouts

- **Columns** is the stage board above.
- **List** is a grouped list of the same cards, with bulk selection: archive sessions and clean up the worktrees of merged branches in one action. Cleanup refuses to lose uncommitted or unmerged work.
- **Issue list** compares, reads and starts the issues a scope tracks (or, for a repository you pick, its open GitHub issues). Reading an issue starts nothing. Start it from the list, from a card, or from New session › From an issue.

## Starting an issue

Starting an issue opens its branch: PiFi fetches the branch GitHub linked to it (or makes one named from the issue), creates a git worktree for it inside the repository (`<repo>/.worktrees/<branch>` by default) on the host you pick, and opens a session in it, ready for your first message. The card moves to Working, then to In review when the pull request opens and to Merged when it merges. When the project removes landed worktrees (its Landed worktrees setting, or Remove landed worktrees in every project in Settings › Sessions), a landed, clean, idle worktree is removed and its sessions archived ([scopes.md](scopes.md#limits)).

## Branches that change the same files

When two live branches of one project change the same files, the Board says so: both cards show an **Overlaps** chip naming the other branch and, in its tooltip, the files. PiFi measures each branch's changed files against its base whenever one of its sessions settles, and also tells the primary live session of each side through its inbox, once per distinct set of shared files, so the agents can coordinate. Measurements older than a day are ignored, and archived or main checkouts never count. [Ask PiFi](overseer.md) reads the same facts.

A branch's base is the remote-tracking branch (`origin/<base>`) unless the local branch is ahead of it, so a stale local `main` never makes a branch look like it changes hundreds of files; worktrees PiFi did not create follow the checkout's current default branch, and a list of more than 500 files is not compared at all.

When both worktrees are clean and in the same checkout, PiFi also asks git (`git merge-tree`, which touches no checkout) whether merging the two branches would conflict. A pair that would merge cleanly drops its chip and sends no notice. A pair that would conflict shows **Conflicts with** instead, its tooltip names the conflicting files, and the inbox notice lists only those. Dirty worktrees, branches on different hosts, and hosts without this feature keep the plain overlap.

## Sessions an agent started

A card whose session started other sessions lists them under it: each one's state, title, and chips for what matters (`awaited` when the starter waits on its reply, `uncommitted`, `commits`, its pull request, `needs you`, and `its session needs you` when a session it started in turn has a question for you). A card whose session was started by another says **Started by** with a link.

## Tasks

Dispatched work, such as an automation's run or a task you queue, has its own board at **Tasks**: Backlog, Ready, In progress, Review and Done. A task has an objective, acceptance criteria, dependencies (cycles are refused) and a priority, and opens as a property grid with an activity timeline. The **Queue** page explains why queued work waits (a dependency, a concurrency limit, a paused dispatch, an offline host). See [policies](policies.md) and [the specification](spec.md) for dispatch, and [Ask PiFi](overseer.md) for letting an agent queue tasks for you.

## Keyboard

The Board is keyboard navigable: `j`/`k` move between cards, `h`/`l` between columns, `g b` goes to the Board from anywhere, and the [leader menu and palette](keyboard-shortcuts.md) work on every page.
