# How PiFi compares

There are many ways to reach a coding agent from your phone now. PiFi exists for one combination none of them offer: **a control plane you run yourself, on a server you own, driving Pi on your own always-on machines**, with a model of the work that does not end when a chat does.

This page compares it with the tools people usually weigh it against, from each product's own documentation as of December 2026. Products move fast; if something here is out of date, [open an issue](https://github.com/justmytwospence/pifi/issues).

## Why it exists

The tools fall into three groups, and each leaves the same gap:

- **Cloud agents** (Codex cloud tasks, Cursor cloud agents, GitHub Copilot coding agent, Claude Code on the web) run the agent in the vendor's cloud, or run its tools on your machine while the vendor runs the agent loop. You get no machine to look after, and no control plane of your own.
- **Vendor remote control** (Claude Code Remote Control, Codex on a connected computer) keeps the agent on your computer but puts the vendor's service in the middle: your account, their relay, their app, their agent only.
- **Open-source meta-harnesses** (Orca, t3code, Paseo, Omnigent, Happy, and herdr with Ovis or Collie on the phone) keep the agent on your computer and drive many agents through one interface. Most are a desktop app or a daemon per machine; the ones with a central server treat every agent alike, so none can go deeper than what all of them share.

PiFi keeps the agent on your machines *and* the control plane on your server, goes all the way into one agent instead of skimming many, and adds the parts that make a fleet of sessions manageable.

In daily use that is three things: answer a request from its notification in one tap, carry on from the list of sessions on every machine, and choose a repository and worktree to work in ([the model](model.md)).

## What it does differently

### Your server is the product

The coordinator is a headless service you run with Docker Compose on a machine you own ([recipes](docker-compose.md)). Hosts are always-on services (launchd, systemd or a container) on your laptop, workstation or home server; they dial out, so they need no open ports, and they wait for the coordinator instead of crashing when it restarts. Many hosts sit under one coordinator, and every session on every one of them is in the same list, board and notifications. Nothing in the control path belongs to a vendor: no account, relay or transcript store. Your model provider sees what Pi sends it, and push notifications go through the browser's push service, as for any web app.

### Built for Pi, all the way down

PiFi supports one agent, on purpose. Because it knows Pi, it can go deeper than a tool that wraps every CLI at the lowest common denominator:

- A Pi extension's `ctx.ui` dialogs (select, confirm, input, editor) are answered on your phone or in the browser, once, and the terminal dialog closes by itself. A plugin that describes its own request gets the same treatment ([terminal-sessions.md](terminal-sessions.md)).
- An **adapter**, owned by the Pi plugin it serves, turns that plugin's dialogs and state into tool cards, forms, panels and attention items, with an optional web renderer ([adapters.md](adapters.md)). Install a plugin and its adapter, and the web app and phone grow its UI. That is how the interface becomes yours.
- Sessions run Pi's own TUI, so `pifi tui`, `pifi run` and a tab in herdr, tmux, Zellij or Rex show the real Pi, not an imitation. A `pi` you start yourself is in PiFi when it goes through `pifi run`; a bare one is not.
- The boundary is stated, not papered over: an extension that only draws arbitrary terminal interface still runs in the terminal, and PiFi says it needs the local Pi. It does not claim to turn third-party terminal code into phone controls.

### A model that keeps work, place and view apart

Most tools have one noun: the chat (or task). PiFi keeps four: a **project** (a repository), its **checkout** on a host, a **worktree** of it, and the **session** running there, and answers three questions separately ([the model](model.md)):

- **What work is it?** A project's worktree and its branch, with its issue and pull request. A **scope** is a named part of that work (some projects, or the GitHub issues assigned to you).
- **Where does it run?** A **host**, in a checkout's worktree.
- **Where do you look?** A **client**: the web app, your phone, a herdr, tmux, Zellij or Rex session mirroring one scope.

So work can exist before any session does, on your own machines: an issue assigned to you waits in Not started on the Board; starting it makes the branch, a worktree on the right host and a session; the branch follows its pull request to In review and Merged, and its worktree is cleaned up. A session is a Pi conversation, not a window, and closing a tab, a pane or the app never stops it.

### The terminal and the phone are peers

The same live session is in Pi's TUI on your desk, in the browser and on your phone at once. Phones are notified only once no computer has seen you for a while, and watching a session counts as reading it ([notifications.md](notifications.md)).

## Side by side

