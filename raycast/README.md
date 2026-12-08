# PiFi for Raycast

Monitor and control your [PiFi](https://github.com/justmytwospence/pifi) coding-agent sessions from Raycast: see which agents need you, answer from the web app or a terminal, and start work without leaving the keyboard.

The extension is a thin client of the PiFi coordinator's documented REST API. It never spawns Pi, never runs git worktree commands, and does not duplicate orchestration: hosts do the work, the coordinator decides. The only local program it runs is the `pifi` CLI, to attach a terminal (`pifi tui`).

## Features

| Command | What it does |
| --- | --- |
| **Sessions** | Searchable list of top-level sessions with project, branch, host and scope. Filter by Active, Needs Input, All (every unarchived session), Archived, or a scope. A detail pane shows status, model, queue and the last reply. |
| **Attention** | Open attention items (questions, failures, reviews, unreachable hosts) joined with their session or task, plus sessions waiting for input that have no item. Acknowledge or dismiss. |
| **Task Board** | Tasks grouped as In Progress, Review, Ready and Backlog; a dropdown shows Now (running and queued, with why a task waits), Done or Canceled. A banner shows when dispatch is paused. |
| **Create Task** | Project, title, objective, acceptance criteria (one per line), priority, state, host and profile, or a GitHub issue URL instead of an objective. |
| **Start Session** | Opens a project's branch: the coordinator finds or creates the worktree and session, on a host it chooses unless you pick one. Optionally sends a first prompt and opens the session in PiFi or a terminal. |
| **Tracked Issues** | Issues your scopes follow (from `/api/issues`), with Start Session and Open on GitHub. |
| **Hosts** | Registered hosts with connectivity, platform, agent and Pi versions, last seen, checkout root and subscription usage. |
| **Attention Menu Bar** | Shows the number of open attention items plus waiting sessions. Refreshes every 10 minutes. |
| **Sign in** | Sign Raycast in by approving a code in your browser; shows which credential is active and the device name. |

Main actions in Sessions: Open in PiFi (default), Open in Terminal (⌘T, only for sessions with an attachable terminal), Resume, Send Prompt (⌘⇧M), Abort Current Turn, Stop Session, Archive or Unarchive, Copy Link, Copy Session ID, Open Attention, Tasks or Board in PiFi. Anything that stops or archives asks for confirmation.

## Setup

1. Install the extension.
2. Set the **Coordinator URL** in the extension preferences (for example `https://pifi.example.com`), then run **Sign in**. Or, if you already ran `pifi login`, there is nothing to set: the extension reads `~/.config/pifi/client.json`.
3. For **Open in Terminal**, install the CLI (`npm install -g @spencerboucher/pifi`) and run `pifi login --coordinator <url>`.

## Authentication

Every API call carries a device credential (`Authorization: Bearer ...`). The extension picks one in this order:

1. **Extension preferences**: Coordinator URL and Device Credential together.
2. **Raycast sign-in**: the credential the Sign in command obtained and stored in Raycast's encrypted local storage.
3. **`~/.config/pifi/client.json`**: the file `pifi login` writes (read only; override the location with the Client Config Path preference or `PIFI_CLIENT_CONFIG`).

When the Coordinator URL preference is set it selects the coordinator for all three, as `PIFI_URL` does in the CLI: a stored credential or `client.json` for a different coordinator is ignored.

**Sign in** uses PiFi's terminal approval flow: it asks the coordinator for a code, opens the approval page, and polls until you approve it in a browser that is signed in to PiFi. Approve only a code that matches the one Raycast shows. The resulting device is named "Raycast on <your Mac>" and can be revoked in PiFi's settings. **Sign Out** removes the stored credential from Raycast; it does not revoke the device.

The credential is never logged, never shown, and never put on a command line.

### Open in Terminal

Open in Terminal runs `pifi tui <session id>` (Ctrl+] detaches; the session keeps running). The pifi CLI authenticates with its own `client.json`, not with credentials held by the extension, so the extension checks that `pifi login` was done for the same coordinator before it opens a terminal. Only sessions that report an attachable terminal offer the action: resume a stopped session first.

Supported terminals (preference **Terminal**, default Ghostty):

- **Ghostty**: `open -na Ghostty.app --args --quit-after-last-window-closed=true -e <command>`. Ghostty starts as a separate instance that quits with its window.
- **Terminal** and **iTerm**: AppleScript.

The command runs in a login shell so `pifi` (a Node script) finds `node`.

## Preferences

| Preference | Purpose |
| --- | --- |
| Coordinator URL | Base URL of your coordinator. Optional if you use Sign in or `client.json`. |
| Device Credential | A device credential; wins over Sign in and `client.json`. Needs the Coordinator URL. |
| Terminal | Terminal for Open in Terminal. Ghostty, Terminal or iTerm. |
| pifi Executable | Path to `pifi`. Empty looks in `/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/bin`. |
| Client Config Path | Where `pifi login` stored its credential (default `~/.config/pifi/client.json`). |

## Development

```sh
npm install
npm test            # unit tests (node:test, Node 24 type stripping)
npm run build       # ray build -e dist
npm run lint        # ray lint (ESLint + Prettier + manifest checks)
npm run dev         # ray develop, to try it in Raycast
npm run smoke       # live check against the coordinator in ~/.config/pifi/client.json
```

Logic that does not need Raycast lives in `src/lib` (API client, credential resolution, joins, filters, links, terminal launch) and is covered by `test/*.test.ts` against a mock HTTP server. `src/raycast` and the command files hold the UI.

`npm run smoke` reads `client.json` read-only and prints counts only. It performs one mutation: it creates a Backlog task titled "raycast-pifi smoke test (auto-deleted)" through the same function the Create Task form uses, deletes it, and verifies it is gone. It never starts, resumes, prompts or stops a session.

## Limitations

- PiFi has no native app or URL scheme: links open the web app at the coordinator's public URL.
- Answering a question (an approval, a plan, a form) happens in the web app or the terminal; the extension links you to it.
- Open in Terminal needs the `pifi` CLI and a terminal with a supported launcher.
