# The model

PiFi is four nouns in daily use: a **project**, its **checkouts**, their **worktrees**, and the **sessions** running there. You find work, open the exact session, see what changed, act and go back. The words PiFi uses are also in the [glossary](glossary.md).

| Noun | What it is | What it is not |
|---|---|---|
| **Project** | A repository's identity, the same across every machine | A folder. A project can have no checkout yet, and a folder name never makes two repositories one |
| **Checkout** | A location of a project on a named host | Portable. Each machine has its own path and Git state |
| **Worktree** | A working directory of a checkout at a branch or commit: the main checkout or a linked working directory (called a workspace in the API and some screens) | A branch. The same branch name on two hosts is two worktrees |
| **Session** | One Pi conversation running in a worktree | A process or a window. It can outlive both, and closing a window, tab or app never stops it |

A worktree can have several sessions: one is its primary, and another starts only when you ask. A session outside every known project is real too and lists like any other. A **host** is the machine something runs on, a location and not an account. **Tasks** are records for automation, not something you need before working.

```mermaid
flowchart LR
  accTitle: The model
  accDescr: A project has a checkout on each host that holds it. A checkout has worktrees, the main checkout and linked ones. A worktree has sessions, one primary plus others. Sessions are Pi conversations. Windows such as the web app, the phone and terminal clients show sessions and never own them.
  project["<b>Project</b><br/>repository identity"]
  checkout["<b>Checkout</b><br/>a location on a host"]
  worktree["<b>Worktree</b><br/>main or linked,<br/>at a branch or commit"]
  session["<b>Session</b><br/>one Pi conversation"]
  windows["<b>Windows</b><br/>web app, phone,<br/>terminal, multiplexers"]
  project -- "on each host" --> checkout
  checkout -- has --> worktree
  worktree -- has --> session
  windows -- show --> session
  classDef what fill:#3b82f61f,stroke:#3b82f6,stroke-width:1.5px
  classDef look fill:#f59e0b1f,stroke:#d97706,stroke-width:1.5px
  class project,checkout,worktree,session what
  class windows look
```

## Two ways in

- **Sessions** is the work in progress: what needs you, what is working and what is recent, on every host. One tap opens a session, including a waiting child. It is where the app opens.
- **Projects** is choosing where to work: each repository, then each host's main checkout and linked worktrees. One tap on a worktree's primary session opens it; New session is a separate action.

Everything else (Activity, Board, Automations, Tasks, Queue, Time, Settings) is on the wide rail, and under **More** on a phone. A conversation is the only place where a session's question or approval is answered; other pages link to it.

## Three questions

Every component answers one of three questions:

| Question | Components |
|---|---|
| What work is it? | Project, worktree and its branch, session, and the issues a scope's source attaches. A **scope** is a named part of this work |
| Where does it run? | Host, checkout and worktree, and how its Pi runs: **held** by PiFi in a terminal session (also when you start it yourself with `pifi run`), or headless over RPC |
| Where do you look at it? | **Clients**: the web app, the phone, the CLI, and herdr, tmux, Zellij and Rex sessions, which mirror nothing, everything or one scope |

A scope never depends on the client a session was started in or is shown in, so a session is in the same scopes everywhere. The host filter on Sessions narrows the list to a host or to a terminal client a live session is open in now, and combines with the selected scope; where a stopped session last ran is not a current client location. It never narrows the global badge or notifications. One herdr session can mirror everything, a herdr session per scope can each mirror a part, or both: the scopes are the same either way.

## The components

