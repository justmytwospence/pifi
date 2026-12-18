# CLI

Everything is one command, `pifi`. Install it with `npm install -g @spencerboucher/pifi` (Node 24 or newer); in the container image it is already on `PATH`, and from a source checkout it is `node packages/cli/dist/main.js`. `pifi <command> --help` shows every flag.

## Commands

| Command | Purpose |
|---|---|
| `up` | Run a coordinator and a local host in one process; prints a sign-in link on first start when there is no single sign-on or device, and opens it (`--no-open` to only print it) |
| `pair` / `pair host` | Print a single-use sign-in link and QR for a browser, or (`pair host`) a host enrollment token, using the admin token: for local servers and recovery |
| `coordinator start` / `backup` / `restore` / `migrate` | Run the coordinator; back up, restore and migrate its database |
| `host pi-extension` | Deprecated and hidden: prints the path of PiFi's terminal extension with a notice. `run` and PiFi load the extension themselves, and a Pi started without `run` no longer joins PiFi ([terminal-sessions.md](terminal-sessions.md#a-pi-started-without-pifi-run)) |
| `host enroll` / `run` / `install-service` / `backup` / `status` | Enroll this machine (`--token` or `--secret`), run the host agent (it waits for enrollment instead of exiting), install it as a launchd or systemd user service (`--instance <name>` with `--config` and `--state-dir` installs a second agent, e.g. for a development coordinator), back it up and inspect it (`status --instance <name>` with `--config` and `--state-dir` for a second agent) |
| `login` | Sign this terminal in by approving a code in a browser (`--coordinator`, `--name`, `--open`/`--no-open`; `--token <link>` from `pair` instead) |
| `run [pi args...]` | Start Pi here, held by PiFi: what `pi` should run ([terminal-sessions.md](terminal-sessions.md#sessions-you-start-yourself)). Every argument goes to Pi |
| `tui [sessionId]` | Open a terminal session's Pi TUI (Ctrl+] detaches; see [terminal-sessions.md](terminal-sessions.md)); without an id, choose a session or start one, beginning with the workspace of the current directory |
| `clients list` / `bind` / `forget` | Clients: the terminal multiplexer sessions PiFi knows about. `bind <client> --all \| --project <name> \| --scope <name> \| --none` records what one mirrors (`<kind>:<session>` on this machine, or a full id `herdr:<session>@<machine>`; `--project` binds the scope of just that project, created when missing; `--if-unbound` leaves a client whose binding is recorded alone); `forget` drops one ([clients.md](clients.md#what-a-client-mirrors)) |
| `clients daemon` / `status` / `pair` `--kind <kind>` | This machine's terminal clients ([clients.md](clients.md#views)): `daemon` keeps a multiplexer session (`--session`, default the one it runs in) showing what its client mirrors, as views (`--ensure` starts it in the background, `--once` syncs once); `status` lists which pane shows which session; `pair` writes the session's env file (how to run pifi, which client.json) and records `--scope`, `--project`, `--all` or `--none` (`--if-unbound` as for `clients bind`); kinds `herdr`, `tmux`, `zellij`, `rex`. `pifi client ...` (before 0.47) still works |
| `herdr daemon` / `new` / `status` / `pair`, and the same for `tmux`, `zellij` and `rex` | The same for one kind ([modules/herdr](../modules/herdr/README.md), [modules/tmux](../modules/tmux/README.md), [modules/zellij](../modules/zellij/README.md), [modules/rex](../modules/rex/README.md)): `daemon`, `status` and `pair` are `clients ... --kind <kind>`; `new` is the picker (`tui` without an id), and `herdr new --here` opens a tab in the focused space first. Older views and herdr's resume commands still run `<kind> pane <id>` and `<kind> tui <id>` |
| `scopes list` / `create` / `edit` / `delete` / `pin` / `unpin` / `sync` | Scopes: named parts of your work that clients can mirror, and the web navigator and Board can select ([scopes.md](scopes.md)). A scope is projects you choose and pins (`--mode`, `--project`), or has a GitHub source (`--github-connection <id\|account> --owner <login>`, optionally `--board`, `--follow`, `--write-back`): your assigned issues, or a board's open issues, with worktrees for their branches. `edit --no-github` removes the source; `sync` syncs it now; `list` shows the source, the clients MIRRORED IN each scope, the last sync and its error |
| `hosts list` / `location` | List hosts; show or change a checkout location with `location <host> [--set <path> | --clear]` (quote `~`). Clearing disables new managed clones, not existing checkouts |
| `sessions list` / `import` | List sessions; import an inactive Pi session file |
| `tasks create` / `list` / `move` | Create, list and move tasks |
| `automations list` / `run` / `activity` | List automations; fire one now (one that works through issues checks for work); `activity [--since <hours>]` lists what they took on, by outcome ([automations.md](automations.md)) |
| `workspaces remove-landed` | Remove the worktrees whose branch has landed (merged pull request, or commits in the base on origin) now, without the ten-minute wait; skips a running session, a task's session, uncommitted changes, a worktree a program other than a shell or PiFi's own idle sessions works in, and projects set to never remove them unless named: `--project <name>`, `--json`. Prints `Removed <project> · <branch>` per worktree, or `Nothing to remove.` |
| `projects delivery <project>` | Show or change how far unattended work may go in a project: `--ceiling plan\|commit\|push\|pr`, `--base` (`--no-base` goes back to the checkout's default), `--branch-template`, `--draft`/`--no-draft`, `--preview-url` (`--no-preview-url` removes it), `--refresh-hours` |
| `decisions` / `decisions answer <id> <choice>` | List the decisions waiting for you, whoever asks; answer one with a choice id (`--hours` for a snooze) ([automations.md](automations.md#decisions)) |
| `config check` / `plan` / `status` / `reload` / `export` | Configuration as code ([configuration.md](configuration.md)): see [pifi config](#pifi-config) |
| `doctor` | Check Node, Pi, git, the coordinator, sign-in, credentials, the host link and push (PASS/FAIL/WARN) |

List commands accept `--json`. `hosts folders <host>` reads the location with migration guidance; its old mutation flags and `hosts scan` are retired. Projects come from the connected Git provider, not host folder scans.

The names these had before 0.21 still work and print a notice: `views` and `trackers` (now `scopes`; `scopes create --github-connection` replaces `--github-host` and `trackers create --host`, and `trackers delete` is `scopes edit --no-github`), `terminals` (now `clients`) and `--view` (now `--scope`). They will be removed.

The `pifi_*` agent tools are Pi tools, not shell commands. Policy approvals use the existing interaction-answer API; a terminal session shows the PiFi approval URL. See [policies.md](policies.md). GitHub operations run through the GitHub connections configured in Settings › Projects on the coordinator (no `gh` CLI is needed on hosts); see [github.md](github.md).

## pifi config

`PIFI_CONFIG` names a `pifi.yaml` (a file, or a folder of `*.yaml` and `*.yml` files) that the coordinator reads at start; `coordinator start` and `up` also read `<NAME>_FILE` secrets without one. A configuration that cannot be read only prints a warning (`pifi.yaml: <file>:<line>: <message> (starting without it)`) and the coordinator starts without it; a secret given twice, or an unreadable `_FILE`, stops the start. `SIGHUP` reloads the configuration.

| Command | Purpose |
|---|---|
| `config check [path]` | Validate offline, with no coordinator connection (path defaults to `PIFI_CONFIG`; `${VAR}` is filled from this environment). Prints `OK (<n> files)` and exits 0, or prints `<file>:<line>: <message> (<path>)` to stderr and exits 1 |
| `config plan [path]` | What the running coordinator would change if it applied this file or folder (create, update, take over, delete, with the fields), changing nothing; exits 1 on an error such as a name that does not resolve |
| `config status` | What the coordinator applied: source, state, applied at, hash, whether a restart is needed, the error, warnings and the counts of managed things |
| `config reload` | Reload now and print the same |
| `config export [--kind <k>] [--id <id>]` | The current state as YAML on stdout; `kind` is `automation`, `scope`, `profile`, `rule`, `project`, `host` or `settings` (`id` is the thing's id, or the settings section), both omitted for the whole file |

`plan`, `status`, `reload` and `export` take the same connection flags as the other work commands and exit 1 on an error.

## Credentials

`pair` acts as the server's local administrator: it reads `admin.token` from the data directory (or `PIFI_ADMIN_TOKEN`) and talks to the coordinator running on this machine.

Work commands (`hosts`, `sessions`, `tasks`, `automations`, `scopes`, `clients`, `tui`, `run`, the client kinds `herdr`, `tmux`, `zellij` and `rex`, and `doctor`) look for credentials in this order:

1. `--coordinator` and `--credential`
2. `PIFI_URL` and `PIFI_TOKEN`
3. `~/.config/pifi/client.json`, written by `pifi login`
4. the local `admin.token`, against the coordinator running on this machine (default `http://127.0.0.1:7400`), and only against a loopback URL or the one in `cli-endpoint.json`; for any other coordinator, run `pifi login`

`PIFI_URL` selects the coordinator like `--coordinator`, for every source: `client.json` is used only when it is for that coordinator.

## Environment

The full table, with defaults, is in [deployment.md](deployment.md#environment-reference).

| Variable | Used by |
|---|---|
| `PIFI_DATA_DIR`, `PIFI_PUBLIC_URL`, `PIFI_TRUSTED_ORIGINS`, `PIFI_WEB_DIST`, `PIFI_LOG_LEVEL` | The coordinator (`up`, `coordinator start`) |
| `PIFI_LISTEN`, `PIFI_TRUSTED_PROXIES`, `PIFI_OIDC_*` | The coordinator (`up` uses `--port` and `--bind` instead of `PIFI_LISTEN`) |
| `PIFI_HOST_ENROLL_SECRET` | The coordinator (enables secret enrollment) and hosts |
| `PIFI_COORDINATOR_URL`, `PIFI_HOST_NAME` | Hosts that enroll themselves |
| `PIFI_HOST_CONFIG`, `PIFI_STATE_DIR`, `PIFI_PI_BIN` | The host agent; `run` and `tui` read `PIFI_STATE_DIR` to find the local host agent's holders, and `run` starts `PIFI_PI_BIN` |
| `PIFI_RUN` | `run`: `0` runs plain `pi` instead of a held Pi |
| `PIFI_CLIENT_ID`, `PIFI_PANE_ID` | `tui` and `run`: the client and pane a view registers under, set by a client module ([clients.md](clients.md#what-a-client-is)) |
| `PIFI_TERMINAL_SIZING` | The host agent and `run`: who sizes a terminal several viewers share (`owner`, `smallest`, `latest`; [terminal-sessions.md](terminal-sessions.md#using-it)) |
| `PIFI_INSIDE_SESSION` | `run`: set to `1` by PiFi's extension for what a PiFi session's Pi runs; `run` then runs plain `pi` |
| `PIFI_ADMIN_TOKEN` | `pair` and local work commands |
| `PIFI_URL`, `PIFI_TOKEN` | Work commands |
| `PIFI_CLIENT_CONFIG` | Work commands and `login`: use this client.json instead of `~/.config/pifi/client.json` |
| `PIFI_TERMINAL_SESSIONS` | The host agent: `0` runs sessions over RPC instead of as [terminal sessions](terminal-sessions.md) (the default) |

## Pi terminal

```sh
pifi login --coordinator https://pifi.example.com
pifi tui <session id>
pifi tui                      # choose a session, or start one
pifi run [pi args...]         # start Pi here, held by PiFi
```

`tui` opens the session's real Pi terminal through the coordinator; a session whose holder runs on this machine it opens directly, so that works with the coordinator unreachable. It is a view: closing it never ends the session. Ctrl+] detaches to a menu: Enter reattaches, `a` archives the session (refused while a run is in progress: stop it first with Esc in Pi or Stop in the web app), `q` closes the view and the session keeps running. Without an id it shows a picker: the workspace of the current directory first (open one of its sessions or start one there), or any project and workspace; leaving it exits with status 1. In a pane of a multiplexer with a PiFi module it registers as that client's view and starts the client's daemon if it is not running ([clients.md](clients.md#views)).

`run` starts Pi in this directory with this shell's environment and arguments, in a terminal holder the local host agent adopts, so the Pi you start by hand is a PiFi session. Ctrl+] detaches and prints the `pifi tui <id>` that reattaches; quitting Pi ends `run` with Pi's exit code (1 when the holder went away without one), and a session PiFi restarts is shown again. When Pi opens a session that already runs or that PiFi manages (`pi -c` there), the host agent redirects it: `run` stops its own Pi, says so and continues as `pifi tui <id>` on that session. It runs plain `pi` instead without a terminal, with `PIFI_RUN=0`, inside a PiFi session (`PIFI_INSIDE_SESSION=1`), without a running host agent on this machine, for Pi's own commands (`install`, `remove`, `uninstall`, `update`, `list`, `config`, `auth`, `mcp`), for `-p`/`--print`, `--mode`, `--export`, `--list-models`, `-h`/`--help`, `-v`/`--version` and `--no-session` before any `--`, and when the holder does not start within 10 seconds.

`tui` exits 0 when Pi quits, and 1 with `No session <id>.` for an id the coordinator does not know, with `Not a session id.` for one that is not an id (letters, digits, `_` and `-`), and with `Cannot reach PiFi.` when the coordinator stays unreachable (at once without a terminal, else after 30 seconds unless a menu was shown). Both end cleanly on SIGTERM and SIGHUP: the terminal's modes are reset and the view leaves its pane.

See [terminal-sessions.md](terminal-sessions.md). There is no PiFi-specific terminal UI: use Pi's terminal or the web app.
