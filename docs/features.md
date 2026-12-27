# Features

Everything PiFi does, by area, and the words the rest of the documentation uses. [The model](model.md) explains how the parts fit, and [getting started](getting-started.md) gets one running.

## Every day

The whole journey is **find work, open the exact session, see what changed, act, go back**.

- **Answer from the notification.** A push takes one tap to the exact request: the command, its scope and the choices, not a session list. Answer it, and the prompt closes in the terminal and the reply streams into the same conversation.
- **Carry on from Sessions.** Needs you, Working and Recent, across every host. A waiting row leads with the actual question and says which session, repository, branch and machine. One tap opens a session, including a waiting child.
- **Choose where to work in Projects.** Each repository, then each host's main checkout and worktrees. One tap on a worktree's session opens it; New session is a separate action.

Inside a session the default view is the conversation; **Changes** and **Tools** are one tap away. No routine action needs a command. Closing a window never stops a session.

## A piece of work, start to finish

Work happens in a **worktree** of a project's checkout on one host, in a **session** with one Pi conversation; the Board groups it by branch. See [the model](model.md).

```mermaid
sequenceDiagram
  actor You
  participant Phone
  participant Laptop as Laptop browser
  participant Coord as Coordinator
  participant Host as Host (Pi)

  Coord->>Coord: A scope's GitHub source finds an issue assigned to you (Not started)
  You->>Phone: Start it on the Board
  Phone->>Coord: Open its branch
  Coord->>Host: Create the worktree, start Pi
  Host-->>Coord: A plugin asks a question
  Coord-->>Phone: Notification: the question
  You->>Laptop: Answer
  Laptop->>Coord: Answer
  Coord->>Host: Deliver the answer to Pi
  Host-->>Coord: Pull request opened (In review)
  Host-->>Coord: Pull request merged (Merged)
  Coord->>Host: Archive the sessions, remove the worktree
```

1. **Work arrives or you start it.** Start `pi` in a worktree, or choose New session in the app. You can also browse a repository’s open GitHub issues or a [scope’s](scopes.md) tracked issues in Board → Issue list or New session → From an issue. Reading an issue doesn't start it. Explicitly starting it, or opening a branch that has no worktree yet, makes a git worktree inside the repository (`<repo>/.worktrees/<branch>` by default) and a primary session. A branch that already has a session opens that session instead.
2. **The agent asks, you answer anywhere.** Questions and approvals from Pi and its plugins appear in the session's conversation, on every client, and as a notification on the device you are most likely to see. Answer once; an answer counts only when Pi has accepted it, and every client shows the result.
3. **You can step in.** Join from any client to watch and send messages, steer the current turn or queue a follow-up, or open Pi's own terminal for the session. A second session in the same worktree is possible when you ask for it.
4. **The branch moves with its pull request.** Working, In review when the pull request opens, Merged when it merges. With write-back on, PiFi moves the issue's card on your GitHub Projects board too.
5. **Cleanup follows the merge.** When the project removes landed worktrees (its Landed worktrees setting, or Remove landed worktrees in every project), a landed, clean, idle worktree is removed and its sessions archived.

**Automations use tasks.** A task has an objective, acceptance criteria, dependencies and a priority; an automation (a schedule, a webhook, another task finishing) or the task board makes it ready, and PiFi dispatches it once to a host, where it gets its own worktree and session, runs your checks, and waits in Review with its diff for you to accept. See [the specification](spec.md).

## What you get

