# PiFi for tmux

The tmux client module: a tmux plugin that makes each tmux session a PiFi **client**, driven by the PiFi CLI's client daemon. Pi you start in it shows up in PiFi, and, if you choose, the session mirrors PiFi as a window per active branch. tmux only shows things: Pi runs on whichever host owns the session, and every window is a view (`pifi tui`), so closing one never ends a session.

| PiFi | tmux |
|---|---|
| Branch, while active | Window with its primary session, named after the session (`↳ title` when another session started it) |
| Extra session on a branch | A window you open from the picker |
| Terminal session | Pi's own TUI in the window |
| RPC session | Not shown; use the web app |
| Pi you started in a pane with `pifi run` | Its pane is its view; PiFi opens no second window for it here |

See [clients](../../docs/clients.md) for what every client has in common.

## What it mirrors

Nothing, until you choose: `pifi clients bind tmux:<session> --all` (every session), `--scope <name>` (one scope, recorded by id) or `--none`, or Settings > Clients in the web app. A tmux session named like a scope mirrors nothing until you bind it. A mirror opens a window, in the background, for each branch's primary while the branch is active: live or waiting for input, unread, or active in the last 48 hours. A window the mirror opened closes once its branch goes inactive, unless you are in it. Several tmux and herdr sessions can mirror one scope. Sessions started from a session shown here, or from a Pi in one of its panes (`pifi_start_session`), get a window here too, whatever it mirrors.

## What you can do

- **Open a session**: `prefix S` opens a window with the picker: a session to open in the current directory's workspace (extras included), a new session, or another project. `pifi tui` in any pane does the same. A window you open yourself with `prefix c` is a plain shell.
- **Close a window** (`kill-window`): it only closes the view. The mirror does not open that session again until it becomes unread after that (or you open it yourself).
- **In a session's window, Ctrl+] detaches** to a menu: Enter reattaches, `a` archives the session (refused while it runs), and `q` closes the window. A stopped session's window offers `Enter: resume`.
- **Rename a session** with `/name` in Pi or in the web app: window names follow session titles.

Sessions started anywhere else (the web app, herdr, your phone) appear here within a moment, and archived ones disappear. In every tmux session, mirroring or not, the session in the active pane counts as read while you are attached (checked every 5 seconds). **Open in…** in the web app opens the sessions you pick as windows here, once.

## Setup

1. Sign this machine's CLI in: `pifi login --coordinator <url>`.
2. Load the plugin: with TPM, `set -g @plugin '<repo>/modules/tmux'`; otherwise `run-shell <repo>/modules/tmux/pifi.tmux` in `.tmux.conf`. It starts the daemon in every tmux session (quiet where the CLI is not signed in); so does `pifi tui` in a tmux pane.
3. Choose what a session mirrors: `pifi clients bind tmux:work --scope work`, or `pifi clients pair --kind tmux --session work --scope work` (also `pifi tmux pair`), which also writes `~/.config/pifi-tmux/work.env` (`--cli` and `--client-config` set `PIFI_CLI` and `PIFI_CLIENT_CONFIG`; the file is only needed for those).
4. Start the session: `tmux new-session -s work`.

Upgrading from 0.20: the plugin moved from `integrations/` to `modules/`; load it from the new path in `.tmux.conf`.

`PIFI_VIEW` in an env file is read once, from 0.19 setups; see [clients](../../docs/clients.md#from-019).

## Files

State and logs live in `~/.local/state/pifi-tmux/` (`$XDG_STATE_HOME`): the stable launcher, and per session `daemon.log`, `daemon.pid` and `state.json` (sessions whose window you closed). Which window shows which session is in `~/.local/state/pifi-views/` (`pifi tmux status` lists them).