| Component | What it is | Who owns the truth |
|---|---|---|
| Host | A machine that runs agents and holds checkouts | The host: filesystem, git and processes |
| Project | A provider-listed repository, possibly without a checkout | Provider authority and immutable repository ID; PiFi owns the Project ID and history |
| Checkout | A project's clone at a location on one host | The host |
| Worktree (workspace) | The main checkout or a linked git worktree of a checkout, with its git state | The host |
| Session | A Pi agent in a worktree, or outside every project. One per branch is **primary**; other sessions are **extras**; subagents hang off the session that started them | Pi owns the conversation; PiFi owns which session is primary |
| **Branch** | A project on a branch: the card on the Board. Derived, never stored | Workspaces, sessions and tracked issues |
| Scope | A named part of your work: a set of projects you choose and pins, or the issues of a GitHub source (those assigned to you in one owner, or every open issue on a Projects board) ([scopes.md](scopes.md)). A scope can still limit hosts (older ones); new ones leave where sessions run to the host filter | PiFi; GitHub for a source's issues |
| Issue (tracked issue) | One issue a scope's source follows: its branch, pull request and board column | GitHub; PiFi keeps a snapshot |
| Device | A sign-in credential: a browser, the installed app, a machine's CLI | PiFi |
| Client | Anything signed in that shows your work. A herdr, tmux, Zellij or Rex session is one PiFi keeps a record of: it shows the sessions open in its panes (**views**, including a Pi you start there with `pifi run`) and, if you choose, mirrors nothing, everything or one scope as a tab per active branch. It is reported by the device its module signs in with, and on a host when there is one ([clients.md](clients.md)) | PiFi records what it mirrors; its module reports what it shows |
| Task, Run | Automation: scheduled or dispatched work that makes its own worktree and session | PiFi |

The authority rules for core, modules, plugins and adapters are in [the ownership contract](plugin-boundaries.md): Pi and its plugins own workflows within a session, PiFi core owns authorization, takeover and policy, and a missing adapter or module loses decoration or commands, never a session or an answerable decision.

## How they work together