| Area | What you get |
|---|---|
| **Sessions** | Persistent Pi conversations on any host, one row each, under Needs you, Working and Recent; a host filter, search and archive; sign in to model providers from the web app; the same live session in every client; steer or queue follow-ups; take over and return to automation; resume after crashes with the same conversation (never a silent new one); import existing Pi sessions; switch model and effort, see context use and compact, a slash-command picker |
| **Projects** | Repositories, then each host's checkout and worktrees, with branch, dirty count, issue, pull request and checks, current session and last activity; a New session sheet that checks the host, checkout and Pi before starting and never switches hosts on its own |
| **Branches** | One card per branch on the Board with its primary session; open a new or existing branch in one step; the same branch on two hosts is one card, while each host keeps its own worktree; branches that change the same files flag each other ([board](board.md)) |
| **Board** | Branch columns by stage or GitHub Projects status, folding columns, a grouped list with bulk archive and worktree cleanup, and a scoped Issue list for comparing, reading and starting tracked work ([board.md](board.md)) |
| **Scopes** | Named parts of your work: projects you choose and sessions you pin, or the GitHub issues assigned to you (or every open issue on a Projects board), with worktrees for their branches and card moves on your board ([scopes.md](scopes.md)) |
| **Clients** | The web app, the phone and the CLI, and herdr, tmux, Zellij and Rex sessions that mirror a scope as a tab per active branch ([clients.md](clients.md)) |
| **Workspaces** | A git worktree per branch inside the repository, discovery of worktrees you made yourself, setup commands, `.worktreeinclude` to copy ignored files such as `.env` into new worktrees, removal that refuses to lose uncommitted or unmerged work, and a checkout location per host, with explicit reuse or clone of provider-listed repositories |
| **Workspace tools** | Find a file by name or contents and open it at the line, edit and save one with a version check and drafts that survive a restart, and run commands the host's owner named for the project ([sessions.md](sessions.md), [configuration.md](configuration.md#quick-actions)) |
| **Tasks and automations** | A task board (Backlog, Ready, In progress, Review, Done) for dispatched work; dependencies with cycle detection; priorities; per-project concurrency limits; a Queue view explaining why queued work waits |
| **Changes and Tools** | Per session, opened when you ask, several at once in a sidebar on a wide screen: changes and word-level diffs, a commit graph, a file browser with history, the pull request with checks and review threads, running jobs and subagents, MCP servers and their tools, and any view or action a plugin adds ([sessions.md](sessions.md)) |
| **Review** | Changed files and diffs on desktop and phone, line comments sent as one follow-up, request changes, accept |
| **Bounded continuation** | Optional: keep the agent working toward an objective, within a maximum number of continuations, a time limit and token or cost caps, ending in your checks and your review |
| **Automations** | Cron (time-zone aware), one-time, webhook and dependency triggers; fresh, continue or watch modes; skip, queue or append when work overlaps; skip or catch up missed runs; a preview of the resulting task |
| **Plugins** | Pi dialogs (select, confirm, input, editor) and extension status and widgets shown in every client; a plugin can describe its own request, progress and actions as structured controls, adapters turn specific plugins into forms, cards and panels, and plugin packages can ship their own. A plugin that only draws its own terminal interface needs the local Pi, and PiFi says so instead of offering a control that cannot answer |
| **Ask PiFi** | Optional, off unless you turn it on, and not part of the everyday navigation: one overseer session across every project that reads PiFi's state and any transcript, wakes on failures, reviews, long waits and a morning digest, and acts only through PiFi, asking you before it starts or stops anything ([overseer.md](overseer.md)) |
| **Time** | Where your attention, your agents' time and the model spend went, by project: visits and sittings, how long agents waited on you, and API-equivalent and subscription cost, with a zoomable timeline of every day you can measure any stretch of ([time.md](time.md)) |
| **Activity and notifications** | What needs you is at the top of Sessions; Activity keeps history, reviews and decisions; Web Push to your computers, and to your phone once you step away, linking to the exact request; one notification per session, updated in place ([notifications.md](notifications.md)) |
| **Keyboard** | A herdr-style keymap with a leader menu, a Vim layer outside text fields, opt-in Vim editing in the prompt box, link hints, a session switcher that previews what each session last said without marking it read (and can hide every name for a screenshot), and a command palette that searches, jumps and runs actions ([keyboard-shortcuts.md](keyboard-shortcuts.md)) |
| **Themes** | Light and dark, chosen per device |
| **Sign-in and devices** | Pair devices by QR code, sign in with passkeys or any OpenID Connect provider; every device has its own revocable credential |
| **Operations** | One container image, SQLite with migrations, backup and restore, health checks, diagnostics, `pifi doctor` |

## Words used everywhere

| Term | Meaning |
|---|---|
| **Host** | A machine that runs Pi for PiFi, through its host agent |
| **Project** | A repository PiFi knows about; a project can have a checkout on several hosts |
| **Checkout** | A location of a project on a named host |
| **Worktree** | The main checkout or a linked working directory at a branch or commit (a workspace in the API) |
| **Branch** | A project on a branch: the card on the Board. Derived from its workspaces and sessions |
| **Workspace** | A worktree as PiFi stores it: the main checkout or a git worktree on one host |
| **Session** | One persistent Pi conversation, distinct from any process or window. Each branch has a **primary** session; others are **extras**; **subagents** belong to the session that started them |
| **Scope** | A named part of your work: a set of projects you choose and pins, or the issues of a GitHub source (those assigned to you, or a board's open issues). Not a permission |
| **Issue** | One issue a scope's GitHub source follows, attached to the branch it is worked on |
| **Stage** | Where a branch is: Not started, Working, In review, Merged (Landed without a merged pull request) |
| **Client** | Anything signed in that shows your work: the web app, the phone, the CLI, or a herdr, tmux, Zellij or Rex session, which shows the sessions open in its panes and mirrors nothing, everything or one scope, a tab per active branch |
| **Device** | The credential a client signs in with: a browser, an installed web app or a machine's CLI |
| **Terminal session** | A session whose Pi runs its own TUI in a pseudo-terminal PiFi holds; the other kind is an RPC session |
| **Task** | A unit of dispatched work, with an objective and acceptance criteria, on the task board |
| **Run** | One attempt at a task, carried out in a session |
| **Module** | Code that adds one kind of host, client, scope or trigger: herdr, tmux, Zellij and Rex are client modules, GitHub is a scope module |
| **Adapter** | Code that renders a specific Pi plugin's questions and state as structured UI |

A seeded **Vanilla** profile runs stock Pi (no extensions, skills or prompt templates).
