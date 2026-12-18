# PiFi for herdr

The herdr client module: a [herdr](https://herdr.dev) plugin that makes each herdr session a PiFi **client**, driven by the PiFi CLI's client daemon. Pi you start in it shows up in PiFi, and, if you choose, the session mirrors PiFi as a space per checkout and a tab per active branch. herdr only shows things: Pi runs on whichever host owns the session, and every tab is a view (`pifi tui`), so closing one never ends a session.

| PiFi | herdr |
|---|---|
| Checkout (main checkout or worktree) | Space, labelled `project` (plus `· branch` and `· host` where needed); a local worktree's space is labelled with its branch |
| Branch, while active | Tab with its primary session, labelled with the session title (`↳ title` when another session started it with `pifi_start_session`) |
| Extra session on a branch | A tab you open from the picker |
| Terminal session | Pi's own TUI in the tab |
| RPC session (its host cannot run a terminal session) | Not shown; use the web app |
| Pi you started in a pane with `pifi run` | Its pane is its view; PiFi opens no second tab for it here |

herdr is one client of PiFi, not a requirement: PiFi works the same without it. See [clients](../../docs/clients.md) for what every client has in common.

## What it mirrors

Nothing, until you choose. Every herdr session where the plugin runs and the CLI is signed in registers as a client (`herdr:<session>@<machine>`); PiFi records what it mirrors:

```sh
pifi clients list
pifi clients bind herdr:default --all          # every session
pifi clients bind herdr:work --scope work      # one scope (by id: renaming the scope keeps it)
pifi clients bind herdr:scratch --none         # nothing
```

or in the web app under Settings > Clients. A herdr session named like a scope mirrors nothing until you bind it. A mirror opens a tab for each branch's primary while the branch is active: live or waiting for input, unread, or active in the last 48 hours. So "everything" stays usable with hundreds of stopped sessions. A tab the mirror opened closes once its branch goes inactive, unless you are in it.

A session started from a session shown here, or from a Pi in one of this herdr session's panes (`pifi_start_session`), and the ones it starts, get a `↳ title` tab here too, whatever the session mirrors, even nothing. A session on a linked worktree of this machine gets a space named by its branch, joined to herdr's worktree group under your own space for the repository when one is open, as herdr's worktree spaces are. The mirror never groups under a space it opened itself, and never takes over a space you have open at that checkout.

Several clients can mirror the same scope, of any kind. Work in one herdr session for everything, keep a herdr session per scope (for example one per team or customer), or do both.

## What you can do

- **Open a session**: the `pifi: new session` action opens a tab in the focused space with the picker, offering that space's workspace first: a session to open there (extras included), a new session there, or another project or workspace. `pifi tui` in any pane does the same. A tab you open stays while its session exists.
- **In the picker**, type to filter, ↑↓, Ctrl+J/K/N/P or Tab/Shift+Tab to move, Enter to choose, Esc to go back a step, and Ctrl+C (or Esc at the first step) to leave. Only hosts that run terminal sessions are offered.
- **Close a tab** (or its pane or space): it only closes the view. The session keeps running or stays stopped; the mirror does not open it again until it becomes unread after that (or you open it yourself).
- **In a session's tab, Ctrl+] detaches** to a menu: Enter reattaches, `a` archives the session (refused while it runs), and `q` closes the tab. A stopped session's tab offers `Enter: resume` instead of resuming by itself.
- **Rename a session** with `/name` in Pi or in the web app: tab labels follow session titles.
- **After a herdr restart**, tabs come back attached to the same sessions (each tab registers a resume command with herdr).

Sessions started anywhere else (the web app, your phone, automations) appear here within a moment, and archived ones disappear. In every herdr session, mirroring or not, the session in the focused pane counts as read while you are attached: it is not marked unread when it finishes, and its notifications stay inline. A tab reports its session to herdr as working, blocked or idle, with the reason as its message.

## Open in…

PiFi's **Open in…** (web app: a run, project, scope or session) opens the live sessions you pick in this herdr session, once, whatever it mirrors, including nothing. It does not change what the session mirrors ([docs/clients.md](../../docs/clients.md#open-in)).

- **Live only.** Idle, running or waiting sessions with a held terminal on a host this machine can reach. Stopped, starting, archived, read-only, subagent and external sessions are never offered.
- **Space, tab.** Each session is a tab, never focused, in the space for its checkout: a space you have open at that checkout when there is exactly one, else the space PiFi opened for it, else a new one (a local worktree's joined to herdr's group under your repository space, as above). Two sessions on one branch are two tabs. A session on another machine opens through the relay in a space of its own. Opening never creates a checkout, branch or session, and never takes over a pane you are using or moves focus.
- **Shared input.** A tab is a normal attach: keystrokes go to the same Pi TUI as the web app and any other attach.
- **Closing.** These tabs are views the mirror never closes. Closing one stops nothing and archives nothing.
- **Failures and repeats.** One failure never undoes the others: the receipt lists what opened, what failed and what could not be confirmed (a tab that did not show its session within 10 seconds). A session already open here (a view, or a pane you started by hand) is not opened again, and a repeated request opens nothing.
- **Upgrade.** The daemon registers for this only from a CLI at API level 26 or later; an older daemon is listed as `Client update required`. Restart the daemon after upgrading (`pifi herdr daemon --ensure`); `--once` and other CLI uses do not register.

## Setup

1. Sign this machine's CLI in to the coordinator: `pifi login --coordinator <url>` (approve the code in a signed-in browser). Set `PIFI_CLIENT_CONFIG` to keep a separate login per coordinator.
2. Link or install the plugin: `herdr plugin link <repo>/modules/herdr`. Its startup hook starts the daemon in every herdr session (it stays quiet where the CLI is not signed in), and a focus or a new agent in any pane starts it again if it has stopped; so does `pifi tui` in a herdr pane. Without the daemon, reading a session in herdr does not count as seeing it, so its notification still reaches your phone once you step away.
3. Choose what a session mirrors: `pifi clients bind herdr:<session> --all` (or `--scope <name>`), or `pifi clients pair --kind herdr [--session <name>] [--scope <name> | --all]` (also `pifi herdr pair`), which also writes an env file (below).
4. Start it: `herdr` for `default`, or `herdr --session <name>`.

Upgrading from 0.20: the plugin moved from `integrations/` to `modules/`; link it again from the new path (`herdr plugin unlink pifi`, then step 2).

An env file is only needed to run a different pifi or sign in to another coordinator: `~/.config/pifi-herdr/<herdr session>.env`, for example `pifi-dev.env`:

```sh
# How to run pifi (default: pifi on PATH)
PIFI_CLI="node $HOME/Projects/pifi/packages/cli/dist/main.js"
# Which client.json to use (default: ~/.config/pifi/client.json)
PIFI_CLIENT_CONFIG="$HOME/.config/pifi-dev/client.json"
```

`PIFI_VIEW` is read once, from 0.19 setups: on the first start of a later version, a session with no recorded binding records the scope of that name, and afterwards the variable is ignored. A session without it that was mirroring the scope named after it records that scope; every other session records nothing. See [clients](../../docs/clients.md#from-019).

## Files

State and logs live in `~/.local/state/pifi-herdr/` (`$XDG_STATE_HOME`):

- `pifi-herdr`: the stable launcher that tabs and herdr's resume commands run (`pifi-herdr tui <id> --auto`; resume commands from older versions, `pifi-herdr pane <id>`, still work);
- `<herdr session>/daemon.log` and `daemon.pid`;
- `<herdr session>/spaces.json`: the spaces PiFi opened, so it reuses them;
- `<herdr session>/state.json`: sessions whose tab you closed, kept closed until they become unread after that.

Which tab shows which session is in `~/.local/state/pifi-views/`, where every `pifi tui` and `pifi run` registers itself (`pifi herdr status` lists them). `daemon --ensure` resolves the coordinator and credential (flags, environment, `client.json`) and passes them to the background daemon in its environment. The daemon finds whether you are attached from the process list (`herdr` or `herdr --session <name>`), since herdr's API does not say.

MIT licensed, like PiFi.