- **Opening work is one action: open a branch.** PiFi finds or creates the worktree, finds or starts its primary session, and shows it. It is the same action for a new branch, an existing branch with no session, and a branch with a running agent (`POST /api/branches/open`; New session in the web app; Start session on an issue, or an issue chosen in New session).
- **A second session in a worktree is allowed.** You ask for it explicitly ("Start another session in this branch", "Start another" on a worktree, or "New session in this branch" in the session menu). It has its own row on Sessions. Choose another primary from the session menu.
- **The same branch on two hosts is one card, not one worktree.** On the Board it is one branch showing the host where its primary session runs. Projects lists each host's worktree separately, so a session is never started on a host you did not pick. Sessions lists each session on its own host.
- **A source decorates branches.** An issue with a branch shows its issue, pull request and board column on that branch. An issue with no branch waits in the Board's Not started column and under its project; starting it makes the branch, its worktree on the project's default host, and an idle session.
- **A GitHub scope is its issues' work.** It holds the sessions on branches linked to its issues, whatever their state, plus any session in its repositories that is live right now. A stopped session with no issue is not in it; choose All sessions to see it.
- **Needs you is something you can still act on.** When a session's Pi stops, its open questions expire and its "Needs input" clears, whatever raised them. A failure or a result ready for review stays under Needs you until you have read, acknowledged or cleared it. Clear a flag by hand from the session menu (Clear Needs input) or the Activity page (Clear).
- **A pin is membership only.** Pinning a session adds it to a scope; it does not keep the session from being archived, and archiving it removes its pins. Starting a session with a scope selected in the web app does not pin it; starting one from a terminal client that mirrors a scope pins it only when the scope would not show it otherwise, and says so. A pin does not open a mirror tab either: a pinned session's branch gets one while it is active, like any other.
- **A scope decides which branches you see; a client decides where.** Every client that mirrors a scope shows the same branches, and the web app and phone select a scope of their own. What a terminal client mirrors is recorded in PiFi (`pifi clients bind`, or Settings > Clients), never taken from its name.
- **A mirror shows branches, not every session.** It opens a tab for each branch's primary while that session is live or unread, so mirroring everything stays usable with hundreds of stopped sessions. Extras open on demand from the picker. Closing a tab only closes that view; the mirror does not reopen it until the session becomes unread after that ([clients.md](clients.md#what-a-client-mirrors)).
- **Where a session is open is a fact on the session, not a scope.** A live session open in a terminal client (a view, including the pane of a Pi you started there with `pifi run`) shows that client on its row and under Details (Viewed in), with the client's label (`herdr default on mac-pro`, on the host's PiFi name when it has the machine's name), and belongs to the same scopes as any other session in its project. Which scope a client mirrors (Mirrored in, in the scope's Edit dialog) is a separate fact. A client you only work in by hand needs no binding: it mirrors nothing, and focusing a session's pane there still counts as reading it.
- **Watching counts as reading.** The session in the focused pane of a terminal client you are attached to is viewed, like the conversation in the foreground of the browser: it is not marked unread, and it sends no new notification, while you are at the computer.
- **Cleanup follows the branch.** About ten minutes after the branch lands (its pull request merges, or its commits are in the base branch on origin), once the worktree is clean, no session there is running and nothing but PiFi's own idle sessions and shells is in it, its sessions are archived and the worktree removed with its local branch (when the project's Landed worktrees setting removes them: always, or following "Remove landed worktrees in every project" in Settings > Sessions; a project set to Never remove, `keepLanded`, keeps them). Files git ignores go with the worktree, and the branch's reflog with the branch. A landed worktree that is kept shows why in Settings › Projects. Removing a worktree any other way archives its ended sessions too.
- **Letting a session go archives it.** Quitting its Pi or replacing it archives it (closing a tab or pane that shows it only detaches), except the primary of a worktree branch that has not landed: the branch keeps that one until it lands or its worktree is removed. A main checkout's sessions are each their own task. Sessions that ended without being let go (a restart, a crash) stay Current for 3 days, 7 when unread; both are settings ([operations.md](operations.md#ended-sessions)).
- **One owner starts and cleans up work.** PiFi can do it (Start session, "Keep a session in every worktree", "Landed worktrees", board write-back), or your terminal tools can (a Pi plugin that starts issues in worktrees, a multiplexer tool that removes landed ones) while PiFi only watches: sessions you start yourself are adopted, branches and issues are matched, nothing is created or removed. Pick one per project and turn the other off ([scopes.md](scopes.md#watching-only)).

## Where work shows

| Work | Where it shows |
|---|---|
| Not started: a tracked issue with no linked branch or worktree | Board (Not started), its project (Issues not started) and New session → From an issue |
| Linked branch or worktree with no session | Projects, under its host; Board (Working, unless its PR is in review or merged); linked issues also appear under All tracked issues |
| Needs you: a question you can still answer, a failure or a review to deal with, or a Pi waiting in its terminal on something with no card, such as the project trust prompt or a sign-in | Sessions under Needs you, Activity and Board (a wait in the terminal: Sessions and Board only, and its row says Local Pi required) |
| Working: starting or running with nothing outstanding | Sessions under Working, and Board |
| Recent: any other session you have not let go | Sessions under Recent, unread first, and Board |
| Archived: you let it go, its branch landed or its worktree was removed | Sessions, Show › Archived (searchable), and its worktree's page |

A host that is disconnected changes where a session is, not what happened to its turn: nothing is shown as finished because a machine went away.

Create is always **Start session** (New session in the web app); **Open** goes to a session that exists; **Resume** restarts a stopped one.

## Stages

A branch's stage comes from facts, never from a status PiFi stores:

| Stage | When |
|---|---|
| Not started | A tracked issue with no branch yet |
| Working | The branch exists, with no open or merged pull request |
| In review | Its pull request is open |
| Merged | Its pull request has merged; **Landed** when its commits reached the base branch on origin without one |

The Board ([board.md](board.md)) shows branches by stage, or, for a GitHub scope with a Projects board, by that board's columns. Its Issue list and New session's From an issue picker share the same inventory rules. A repository selected under All work or a manual project scope shows that repository’s open GitHub issues. A repository filter inside a source scope only narrows the tracked inventory. Selecting an issue reads it. Only Start session provisions work; the same GitHub issue in different views reuses its branch and session.

## Tasks

Tasks and runs are for automation: an automation or the task board (`/tasks`) dispatches a task, which gets its own worktree and session, checks and a review step. They are not the list of what you are working on and no work needs one; [Sessions](sessions.md) lists your individual sessions, Projects your repositories and worktrees, and the Board their branches.
