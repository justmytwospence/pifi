# Getting started

From nothing to an agent you can answer from your phone, in five steps. Each step links to the guide with every option.

You need Node 24 or newer, git, and a [supported](compatibility.md) [Pi](https://github.com/earendil-works/pi) on your `PATH`, on macOS or Linux. Pi needs a model login on the machine that runs it: sign in with Pi itself, or later from the web app (Settings › Hosts › your host › Sign in to a model provider).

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
2. On Sessions, choose **New session**, pick the project and a branch, and write what you want done. A new branch gets its own git worktree inside the repository (`<repo>/.worktrees/<branch>`).
3. Watch it work. When Pi or a plugin asks a question, it shows as a card; answer it there. The tabs beside the conversation show its changes, commit graph, files and pull request ([sessions](sessions.md)).

Sessions, branches, scopes and the Board are explained in [the model](model.md). To bring in the GitHub issues assigned to you, add a [GitHub scope](scopes.md).

## 4. Your phone

A phone reaches the coordinator at a URL it can open, so a coordinator on `localhost` is not enough. Either:

- run `pifi up --public-url <url>` with an address your phone reaches (a LAN or VPN address), or
- run the coordinator as a server behind HTTPS, for example with `tailscale serve` ([VPN or tailnet](deployment.md#vpn-or-tailnet)).

Then sign the phone in: open a fresh `pifi pair` link on it, or use single sign-on ([sign-in and devices](auth.md)). Over HTTPS you can add PiFi to the Home Screen and turn on notifications in Settings › Notifications, so questions reach you as they are asked ([iOS Home Screen push](deployment.md#ios-home-screen-push)).

## 5. Your terminal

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

## Next

- [Features](features.md) and [the Board](board.md): what else there is, and how issues become branches.
- [Ask PiFi](overseer.md): one session that watches all of it for you.
- [The model](model.md): what work it is, where it runs, where you look at it.
- [Deployment](deployment.md): an always-on server, reverse proxies, every setting.
- [CLI](cli.md): every `pifi` command.
