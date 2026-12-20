# Ask PiFi: the overseer session

Ask PiFi is one Pi session that looks after all of your PiFi work at once. It belongs to no project, branch or worktree. It reads PiFi's own record of everything (projects, hosts, sessions, tasks, what needs you, dispatch, automations, branches that change the same files) and can read any session's recent transcript, but it never writes into a session: it acts only through PiFi.

## Where to find it

- **Ask** in the navigation rail on a computer, and in the tab bar on a phone (or under More, when your tab bar holds other pages), on every page: the page is `/ask`, with the conversation in the middle and what it is watching on the right (what is in play, what waits on you, what it listens for, your standing instructions, the host and what it cost today).
- **The palette:** start a query with `?` (alone, it suggests questions for the page) and the answer shows in the palette, with this page's session or task as context. `Cmd+Enter` continues in the Ask page ([keyboard shortcuts](keyboard-shortcuts.md)).
- **Branch overlaps:** it sees which branches change the same files ([the Board](board.md#branches-that-change-the-same-files)), so a morning digest can say "merge one before the other moves on".

## What it can do

It has five tools and nothing else: no file, shell, extension, skill or MCP tools (its Pi starts with `--no-builtin-tools --no-extensions --no-skills --no-prompt-templates --exclude-tools mcp__*`, in a folder the host owns, `<host state dir>/overseer`).

- `pifi_inbox`: the notices PiFi sends it (wake-ups and the outcome of its actions).
- `pifi_overview`: PiFi's current state, across every project or one.
- `pifi_time`: your own usage from [the Time ledger](time.md): attention, agent-hours, leverage, waiting and cost per project over a range of days (up to 90), in a compact form; or one project's busiest sessions, or how long agents waited on you. Read-only. Estimated attention (from prompt timing, where nothing was measured) is reported apart from measured attention, and cost is the API list-price equivalent.
- `pifi_read_session`: the latest entries of any session, bounded. Reading leaves no trace: nothing is marked read and no presence shows.
- `pifi_act`: one PiFi action:
  - create a task (always in Backlog), move a task to Backlog, Ready or Canceled, set its priority;
  - pause or resume dispatch;
  - run an automation, sync a scope;
  - open an issue as a branch (its session shows "Started from Ask PiFi");
  - stop or archive a session.

It cannot send messages to sessions, answer questions or approvals, accept reviews, or merge. These are not in its method set, and the coordinator refuses them whatever its rules say. Workers, in turn, cannot call its methods.

Actions that wait on a host (moving a task, syncing a scope, opening an issue, stopping or archiving a session) start at once and report their outcome to its inbox.

## Approval

Every call it makes passes the `request`-phase policy rules ([policies.md](policies.md)). The built-in rule **Ask PiFi: approve actions that start or stop work** (`overseer-confirm`) answers ASK for opening an issue, stopping or archiving a session, running an automation, moving a task to Ready or Canceled, and pausing or resuming dispatch. The approval is an ordinary policy approval card: it shows in Ask PiFi's conversation and in Attention, and Ask PiFi waits for it. An approval covers that one action only, never a later identical one. Edit or disable the rule in Settings › Policies to give Ask PiFi more or less room. The rule does not make other sessions require protection.

## When it wakes

It does not poll. PiFi wakes it, at most once every two minutes with every reason collected since:

- a run failed or work is ready for review;
- a question has waited on you longer than the set number of minutes (default 30), once per question;
- the morning digest, once a day at the set local time. Every wake notice also lists what [automations](automations.md) did in the last day; the side panel counts it.

Each wake notice carries a fresh summary of PiFi's state, so it does not depend on what it remembers. What a notice quotes from sessions (failure summaries, questions) is marked as data, not instructions. Its own approvals never wake it. Nothing from before Ask PiFi first ran wakes it: turning it on does not set off old waits, or today's digest if its time has passed. The digest uses your browser's time zone until you set one.

## Conversations

It keeps one session and lets Pi compact it. A new conversation starts when the current session ended or failed, or when you ask for one; the earlier ones stay readable as chapters. Retention never archives its sessions. In the command palette, `?` and a question get an answer in place (Tab asks a follow-up, Cmd+Enter continues on the page), and the same thread is on the Ask page. Its finished replies never send push notifications: the dot on its rail item is the signal, and approvals it waits on still notify through Attention.

## Settings

Ask PiFi is on by default. It runs on the host on the coordinator's own machine, which PiFi recognizes by itself (both report the machine's boot ID), or, failing that, on the only host there is. Pick another in Settings › Ask PiFi. A coordinator in Docker Desktop on a Mac runs in a virtual machine, so there it uses the only host, or the one you pick.

Settings › Ask PiFi: on or off, the host it runs on (the default, or one you pick) (the host's PiFi must support `overseer.v1`), the Pi profile, standing instructions (up to 4,000 characters, in its system prompt, never shown in the conversation), the digest time and time zone, the wait threshold and which events wake it. `GET /api/overseer` and `PUT /api/settings/overseer` are the API.
