# Sessions

A session is one persistent Pi conversation in a workspace, on a host. This page is about the session screen in the web app and on a phone: the conversation and its prompt box on the left, and the inspector, a set of tabs about the branch the session works on, on the right. [The model](model.md) explains how sessions, branches and scopes relate.

On a wide screen the session is one workspace: the conversation stays readable while what you inspect (a file, a diff, the steps of a run, an inspector tab) opens in the region beside it, and closing it returns you where you were. On a compact window or a phone one of them shows at a time, and Back returns to the conversation. The [specification](spec.md#the-workspace-contract) lists what each width keeps.

## The conversation

The transcript shows what Pi said and did: messages, the tools it ran (a command, a file it wrote with its diff), questions it asked and your answers. Long runs fold into one line ("Worked for 2 s, edited 1 file, ran 1 command") that opens to the steps.

- **Images** Pi reads or produces show in the transcript and open in a zoomable viewer in their own tab; on a phone the full-screen view turns with the device even when rotation is locked. The host keeps the image and serves it on request, and the coordinator caches it.
- **Questions and approvals** from Pi and its plugins are cards above the prompt box. Answer once, in any client: the same card shows the answer everywhere and the terminal dialog closes by itself. A plugin's [adapter](adapters.md) may draw its own form, panel or tool card instead of the plain dialog.
- **Tool rows** are drawn by the plugin that owns the tool when it ships an adapter ("Updated the checklist, 2/4"), and by PiFi otherwise. Codemode scripts and their live call list, MCP calls and `tool_search` have their own views, and so do PiFi's own agent tools ("Started a session on fix-login", "Messaged Fix login, awaiting its reply").
- **Sessions that start sessions.** A session an agent started with `pifi_start_session` shows **Started by** in its header (under the title on a phone), sits under its starter in the session list (marked `↳`), and carries the mark in a mirrored terminal client's tab. The starter's header says what it is **Waiting on**, and warns when a session it started, or one started by those, needs you. Its **Sessions** tab (in the inspector, or the phone's session panel) lists who started it and what it started. A reply that comes back to the starter is a card in its conversation: who replied and how the turn ended, what PiFi saw on the branch (uncommitted changes, commits, the pull request and its checks, the completion gate's result), then the reply itself. See [agent tools](policies.md#replies-that-come-back).
- **The conversation tree** (the icon beside the title) draws the session's branches of conversation as a graph, indenting only at forks.
- **Chat and Terminal** switch the center between this view and Pi's own TUI for the session ([terminal sessions](terminal-sessions.md)).

## The prompt box

The prompt box works like Pi's own, and follows the host's Pi keybindings ([keyboard shortcuts](keyboard-shortcuts.md#prompt-box)).

- **Steer or queue.** While Pi works, Enter steers the current turn; `Alt+Enter` queues the message as a follow-up, and `Alt+Up` takes queued messages back into the box. A failed send is a dismissable toast with Retry, and the box says why Pi cannot take messages when it cannot.
- **Slash commands.** `/` opens the picker of Pi's commands, skills and prompt templates, and any a plugin's adapter adds.
- **Model and effort.** The chips under the box change the model and the thinking effort; the ring shows context use, and opens to compact the conversation. On a phone effort and context open as half sheets.
- **Vim editing** is opt-in: Settings › This device › Composer › Vim editing is Follow Pi (on when the session's Pi edits with `pi-vim`), On or Off. Normal, Insert and Visual modes, a mode pill beside the box and a block cursor ([details](keyboard-shortcuts.md#vim-editing-in-the-prompt-box)).
- **Extension panels and trackers** from plugins sit in the row above the box: a tracker is a live summary ("Checklist 2/4, Attach the PDF"), and opening it shows the plugin's own state. They are ordered by the plugin's priority and scroll sideways on a phone.
- **The status footer** shows the model, effort, context use, the project and branch, an MCP chip when the session has MCP servers, and a notice when its Pi is older than PiFi's connector: reload it (the same Pi, the current PiFi build) or restart it (a new Pi process on the same conversation) from the notice.

## The inspector

Each tab belongs to the session's branch. `Alt+[` and `Alt+]` step between tabs, the arrows beside them go back and forward through the tabs, files, diffs and steps you looked at, and a collapsed inspector leaves its tabs as icons.

| Tab | What it shows |
|---|---|
| **Changes** | Files changed against the base branch, or only uncommitted ones, with line counts. Opening one shows its diff, with word-level changes, in the main pane, beside the chat. |
| **History** | A commit graph for this branch or all branches, with the uncommitted row above HEAD, and the branches of the project as chips. |
| **Files** | The workspace's file tree. **Name** goes to any file by parts of its path in any order (`retry src`), at a line with `retry.ts:40`; the empty field offers the files you opened last on this device. **Contents** searches what the files say, as literal text, and opens a match at its line. Filter to changed files, follow breadcrumbs, and see a file's history. Files open in the main pane with syntax highlighting. |
| **Details** | The session as a property grid: project, branch, path (both copyable), changed files, issue, host and its Pi version, the host's machine now (CPU, memory and the disk with PiFi's state, also in Settings › Hosts), the terminals it is viewed in (Viewed in), model, context use, profile, who controls it, active policies, and the pull request at a glance. |
| **PR** | Once the branch has a pull request: its state, status chips for review and merge, checks grouped by outcome, review threads grouped by file, and the actions that apply, such as a guarded squash merge. [GitHub](github.md) explains what it never does. |
| **MCP** | When the session's Pi has MCP servers: one list of servers that open to their tools, with health, a search, Reconnect, and Sign in for servers that need it. The inspector tab and the footer chip show the same state. |
| **Sessions** | When the session started other sessions, or was started by one: the starter, and each started session with its state, a peek at its latest output, whether its reply is awaited, and a box to answer or interrupt it without leaving. |
| **Plugin panels** | Any panel an adapter adds ("Checklist"), as its own tab. |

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

Under 768 px wide the app is a stack of screens under a floating tab bar that shows every tab's icon and label. Each tab keeps its place: tapping it returns to the screen you left it on, and tapping the current one goes to its root and then to the top. A session opens over the list, which stays where it was underneath, and the tab bar steps aside; the back button, or in the installed iOS app a swipe from the left edge, returns to it. The page's main action, such as New session, is the round button beside the tab bar. Menus open as bottom sheets. A diff under Changes is the same one as on a wide screen, with word-level changes, unchanged lines that open and your comments under their lines. Within a session, a switcher under the title (Chat, Changes, Files, PR, Details, and Sessions when the session has a family) is always visible and you can also swipe between its panes; the session's options and its facts are in Details. One-line notices drag sideways to dismiss. Installed to the Home Screen, the app picks up a new deploy when it resumes. The [iOS app](platforms.md) draws the tab bar, the session list and Attention natively and shows these same pages under its own bars.
