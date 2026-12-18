# PiFi for Zellij

The Zellij client module: a launcher script and a key binding that make each Zellij session a PiFi **client**, driven by the PiFi CLI's client daemon. Pi you start in it shows up in PiFi, and, if you choose, the session mirrors PiFi as a tab per active branch. Zellij only shows things: Pi runs on whichever host owns the session, and every tab is a view (`pifi tui`), so closing one never ends a session.

| PiFi | Zellij |
|---|---|
| Branch, while active | Tab with its primary session, named after the session (`↳ title` when another session started it) |
| Extra session on a branch | A tab you open from the picker |
| Terminal session | Pi's own TUI in the tab |
| RPC session | Not shown; use the web app |
| Pi you started in a pane with `pifi run` | Its pane is its view; PiFi opens no second tab for it here |

See [clients](../../docs/clients.md) for what every client has in common.

## What it mirrors

Nothing, until you choose: `pifi clients bind zellij:<session> --project <name>` (one project), `--all` (every session), `--scope <name>` (one scope, recorded by id) or `--none`, or Settings > Clients in the web app. A mirror opens a tab, in the background, for each branch's primary while the branch is active: live or waiting for input, unread, or active in the last 48 hours. A tab the mirror opened closes once its branch goes inactive, unless you are in it. Sessions started from a session shown here, or from a Pi in one of its panes (`pifi_start_session`), get a tab here too, whatever it mirrors.

**Tabs open only while you are attached.** Zellij creates no tab in a session nobody is attached to, so the daemon waits: sessions that became active while you were away open as tabs when you attach again.

## What you can do

- **Open a session**: the key binding opens a tab with the picker: a session to open in the current directory's workspace (extras included), a new session, or another project. `pifi tui` in any pane does the same.
- **Close a tab**: it only closes the view. The mirror does not open that session again until it becomes unread after that (or you open it yourself).
- **In a session's tab, Ctrl+] detaches** to a menu: Enter reattaches, `a` archives the session (refused while it runs), and `q` closes the tab. A stopped session's tab offers `Enter: resume`.
- **Rename a session** with `/name` in Pi or in the web app: tab names follow session titles, for tabs a view has to itself.

Sessions started anywhere else (the web app, another client, your phone) appear here within a moment, and archived ones disappear. In every Zellij session, mirroring or not, the session in the focused pane counts as read while you are attached. **Open in…** in the web app opens the sessions you pick as tabs here, once (while you are attached). Each view sets its pane's resurrect command, so after `zellij attach` brings a session back, its tabs run their views again.

## Setup

1. Sign this machine's CLI in: `pifi login --coordinator <url>`.
2. Start the daemon in every Zellij session: Zellij has no plugin hook for it, so add to your shell's rc file `[ -n "${ZELLIJ_SESSION_NAME:-}" ] && sh <repo>/modules/zellij/pifi-zellij.sh daemon --ensure` (quiet where the CLI is not signed in; it returns at once, without starting node, when the daemon runs). `pifi tui` in a Zellij pane starts it too.
3. Bind the picker to a key: copy the `bind` line from [pifi.kdl](pifi.kdl) into a mode of your Zellij config's `keybinds` (it opens a tab named `pifi` running `pifi tui`, which closes when the picker or its view ends).
4. Choose what a session mirrors: `pifi clients bind zellij:work --project work`, or `pifi clients pair --kind zellij --session work --project work`, which also writes `~/.config/pifi-zellij/work.env` (`--cli` and `--client-config` set `PIFI_CLI` and `PIFI_CLIENT_CONFIG`; the file is only needed for those). `--if-unbound` leaves a session whose binding is already recorded alone, for scripts that start sessions.
5. Start the session: `zellij attach --create work`.

## Files

State and logs live in `~/.local/state/pifi-zellij/` (`$XDG_STATE_HOME`): the stable launcher (`pifi-zellij`, written when the daemon is started through `pifi-zellij.sh`), and per session `daemon.log`, `daemon.pid` and `state.json` (sessions whose tab you closed). Which tab shows which session is in `~/.local/state/pifi-views/` (`pifi clients status --kind zellij` lists them).
