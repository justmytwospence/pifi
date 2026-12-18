# Terminal sessions

A **terminal session** is a session whose Pi runs its own interactive TUI in a pseudo-terminal that PiFi holds (`Session.terminal` on the wire), so you can open the real Pi interface from any terminal, the web app or a herdr tab, while phones and browsers keep their structured view: questions as cards, notifications, review. The other kind is an **RPC session**: Pi runs headless (`pi --mode rpc`) and has no TUI to open.

A session's Pi runs in one of three ways: **held** in PiFi's holder (a terminal session, including a Pi you start yourself with [`pifi run`](#sessions-you-start-yourself)), **in your own pane** (a Pi you started by hand without it, [enrolled](#enrolment-deprecated)), or **headless** (an RPC session); Details names the place under Runs in for the second. Terminal sessions are the default on every host that can run them; a host that cannot falls back to RPC sessions.

The herdr, tmux, Zellij and Rex sessions that show these sessions as tabs are [clients](clients.md). Every terminal attached to a session (`pifi tui`, `pifi run`, a mirror's tab, the web app's terminal) is a **view** of it; Details lists the terminals viewing it under Viewed in, by client (`herdr default on mac-pro`) or else by machine (`A terminal on mac-pro`); the web app's own terminal is not listed.

## How it works

- **A holder per session.** The host agent starts a small detached process, the terminal holder, which runs interactive `pi` in a pseudo-terminal (`node-pty`). The holder outlives the host agent, so restarting or upgrading the agent no longer interrupts sessions: the next agent reattaches. While no agent is attached, the holder buffers the session's events and hands them over on reattach.
- **An extension as the control channel.** PiFi loads an extension into that Pi (`pifi-terminal.js`). It answers the same commands the host sends over RPC (prompt, steer, follow-up, abort, state, stats) and reports session events in the same shape, so the rest of PiFi treats both kinds of session alike.
- **Questions go to the terminal and to your phone.** Every extension's `ctx.ui` is one shared object in Pi. The extension wraps `select`, `confirm`, `input` and `editor` on it, so a question shows in the terminal and as a card at the same time, and the first answer wins. A card answered remotely closes the terminal dialog: through Pi's abort signal, or with Esc for the editor. A question answered in the terminal shows "Answered in the terminal" on the card. If that object cannot be patched (a future Pi might freeze it), the extension says so at startup, and cards tell you to answer in the terminal instead.
- **OSC 7501 in.** The holder speaks the [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status): it answers Pi's support query and reads Pi's status reports, and keeps them out of what viewers see. When Pi waits on something PiFi shows no card for (the project trust prompt, a sign-in, a custom overlay), the session shows the wait and its reason, for example "Needs approval: Trust project folder?". A run that ended with an error shows Pi's message, in every kind of session.
- **OSC 7501 and 7577 out.** `pifi tui` tells the terminal it runs in what the session is doing (working, waiting with its reason, finished, failed), from PiFi's view of it: a question answered on your phone or a finished session you already read elsewhere does not linger. It asks the terminal first, as Pi does; `PIFI_PROGRAM_STATUS=1` or `0` skips the question. In a terminal that sets `OSC7577_TOKEN` (the [Program Resume Protocol](https://www.superlogical.com/rex/docs/build/program-resume)), `pifi tui` registers itself so the terminal can bring it back after a restart; it does so only when it uses the default sign-in (`client.json`), since the resumed command cannot carry environment variables.
- **Terminal bytes go through the coordinator.** `pifi tui <session>` connects to `/ws/terminal/<session>` on the coordinator, which relays to the host over the existing host link, which connects to the holder. It works from any machine signed in to the coordinator, and hosts still need no open ports. On the holder's own machine, `pifi tui` and `pifi run` connect to the holder's socket directly instead (the host agent marks each holder with its session id), so typing has no round trip and a coordinator outage does not hide your own Pi. A headless terminal in the holder repaints the current screen for each new viewer.

## `/new`, `/resume` and `/fork`

In a held Pi, whether PiFi or [`pifi run`](#sessions-you-start-yourself) started it, `/new`, `/resume` and `/fork` end the PiFi session it leaves and start a new one in the same terminal:

- The session it leaves ends as `replaced` and is archived like one you quit, unless it is the primary session of a worktree branch that has not landed ([operations.md](operations.md#ended-sessions)).
- The conversation it switches to becomes a new PiFi session (or the session that conversation already has) on the same Pi and holder, started like the one it ends: the same profile, project, workspace and control, the same policy requirement (the Pi keeps the policy hooks PiFi installed, so a session that required policies still does), and for a Pi `pifi run` started, `launch: "terminal"` and how it was launched, so it wakes the same way.
- Terminals that showed the old session keep showing the holder, now with the new session.
- A task's session is the exception: it keeps its id and follows the conversation, because its task and run follow it by that id.
- A Pi whose PiFi extension is older than this keeps its id too until its connector is updated (PiFi reloads it when it is safe).

## Turning it off

Terminal sessions are on by default. To run a host's sessions over RPC, set `"terminalSessions": false` in its `host.json` or `PIFI_TERMINAL_SESSIONS=0`, and restart the host agent. At start the agent starts a real pseudo-terminal and lets it go, then logs `terminal sessions enabled`, or the reason they are unavailable (for example `node-pty is not available`, or `node-pty cannot start a terminal`), in which case sessions run over RPC.

Requirements:

- `node-pty`, an optional native dependency. It ships prebuilt binaries for macOS; on Linux it compiles on install (python3, make and a C++ compiler). The container image includes it. npm may install it without running its install script, which leaves its `spawn-helper` not executable; the agent and each holder set that right themselves before starting a terminal.
- A coordinator that relays terminals (this version or later). An older coordinator simply never opens a terminal.

## Using it

```sh
pifi tui <session id>       # Ctrl+] detaches; the session keeps running
pifi tui                    # choose a session, or start one
```

Without an id, `pifi tui` offers the workspace of the current directory first (open one of its sessions or start one there), or any project and workspace. Leaving the picker exits with status 1.

The CLI retries temporary coordinator or host disconnections in the same terminal. It also retries if the WebSocket opens but the host's terminal holder does not send its initial screen within 10 seconds. Input typed while disconnected is discarded, not replayed. Ctrl+] explicitly detaches even while reconnecting; recovery never resumes or creates a session.

After the initial screen, a quiet terminal is normal. If the viewer's connection to the coordinator silently drops without a socket error or close, it may appear attached until the transport reports the loss. Ctrl+] still detaches.

`tui` resumes a stopped session first. Several viewers can watch the same session; they share one terminal size. By default the last terminal viewer to attach or type sets it (the leader), and the web app's terminal sets it only when you press Fit to this screen, or when it opens while no other viewer has the session open, so a phone never shrinks a terminal someone else uses. A tab a client mirror opened on its own does not take the lead by attaching, only once you type in it (or when no viewer leads). Set `PIFI_TERMINAL_SIZING=smallest` (the smallest attached viewer wins) or `PIFI_TERMINAL_SIZING=latest` (the last viewer to attach or resize wins) in the host agent's environment for the alternatives. It applies to terminals started afterwards. Quitting Pi in the terminal (`/quit`, Ctrl+D) stops the session and archives it, unless it is the primary of a worktree branch that has not landed; the next prompt or `tui` resumes either.

### Sleep

A held session that is idle sleeps after Settings › Sessions › Sleep (60 minutes by default, `0` never): PiFi stops its Pi to free the process, without archiving it, and the session shows Asleep (`endedBy: "slept"`). It wakes when you send it a message or a prompt, open it with `pifi tui`, or another session sends it a message that starts a turn (an awaited one, a reply, a finish notice, one between it and the session it started or that started it; a peer's note that waits for the session's next work does not wake it, see [policies.md](policies.md)). A slept session is not archived by the "Archive stopped sessions after" rule: sleeping only freed its process.

It sleeps only when nothing would be lost or interrupted. The coordinator asks when the session has been idle that long on its own clock (any activity starts it again, and so does a coordinator restart), and when it:

- is not a task's, a subagent's or the Ask PiFi session;
- is open in no terminal a person opened: `pifi tui`, `pifi run`, a web terminal or a tab you opened. A tab a [client](clients.md) mirror opened on its own does not keep it awake;
- has no background or waiting work a plugin holds (pi-bg, pi-subagents and pi-herdr hold `agent:background` and `agent:waiting`, and the older `herdr:background` and `herdr:waiting`, which PiFi counts as one), no open question, no wait in its terminal and no queued message;
- waits for no reply from another session, has started no session that still works, and has no message waiting for it.

The host then checks again, because only it sees Pi's editor: it refuses while the session is busy, waits in its terminal or on a dialog, has queued or background work, is open in a person's terminal, runs an outdated connector, or has an unsent draft in its editor. A host older than `session.sleep.v1` is never asked, so its sessions stay awake.

The [herdr](../modules/herdr/README.md), [tmux](../modules/tmux/README.md), [Zellij](../modules/zellij/README.md) and [Rex](../modules/rex/README.md) client modules turn a multiplexer session into a mirror: a tab or window per active branch, showing Pi's own TUI in each ([clients.md](clients.md#what-a-client-mirrors)). RPC sessions are left out of it.

Policy approval requests show a PiFi URL in Pi; answer through the existing web interaction flow, not a native terminal policy picker. A healthy approval wait can outlast 30 seconds, but loss of coordinator communication fails closed (after up to 5 minutes while a coordinator restart reconnects). Older live holders may lack policy protection until their bridge is updated; check the independent policy status and use the manual action if automatic reload is unavailable ([policies.md](policies.md)).

## Sessions you start yourself

Start Pi with `pifi run` and it is a PiFi session from the start, so you can follow it, answer it and open it from your phone, the web app or another terminal. Make `pi` run it with a shell function:

```sh
# ~/.zshrc or ~/.bashrc
pi() { pifi run "$@"; }
```

`pifi run [pi args...]` starts a terminal holder for Pi in the current directory, with this shell's environment (`HERDR_*`, `TMUX*` and the rest) and Pi's arguments, and attaches this terminal to it directly. The host agent on this machine adopts the holder within a second or two as a terminal session (`launch: "terminal"` on the wire) in the workspace containing that directory:

- Ctrl+] detaches and prints `pifi tui <id>` to reattach; Pi keeps running. Closing the terminal also only detaches. Quitting Pi ends `pifi run` with Pi's exit code (1 when the holder itself went away), and the session stops like any other; when PiFi restarts it instead (Restart in the web app), `pifi run` keeps showing it.
- `pi -c` (or `-r`, `--session`) on a session that already runs, or on one PiFi manages (a task's, an automation's, or one that requires policies), does not start a second Pi on it: the host agent redirects it, `pifi run` stops the Pi it started, says `That session is already running; opening it instead.` (or `PiFi manages that session; ...`) and shows that session as `pifi tui` would.
- It keeps local tool permissions: no tool policy hooks, so an unreachable coordinator never blocks its tools, while PiFi checks agent requests ([policies.md](policies.md#sessions-started-from-a-terminal)). That holds for every prompt it gets, also from the phone, the web app or other agents. `launch: "terminal"` is what the Pi process declares; PiFi does not verify it.
- It wakes and restarts as it was launched. `pifi run` writes how it started Pi beside the holder's socket (`term-*.sock.spec.json`, readable by you only): Pi's arguments, the directory, the Pi binary, and this shell's environment without the terminal's `OSC7577_TOKEN` and PiFi's own launch variables. The host agent copies it to `<state dir>/launch/<session id>.json` (0600, in a 0700 directory) when it adopts the holder. When the session wakes from [sleep](#sleep), or you press Restart in the web app (which a Pi started this way allows now), PiFi starts it in that directory, with that environment and Pi, with `launch: "terminal"` and local tool permissions, and with the flags that configure Pi: `--provider`, `--model`, `--models`, `--thinking`, `--system-prompt`, `--append-system-prompt`, `--tools`/`-t`, `--exclude-tools`/`-xt`, `--extension`/`-e`, `--skill`, `--prompt-template`, `--theme`, `--agent-dir`, `--session-dir`, `--tui-mode` (with their values) and `--no-tools`/`-nt`, `--no-builtin-tools`/`-nbt`, `--no-extensions`/`-ne`, `--no-mcp`, `--no-skills`/`-ns`, `--no-prompt-templates`/`-np`, `--no-themes`, `--no-context-files`/`-nc`, `--approve`/`-a`, `--no-approve`/`-na`, `--offline` and `--verbose`. Everything else is left out: what chose or named the session (`-c`, `-r`, `--session`, `--name`, ...), the first message and `@file` arguments, unknown flags and everything after `--`.
- The environment stays on disk while the session can come back: the file is deleted when you quit Pi (or `/new`, `/resume`, `/fork` replace the session), when the session is archived, and by the host agent's start-up sweep once nothing used it for 30 days. Without the file (a `pifi run` older than this, or after it is deleted), and for a session that must run with policies (which a Pi started from a terminal does not install), sending to a stopped session resumes it as an ordinary PiFi session, with policies.
- `/new`, `/resume` and `/fork` in it end the session it leaves and make the conversation it switches to a session of its own, on the same Pi and terminal, as in every held Pi ([above](#new-resume-and-fork)); the new session keeps local tool permissions and wakes from the same launch. In a terminal that sets `OSC7577_TOKEN`, `pifi run` registers `pifi tui <id>` for whichever session it currently runs.
- A host agent restart keeps it running, even before Pi has started, and the next agent adopts it again.
- To bring it up to date, PiFi reloads it when it can, or restarts it as it was launched (Restart in the web app). `pifi run` keeps showing it after a restart.
- It runs plain `pi` instead when there is no terminal, with `PIFI_RUN=0`, inside a PiFi session (`PIFI_INSIDE_SESSION=1`, which PiFi's extension sets for everything its Pi runs, so an agent's shell cannot start a session that looks started by hand), when no host agent runs on this machine (no `<state dir>/runtime`, or no live process in its `host.pid`; it says so), for Pi's own commands (`install`, `remove`, `uninstall`, `update`, `list`, `config`, `auth`, `mcp`), for `-p`/`--print`, `--mode`, `--export`, `--list-models`, `-h`, `-v` and `--no-session` before any `--` (after it, they are Pi's message), and when the holder does not start within 10 seconds or exits first (it says so).

### Enrolment (deprecated)

Enrolment is the older way, and the fallback for a Pi started without `pifi run`; it will be removed. Load PiFi's extension into every Pi on the machine with a one-line global extension:

```sh
echo "export { default } from \"$(pifi host pi-extension)\";" > ~/.pi/agent/extensions/pifi.js
```

An interactive Pi with a terminal then enrols with the host agent on that machine (the one whose state directory is `PIFI_STATE_DIR` or the default; set `PIFI_ENROLL_STATE_DIR` to pick another, such as a dev agent's). Within a few seconds it is a live session in the workspace containing its working directory. If that directory is in a worktree PiFi has not seen yet, it rescans the checkout and moves the session to that worktree. Pi that PiFi starts, print and RPC runs, `--no-session` and `PIFI_ENROLL=0` never enrol, and without a host agent nothing happens. In a Pi that PiFi starts, only the copy its holder loads (`PIFI_TERMINAL_EXTENSION`) runs, so a global shim of another version stays out of the way.

It records the herdr or tmux [client](clients.md) and pane it runs in: `herdr:<session>@<machine>` in herdr, `tmux:<session>@<machine>` in tmux (herdr wins when herdr runs inside tmux). The session keeps that place after you quit Pi, until PiFi starts it. In the web app, session details can show the reported client; the independent run-location filter can select a currently reported terminal regardless of grouping. Details says where it runs (Runs in), or after it stops where it last ran by hand; that remembered place is not a current terminal filter option. Missing client information does not establish who launched a session. A mirror in the same client opens no tab for it, and focusing its pane while you are attached counts as reading it.

The terminal stays yours:

- Web and phone can prompt, steer, queue, stop the current turn, change model and effort, and answer `select`, `confirm` and `input` questions (first answer wins). Pi's editor dialog is answered in the terminal only.
- Stop and archive never quit your Pi. Quitting it (or starting a new session in its pane) archives the session, except a worktree branch's primary. Closing its pane, a terminal that goes away, a reboot or a crash keeps it Current. Sending to a stopped session from PiFi resumes it as an ordinary PiFi session.
- On supported enrolled sessions, Rewind and Re-answer use Pi's conversation tree without restarting it. Send or clear any draft in the terminal first; PiFi refuses to rewind while the editor contains text. Older connectors need a reload or restart before these controls become available.
- There is no TUI relay: `pifi tui`, the web terminal and mirror tabs do not show it. Start Pi with [`pifi run`](#sessions-you-start-yourself) to have all of them.
- It has the `pifi_*` agent tools and receives messages and finish notifications like a session PiFi started. PiFi checks agent requests and applicable budgets, and agent requests that require approval wait for your answer in PiFi. It installs no tool policy hooks; ordinary tool permissions are local ([policies.md](policies.md#sessions-started-from-a-terminal)).
- Pi loads PiFi's extension when it starts. Supported stale terminal connectors, including enrolled sessions and PiFi-held terminals, reload automatically when safe: PiFi waits for idle, an empty draft, no dialogs or queued work and five seconds of terminal quiet. A pending update is silent; policy warnings remain independent. Native reload refreshes all Pi extensions, not just PiFi. Node keeps the modules Pi first loaded, so the extension hands over to a copy of the current build in `~/.cache/pifi/bridge/<fingerprint>` (or under `XDG_CACHE_HOME`). A legacy connector without the safe guard may need one manual reload; if automatic reload is unavailable or fails, the session offers **Reload Pi**, **Restart Pi**, or guidance to restart it in its own terminal. PiFi never automatically restarts the process.

## Limits

- Slash commands from PiFi clients run Pi's extension commands, prompt templates and skills. PiFi itself handles /model, /thinking, /compact, /name and /login (which signs in to a model provider on the session's host). Pi's other built-in commands (/tree, /settings, /logout, ...) work only in the terminal.
- "Clear queue" cannot clear Pi's own queue, and the queue shown in clients is reconstructed by the extension, so it can lag what Pi shows.
- `ctx.ui.custom()` interfaces show in the terminal; clients show "Waiting in the terminal" unless the extension also asks through PiFi's remote UI service (`pifi.remote-ui.v1` on `pi.events`), as pi-plan-mode, pi-ask-user-question and recent pi-tool-gate releases do. Then the question is a card too and the first complete answer wins. Tool-gate's follow-up message and rule-edit forms are web-only counterparts of fields in its native dialog.
- A `select` can name the option clients preselect with `{ initial: "<option>" }` in its dialog options (`ctx.ui.select` or the remote UI service's `select`), so an extension keeps its options in their natural order instead of moving the default to the top. Pi's own terminal select ignores it. Pi's RPC mode drops it from the request, so in RPC (headless) sessions PiFi's bridge extension reports it beside each select and the host attaches it.
- No retry notices, and no extension error diagnostics in clients: Pi does not expose those events to extensions.
- A message that is streaming while the host agent restarts can appear twice in clients.
- The systemd unit uses `KillMode=process`, so holders survive agent restarts on Linux too; reinstall the unit with `pifi host install-service` to pick it up. A host agent in a container loses its terminal sessions when the container is recreated.
- Holders and their logs live next to the host's bridge sockets (`<state dir>/runtime`, or `/tmp/pifi-<uid>` when that path is too long for a socket).
