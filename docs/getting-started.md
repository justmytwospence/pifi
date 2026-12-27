# Getting started

From nothing to leaving your desk in the middle of real work and finishing it from your phone, in five steps. Each step links to the guide with every option.

What you are setting up:

- **Answer from a notification:** one tap to the exact request, and the answer reaches the Pi in your terminal.
- **Carry on from Sessions:** what needs you, what is working and what is recent, on every machine.
- **Choose where to work in Projects:** a repository, a host and a worktree, then open its session or start a new one.

You need Node 24 or newer, git, and a [supported](compatibility.md) [Pi](https://github.com/earendil-works/pi) on your `PATH`, on macOS or Linux. Pi needs a model login on the machine that runs it: sign in with Pi itself, or later from the web app (Settings › Hosts › your host › Sign in to a model provider). A phone also needs the coordinator over HTTPS.

## 1. Install and start

```sh
npm install -g @spencerboucher/pifi
pifi up
```

`up` runs the coordinator and a host in one process at `http://localhost:7400`. On first start it prints a single-use sign-in link with a QR code and opens it in your browser. Lost the link? `pifi pair` prints a new one. See [Local: `pifi up`](deployment.md#local-pifi-up).

## 2. Your first host

With `up`, this machine is already your first host: it is enrolled on first start and shows in Settings › Hosts. Pi runs as you, with your repositories, worktrees and model logins.

Later, to run agents on more machines, run the coordinator as a server and enroll each machine as a host with the three commands Settings › Hosts › Add host shows. See [A server](deployment.md#a-server) and [Hosts](deployment.md#hosts).

## 3. Your first session

1. In Settings › Projects, connect GitHub and select repositories on GitHub. Choose a host and prepare a checkout, reviewing the location before reusing or cloning it.
2. On Sessions or Projects, choose **New session**. Pick where it runs (project, host and working directory; a new worktree is created inside the repository, `<repo>/.worktrees/<branch>`), write what you want done, and start. When the chosen worktree already has a session, Open session opens it, and starting another is an explicit choice.
3. Watch it work. When Pi or a plugin asks a question, it takes the composer's place; answer it there. **Changes** shows the diff, and **Tools** holds files, history, the pull request and whatever your plugins add ([sessions](sessions.md)).

Projects, checkouts, worktrees and sessions are explained in [the model](model.md). To bring in the GitHub issues assigned to you, add a [GitHub scope](scopes.md).

## 4. Your phone

The phone uses the web app installed to its Home Screen, with Web Push. The iOS app in `ios/` receives no push, so it is not the way to get alerts ([platforms](platforms.md#what-is-not-there)).

A phone reaches the coordinator at a URL it can open, so a coordinator on `localhost` is not enough. Either:

- run `pifi up --public-url <url>` with an address your phone reaches (a LAN or VPN address), or
- run the coordinator as a server behind HTTPS, for example with `tailscale serve` ([VPN or tailnet](deployment.md#vpn-or-tailnet)).

Then, over HTTPS:

1. Sign the phone in: open a fresh `pifi pair` link on it, or use single sign-on ([sign-in and devices](auth.md)).
2. Add PiFi to the Home Screen and open it from that icon. On an iPhone or iPad this is required for push, and the installed app signs in again ([iOS Home Screen push](deployment.md#ios-home-screen-push)).
3. Open **More › Notifications**. It says what this device needs: Install on Home Screen, Enable notifications, Blocked in system settings, Reconnect notifications or On. Enable them and send the test notification.

A phone is notified once no computer has seen your input for the away time (5 minutes by default), so questions reach you when you have left ([notifications](notifications.md)). That the push service accepted a notification does not mean you saw it: check the test on the phone itself.

## 5. Your terminal

Run the Pi you already use through PiFi. `pifi run` starts it in this directory, with your shell's environment, held so it stays reachable from the phone and the web app. A shell function makes it the default:

```sh
# ~/.zshrc or ~/.bashrc
pi() { pifi run "$@"; }
```

A bare `pi`, run without `pifi run`, is not a PiFi session and does not appear in PiFi ([terminal sessions](terminal-sessions.md#sessions-you-start-yourself)). Ctrl+] detaches and leaves Pi running.

A session PiFi starts runs Pi's own TUI in a holder on its host (a terminal session). Sign a terminal in once, then open any of them in it:

```sh
pifi login --coordinator http://localhost:7400
pifi tui <session id>       # Ctrl+] detaches; the session keeps running
pifi tui                    # choose a session, or start one here
```

In a multiplexer with PiFi's module, every session is a PiFi **client**: it mirrors nothing until you choose. Bind it to everything, one project or one scope with `pifi clients bind <kind>:<session> --all` (or `--project <name>`, `--scope <name>`), or in Settings › Clients, and it opens a tab per active branch, in sync with the web app; closing a tab only closes that view. See [clients](clients.md) and [terminal sessions](terminal-sessions.md).

- **herdr**: link the plugin (`herdr plugin link <repo>/modules/herdr`). A space per checkout and a tab per session; tabs report each session as working, blocked or idle, and come back after a herdr restart. [modules/herdr](../modules/herdr/README.md).
- **tmux**: load `<repo>/modules/tmux/pifi.tmux` in `.tmux.conf`. A window per session, and `prefix S` opens the picker. [modules/tmux](../modules/tmux/README.md).
- **Zellij**: add the key binding from `<repo>/modules/zellij/pifi.kdl` and start the daemon from your shell. A tab per session, opened while you are attached; tabs come back after a Zellij restart. [modules/zellij](../modules/zellij/README.md).
- **Rex**: start the daemon from your shell in a Rex tab. A tab per session; Rex shows each session's status and brings its tabs back by itself. [modules/rex](../modules/rex/README.md).

## When a session does not show up

- `pifi doctor` on the machine checks Node, Pi, git, the coordinator, sign-in, credentials, the host link and push. Settings › Hosts shows each host's connectivity, Pi version and compatibility.
- `pifi run` prints `Local Pi only · <reason>` when it has to run plain `pi` because no host agent is running on the machine or a holder could not start. That Pi works, but it is not in PiFi. It stays quiet for the cases that are meant to run plain `pi`, such as `--version` or `-p`.
- `Waiting for PiFi on this host` means Pi is running and held, and the host agent has not taken it in yet. It is not a failure.
- A host on an untested Pi is shown as such. If the Pi is newer than PiFi's tested range, update PiFi's host, not Pi again ([compatibility](compatibility.md)).

## What works from the phone

Pi's dialogs (select, confirm, input, editor), structured requests that a plugin describes, and its registered views and actions work from every client. A plugin that only draws its own interface in the terminal needs the local Pi: its row says **Local Pi required**, and nothing answers it for you. PiFi does not claim arbitrary third-party terminal interfaces work on a phone. A real shell stays a terminal, opened in Pi's own terminal view.

## Next

- [Features](features.md) and [the Board](board.md): what else there is, and how issues become branches.
- [Ask PiFi](overseer.md): an optional session that watches all of it for you, off unless you turn it on.
- [The model](model.md): project, checkout, worktree and session.
- [Keyboard shortcuts](keyboard-shortcuts.md).
- [Deployment](deployment.md): an always-on server, reverse proxies, every setting.
- [CLI](cli.md): every `pifi` command.
