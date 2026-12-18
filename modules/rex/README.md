# PiFi for Rex

The Rex client module: a launcher script that makes each Rex session a PiFi **client**, driven by the PiFi CLI's client daemon. Pi you start in it with `pifi run` shows up in PiFi, and, if you choose, the session mirrors PiFi as a tab per active branch. Rex only shows things: Pi runs on whichever host owns the session, and every tab is a view (`pifi tui`), so closing one never ends a session.

| PiFi | Rex |
|---|---|
| Branch, while active | Tab (a Rex window) with its primary session, named after the session (`↳ title` when another session started it) |
| Extra session on a branch | A tab you open from the picker |
| Terminal session | Pi's own TUI in the tab |
| RPC session | Not shown; use the web app |
| Pi you started in a block with `pifi run` | Its block is its view; PiFi opens no second tab for it here |

See [clients](../../docs/clients.md) for what every client has in common.

A Rex session's client name is its label, with whitespace, `@` and `/` replaced by `-` (`rex:my-work@mac` for a session labelled `my work`). The module never starts a Rex server: every `rex` command it runs passes `--autostart=false`.

## What it mirrors

Nothing, until you choose: `pifi clients bind rex:<session> --project <name>` (one project), `--all` (every session), `--scope <name>` (one scope, recorded by id) or `--none`, or Settings > Clients in the web app. A mirror opens a tab, in the background, for each branch's primary while the branch is active: live or waiting for input, unread, or active in the last 48 hours. A tab the mirror opened closes once its branch goes inactive, unless you are in it. Sessions started from a session shown here, or from a Pi in one of its blocks (`pifi_start_session`), get a tab here too, whatever it mirrors.

## What you can do

- **Open a session**: `pifi tui` in any tab opens the picker: a session to open in the current directory's workspace (extras included), a new session, or another project.
- **Close a tab**: it only closes the view. The mirror does not open that session again until it becomes unread after that (or you open it yourself).
- **In a session's tab, Ctrl+] detaches** to a menu: Enter reattaches, `a` archives the session (refused while it runs), and `q` closes the view. A stopped session's tab offers `Enter: resume`.
- **Rename a session** with `/name` in Pi or in the web app: tab names follow session titles, for tabs a view has to itself.

Rex reads what a view reports in-band: each tab shows its session's status (working, needs you, idle) from OSC 7501, and Rex brings the tab back attached to the same session after a restart from its OSC 7577 resume report, so the module needs no hooks. Sessions started anywhere else appear here within a moment, and archived ones disappear. In every Rex session, mirroring or not, the session in the focused block counts as read while the Rex app shows that session (`rex` commands alone do not count). **Open in…** in the web app opens the sessions you pick as tabs here, once.

## Setup

1. Sign this machine's CLI in: `pifi login --coordinator <url>`.
2. Start the daemon in every Rex session: add to your shell's rc file `[ -n "${REX_SESSION:-}" ] && sh <repo>/modules/rex/pifi-rex.sh daemon --ensure` (quiet where the CLI is not signed in; it returns at once, without starting node, when the daemon runs). `pifi tui` in a Rex tab starts it too.
3. Choose what a session mirrors: `pifi clients bind rex:work --project work`, or `pifi clients pair --kind rex --session work --project work`, which also writes `~/.config/pifi-rex/work.env` (`--cli` and `--client-config` set `PIFI_CLI` and `PIFI_CLIENT_CONFIG`; the file is only needed for those).
4. Start the session: `rex new work`.

## Files

State and logs live in `~/.local/state/pifi-rex/` (`$XDG_STATE_HOME`): the stable launcher (`pifi-rex`, written when the daemon is started through `pifi-rex.sh`), and per session `daemon.log`, `daemon.pid` and `state.json` (sessions whose tab you closed). Which tab shows which session is in `~/.local/state/pifi-views/` (`pifi clients status --kind rex` lists them).