From each project's own README or documentation, December 2026; stars are GitHub's. *Partly* and *Not documented* are explained in the cell. Open-source tools change weekly: [tell us](https://github.com/justmytwospence/pifi/issues) when a cell is out of date.

### Against the vendors' agents

<table class="cmp">
<caption>PiFi and the vendors&#x27; agents</caption>
<thead><tr><th scope="col"></th>
<th scope="col">Self-hosted server for all your machines</th>
<th scope="col">Headless hosts</th>
<th scope="col">Phone, with push</th>
<th scope="col">Same session in a real terminal</th>
<th scope="col">Issues before sessions</th>
<th scope="col">The agent's own extensions become UI</th>
<th scope="col">No usage telemetry</th>
<th scope="col">Drives more than one agent</th>
<th scope="col">Native phone app</th>

</tr></thead><tbody>
<tr class="us"><th scope="row">PiFi<br><span class="sub">MIT</span><br><span class="sub agents">Pi, any model</span></th><td class="y"><span class="mark">Yes</span><br><span class="note">Docker Compose</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">service or container</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">installable web app</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">Pi&#x27;s own TUI</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">board, worktree, PR</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">Pi ctx.ui, adapters</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">none</span></td><td class="n"><span class="mark">No</span><br><span class="note">Pi only, on purpose</span></td><td class="n"><span class="mark">No</span><br><span class="note">installable web app; iOS shell without push</span></td></tr>
<tr><th scope="row">Claude Code<br><span class="sub">Anthropic</span><br><span class="sub agents">Claude Code</span></th><td class="n"><span class="mark">No</span><br><span class="note">Anthropic relays Remote Control</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">a running claude per machine</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">Claude app</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">Remote Control</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">cloud task from an issue</span></td><td class="u"><span class="mark">Not documented</span></td><td class="u"><span class="mark">Not documented</span></td><td class="n"><span class="mark">No</span><br><span class="note">Claude Code only</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">Claude app</span></td></tr>
<tr><th scope="row">OpenAI Codex<br><span class="sub">OpenAI</span><br><span class="sub agents">Codex</span></th><td class="n"><span class="mark">No</span><br><span class="note">ChatGPT account</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">desktop app, kept awake</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">ChatGPT app</span></td><td class="u"><span class="mark">Not documented</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">cloud task from Linear or GitHub</span></td><td class="u"><span class="mark">Not documented</span></td><td class="u"><span class="mark">Not documented</span></td><td class="n"><span class="mark">No</span><br><span class="note">Codex only</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">ChatGPT app</span></td></tr>
<tr><th scope="row">Cursor<br><span class="sub">Anysphere</span><br><span class="sub agents">Cursor&#x27;s</span></th><td class="n"><span class="mark">No</span><br><span class="note">Cursor runs the agent loop</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">workers and pools; tools only</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">iOS app</span></td><td class="n"><span class="mark">No</span><br><span class="note">cloud</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">cloud agent from Linear</span></td><td class="u"><span class="mark">Not documented</span></td><td class="u"><span class="mark">Not documented</span></td><td class="n"><span class="mark">No</span><br><span class="note">Cursor&#x27;s own</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">iOS app</span></td></tr>
<tr><th scope="row">Copilot coding agent<br><span class="sub">GitHub</span><br><span class="sub agents">Copilot</span></th><td class="n"><span class="mark">No</span><br><span class="note">GitHub service</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">self-hosted Actions runners</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">GitHub Mobile</span></td><td class="n"><span class="mark">No</span><br><span class="note">pull requests</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">assign an issue</span></td><td class="u"><span class="mark">Not documented</span></td><td class="u"><span class="mark">Not documented</span></td><td class="n"><span class="mark">No</span><br><span class="note">Copilot only</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">GitHub Mobile</span></td></tr>
</tbody></table>

### Against open-source meta-harnesses

<table class="cmp">
<caption>PiFi and open-source meta-harnesses</caption>
<thead><tr><th scope="col"></th>
<th scope="col">Self-hosted server for all your machines</th>
<th scope="col">Headless hosts</th>
<th scope="col">Phone, with push</th>
<th scope="col">Same session in a real terminal</th>
<th scope="col">Issues before sessions</th>
<th scope="col">The agent's own extensions become UI</th>
<th scope="col">No usage telemetry</th>
<th scope="col">Drives more than one agent</th>
<th scope="col">Native phone app</th>

</tr></thead><tbody>
<tr class="us"><th scope="row">PiFi<br><span class="sub">MIT</span><br><span class="sub agents">Pi, any model</span></th><td class="y"><span class="mark">Yes</span><br><span class="note">Docker Compose</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">service or container</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">installable web app</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">Pi&#x27;s own TUI</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">board, worktree, PR</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">Pi ctx.ui, adapters</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">none</span></td><td class="n"><span class="mark">No</span><br><span class="note">Pi only, on purpose</span></td><td class="n"><span class="mark">No</span><br><span class="note">installable web app; iOS shell without push</span></td></tr>
<tr><th scope="row">Omnigent<br><span class="sub">Apache-2.0 · 12k stars</span><br><span class="sub agents">15+ harnesses, incl. Pi</span></th><td class="y"><span class="mark">Yes</span><br><span class="note">Docker Compose</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">host daemon, cloud sandboxes</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">mobile web; push not documented</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">tmux attach</span></td><td class="n"><span class="mark">No</span><br><span class="note">automations, no board</span></td><td class="u"><span class="mark">Not documented</span></td><td class="n"><span class="mark">No</span><br><span class="note">on by default, opt-out</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">15+ harnesses</span></td><td class="n"><span class="mark">No</span><br><span class="note">mobile web</span></td></tr>
<tr><th scope="row">Paseo<br><span class="sub">Apache-2.0 · 27k stars</span><br><span class="sub agents">Claude Code, Codex, Copilot, OpenCode, Pi</span></th><td class="p"><span class="mark">Partly</span><br><span class="note">a daemon per machine; optional relay</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">daemon, Docker image</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">native apps</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">CLI attach streams output</span></td><td class="n"><span class="mark">No</span><br><span class="note">worktree per agent</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">Paseo plugins add UI</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">none</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">Claude Code, Codex, Copilot, OpenCode, Pi</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">native apps</span></td></tr>
<tr><th scope="row">Orca<br><span class="sub">MIT · 149k stars</span><br><span class="sub agents">40+ CLI agents</span></th><td class="p"><span class="mark">Partly</span><br><span class="note">desktop app; optional remote server</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">remote server, SSH hosts</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">native apps</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">raw CLI in the app</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">GitHub and Linear tasks</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">app plugins add panels</span></td><td class="u"><span class="mark">Not documented</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">40+ CLI agents</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">native apps</span></td></tr>
<tr><th scope="row">t3code<br><span class="sub">MIT · 85k stars</span><br><span class="sub agents">Claude Code, Codex, Cursor, Pi, ACP agents</span></th><td class="p"><span class="mark">Partly</span><br><span class="note">a server per machine; T3 Connect relay</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">t3 server</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">native apps; push not documented</span></td><td class="u"><span class="mark">Not documented</span></td><td class="n"><span class="mark">No</span><br><span class="note">worktree per thread</span></td><td class="u"><span class="mark">Not documented</span></td><td class="u"><span class="mark">Not documented</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">Claude Code, Codex, Cursor, Pi, ACP</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">native apps</span></td></tr>
<tr><th scope="row">Happy<br><span class="sub">MIT · 25k stars</span><br><span class="sub agents">Claude Code, Codex, Gemini, Grok</span></th><td class="p"><span class="mark">Partly</span><br><span class="note">relay is self-hostable</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">runs beside your desktop</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">native apps</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">wraps the CLI</span></td><td class="u"><span class="mark">Not documented</span></td><td class="u"><span class="mark">Not documented</span></td><td class="n"><span class="mark">No</span><br><span class="note">app analytics, opt-out</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">Claude Code, Codex, Gemini, Grok</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">native apps</span></td></tr>
<tr><th scope="row">herdr<br><span class="sub">Apache-2.0 · 54k stars</span><br><span class="sub agents">any terminal agent</span></th><td class="n"><span class="mark">No</span><br><span class="note">no server; the client joins SSH machines</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">background server</span></td><td class="n"><span class="mark">No</span><br><span class="note">through Ovis or Collie</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">it is the terminal</span></td><td class="u"><span class="mark">Not documented</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">herdr plugins extend panes</span></td><td class="u"><span class="mark">Not documented</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">any terminal agent</span></td><td class="n"><span class="mark">No</span><br><span class="note">through Ovis or Collie</span></td></tr>
<tr><th scope="row">Ovis<br><span class="sub">MIT · 2.3k stars · for herdr</span><br><span class="sub agents">Claude Code first; others thinner</span></th><td class="p"><span class="mark">Partly</span><br><span class="note">per computer; hosted relay or SSH</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">installs beside herdr</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">native apps</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">herdr&#x27;s terminals</span></td><td class="u"><span class="mark">Not documented</span></td><td class="u"><span class="mark">Not documented</span></td><td class="n"><span class="mark">No</span><br><span class="note">on by default, opt-out</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">Claude Code first</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">native apps</span></td></tr>
<tr><th scope="row">Collie<br><span class="sub">MIT · 1.7k stars · for herdr</span><br><span class="sub agents">Claude Code, Codex, OpenCode, Pi</span></th><td class="p"><span class="mark">Partly</span><br><span class="note">per machine; crews behind one URL</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">systemd service</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">PWA</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">through the multiplexer</span></td><td class="n"><span class="mark">No</span><br><span class="note">asks, no board</span></td><td class="p"><span class="mark">Partly</span><br><span class="note">tricks add UI</span></td><td class="n"><span class="mark">No</span><br><span class="note">on by default, opt-out</span></td><td class="y"><span class="mark">Yes</span><br><span class="note">Claude Code, Codex, OpenCode, Pi</span></td><td class="n"><span class="mark">No</span><br><span class="note">PWA</span></td></tr>
</tbody></table>

### Where PiFi is the wrong choice

The two columns at the right are where PiFi loses, on purpose. It drives one agent, so it cannot be your single window onto Claude Code, Codex and Pi at once. And it has no native phone app in an app store: the web app installs to the Home Screen and takes push. The repository's iOS app is a shell over that web app, gets no push and is built from source ([platforms.md](platforms.md#what-is-not-there)). If either matters more than depth, [choose something else](#when-to-choose-something-else).

### The closest neighbors

- **Omnigent** also runs a self-hosted server with Docker Compose that your machines register with, and is the nearest in shape. It drives fifteen harnesses through one layer, adds policies and sandboxes, and ships telemetry on by default. PiFi drives one agent, deeply: Pi's own dialogs, plugins and TUI, a board where issues wait before sessions, and scopes and clients as first-class ideas.
- **Paseo** has a daemon you can run in Docker on a server and plugins that add UI in every client. Its plugins are Paseo's; in PiFi, the agent's own extensions become the UI, so a Pi plugin you already use shows up on your phone as it is.
- **Orca** lists GitHub and Linear tasks and starts a workspace for each, in a desktop app with a remote server option. PiFi keeps that on a server you host, with the branch following its pull request to Merged and its worktree cleaned up, shared by every client.
- **herdr with Ovis or Collie** is the terminal-first route: herdr keeps agents running, and Ovis or Collie put them on your phone. PiFi works with herdr rather than against it: a herdr session can be a PiFi client that mirrors one scope ([herdr](../modules/herdr/README.md)).

## When to choose something else

- **You have no machine to run agents on**, or want throwaway cloud environments per task: a cloud agent (Codex, Cursor, Copilot, Claude Code on the web) is simpler.
- **You want Claude Code or Codex specifically:** PiFi runs Pi only. Claude Code Remote Control, the ChatGPT app or Happy fit better.
- **One laptop and a native phone app is all you need:** Happy, Ovis or Collie are lighter than a coordinator.
- **You switch between many agents** (Claude Code today, Codex tomorrow): Orca, Paseo, t3code or Omnigent support them all.
- **You need an enterprise service** with an SLA, SSO administration and support: the vendors offer that; PiFi is self-hosted software.

## Sources

- Claude Code: [Remote Control](https://code.claude.com/docs/en/remote-control), [Claude Code on mobile](https://code.claude.com/docs/en/mobile)
- OpenAI Codex: [Codex on mobile](https://developers.openai.com/codex/mobile), [Using Codex Cloud](https://help.openai.com/en/articles/20001545-using-codex-cloud), [Codex in Linear](https://linear.app/integrations/codex)
- Cursor: [Self-hosted machines](https://cursor.com/docs/cloud-agent/self-hosted), [Run cloud agents in your own infrastructure](https://cursor.com/blog/self-hosted-cloud-agents), [Linear](https://cursor.com/docs/integrations/linear)
- GitHub Copilot: [Copilot coding agent supports self-hosted runners](https://github.blog/changelog/2025-10-28-copilot-coding-agent-now-supports-self-hosted-runners/)
- Happy: [How it works](https://happy.engineering/docs/how-it-works/), [Self-hosting](https://happy.engineering/docs/guides/self-hosting/)
- Omnigent: [omnigent-ai/omnigent](https://github.com/omnigent-ai/omnigent)
- Paseo: [getpaseo/paseo](https://github.com/getpaseo/paseo)
- Orca: [stablyai/orca](https://github.com/stablyai/orca)
- t3code: [pingdotgg/t3code](https://github.com/pingdotgg/t3code)
- herdr: [herdrdev/herdr](https://github.com/herdrdev/herdr)
- Ovis: [devswha/ovis](https://github.com/devswha/ovis)
- Collie: [AltanS/collie](https://github.com/AltanS/collie)
