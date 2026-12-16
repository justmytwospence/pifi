# Clients

A client is anything signed in that shows your work. All of them look at the same sessions; none of them owns one, and closing one never stops the work.

## What a client is

| Client | What it shows |
|---|---|
| The web app, in a browser or installed on a phone | Whatever you select there: every session, or one [scope](scopes.md) |
| The CLI | What you ask for (`pifi sessions list`, `pifi tui <session>`) |
| A herdr or tmux session | What PiFi records for it: nothing, everything, or one scope, as a tab or window per active branch |

A **device** is the credential a client signs in with: a browser, an installed app, or a machine's CLI. The herdr and tmux sessions on a machine are clients under that machine's CLI device. Settings > Clients lists the herdr and tmux sessions (what each mirrors, whether its plugin is running, and Forget for one that is gone) and, below them, the devices; revoking a device signs out the sessions that use it.

herdr and tmux are **client modules**: each is a plugin for that multiplexer plus a daemon in the PiFi CLI ([herdr](../modules/herdr/README.md), [tmux](../modules/tmux/README.md)). Another multiplexer can be added the same way: the coordinator accepts any kind ([modules.md](modules.md#what-another-project-can-write-today)).

Every herdr or tmux session where the PiFi plugin runs and the CLI is signed in is a client, with the id `<kind>:<session>@<machine>` (`herdr:work@mac`). It does two separate things:

- **It holds Pi you start there by hand.** Such a Pi enrols, shows up in PiFi and belongs to the scopes that hold its project ([terminal-sessions.md](terminal-sessions.md#sessions-you-start-yourself)). This needs no binding. Third-party client modules can set `PIFI_CLIENT_ID` (`<kind>:<session>` or `<kind>:<session>@<machine>`) and `PIFI_PANE_ID` in pane environments to enrol under their own client kind.
- **It can mirror PiFi**, if you choose what.

## What a client mirrors

PiFi records what each herdr or tmux client mirrors:

- **nothing** (the default): the plugin opens and closes nothing. Pi you start there by hand still enrols, shows under Where and in its scopes, and counts as read while focused;
- **everything**: every session, in every scope;
- **a scope**, recorded by id, so renaming the scope keeps it. Deleting the scope makes its clients mirror nothing.

Choose with `pifi clients bind herdr:<session> --all | --scope <name> | --none` (`clients list` shows every client; `herdr pair` and `tmux pair` take the same flags), or in the web app under Settings > Clients. A name never binds anything: a herdr session named like a scope mirrors nothing until you choose.

A mirror shows **branches**: a tab (tmux: a window) for each branch's primary session while the branch is active (live or waiting for input, unread, or active in the last 48 hours). A pin is membership only and opens no tab by itself. With hundreds of stopped sessions, "everything" still opens only the work in hand. A tab the mirror opened closes once its branch goes inactive, unless you are in it. Extras open on demand: a new tab in a branch's space offers that workspace's sessions to open. A tab you open stays while its session exists.

A client also shows the sessions started from its own panes: when a Pi you run by hand in a herdr or tmux session starts another session (`pifi_start_session`), and that one starts more, each gets a tab (a window) there while its branch is active, whatever the client mirrors, even nothing. They follow the same rules as mirrored tabs.

Closing a primary's tab lets its session go: it is archived everywhere, except the primary of a worktree branch that has not landed, which is stopped and kept (its tab stays hidden until it is active again). A running session is refused. Closing an extra's tab only hides it until it is active again. Closing the pane, tab or space of a Pi you started by hand in herdr also lets that session go, mirroring or not. A session whose Pi you started by hand in that client gets no mirror tab there. Only [terminal sessions](terminal-sessions.md) are mirrored: a session running over RPC has no Pi TUI to show.

A mirrored terminal reconnects automatically after a temporary outage without sending keystrokes typed while disconnected. Ctrl+] stops recovery and leaves the pane at its detached menu without closing the tab or archiving the session. Enter reattaches; reconnecting does not resume a stopped session.

A herdr tab reports its session as working, blocked or idle. Blocked covers a question PiFi shows as a card and a wait in Pi's terminal that has no card (the project trust prompt, a sign-in), with the reason as its message. A mirror tab runs `pifi tui`, which also reports the session's state in-band with OSC 7501 ([terminal-sessions.md](terminal-sessions.md)), for herdr versions and other terminals that read it.

Starting a session in the web app with a scope selected does not pin it. `pifi herdr new` and `pifi tmux new` pin the new session to the scope their client mirrors only when the scope would not show it otherwise (a pinned-only scope, or a project or host outside it), and say so.

`pifi scopes list` shows the clients mirroring each scope, the scope's Edit dialog says where it is mirrored, and Settings > Clients lists the herdr and tmux sessions and what each mirrors. Use one herdr session for everything, a client per scope, or both.

## Open in…

**Open in…** shows work that already exists in one herdr or tmux client, once. It is not a mirror: it starts no agent, wakes no stopped session, changes no binding (`clients list` shows the same one before and after) and does not follow later work. It is offered for an automation run (by its title, not for a discarded plan), a project, a scope and a single session, in the web app: the run page, Settings > Projects and Scopes, the Sessions list (a project's heading, and View options for the selected scope) and a session's menu.

- **Choose a client.** The list names each client as `kind · name · machine`. One that is offline, or whose CLI is too old to take the request, is listed but cannot be chosen (`Offline`, `Client update required`). With none ready the dialog says `No client available` and links to Settings > Clients. A single ready client is preselected; nothing is ever confirmed for you.
- **Preview first.** PiFi works out the sessions from its own state, independent of any search or filter in the list (a scope means everything in the scope), then asks that client what it already shows. You see them grouped by project and branch, with counts for `To open`, `Already open`, `Unavailable` and `Not started yet` (changes of a run that have no session), the client's layout, and why other sessions were left out. Only live terminals count: a session must be unarchived, not read-only, not a subagent or an external session, have a held terminal and be idle, running or waiting for input. Stopped, starting and archived sessions are never offered. One confirmation opens at most 100.
- **Confirm a subset.** Every session to open starts checked; uncheck any. `Open N sessions` sends the preview's id and the checked ids, and the client opens only those. A preview is good for 60 seconds, and for one client; if the client goes offline or the sessions change, the dialog asks you to `Refresh preview`.
- **A receipt, not a promise.** Opening is acknowledged at once and the dialog follows the receipt every second. A row is `Opened`, `Failed` (with a short reason) or `Not confirmed`. Closing the dialog does not cancel an open that was sent. If the answer is lost, PiFi says it couldn't confirm what opened and nothing is resent: refresh the preview and look again. Asking twice with the same preview returns the same receipt and opens nothing twice. Results are kept for five minutes.
- **One-time views.** Sessions opened this way are views, not mirrors. Where they land, and what closing their tab means, is the client's choice: for herdr, see [modules/herdr](../modules/herdr/README.md#open-in).

The request travels over the client's own `/ws/client` connection to that one client, and only if the client registered for it; commands are never stored, so a client that restarts never opens yesterday's work. The contract is in [modules.md](modules.md#what-another-project-can-write-today).

## Focus counts as reading

The session in the focused pane or window of a herdr or tmux client you are attached to counts as viewed, as in the web app: it is not marked unread when it finishes, and it sends no new notification, while you are at the computer. The plugin refreshes this every 15 seconds while something is focused. This holds for every client, mirroring or not.

## From 0.19

0.19 bound a herdr or tmux session to `PIFI_VIEW` from its env file, else to the view named after it. On its first start, a later plugin records that once: `PIFI_VIEW` if set, else the scope named after the session only if the plugin was actually mirroring it (it had created spaces or windows). Every other session records nothing, so it mirrors nothing. After that, `PIFI_VIEW` is ignored (the daemon log says so when it disagrees) and `pair` no longer writes it.

## From 0.20

- A herdr or tmux session was called a **terminal**; it is a client now, and "terminal" means only a [terminal session](terminal-sessions.md). `pifi terminals` is `pifi clients`, `--view` is `--scope`, and Settings > Terminals and Settings > Devices are one page, Settings > Clients. The old command and flag still work and print a notice.
- Recorded bindings carry over. A session that mirrored a tracker's view mirrors the same work as a GitHub scope.
- The plugins moved from `integrations/` to `modules/`. Link the herdr plugin again (`herdr plugin unlink pifi`, then `herdr plugin link <repo>/modules/herdr`), and load `<repo>/modules/tmux/pifi.tmux` in `.tmux.conf`.
- A daemon from 0.20 keeps working against a newer coordinator until you upgrade the CLI ([compatibility.md](compatibility.md#scopes-and-clients-021)). A newer CLI needs a coordinator at least as new: upgrade the coordinator first.
