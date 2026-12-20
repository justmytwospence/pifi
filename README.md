# PiFi

**A self-hosted home for [Pi](https://github.com/earendil-works/pi) coding agents: run them on your own machines, follow every session from your phone, your browser or your terminal.**

Website and documentation: **https://pifi-site.pages.dev**

A coding agent has to run where your repositories, toolchains and logins are. You are not always sitting in front of that machine. PiFi keeps the agents where the work is and a coordinator you run yourself in the middle, so you can start a session from your phone, answer its question from your laptop, take over in a terminal, and get one notification when the result is ready. Every client looks at the same live session, and closing one never stops the work.

## Why PiFi

- **A coordinator you host.** One Docker container is the control plane; your laptops and servers are hosts that dial out, with no open ports. No vendor account, relay or transcript store in the path. [Deployment](docs/deployment.md), [Compose recipes](docs/docker-compose.md).
- **Built for Pi, all the way down.** One agent, on purpose, so its dialogs, plugins and TUI become real interface instead of a wrapped terminal. [Terminal sessions](docs/terminal-sessions.md), [compatibility](docs/compatibility.md).
- **Your Pi plugins become the UI.** An adapter, owned by the plugin it serves, turns that plugin's questions and state into forms, panels, trackers and tool cards in every client. [Adapters](docs/adapters.md), [who owns what](docs/plugin-boundaries.md).
- **Automations that finish work.** Schedules, webhooks and watched GitHub issues start work across projects or a scope; each item runs on its own branch and goes as far as its project allows (a plan, commits, a pushed branch, a draft pull request), never further. [Automations](docs/automations.md).
- **Ask PiFi.** An overseer session across every project that reads PiFi's state, wakes on failures and reviews, and acts only through PiFi, asking before it starts or stops anything. [Ask PiFi](docs/overseer.md).
- **A UI worth living in.** Light and dark themes, a per-session inspector (diffs, commit graph, files, pull request and checks, MCP), and a phone app that is a real mobile layout. [Sessions](docs/sessions.md).
- **Notifications with manners.** One per session, updated in place; computers first, phones only once you have stepped away, cleared once you have seen it. [Notifications](docs/notifications.md).
- **Every client, one session.** The web app, your phone, `pifi tui`, and herdr, tmux, Zellij or Rex sessions that mirror a project or a scope as a tab per branch; other multiplexers join as client modules. [Clients](docs/clients.md), [modules](docs/modules.md).
- **It plugs into your work where it lives.** GitHub issues, pull requests, checks and Projects boards drive a Board of branches; each gets a worktree and follows its pull request to Merged. [The Board](docs/board.md), [scopes](docs/scopes.md).
- **Keyboard first.** A herdr-style keymap and leader menu, a Vim layer, opt-in Vim editing in the prompt box. [Keyboard shortcuts](docs/keyboard-shortcuts.md).

The honest trade: PiFi runs Pi only. If you switch between Claude Code, Codex and others weekly, a multi-agent tool fits better; [the comparison](docs/comparison.md) says where.

## How it fits together

```mermaid
flowchart TB
  subgraph clients["Clients: windows onto the same work"]
    phone["Phone<br/>(installable web app)"]
    browser["Desktop browser"]
    term["Pi terminal and CLI"]
  end

  coord["<b>Coordinator</b><br/>tasks, schedules, notifications,<br/>sign-in, sync<br/><i>never runs code</i>"]

  subgraph hostA["Host: your laptop"]
    agentA["Host agent"] --> piA["Pi sessions"]
    piA --> repoA[("Repositories,<br/>worktrees, logins")]
  end

  subgraph hostB["Host: your server"]
    agentB["Host agent"] --> piB["Pi sessions"]
    piB --> repoB[("Repositories,<br/>worktrees, logins")]
  end

  phone & browser & term <-->|"HTTPS + WebSocket"| coord
  agentA -->|"dials out"| coord
  agentB -->|"dials out"| coord
```

There are three kinds of parts:

- **The coordinator** is the one always-on service. It keeps tasks, schedules, notifications, devices and the shared view of every session, and it decides what runs where. It never runs an agent or holds your model-provider credentials, so it can live anywhere: a container, a small server, or your laptop.
- **Hosts** are your machines. A host agent runs Pi as your OS user, with your repositories, worktrees, Pi packages and model logins, and connects *outbound* to the coordinator. A host needs no open ports, and a laptop can come and go: its sessions keep running while the coordinator is down, and the events catch up when it returns.
- **Clients** show scopes: a scope is a named part of your work, and a herdr, tmux, Zellij or Rex client can mirror one scope, one project, everything, or nothing. The web app works on desktop and as an installed app on a phone, and an iOS app draws its own lists and bars over the same web app ([platforms](docs/platforms.md)); in a terminal you get Pi's own TUI for any session (`pifi tui`, or a whole herdr session mirroring PiFi), and the scriptable CLI works over the same API. Any client can watch, answer and steer a session; none of them owns it.

For a single machine, `pifi up` runs the coordinator and a host in one process. For more, run the coordinator as a server and enroll each machine as a host. The protocol is the same either way.

See [the model](docs/model.md) for branches, sessions, scopes and clients, and [features](docs/features.md) for everything else.

## Quick start

**Try it on one machine** (Node 24 or newer, git, and a [supported Pi](docs/compatibility.md) on your PATH):

```sh
npm install -g @spencerboucher/pifi
pifi up
```

`up` runs the coordinator and a host in one process at `http://localhost:7400`, prints and opens a single-use sign-in link in your browser on first start. In Settings › Projects, connect GitHub, select repositories and prepare a checkout on this host, then start a session or create a task. To make `pi` itself a PiFi session, add `pi() { pifi run "$@"; }` to your shell ([terminal sessions](docs/terminal-sessions.md#sessions-you-start-yourself)).

**Run it as a server** with the container image (it runs only the coordinator):

```sh
docker run -d --name pifi -p 127.0.0.1:7400:7400 -v pifi-data:/data \
  -e PIFI_PUBLIC_URL=https://pifi.example.com \
  ghcr.io/justmytwospence/pifi:0.46.1
# Single sign-on is required off localhost: see docs/auth.md
```

Put HTTPS in front of it (a reverse proxy, or a VPN or tailnet; the installed phone app, notifications and passkeys need HTTPS). Then, on each machine that should run agents, create a host token in Settings › Hosts › Add host and run:

```sh
npm install -g @spencerboucher/pifi
pifi host enroll --coordinator https://pifi.example.com --token <token>
pifi host install-service    # launchd on macOS, a systemd user service on Linux
```

Settings › Hosts › Add host shows these three commands with your token filled in. To build from source instead, see [docs/development.md](docs/development.md).

[docs/docker-compose.md](docs/docker-compose.md) has ready-to-run Compose setups behind Caddy, Traefik, nginx, Tailscale or a Cloudflare Tunnel, and [docs/deployment.md](docs/deployment.md) every setting. A typed Node client for scripts and CI accompanies the release; see [docs/client-sdk.md](docs/client-sdk.md) for its API and limitations.

## Security model

- **A server is owned before it serves anything.** Off localhost, the owner is declared in an OpenID Connect configuration (required). There is never an "unclaimed" web page.
- **Only you add devices.** A browser gets in by single sign-on that matches the configured owner or by a passkey; a terminal is approved from a browser that is already signed in. Each device has its own credential that you can revoke; signing out of an identity provider never breaks an installed app.
- **Hosts dial out** with their own revocable credentials; the coordinator needs no access to your home directory or Docker socket. Repository catalog app keys are stored separately in its data directory.
- **Agents run with the host user's privileges.** Running the coordinator in a container does not sandbox the agents; run hosts as a user whose access you are comfortable giving an agent.

Details: [docs/auth.md](docs/auth.md) and the [privilege model](docs/deployment.md#privilege-model).

## Status

PiFi is young and moving quickly. It is tested against Pi `>=1.4.0 <1.11.0` ([compatibility](docs/compatibility.md)), runs on macOS and Linux hosts, and is MIT licensed. What has and has not been verified is in [the acceptance report](docs/acceptance-report.md).

## Developing Pi plugins for PiFi

The portable [plugin-development skill](skills/pifi-plugin-development/SKILL.md) guides authors through compatibility assessment, adapter design and verification. See also the [adapter guide](docs/adapters.md). Install it from the public repository; for example, for both Codex and Claude Code:

```sh
npx skills add justmytwospence/pifi -s pifi-plugin-development -a codex claude-code --copy -y
```

Choose the agents you use; these two are only an example and are not required to use PiFi. The skill is also listed in the [Agent Skills Directory](https://skills.sh/justmytwospence/pifi/pifi-plugin-development).

## Documentation

The full documentation is at https://pifi-site.pages.dev/docs/getting-started/ and in [`docs/`](docs/).

| Start here | Using PiFi | Running it | Extending it |
|---|---|---|---|
| [Getting started](docs/getting-started.md) | [Sessions](docs/sessions.md) | [Deployment](docs/deployment.md) | [Modules](docs/modules.md) |
| [Features](docs/features.md) | [The Board](docs/board.md) | [Docker Compose](docs/docker-compose.md) | [Adapters](docs/adapters.md) |
| [The model](docs/model.md) | [Scopes](docs/scopes.md) | [Sign-in and devices](docs/auth.md) | [Client SDK](docs/client-sdk.md) |
| [How it compares](docs/comparison.md) | [Ask PiFi](docs/overseer.md) · [Automations](docs/automations.md) | [Operations](docs/operations.md) | [Architecture](docs/architecture.md) |
| [Roadmap](docs/roadmap.md) | [CLI](docs/cli.md) | [Compatibility](docs/compatibility.md) | [Development](docs/development.md) |
