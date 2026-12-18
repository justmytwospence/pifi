# Clients

A client is anything signed in that shows your work. All of them look at the same sessions; none of them owns one, and closing one never stops the work.

## What a client is

| Client | What it shows |
|---|---|
| The web app, in a browser or installed on a phone | Whatever you select there: every session, or one [scope](scopes.md) |
| The CLI | What you ask for (`pifi sessions list`, `pifi tui <session>`) |
| A terminal client: a herdr, tmux, Zellij or Rex session | What PiFi records for it: nothing, everything, one project or one scope, as a tab or window per active branch |

A **device** is the credential a client signs in with: a browser, an installed app, or a machine's CLI. The terminal clients on a machine are clients under that machine's CLI device. Settings > Clients lists the terminal clients (what each mirrors, whether its module is reporting, and Forget for one that is not running; PiFi forgets one by itself, with its binding, once its daemon has not reported for 30 days) and, below them, the devices; revoking a device signs out the clients that use it.

herdr, tmux, Zellij and Rex are **client modules**: each is a small plugin or script for that multiplexer plus a driver in the PiFi CLI, which runs one generic client daemon for every kind ([herdr](../modules/herdr/README.md), [tmux](../modules/tmux/README.md), [Zellij](../modules/zellij/README.md), [Rex](../modules/rex/README.md)). Another multiplexer can be added the same way ([modules.md](modules.md#what-another-project-can-write-today)). A plain terminal running `pifi tui` is a client too, with no module: it shows what you open in it.

Every herdr, tmux, Zellij or Rex session where the PiFi module runs and the CLI is signed in is a client, with the id `<kind>:<session>@<machine>` (`herdr:work@mac`, `zellij:pifi@mac`; a Rex session is named by its label, with spaces, `@` and `/` as `-`).

A Pi you start in a client's pane with [`pifi run`](terminal-sessions.md#sessions-you-start-yourself) is held by PiFi like any session, and that pane is a [view](#views) of it: the session is found under that client in the Sessions list's run-location filter, its row and Details (Viewed in) name the client, the mirror opens no second tab for it, and it counts as read while its pane is focused. (A Pi started by hand without `pifi run` [enrols](terminal-sessions.md#enrolment-deprecated) under that client instead, which is deprecated.) Third-party client modules can set `PIFI_CLIENT_ID` (`<kind>:<session>` or `<kind>:<session>@<machine>`) and `PIFI_PANE_ID` in pane environments, so `pifi tui` and `pifi run` register their views under their own client kind.

## Views

Everything a terminal shows of a session is a **view**: `pifi tui <session>` (or the `pifi run` that started it) attached to the session's Pi, as one more viewer beside the web app. A view never owns its session. Each view on a machine registers itself in a local directory (`~/.local/state/pifi-views`, `$XDG_STATE_HOME`) for as long as it runs, with the client and pane it runs in, and the client daemon reads that directory to know what its multiplexer shows. Sessions shown in a client's views are reported to PiFi as what that client shows.

**Closing a view only detaches.** Closing a tab, window, pane or space, Ctrl+] then `q`, or the multiplexer exiting never stops or archives the session. A session ends when you quit its Pi, archive it (`a` in a view's menu, or any client), or by policy (the ended-session and landed-worktree rules in [operations.md](operations.md#ended-sessions)).

In a view, **Ctrl+] detaches** to a menu: `Enter` reattaches, `a` archives the session (refused while a run is in progress: `It is still running: stop the run first ...`), and `q` closes the view. A view whose terminal was lost shows the same menu. A view of an archived session says so and closes. `pifi tui` without a session is the **picker**: it offers the workspace of the current directory first, then opens an existing session or starts a new one; each module binds it to a key.

`pifi tui` started in a pane of a multiplexer with a PiFi module registers as that client's view and starts the client's daemon if it is not running (`pifi clients daemon --kind <kind> --session <name> --ensure`). A daemon stops by itself once its multiplexer session is gone (it has not answered for a minute); the module or the next view starts it again with the session.

## What a client mirrors

PiFi records what each terminal client mirrors:

- **nothing** (the default): the daemon opens nothing, and closes the views it opened. Sessions you open there yourself (`pifi run`, `pifi tui`) are still found under that client in the run-location filter, and count as read while focused;
- **everything**: every session, in every scope;
- **a scope**, recorded by id, so renaming the scope keeps it. Deleting the scope makes its clients mirror nothing.
- **one project**: `--project <name>` binds the scope of just that project (every session of it, on any host, not fed by GitHub), and creates one named after the project when there is none. It is an ordinary scope: edit or delete it like any other.

Choose with `pifi clients bind <kind>:<session> --all | --project <name> | --scope <name> | --none` (`clients list` shows every client; `clients pair --kind <kind>` takes the same flags), or in the web app under Settings > Clients. `--if-unbound` changes nothing for a client whose binding is already recorded, so a script that starts a session can bind it once (`pifi clients bind zellij:pifi --project pifi --if-unbound`) without undoing what you chose later. A name never binds anything: a herdr session named like a scope mirrors nothing until you choose.

A mirror shows **branches**: the daemon opens a view, in a tab (tmux: a window), for each branch's primary session while that session is live (starting, idle, running or waiting for input) or unread. A pin is membership only and opens no tab by itself. With hundreds of stopped sessions, "everything" still opens only the work in hand, at most six views per pass (the rest follow a moment later). Views the multiplexer restored after a restart but has not started yet (Zellij's held panes) count as open. A tab the daemon opened closes once its branch goes inactive, unless you are in it (in any attached client); closing it only closes the view. A view you open yourself (the picker, `pifi tui`, Open in…) is never closed by the daemon. A stopped session's view offers `Enter: resume` instead of resuming by itself.

**Dismissal.** When you close a view the daemon opened or would open (its process is gone and the daemon did not close it), that session is not opened again automatically until it becomes unread after that: a running session you closed stays closed while it works and comes back once it finishes unread (opening it yourself brings it back too, and so does the session going away). The daemon keeps this in `state.json` in its state directory. Closing several views counts for each of them. Views that go while the multiplexer does not answer (it exited) dismiss nothing; they open again when it is back. A session whose view the daemon opened twice without the view ever showing it is not opened again until it is unread again.

A client also shows the sessions started from what it shows: when a session in one of its views (a Pi you started there with `pifi run` included) starts another session (`pifi_start_session`), and that one starts more, each gets a tab (a window) there while it is live or unread, whatever the client mirrors, even nothing. Only [terminal sessions](terminal-sessions.md) are mirrored: a session running over RPC has no Pi TUI to show.

A view reconnects automatically after a temporary outage without sending keystrokes typed while disconnected. Ctrl+] stops recovery and leaves the view at its menu; reconnecting does not resume a stopped session.

A view reports its session's state in-band with OSC 7501 ([terminal-sessions.md](terminal-sessions.md)), and through its module where the multiplexer has an API for it: a herdr tab reports its session as working, blocked or idle, with the reason as its message, and registers the command that brings it back after a herdr restart. A Zellij view sets its pane's resurrect command the same way. Rex reads both OSC 7501 and the resume report (OSC 7577) itself.

Tab and window titles follow session titles, one way: PiFi sets the title of a tab or window the daemon opened, when the view has it to itself; one you opened keeps its name. Rename a session with `/name` in Pi or in the web app.

Starting a session in the web app with a scope selected does not pin it. The picker in a client that mirrors a scope pins the new session to that scope only when the scope would not show it otherwise (a pinned-only scope, or a project or host outside it), and says so.

`pifi scopes list` shows the clients mirroring each scope, the scope's Edit dialog says where it is mirrored, and Settings > Clients lists the terminal clients and what each mirrors. Use one herdr session for everything, a client per scope or per project, or both.

## Open in…

**Open in…** shows work that already exists in one terminal client, once. It is not a mirror: it starts no agent, wakes no stopped session, changes no binding (`clients list` shows the same one before and after) and does not follow later work. It is offered for an automation run (by its title, not for a discarded plan), a project, a scope and a single session, in the web app: the run page, Settings > Projects and Scopes, the Sessions list (a project's heading, and View options for the selected scope) and a session's menu.

- **Choose a client.** The list names each client as `kind · name · machine`. One that is offline, or whose CLI is too old to take the request, is listed but cannot be chosen (`Not connected`, `Client update required`). With none ready the dialog says `No client available` and links to Settings > Clients. A single ready client is preselected; nothing is ever confirmed for you.
- **Preview first.** PiFi works out the sessions from its own state, independent of any search or filter in the list (a scope means everything in the scope), then asks that client what it already shows. You see them grouped by project and branch, with counts for `To open`, `Already open`, `Unavailable` and `Not started yet` (changes of a run that have no session), the client's layout, and why other sessions were left out. Only live terminals count: a session must be unarchived, not read-only, not a subagent or an external session, have a held terminal and be idle, running or waiting for input. Stopped, starting and archived sessions are never offered. One confirmation opens at most 100.
- **Confirm a subset.** Every session to open starts checked; uncheck any. `Open N sessions` sends the preview's id and the checked ids, and the client opens only those. A preview is good for 60 seconds, and for one client; if the client goes offline or the sessions change, the dialog asks you to `Refresh preview`.
- **A receipt, not a promise.** Opening is acknowledged at once and the dialog follows the receipt every second. A row is `Opened`, `Failed` (with a short reason) or `Not confirmed`. Closing the dialog does not cancel an open that was sent. If the answer is lost, PiFi says it couldn't confirm what opened and nothing is resent: refresh the preview and look again. Asking twice with the same preview returns the same receipt and opens nothing twice. Results are kept for five minutes.
- **One-time views.** Sessions opened this way are views the daemon never closes. Where they land is the client's choice (its layout): for herdr, see [modules/herdr](../modules/herdr/README.md#open-in); tmux, Zellij and Rex open a tab (tmux: a window) per session. Zellij opens tabs only while you are attached to it. Closing one only closes the view.

The request travels over the client's own `/ws/client` connection to that one client, and only if the client registered for it; commands are never stored, so a client that restarts never opens yesterday's work. The contract is in [modules.md](modules.md#what-another-project-can-write-today).

## Focus counts as reading

The session in the focused pane or window of a terminal client you are attached to counts as viewed, as in the web app: it is not marked unread when it finishes, and it sends no new notification, while you are at the computer. That is the session of the view in that pane (`pifi tui`, `pifi run`, or a Pi started there by hand and enrolled). The daemon refreshes this every 15 seconds while something is focused (tmux: checked every 5 seconds). A Rex session counts as attached while the Rex app shows it, not while only `rex` commands talk to it. This holds for every client, mirroring or not.

## From 0.19

0.19 bound a herdr or tmux session to `PIFI_VIEW` from its env file, else to the view named after it. On its first start, a later plugin records `PIFI_VIEW` once, if set; until 0.47 it also recorded the scope named after the session when the plugin had been mirroring it. Every other session records nothing, so it mirrors nothing. After that, `PIFI_VIEW` is ignored (the daemon log says so when it disagrees) and `pair` no longer writes it.

## From 0.20

- A herdr or tmux session was called a **terminal**; it is a client now, and "terminal" means only a [terminal session](terminal-sessions.md). `pifi terminals` is `pifi clients`, `--view` is `--scope`, and Settings > Terminals and Settings > Devices are one page, Settings > Clients. The old command and flag still work and print a notice.
- Recorded bindings carry over. A session that mirrored a tracker's view mirrors the same work as a GitHub scope.
- The plugins moved from `integrations/` to `modules/`. Link the herdr plugin again (`herdr plugin unlink pifi`, then `herdr plugin link <repo>/modules/herdr`), and load `<repo>/modules/tmux/pifi.tmux` in `.tmux.conf`.
- A daemon from 0.20 keeps working against a newer coordinator until you upgrade the CLI ([compatibility.md](compatibility.md#scopes-and-clients-021)). A newer CLI needs a coordinator at least as new: upgrade the coordinator first.

## From 0.46

- **Closing a tab no longer archives.** Closing a view's tab, window, pane or space, or the pane of a Pi you started with `pifi run`, only detaches; the session stays until you quit its Pi or archive it (`a` after Ctrl+], or any client). A Pi you started by hand without `pifi run` (an enrolled one) runs in its pane, so it still stops when that pane closes. A tab you closed stays closed until its session has new activity, as before.
- The herdr and tmux daemons are one daemon, `pifi clients daemon --kind <kind>` (`pifi client daemon` before 0.47). `pifi herdr daemon|status|pair|pane|new` and the same `pifi tmux` commands still work, and resume commands herdr recorded (`pifi-herdr pane <id>`) still bring their tabs back. After upgrading, update the plugin (pull the checkout it is linked or loaded from, or link it again), then stop the old daemon: `kill $(cat ~/.local/state/pifi-<kind>/<session>/daemon.pid)`. The next view or plugin hook starts the new one.
- A mirror no longer moves panes between spaces, restarts a pane whose process ended, renames a session when you rename its tab, or offers the picker in tabs you open: run the picker yourself (`pifi tui`; the herdr `pifi: new session` action; in tmux, `prefix S` opens a window with the picker in the current pane's directory).
