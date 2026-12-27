# Sessions

A session is a Pi conversation on one host. Open it from **Sessions** or choose a repository, checkout and worktree in **Projects**. The conversation opens first. **Changes** and **Tools** are one tap away. [The model](model.md) explains what survives closing a window and how sessions, branches and scopes relate.

Starting a session is explicit. A retry of the same submission from the same open launcher reuses its request ID, so a lost response does not start another Pi. The coordinator remembers the last 128 launch receipts for each device, not a second copy of the prompt. Editing your instructions or target makes a different request.

On a wide screen the session is one workspace: the views you inspect open in a sidebar on the right, several at once, while the conversation or an open file keeps the main area. Closing the sidebar keeps its setup for next time. On a compact window or a phone one of them shows at a time, and Back returns to the conversation. The [specification](spec.md#the-workspace-contract) lists what each width keeps.

## The conversation

The transcript shows what Pi said and did: messages, the tools it ran (a command, a file it wrote with its diff), questions it asked and your answers. Long runs fold into one line ("Worked for 2 s, edited 1 file, ran 1 command") that opens to the steps.

- **Images** Pi reads or produces show in the transcript and open in a zoomable viewer in their own tab; on a phone the full-screen view turns with the device even when rotation is locked. The host keeps the image and serves it on request, and the coordinator caches it.
- **Questions and approvals** take the place of the idle composer. **View conversation** puts the form away without answering or losing your draft; **Respond** brings it back. The terminal and web race to answer the same decision. A stale link never silently opens a newer question. Custom decisions need [portable controls](adapters.md#portable-dialogs).
- **Tool rows** are drawn by the plugin that owns the tool when it ships an adapter ("Updated the checklist, 2/4"), and by PiFi otherwise. Codemode scripts and their live call list, MCP calls and `tool_search` have their own views, and so do PiFi's own agent tools ("Started a session on fix-login", "Messaged Fix login, awaiting its reply").
- **Sessions that start sessions.** A session an agent started with `pifi_start_session` shows **Started by** in its header (under the title on a phone), sits under its starter in the session list (marked `↳`), and carries the mark in a mirrored terminal client's tab. The starter's header says what it is **Waiting on**, and warns when a session it started, or one started by those, needs you. **Tools → Sessions** lists who started it and what it started. A reply that comes back to the starter is a card in its conversation: who replied and how the turn ended, what PiFi saw on the branch (uncommitted changes, commits, the pull request and its checks, the completion gate's result), then the reply itself. See [agent tools](policies.md#replies-that-come-back).
- **The conversation tree** (the icon beside the title) draws the session's branches of conversation as a graph, indenting only at forks.
- **Chat and Terminal** switch the center between this view and Pi's own TUI for the session ([terminal sessions](terminal-sessions.md)).

## The prompt box

The prompt box works like Pi's own, and follows the host's Pi keybindings ([keyboard shortcuts](keyboard-shortcuts.md#prompt-box)).

- **Steer or queue.** While Pi works, a switch in the message box chooses between steering the current turn and queueing for after it. Moving it sends nothing. `Alt+Enter` queues the message as a follow-up, and `Alt+Up` takes queued messages back into the box. A failed send is a dismissable toast with Retry, and the box says why Pi cannot take messages when it cannot.
- **Slash commands.** `/` opens the picker of Pi's commands, skills and prompt templates, and any a plugin's adapter adds.
- **Model and effort.** Open **Tools → Model and context** to change your model, thinking level and context. The same controls appear in Activity above the input.
- **Vim editing** is opt-in: Settings › This device › Composer › Vim editing is Follow Pi (on when the session's Pi edits with `pi-vim`), On or Off. Normal, Insert and Visual modes, a mode pill beside the box and a block cursor ([details](keyboard-shortcuts.md#vim-editing-in-the-prompt-box)).
- **Extension panels and trackers** are available from Tools and Activity. They report live plugin state, not a second copy of the workflow.
- **Session status** shows where Pi is running. Reload refreshes the connector in the same process; restart starts a new process on the same conversation.

## The inspector

Open **Tools** for the views below. On a wide screen it is a sidebar: press a view to open or close it in place, open as many as you like, and drag the line under one to resize it (double-click puts it back). An open file takes the main area, with the chat one tab away, or stands beside the chat once you close the sidebar. On a narrower window the same list is a drawer, and a phone opens one view at a time. `Alt+[` and `Alt+]` open the previous and next view.

| Tab | What it shows |
|---|---|
| **Changes** | Files changed against the base branch, or only uncommitted ones, with line counts. Opening one shows its diff, with word-level changes, in the main pane, beside the chat. |
| **History** | A commit graph for this branch or all branches, with the uncommitted row above HEAD, and the branches of the project as chips. |
| **Files** | The workspace's file tree. **Name** goes to any file by parts of its path in any order (`retry src`), at a line with `retry.ts:40`; the empty field offers the files you opened last on this device. **Contents** searches what the files say, as literal text, and opens a match at its line. Filter to changed files, follow breadcrumbs, and see a file's history. Files open in the main pane with syntax highlighting. |
| **Details** | The session as a property grid: project, branch, path (both copyable), changed files, issue, host and its Pi version, the host's machine now (CPU, memory and the disk with PiFi's state, also in Settings › Hosts), the terminals it is viewed in (Viewed in), model, context use, profile, who controls it, active policies, and the pull request at a glance. |
| **PR** | Once the branch has a pull request: its state, status chips for review and merge, checks grouped by outcome, review threads grouped by file, and the actions that apply, such as a guarded squash merge. [GitHub](github.md) explains what it never does. |
| **MCP** | When the session's Pi has MCP servers: one list of servers that open to their tools, with health, a search, Reconnect, and Sign in for servers that need it. The indicator in Tools reflects the same state. |
| **Sessions** | When the session started other sessions, or was started by one: the starter, and each started session with its state, a peek at its latest output, whether its reply is awaited, and a box to answer or interrupt it without leaving. |
| **Plugin panels** | Open a live widget or panel from Tools, including ones supplied by your plugins. |

**Editing a file.** **Edit** in an open file turns it into a plain text editor, and **Save** (`Cmd+S`, or `Ctrl+S`) writes it on the host. Nothing is saved to the file by itself. Until you save, your edit is a draft in this browser: it survives closing the tab and restarting the browser, waits under **Unsaved drafts** in Files, and is deleted when you save, discard or sign out. If the browser cannot store it, PiFi says so and keeps the tab open.

A save names the version you started from. When Pi or anything else changed the file since, PiFi writes nothing and shows both versions, for you to copy what you need and reload; there is no overwrite. When the host's answer is lost, PiFi reads the file to find out what happened instead of writing again. A program that writes at the very moment of a save can still lose its change: PiFi checks right before it replaces the file, but other programs do not wait for it.

You can edit existing UTF-8 text files up to 1 MB that belong to the host's user. Line endings, a byte order mark and permissions stay as they were. Files with mixed line endings, symbolic links, hard links, `.git` and files of a nested checkout are read-only here, and new files are Pi's or your editor's to make.

**Quick Actions**, in Details and the session's menu, run the commands that the host's owner named for this project in this worktree, after you confirm exactly what runs and where. [Configuration](configuration.md#quick-actions) says how to name them.

Content search runs [ripgrep](https://github.com/BurntSushi/ripgrep) on the session's host, only while you type. It reads tracked and new files up to 1 MB, never what git ignores, hidden files or other worktrees, and stops at 200 lines or 5 seconds, saying so. Nothing is indexed or kept, and what you search for is not logged. A host connected over plain HTTP does not offer it.

## Signing in to a model provider

A host needs a model login before Pi can answer. Besides signing in on the host, you can do it from the web app: Settings › Hosts › the host › **Sign in to a model provider**. The host runs Pi's own sign-in, PiFi relays the steps (open the provider's page, paste back the address your browser lands on, or an API key), and the credential stays on the host. The coordinator never stores it.

## Per-project Pi settings

Settings › Projects › a project › Pi settings compares each host's per-project Pi plugin settings file by file, and copies one between hosts only when you ask. Hosts own these files; PiFi reports hashes, not contents, until you copy ([compatibility](compatibility.md)).

## Reload and restart

- **Reload** asks the live Pi to reload its extensions and the PiFi connector. The conversation and the terminal draft survive. A Pi you started from the web can be reloaded from the web.
- **Restart** replaces the Pi process, resuming the same conversation, never a silent new one.
- Sending to an archived session unarchives it.

## On a phone

On a phone, **Sessions**, **Projects** and **More** are the roots. The list remembers your position. Opening a conversation, file or review gives it the width of the screen; use Back to return. Changes keeps the same word-level diffs and line comments as desktop. Open Tools for additional views and plugin commands. To receive [push notifications](notifications.md) on iPhone, install the site to the Home Screen. The [iOS wrapper](platforms.md) does not receive push.
