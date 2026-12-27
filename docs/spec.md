# Pi Workspace: V1 Product and Implementation Specification

## 1. Product contract

Build a self-hosted Pi metaharness that combines interactive coding, remote execution, plugin interfaces, and scheduled background work.

One persistent session must be accessible from terminal, desktop web, and mobile PWA. A task card, notification, and conversation must reference the same work.

The normal journey is **find work, open the exact session, see what changed, act, go back**. Three targets are fixed:

1. A push takes **one tap to the exact actionable request**, not a session list.
2. From Sessions, **one tap opens a session**, including a waiting child.
3. From an existing worktree, **one tap opens its primary session**. New session is a separate action.

No routine action requires knowing a command. Navigation, command search and push agree on the same IDs and never guess from titles.

The acceptance journeys:

> Start `pi` in a worktree on the Mac. A gate asks about a change. On the phone the first row is the actual question, with its repository, branch and machine. Tapping the notification opens the command, scope and choices. Block it with a note: the prompt disappears on the Mac, the phone confirms the outcome, and the reply streams into the same conversation. Back returns to the same place, with the NUC's work still visible.

> Create a task on the phone. The coordinator dispatches it to a host, creates a repo-local worktree, and starts Pi with extensions. A plugin asks a question. Answer on desktop; all clients reflect the answer. Attach from terminal, take over, then return the session to automation. The task finishes into Review. A notification opens the result. Restarting the coordinator never duplicates the run.

Design and test against a Mac and a NUC holding the same repository, similarly named branches, an offline host, a busy parent, a waiting child, an unanswered plan and a dirty checkout. Empty-state screenshots are not acceptance evidence. The words for work, place and view are in [the model](model.md).

This is an implementation specification, not a mockup brief. Build real persistence, execution, synchronization, and failure handling.

## 2. Inspiration map and boundaries

Sources establish precedents. Requirements below define this product's behavior. Do not assume a source implements features beyond what is specifically identified.

Before implementation, record the source revision or documentation access date used. Do not depend blindly on moving upstream branches.

| Source                                                                                                                       | Specific precedent                                                                                       | Adopt in this product                                                                  | Deliberate boundary                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [Pi Agent Dashboard integration](https://github.com/BlackBeltTechnology/pi-flows/blob/develop/docs/dashboard-integration.md) | Server-owned plugin state and serialized `IntentNode` UI trees                                           | Server-authoritative adapter state; portable components rendered on all clients        | Do not assume arbitrary terminal UI is automatically convertible                          |
| [Paseo provider contract](https://github.com/getpaseo/paseo/blob/main/docs/providers.md)                                     | Pi process-backed RPC; bridging select/input/editor/confirm; native session imports                      | Explicit runtime capabilities, supported interaction bridging, native session identity | Build a Pi-focused integration rather than copying a multi-provider abstraction wholesale |
| [Paseo orchestration](https://paseo.sh/docs/orchestration)                                                                   | Agents managed by ID, remote hosts, profiles, fresh scheduled sessions, continuing heartbeats            | Stable session addressing; distinguish new scheduled work from continuation            | Do not expose every orchestration capability as unconstrained agent authority             |
| [Paradev tasks](https://docs.paradev.com/tasks)                                                                              | Task management connected to agent workspaces                                                            | Tasks launch or reference ordinary coding workspaces                                   | A board is a view of task state, not the execution engine                                 |
| [Paradev automations](https://docs.paradev.com/automations)                                                                  | Schedule/event-triggered runs produce live workspaces users can continue                                 | Automated and interactive work use the same workspace/session model                    | V1 supports simple rules, not a broad external integration marketplace                    |
| [OpenChamber](https://github.com/openchamber/openchamber)                                                                    | Cross-device projects/sessions, review, server-side goals, scheduling                                    | Coding view with conversation and changes; reconnectable work; bounded continuation    | Multi-model races, Fusion, and browser-design tools are deferred                          |
| [OpenChamber goals](https://github.com/openchamber/openchamber/blob/main/packages/docs/content/docs/session-goals.mdx)       | Goal execution continues server-side and has pause/resume and limits                                     | Explicit continuation policy, visible budget, takeover distinct from stop              | An agent/auditor claim is not sufficient proof that a task passed acceptance              |
| [Orca mobile](https://www.onorca.dev/docs/mobile)                                                                            | Structured mobile chat, questions, files, source control, workspace/agent creation                       | Mobile is an actionable coding surface, including review                               | Raw terminal emulation is not the primary phone experience                                |
| [Omnigent mobile](https://omnigent.ai/docs/interact/mobile)                                                                  | Terminal/browser/phone access to shared sessions and a configured server                                 | Device-independent session access and central discovery                                | No requirement to adopt its agent runtime or policy system                                |
| [Pi plugin suite](https://github.com/justmytwospence/pi-plugins)                                                             | Existing questions, planning, tool gates, subagents, background work, review and terminal customizations | Real compatibility fixtures and prioritized adapter coverage                           | No blanket compatibility claim without testing                                            |
| Agent host containers (common self-hosting practice) | Execution against actual host development environments | Native host agents with local credentials/configuration | Coordinator containers do not need the host home or Docker socket |
| Repository-contained worktree convention                                        | Repo-contained worktrees and coexistence with other tools                                                | `<repo>/.worktrees/<branch-slug>` plus discovery                                       | No central hidden worktree directory                                                      |
| [Web Notifications API](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerRegistration/showNotification)         | Tags and notification click handling                                                                     | Session-keyed notification replacement and deep links                                  | OS delivery and removal remain best effort                                                |
| [WebKit Web Push](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)                                    | Home Screen PWA push and user permission                                                                 | Explicit mobile notification onboarding                                                | No guaranteed silent background processing                                                |
| [Pi Durable](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md)                                      | Separate durable task/extension architecture                                                             | Reserve room for a future runtime implementation                                       | No v1 integration or ordinary-plugin compatibility promise                                |

Herdr supplies the workflow concept of repository/worktree grouping and persistent session navigation. Treat that as an owner requirement, not an assertion about Herdr's internal architecture.

Vibe Kanban is a historical board-oriented precedent, not a deployment dependency. Its [shutdown announcement](https://vibekanban.com/blog/shutdown) makes lifecycle ownership particularly relevant.

## 3. Scope and fixed decisions

### Required

- Standalone and hub-connected operation.
- Native macOS/Linux host agents.
- Docker Compose coordinator.
- Responsive web/PWA, terminal client, scriptable CLI.
- An iOS app over the web core ([platforms.md](platforms.md)).
- Single sign-on and passkey sign-in, browser-approved terminals, device revocation.
- Remote headless execution.
- Repo-local worktrees and discovery.
- Persistent Pi conversations.
- Plugin- and user-provided adapters.
- Tasks, dependencies, scheduling, webhooks, bounded continuation.
- Kanban, coding, attention, queue, and automation views.
- Coordinated notifications.
- Human takeover and return to automation.
- Backup, restore, diagnostics, migrations.

### Assumptions

- Single owner, multiple trusted devices and hosts.
- Pi is the harness; do not build another agent loop.
- One Pi process owns each live session, run by PiFi: in a terminal holder (including a Pi the user starts with `pifi run`) or headless.
- The terminal interface is a new client of the managed session. Stock Pi TUI preservation is not required.
- Arbitrary Pi terminal widgets need adapters.
- Import inactive existing Pi sessions. A running Pi is adopted only when `pifi run` started it in a PiFi terminal holder; other processes are never attached to.
- Viewing can move across devices; execution stays on its host.
- Closing clients never stops execution.

### Deferred

Android app, push in the iOS app, public relay service, other harnesses, Pi Durable, team permissions, live host migration, arbitrary workflow graphs, browser automation, multi-model races, full IDE editing, and automatic Git merging/deployment.

## 4. Architecture and implementation stack

Use a TypeScript monorepo:

- Node.js supported LTS.
- Fastify HTTP/WebSocket services.
- SQLite WAL with explicit migrations.
- React web client.
- Maintained terminal UI library.
- Shared runtime-validated protocol schemas.
- Standards-based Web Push.
- Vitest and Playwright.

Suggested packages:

- `coordinator`
- `host-agent`
- `web`
- `terminal`
- `cli`
- `protocol`
- `pi-runtime`
- `adapter-sdk`
- `adapter-examples`
- `test-fixtures`

### Coordinator

Owns identities, host/project directory, tasks, scheduling, dispatch, attention, presence, push subscriptions, and client synchronization.

### Host agent

Owns Pi processes, native session handles, repositories, worktrees, local credentials, command receipts, and an event outbox.

Hosts connect outbound to the coordinator.

### Deployment

Standalone runs a coordinator and local host agent; remote hosts may register.

Hub-connected runs the coordinator in Compose with persistent storage; native host agents register with it.

Both use identical protocols and schemas. Schedules execute in standalone mode while its coordinator is awake.

Support direct HTTPS over LAN/VPN/reverse proxy. Supply Traefik-compatible deployment guidance. QR enrollment does not provide network connectivity.

The coordinator needs neither the host home mount nor Docker socket.

## 5. Data model and authority

| Entity         | Essential fields                                                               |
| -------------- | ------------------------------------------------------------------------------ |
| Project        | ID, name, repository identity, profiles, workspace/concurrency defaults        |
| Checkout       | Project, host, absolute clone path, Git common-directory identity              |
| Workspace      | Checkout, path, branch/base, managed/discovered provenance, Git state          |
| Session        | Native handle, host/workspace, profile snapshot, runtime state, linked run     |
| Task           | Objective, acceptance criteria, project, dependencies, priority, state, policy |
| Run            | Task/session, dispatch key, attempt, limits, control revision, outcome         |
| Automation     | Trigger, filters, task template, grouping/overlap/missed-run policy            |
| Scope          | Name, mode, projects, pins, and optionally a GitHub source: GitHub connection, owner, repositories, optional board, follow mode, backlog columns, write-back; its tracked issues link to branches |
| Tracked issue  | Scope, issue, project, priority, parent and sub-issue count, linked branches, branch and workspace worked on, pull request, board column |
| Interaction    | Session, ID/revision, payload, allowed responses, resolution                   |
| Attention item | Session/task, reason, severity, acknowledgment                                 |
| Device         | Identity, credentials, presence, push subscription, revocation                 |
| Client         | herdr/tmux session id (or another client module's), device, optional host, recorded binding (none, all, scope), shown sessions, last report |

A branch (project + branch name) is derived from workspaces, sessions and tracked issues and never stored; a session may be its branch's chosen primary ([model.md](model.md)).

Coordinator owns task/automation decisions. Host owns process state and filesystem truth. Pi owns native conversation history. Coordinator caches presentation history.

Use stable IDs, versioned events, sequence numbers, and idempotency keys.

Hosts persist important events before sending. Clients reconnect with a cursor; server returns missed events or a snapshot plus subsequent events.

Do not order events solely by timestamps.

## 6. Runtime behavior

Runtime states:

`starting`, `idle`, `running`, `waiting_input`, `interrupted`, `failed`, `stopped`.

Connectivity is separate:

`connected`, `reconnecting`, `unreachable`.

Required operations: create, attach, detach, prompt, supported steering, queue follow-up, answer, abort, resume, archive, import inactive session.

All client commands are serialized by the host.

Interaction answers atomically match ID and revision. A second answer returns "Already answered" and the accepted result.

Drafts are device-local and session-keyed.

Unexpected runtime exit preserves the native handle and marks interruption. Resumption must retain identity; failure must never silently create a new session.

Do not automatically replay uncertain side effects after crashes.

### Upstream compatibility gate

Before building the full UI:

1. Inspect current Pi APIs.
2. Pin a tested version range.
3. Implement real question/answer, abort, resume, and reconnect tests.
4. Record supported capabilities.
5. Expose unsupported capabilities honestly.

Never invent Pi RPC methods.

## 7. Adapter contract

Resolution precedence:

1. Project override.
2. Owner override.
3. Plugin-provided adapter.
4. Generic renderer.

Manifest includes ID/version, target extension/version range, protocol version, server entry, optional custom web renderer, and capabilities.

Adapters support tool cards, forms, panels, commands, progress, subagent links, semantic attention, persistent state, and validated actions.

Portable components:

- Text/markdown/code/diff.
- Lists/tables.
- Select/multiselect.
- Text/multiline input.
- Confirmation/form.
- Actions.
- Progress.
- Sections/tabs.
- File/session references.
- Contract v2: checklist, facts, rows, badge, sections that start closed, and http(s) links.

Contract v2 ([adapters.md](adapters.md#contract-v2)) adds, without changing version 1: a tool view (the verb, target, counts and detail of a tool call's one-line row, or hiding it), trackers above the input and a badge on the navigator row, and a dialog's kind (question, approval or plan). Host and coordinator, and coordinator and client, negotiate it; anything that did not gets the same data in its version 1 shape.

State remains server-authoritative.

Custom web renderers use isolated frames and a restricted message bridge without application credentials. Server adapter code is trusted installed code, not sandboxed code.

Unknown tools show generic arguments/output/status.

Unsupported interaction displays a compatibility error and available alternatives. Never auto-approve or silently drop it.

Ship real compatibility tests for representative structured questions, approval gates, persistent panels, and subagent events. Record precise tested plugin versions.

## 8. Workspaces

Managed worktrees use:

`<repo>/.worktrees/<branch-slug>`

Discover external worktrees through machine-readable Git output.

Validate paths, branch names, collisions, repository identity, and common-directory ownership.

Default to one writer per workspace; allow explicit shared use.

Show branch/base, dirty state, active sessions, linked tasks, and setup status.

Setup hooks stream output and surface failure.

A `.worktreeinclude` file at the repository root (gitignore syntax) lists ignored files, such as `.env`, to copy into each new managed worktree. Only files that match and that Git already ignores are copied; existing files are kept, and a copy failure removes the new worktree.

Finishing a session never deletes its workspace. Worktrees whose branch landed can be removed (clean, HEAD unchanged, no running session, ten minutes after landing): a setting for every project, which each project follows, always applies or opts out of; see [scopes.md](scopes.md).

Removal checks active sessions, dirty files, and unmerged changes. Destructive overrides are explicit.

No implicit manipulation of unrelated Compose projects.

## 9. Task and automation semantics

Task states:

`Backlog → Ready → In progress → Review → Done`

Also support Canceled. Blocked is an additional condition with a reason.

Moving to Ready authorizes dispatch if project automation is enabled.

A completed agent turn does not complete the task. Default successful outcome is Review.

### Eligibility

Require satisfied dependencies, available host, capacity, workspace access, valid configuration, and no existing dispatch.

Detect dependency cycles.

Persist dispatch before contacting host. Host persists the dispatch key and reuses the same execution for duplicate requests.

Reconcile uncertain launches before retrying. Never fail over an unreachable run automatically.

### Triggers

Manual, one-time timestamp, timezone-aware cron, authenticated webhook, dependency completion.

Persist occurrence IDs to prevent duplicate schedule execution.

Missed-run policies: skip or run once on return.

Overlap policies: skip, queue one pending occurrence, or append to existing tracked work.

### Items

An automation that changes its target, source, recipe, delivery or limits works through items instead of one task per firing: each item has a stable key, runs as its own task on its own branch, and goes as far as the lower of the automation's request and the project's Unattended work setting. PiFi, not the agent, pushes and opens pull requests, keeps published work up to date with its base, and asks before a step through a decision request when told to. See [automations.md](automations.md).

### Automation modes

- Fresh task/run.
- Continue task selected by explicit grouping key.
- Watch with attention only on relevant changes.

Routine recurring successes stay in automation history rather than flooding the board.

### Limits

Separate infrastructure retries, agent continuation, and new attempts after feedback.

Continuation defaults off. When enabled, require objective, maximum continuations, and elapsed-time limit. Enforce supported token/cost limits and disclose unavailable accounting.

Acceptance may require configured checks or human review.

### Takeover

Join observes and permits input.

Take over suspends automatic continuations, retries, and successor launches.

Return to automation explicitly restores policy.

Stop aborts current execution.

Takeover increments a control revision checked before automated commands. Detach does not resume automation.

## 10. Web application design system

These are binding product decisions, not copied upstream layouts.

### Responsive behavior

- Desktop: at least 1200 CSS pixels.
- Compact/tablet: 768–1199.
- Mobile: below 768.
- A phone on its side (a touch screen turned to landscape whose short side is at most 540: never a tablet whose keyboard shrinks the page, a phone held upright or a short desktop window) gets the compact layout with its height kept for content, following iOS at compact height: the rail keeps clear of the sensor housing and the content of the other side's safe area (iOS reports both, as the housing may be on either side; the inset replaces their own margin instead of adding to it), controls stay clear of the home indicator, and the rail scrolls when its items do not fit. Page titles are inline (17 px). The session list keeps its search behind a button and its filters on one row. The composer puts its buttons beside the text, keeps the rows above and below it to one row each and grows to a quarter of the height at most; while the keyboard is up for the composer, the session header and those rows step aside so the conversation keeps a few lines (a search inside one of their popovers keeps them). Popovers there are fixed to the viewport, so a row that scrolls sideways never clips them.
- Verify at 1440×900, 1024×768, 852×393, 390×844, and 360×740.

Support light and dark with restrained surfaces, clear borders, readable text, and no decorative dashboard charts. Settings > This device > Display chooses the appearance (System, Light or Dark) and a light and a dark theme: PiFi (the default), Solarized, GitHub, Catppuccin, Gruvbox and Rosé Pine in light; PiFi, Solarized, GitHub, Catppuccin, Gruvbox, Nord, Dracula, Tokyo Night and One Dark in dark. Every theme keeps text at WCAG AA contrast; code highlighting follows the theme, and the terminal uses the dark theme.

### Platforms

Desktop web, mobile web, the installed web app and the iOS app share one web core and one design system. [platforms.md](platforms.md) is the contract: layout follows width (the breakpoints above), affordances follow input capability (`pointer-coarse`, `pointer-fine`, hover), and only `native.ts` knows the platform (`data-platform` is `web`, `ios` or `android`; `data-shell` is `browser`, `pwa` or `native`; both are truthful). Every phone browser and the PWA get one PiFi phone look. The shared primitives (`Dialog`, `Sheet`, `Menu`, `Screen`, `List`) adapt to the width themselves. A capability exists on every surface that can support it. The installed iPhone web app, with Web Push, is the primary phone target; the iOS app stays compatible and receives no push.

### Typography and density

Interface text (navigation, headings, labels, controls, your own messages) uses the system sans. Reading text (Pi's replies, plans, task objectives, issue and pull request bodies, Markdown previews) uses Source Serif 4 with sans headings, mono code and sans tables. Headings are balanced and paragraphs avoid orphans; reading text keeps a 60-80 character measure where the layout allows; tables use tabular figures.

Type is set in roles, not sizes: large title, title, headline, body, callout, subhead, footnote and caption, defined with the radii, control heights and motion in one token file (`tokens.css`). Wide layouts keep their sizes (22, 16, 15, 14, 14, 13, 12 and 11 px). Below 768 px the roles grow (34, 17, 17, 17, 16, 15, 13 and 11 px), controls become capsules 44 px tall, cards, groups and sheets take larger radii, and bars are translucent glass; the legacy `text-xs` to `text-2xl` and `rounded-md` to `rounded-2xl` scales follow the phone values so existing screens scale with them. Session rows are flat rows parted by rules at every width, and sheets sit edge to edge on the screen's bottom edge.

Settings > This device > Display > Density offers Compact, Standard and Comfortable, and decides how much each list item and transcript entry shows. Unset, it is Compact at phone widths and Standard elsewhere. Compact keeps session rows to two lines and cards to their essentials; Standard adds each session's latest reply and the cards' details; Comfortable adds the run location, issues, two-line previews and task objectives. In conversations it sets reading-text size and leading (15/1.5, 16/1.6, 17/1.65 px) and the space between entries; Comfortable also shows every message's time and the last lines of a finished command. Touch screens keep 44x44 targets at every density. With "Use a roomier layout when everything fits" (on by default) the session list and both boards use the roomiest density at or above the setting whose content still fits without scrolling (a board only when every column fits), and return toward the setting, animated, as they fill up; they change only after a moment without touching, scrolling or typing, and not while a search has text. Conversations always follow the setting.

Use text plus icons for status and urgency. Never rely on color alone.

Every everyday and secondary view shares one quiet list and detail language: flat rows parted by dividers and whitespace rather than tiles inside cards, one selected-row tint, one accent for the current primary action. Use the existing theme variables, role sizes, safe areas, `.tap` and reduced-motion behavior ([platforms.md](platforms.md#input)). Do not add floating corner buttons, permanent inspector strips, repeated badges, rows that animate into a new order under a finger, hover-only controls or separate desktop and phone preference matrices. Themes and accessibility settings stay.

On desktop and compact widths, pages sit on an inset canvas: the rail and the session navigator are on the background, and the page is a rounded, bordered surface sheet.

Toolbar selects are chips that read `Label: value`; the picker stays the native one.

Touch targets: at least 44×44 CSS pixels. Respect safe areas and on-screen keyboards.

Touch gestures (phone): gestures are shortcuts for controls that are also on screen, never the only way to do something. Long-press opens an item's actions (session rows, Board and task cards, your own messages); the item sinks or highlights while held, and no text selection starts. Menus open as bottom action sheets: grouped cards, settings as switches, destructive actions last, a Cancel button, drag down to close. A session row swipes left to reveal More and Archive (Stop while it runs; a long swipe runs the outer one, and Archive offers Undo) and right to reveal Rename (and Clear when it needs input). An attention item swipes right to open its session and left to clear or dismiss it. The Board and Tasks lists swipe sideways between columns, empty ones included, and the tab underline (or a segmented control's selection) follows the finger. Swiping from the left edge goes back one screen where the system has no back gesture of its own (the installed iOS web app; Safari and the iOS app have theirs): the screen moves with the finger and the one beneath it, the real previous screen, slides out from under it. Tapping the current bottom tab returns to the tab's first screen, and tapping it there scrolls to the top. Haptics confirm a committed swipe, a tab change or a sent message where the device has them (the system's feedback in the iOS app).

Use consistent terminology: task, run, session, workspace, host.

### Navigation

Two places for work: **Sessions** and **Projects**. The rest is listed beside them on a wide rail, and under **More** on a phone. The layout is fixed; there is no per-device navigation editor, and an order or bar size stored by an older version is ignored, not deleted.

- Desktop and compact widths: a narrow rail with every destination, labeled: Sessions, Projects, Activity, Board, Automations, Tasks, Queue, Time and Settings. It has no More and does not expand; in a low window it scrolls. The Activity badge counts only what no session row already counts.
- Phone: a floating bottom bar with labeled Sessions, Projects and More, shown at their roots only. A screen's main action (New session, New task, New automation) is a round accent button beside the bar, or in the navigation bar when the bar is hidden.
- The phone's More groups **Activity & review** (Activity, Board), **Automation** (Automations, Tasks, Queue) and **Manage** (Time, Settings, Notifications). Devices, hosts, policies and diagnostics stay under Settings. Activity is the page at `/attention`.
- [Ask PiFi](overseer.md) has no default entry: no rail item, tab, corner button, palette row or background model call. It is off unless configured. `/ask` and its settings stay addressable, and an enabled instance keeps a row on the phone's More and in Settings, so it is never an invisible running service.

Each tab keeps its place: tapping it returns to the screen it was left on. Back returns to the list actually left, with its scroll position and filter. Only Sessions and Projects are preloaded. Hide the bottom bar while composing with the keyboard; preserve access through Back and header controls.

Canonical routes:

- `/code` and `/code/:sessionId`
- `/projects`, `/projects/:projectId` and `/projects/:projectId/worktrees/:workspaceId`
- `/board`
- `/tasks`
- `/tasks/:taskId`
- `/attention`
- `/queue`
- `/automations/activity`
- `/automations/:automationId`

A request is addressed with `?interaction=` on the session route, and `?tab=` opens supporting material. Deep links survive authentication and reconnect.

## 11. Desktop coding view

### The workspace contract

Every surface serves the same five intents. The layout differs by width; the invariants do not.

| Intent | Wide | Compact, phone and native | Invariant |
|---|---|---|---|
| Find or start work | The session list or project list beside what it opens. New and search remain available at the list. | The list first; New session as a sheet; the palette. | One row per session, filters and keyboard paths stay, launch checks the chosen project, host, directory and policy. Selecting never creates a session. |
| Follow work | The conversation gets the remaining space. Host, branch, control and blocking state are always discoverable; low-frequency actions are under Tools. | One content surface, no extra global bars. | The same conversation, draft, selection, read semantics and real terminal. |
| Inspect a result | File, diff, run detail and tool views share one secondary region beside the conversation, which stays readable. Maximize still fills the space. Back and Forward step through what was shown, apart from the browser's history and the session's. | One secondary view at a time, as a drawer, sheet or page; Back returns to its origin. Phone review and image tools stay. | No duplicate readers that act, no second transcript, no pending request hidden. |
| Deal with an interruption | The waiting row and the notification open the session at its exact request; Activity links to the same place. | A full-height reader when the request is long. | Answered in one place, once. Never change scope, pick another request or send a draft by navigating. |
| Manage the system | Activity, Board, Tasks, Queue, Automations, Time and Settings keep a page of their own on the rail. | More and native pushes. | No action becomes keyboard-only; every earlier deep link still works. |

Ownership: the coordinator owns sessions, tasks and attention; the web app owns only where things are shown (which view is focused, which document is open), per session and in memory, never in history entries or storage beyond the existing per-device preferences. Only the conversation in the foreground counts as viewed.

### Layout

One canvas after the global rail: regions set apart by hairline rules (the splitters), not cards.

1. Session list: 320 pixels, resizable.
2. Conversation: flexible.
3. Sidebar: opened only on intent, from Tools or Changes. It works like the session list on the left: one searchable flat list in which Files, Changes and any other view open in place, several at once, each with its own height and scrolling. It keeps what was open per session, and stays while the conversation or a document has the main area.
4. A document or a run's steps: beside the conversation when both fit; in the conversation's place, behind its tab, while the sidebar is open.

Lists here are flat at both edges: rows parted by one rule, the selected one a square tint from edge to edge. No cards, frames or colored edge stripes.

Compact widths show the list and the conversation, with supporting material in a drawer. A phone is a stack: list, session, supporting page. Never split when the remaining width cannot fit. There is one composer and one transcript subscription for the foreground session. Resizing, rotating, going back or an interrupted navigation loses no text, attachment, scroll position, selection, file draft or review note.

A file or diff opened from a tool view, the commit view or a transcript link opens beside the conversation when there is room for both (the secondary region widens to the document pane, 360–1200, default 640). Without room (compact, a phone on its side), it takes the conversation's place as a tab beside a Chat (or Terminal) tab (see [Viewer](#viewer)). Document in main pane, in the viewer's tab strip, keeps that older placement on wide screens too. Maximize hides the list and the secondary region, for the session that asked only.

### Navigator

The Sessions list. At the top: the Sessions title, one menu for host and scope, Search and New session. Below it: **Needs you**, **Working**, **Recent**; a heading with no rows is not drawn. There is no wall of counters.

Each session has one row, including separate sessions on one branch or on different hosts (see [model.md](model.md)). Branches without sessions are in Projects and on the Board, not in this list. The overseer session is not listed.

- A waiting row leads with the **actual question**, not a status word, and underneath says which session, repository, branch and machine. A question or failure shows at every density; ordinary reply previews from Standard up.
- A session waiting on something only its own terminal can answer says **Local Pi required** with the reason and location. It is not offered a control that pretends to answer.
- A waiting subagent that can be written to is listed on its own. A read-only subagent's waits belong to its owner, whose conversation has the request. Other children sit one level under the session that started them; subagents are otherwise hidden unless Show subagents is on.
- **Needs you** orders waiting input before failures before results to review, then sessions another is awaiting, then the oldest outstanding. **Working** is starting or running with nothing outstanding. **Recent** is every other session not archived, unread first. Then the latest activity, then the ID.
- A disconnected host is a location state, never a completed turn: blocked items stay visible and recover in place.
- Sessions other runtimes own (session feeds) stay in separate read-only sections with their source, and are never counted as sessions PiFi can control.

The host filter starts at **All hosts** and the filter in force is shown by name. An empty match offers **Reset filters**; when a hidden host has something waiting, **Show all hosts** says how many. The global badge and notifications are never filtered. The open session stays visible when a filter excludes it, marked with the reason. The menu also shows All sessions, Needs you or Archived (archived sessions are a search of their own, loaded in pages, never mixed into the list), Show subagents, scope editing, and project actions. There are no grouping or sorting choices.

Keyboard order, the native app's list and notification links use the same sessions and IDs as this list. Drawing it mounts no transcript and reads no workspace.

Empty state: "Connect a host" or "Connect GitHub", based on what is missing.

### New session

Every entry point opens one sheet: **Where** (project, host and working directory), **What** (a message, or an issue), **Start**. The base and an editable branch appear only for an explicit **New worktree**; the Pi profile, the model it resolves to and the title are under Options. Opened from a project or worktree, the sheet starts with that location filled in and never moves to another host or checkout on its own.

When the chosen worktree already has a primary session, the default action is **Open session**; "Start another session in this branch" is an explicit choice. Before starting, PiFi checks the project, the host (connected, a tested Pi, terminal sessions enabled), the checkout, the worktree and the branch name, shows the first failed precondition with one way out (Connect host, Prepare checkout, Update PiFi host, Enable terminal sessions) and leaves your message in place. A repeated press cannot start twice, and an unanswered request is retried without making a second worktree.

**From an issue** shows a repository's open issues under All work or a manual project scope, or the tracked list in a source scope. Selecting one opens a read-only preview; Start session creates or reuses the branch and worktree and opens a session without sending issue text. An optional instruction makes the action Start and send.

### Projects

`/projects` lists repositories with their machines and latest activity, searchable by repository, branch and session, filterable by host. A project lists each host's checkout: the main checkout, then linked worktrees, each with its branch (or detached HEAD), Git state, issue, pull request and check state, current session and last activity. The session title opens that conversation; the branch opens the worktree: its sessions (current, others, subagents, archived), changes, files, pull request and why it is still there. A worktree with no session offers **New session here**; a host without a checkout offers to prepare one. A removed worktree says **Worktree no longer available**, with its project and archived sessions, never another checkout at the same path. Destructive cleanup stays behind the confirmations in Settings, and a dirty checkout is never removed by inference.

### Conversation header

The session title, its plain status, and repository, branch and host, once. Actions: **Changes**, **Tools** and the session menu.

- **Changes** opens the review surface.
- **Tools** is a searchable list grouped **Running work**, **Project**, **Extensions** and **Session**, drawn from registered views, actions and available features, with no empty entries: family, jobs, subagents, todo, files, tree, history, pull request, MCP, model, context, working directory, extension panels, the terminal and diagnostics.
- The session menu: rename, archive, stop, take over or return to automation, primary session of this branch, new session in this branch, pin to a scope, link or unlink an issue, open the linked task, session information.

Attach is navigation to this view, not an action that creates a process.

### Transcript

The transcript reads as a document: your messages, Pi's replies, and one line per tool call, in a prose column of at most 76 characters; code and diffs use the available width.

Your message is a right-aligned card with its time and actions under it; a long one folds to eight lines behind Show full message. A reply is plain prose with no header.

Your messages and final answers stay visible; the reasoning and tool work between them is one expandable summary per turn, and live activity is one line. A question, a failure, an artifact or an active handoff is never folded away. Settings > This device > Tool activity chooses how much unfolds (Detailed, Normal or Summary).

A tool call is one line: a verb and what it acted on (`Read src/a.ts`, `Edited src/b.ts +12 −3`, `Ran pnpm test`), the tool's own name when PiFi has no verb for it, and `failed` when it failed. Opening the line shows the detail for its kind (a command and its output, an edit as a diff, a written or read file, a search and its results, or any other tool's arguments and output) with the tool's name, status and elapsed time; the complete raw evidence stays inspectable. Pi's built-in tools get verbs too: a codemode script reads `Ran script <first line>` and opens to the script and the tool and model calls it made; an MCP tool reads as its server and tool, and `tool_search` and the MCP resource tools as searches and reads. An adapter's tool card shows under its line, open. The host and the tool's adapter can describe the line (contract v2 tool views), and an adapter can hide a line that something else on screen stands for. A question and its tool call are never both drawn.

Images Pi sees or is sent show in the transcript. A single sent image fills the message width; multiple sent images form a two-column gallery. Tool images stack at the conversation column width, and a tool call with images stays out of the turn's fold. Images keep their aspect ratio and tall screenshots scroll with the conversation. Small graphics (at most 160 pixels on each side) aren't enlarged. Clicking an image opens it in the viewer.

Maintain scroll position when the user reads history. Show "Jump to latest" with unseen-event count; do not pull the viewport downward. Copy, quotes, rich output, jump-to-entry and privacy masking stay.

A settled question shows its outcome and who answered. A current one in history is a link to its single live surface.

Subagents appear as linked rows/cards with status. Opening one uses the same session interface where supported.

### Requests

A new actionable request replaces the idle composer, on every width. **View conversation** minimizes it to a single **Respond** strip with its title, not a second live card. A short confirmation stays inline; a long request or a plan uses the full reader with its actions pinned above the safe area and keyboard. Cancel is distinct from minimizing. Several waiting requests show `1 of N` with a chooser.

A notification targets its exact request once per navigation, ahead of a remembered tab, document or terminal, after the state has loaded. A request that is gone says **This request is no longer waiting**, with **View current request**; PiFi never selects a different approval for you. An answer from elsewhere, or a follow-up request, does not inherit focus on an approval button.

Drafts are kept per request and revision, checked again by the server, locked while sending, kept after a transient failure and removed once resolution is confirmed. If delivery cannot be confirmed, PiFi says so and reloads the live requests before allowing another submission. With a question waiting, the number keys 1 to 9 pick an option when focus is not in a text field; an approval never takes keys. Terminal-only third-party interface states that it needs the local Pi; it is not presented as answerable by messaging or aborting.

### Composer

At rest: an attachment button, an expanding text field and one **Send** button. While Pi works: one switch between **Steer** and **Queue**, which never sends by itself, the same Send button named for what it will do, and a separate Stop. With only one of the two available there is no switch. Unsupported steering is never offered. Settings > This device > While Pi is working chooses the default: Queue (Pi reads the message when the turn ends) or Steer (delivered between tool calls). Cmd/Ctrl+Enter does the other. Queued messages are listed above the input, steering first, with Edit queue where the host supports it.

Desktop Enter sends; Shift+Enter adds a newline. Allow configuration. Commands, completion, dictation and Vim editing keep working.

Trackers sit behind one activity summary, and an active warning appears once. A suggested next message from Pi fills an empty draft. Reconnecting, read-only, policy, takeover, stopped and incompatible states say what is true and offer the valid action, not a row of disabled buttons; the current control owner is honored before every action. Sending clears only the draft that was submitted: text typed while it sends survives.

Model and effort, context (tokens, cost, subscription limits, Compact now) and MCP are under Tools. MCP shows each server as connected with its tool count, connecting, not connected (with Pi's reason, such as Needs sign-in) or disabled, with its tools; Reconnect shows Pi's answer. Sign in works in every session: the host runs Pi's `/mcp login` in a helper Pi on the same machine, the web opens the sign-in page, and you finish by pasting the 127.0.0.1 address the browser lands on (or by signing in on that computer).

### Changes and Tools

Both open in the secondary region, a drawer or a page, only when asked. `?tab=changes`, `?tab=pr` and the earlier tab aliases still open the matching view. No Git or pull request polling runs for a view that is not open.

Changes: changed-file list, added/deleted counts and refresh state; the diff against the base branch with the branch's commits, or one commit or only uncommitted work; a file opens its diff in the viewer. Review comments are collected under the list and sent together; never send each one immediately.

Files: a tree with a go-to-file filter and change markers; a file opens in the viewer, and editing keeps its version check and drafts.

History: a commit's changed files open their diff in the viewer.

Pull request: one state pill, the title and branch, review and merge readiness while open, checks with a bar by outcome, review threads, and actions only where they apply.

Details (objective, criteria, dependencies, limits, run history, takeover) and extension panels are flat sections divided by rules. An extension panel fills its view without a frame; a long or repeated list of choices shows as a list, and output has a live marker and Copy. An Extensions line opens the adapter compatibility diagnostics (loaded when opened; `?tab=extensions` opens it). A plugin adds its controls under Tools and in command search, never a new permanent section of the app. A plugin view that fails keeps the generic view and its diagnostics.

### Viewer

Single click on a file or changed file opens it in a preview tab (italic) that the next single click replaces; double click, or opening from a link in the viewer, keeps the tab. The Chat tab stays first. Esc (with focus in the viewer) returns to the chat, and Alt+W or the tab's close button closes a tab; opening the same file again shows its tab. The chat, its scroll position and its draft are kept while a file is shown.

A file shows highlighted source with line numbers and gutter marks for lines changed against the base, rendered markdown and SVG (with a Source switch), images, a Changes button and the commits that touch the file (each opens that commit's diff).

An image opens in a kept viewer tab beside the others (never in the preview tab) with a fine pointer: the wheel zooms at the pointer, drag pans, double-click switches between fit and zoomed, `+`, `-`, `0` (fit), `1` (100%) and the arrow keys work, with Download and, for PNGs, Copy.

A diff shows syntax highlighting, the changed words of a changed line emphasized, and unified or side-by-side layout (side by side from 900 px of viewer width, remembered per device). For all changes and uncommitted work, the unchanged lines between hunks open on request from the file as it is now, and a line is clicked to add a review comment, shown under the line; a commit's diff is read-only. `]` and `[` (or Next file and Previous file) step through the scope's files. Collected comments are sent together from the bar under the diff, never one at a time.

Review comments can be collected and sent as one follow-up. Do not silently send each comment immediately.

## 12. Mobile coding view

### Layout

One primary surface at a time: the list, then the session, then a supporting page. No miniature desktop sidebars.

The chat fills the screen under a navigation bar, and the tab bar steps aside. The bar has Back to the session list, the session title with its status and place, **Changes**, **Tools** and the session menu (which also opens the Terminal and shares a link). Changes and tool views are pages or sheets of their own, each a history entry, so Back returns to the chat where it was; a `?tab=` link opens one directly.

### Chat

The same authoritative transcript, composer and requests as desktop.

A tool line opens its detail in a sheet, with the full output.

On a touch screen an image opens full screen, in portrait or landscape: pinch or double-tap to zoom, a tap hides or shows its controls, and Back closes it. Turning the phone keeps it open: a fitted image fits again, a zoomed one keeps the same spot in the middle. The image turns with the phone even when the system's rotation lock is on, through the motion sensor (on iOS after a one-time Turn with phone), and Rotate turns it a quarter at a time by hand.

Composer remains above the keyboard, grows to approximately one-third of viewport height, then scrolls internally. Mobile Return inserts a newline; use an explicit Send button. Dragging the transcript down dismisses the keyboard. The attachment button offers photos and the camera.

A pending request takes the composer's place with visible submit and cancel, or folds to the Respond strip. A plan or a long document opens in the full reader. A form with several questions shows one at a time, with numbered step chips; the question scrolls by itself above its buttons, which never cover it. What the form is about (a plan) scrolls separately above it, and where there is no height for both, one button switches between them. Moving between questions sends nothing: only Submit answers, and an approval has no answer chosen in advance and no number keys. Multi-select must not require entering comma-separated numbers when an adapter supplies structured options.

### Changes

Changed-file list first. Selecting a file opens a full-screen unified diff.

Provide previous/next file, line-comment selection, and collected feedback.

Use unified diff on mobile. Horizontal scrolling is confined to code blocks, not the page.

"Request changes" sends accumulated feedback and leaves the task in Review until a new attempt is requested.

"Accept task" is explicit and does not imply merge or push.

### Details

Task criteria, host/workspace, subagents, limits, automation state, extension panels, and an Extensions line that opens the adapter diagnostics, reached from Tools.

On a phone Details is a grouped list: the session's facts, its options as switches, and its actions as rows (Session info, then Take over, Return to automation and Stop as separate labeled actions, Stop in the danger color).

When a plugin panel is not mobile-compatible, show its fallback and exact limitation; never a blank panel.

### Session list

The same list as desktop (see [Navigator](#navigator)): the same groups, rows, order, host filter and search. Search opens on tap on the phone; desktop keeps a directly focusable field.

Each session has its own row with a status icon, up to two lines of title (the question itself while it waits), its repository, branch and machine, and a compact activity time, as a flat row. There are no day sections.

The list is a large-title screen with New session as the round button beside the tab bar. It stays mounted under an open session, so Back returns to the same scroll position, filter and search.

New session uses the same sheet as desktop, at full height.

## 12a. Board (branches)

The Board offers **Columns**, **List** and **Issue list**. Both inherit the selected scope and support search and a repository refinement; a single-repository scope hides the redundant repository selector. Columns show the branch and its primary session, project, host, linked issue and pull request where available. At Standard density and above a card also shows its primary session's latest reply (two lines at Comfortable), and Comfortable adds the issue's assignees. Any column folds, to a narrow strip in Columns and to its heading in List; folds are remembered per device and shared by both layouts. List shows each column as a group of rows: status, title, repository, branch, issue and pull request, and activity, with Open or Start and the actions menu on hover (always shown on touch). Selecting rows offers Archive sessions and Remove worktrees for them; removal never forces, so worktrees with uncommitted or unmerged work or a running session are kept and counted. On the phone, List stacks the groups as cards. A card whose branch changes files another branch of the project also changes shows an "Overlaps <branch>" chip (the files are in its tooltip). A card's Open or Start button shows on hover with a mouse. Issue list uses the same inventory as New session, with Not started and either All open issues (live repository) or All tracked issues (scope/overview). Repository and issue number are the default order; a tracked source can supply an optional priority sort. The list names its coverage and distinguishes cached or failed reads from an empty list. Repository pages load on demand, and search only checks loaded issues. Selecting an issue title shows the description and original link without provisioning; open a primary or start a session explicitly. A linked branch with no worktree is not an unstarted issue. On return from a session, the list keeps its filters and position.

Columns:

- **Stage** (default): Not started (tracked issues with no branch yet), Working, In review (an open pull request), Merged. Stages are derived facts and are not changed by dragging. Starting work is an explicit action.
- **GitHub board** (a GitHub scope whose issues have a Projects board): one column per board column (a backlog column only when it has cards), then No status and Not on the board. Moving a card sets its board column on GitHub, only with the scope's write-back on.

Invalid drops show the reason. Every move is also in the card's Move to… menu (on the phone, the card's ⋯ actions or a long-press); mobile shows one column at a time as tabs, and a sideways swipe changes column. The phone header is the title, search and a View sheet (scope, columns, worktrees without a session); a chosen scope also shows as a removable chip.

## 13. Desktop task board

### Layout

Header: board title, project selector, search, filters, New task.

Secondary toolbar: automation enabled/paused status, queue count, sort, completed-task visibility.

Columns:

Backlog, Ready, In progress, Review, Done.

Each column is 288–360 pixels wide with a sticky title and count. Horizontal scrolling is allowed inside the board.

Canceled tasks appear through a filter, not a permanent default column.

A scope filters tasks by its projects (a GitHub scope: its repositories), or by pinned sessions; the scope selector says which.

### Task cards

Show:

- Title, at most two lines.
- Project when viewing multiple projects.
- Priority.
- Current execution/blocked reason.
- Host and branch when assigned.
- Dependency count.
- Attention indicator.
- Last meaningful activity.

Compact shows the title, priority, project, parent, execution or blocked reason and attention; Standard adds child progress, host and branch, dependencies and activity; Comfortable adds the objective, the GitHub issue and acceptance-criteria count, and the session's latest reply.

Do not show raw tokens or technical IDs by default.

Click opens a task drawer approximately 520 pixels wide. A separate "Open session" action opens coding view.

### Task drawer

Sections:

- Objective and acceptance criteria.
- State and blocked explanation.
- Current run and Open session.
- Dependencies.
- Host/profile/workspace policy.
- Limits and completion policy.
- Run history and activity.

Primary action depends on state:

- Backlog: Make ready.
- Ready: Run now, subject to eligibility.
- In progress: Open session.
- Review: Review changes.
- Done: Reopen.

### Drag semantics

Backlog to Ready authorizes dispatch.

Ready to Backlog removes eligibility if dispatch has not started.

Dragging running work backward opens a choice to pause automation or stop execution; never silently kills it.

Moving to Done requires acceptance confirmation when criteria/checks are unresolved.

Reject invalid transitions with a concrete reason. Provide equivalent menus and keyboard controls; dragging is never required.

The task detail is a 720 px drawer on desktop and a page on the phone. It leads with the state and priority, then Details: one grid of priority, project, host, profile, workspace, sharing, continuation, checks, human review and the current run; then the objective and acceptance criteria, Relationships (parent, subtasks with a done count and progress bar, dependencies) and Activity, a timeline of runs.

## 14. Mobile task board

Default to one selected status column, with horizontally scrollable status tabs and counts.

Cards occupy full available width. Vertical scrolling remains natural.

Offer a grouped List toggle for users who want several statuses together.

Do not require precision drag-and-drop on mobile.

The Tasks screen has Search and Filters in its navigation bar and New task as its main action; the status tabs stay visible while the cards scroll.

Card tap opens a full-screen task detail with:

- Back navigation preserving board position (the tab bar steps aside; Move task is in the navigation bar).
- Objective and criteria.
- Status and blocked reason.
- Open session.
- Move task action sheet.
- Dependencies and execution details.
- Review/accept controls.

New task uses a compact form:

1. Title and objective.
2. Project.
3. Save to Backlog or Make ready.

Advanced options inherit project defaults and expand on demand.

Making ready must preview whether work starts automatically.

Filters open a sheet; active filters appear as removable chips.

A board notification links directly to task detail or its pending interaction, not the board root.

## 15. Supporting views

### Attention

The page is called **Activity**, on the rail and under the phone's More. It is history and the work that is not a session, not a second place to answer a session.

Grouped by Needs input, Failed, Ready for review. Each item shows project/task/session, reason, age, and direct action. A live session request is a link to the session at that exact request. A settled one shows its outcome. Dismissal and history, decisions that belong to no session, assessments, task review and automation batches are handled here.

Acknowledging a notification does not resolve the underlying task.

Not filtered by the selected scope; says so while one is selected.

On a phone, Activity is a large-title screen with Open, Dismissed and History as a segmented control under the title, group headings in the color of their kind, and rows of up to two lines: swipe right to open the session, left to clear or dismiss. It uses the same attention facts as Sessions, the badges and notifications; there is no second unread store.

### Ask PiFi

Ask PiFi is the overseer session: one Pi session with no project that reads all of PiFi and acts only through PiFi. It is optional and off for an installation that has not turned it on. An existing configuration, its history and its wake settings are kept. See [overseer.md](overseer.md).

It is not advertised: no rail item, tab, corner panel or command palette row, and searching never calls a model (the palette searches, jumps and runs actions, and otherwise says **No results**). While it is enabled, More keeps a row to its settings. `/ask` still shows its conversation with live chips: a link to a session or task renders with that entity's current state from PiFi, not the overseer's words. The side pane (a sheet behind Details on the phone) lists what is in play, its pending approvals (also in Activity), what wakes it, its standing instructions, its host, today's cost and wakes, and earlier conversations. It never appears among sessions or on the Board; a session it started shows "Started from Ask PiFi", and a task it created "Created from Ask PiFi". Its replies never send push notifications. Settings › Ask PiFi turns it on and chooses its host, profile, wake events and standing instructions.

### Queue

Running and queued sections.

Each queued row explains its wait: dependency, host offline, project limit, workspace occupied, scheduled time, or invalid configuration.

Allow priority changes and pause of future dispatch without terminating active runs. On a phone the Dispatch toggle is in the page body, under the large title.

Not filtered by the selected scope; says so while one is selected.

### Automations

List with enabled state, trigger summary, next occurrence, last outcome, and failure count.

Editor fields:

- Trigger.
- Filters.
- Task template.
- Project/profile/host.
- Fresh versus continue-existing.
- Grouping.
- Overlap.
- Missed-run policy.
- Limits and review policy.

Include a human-readable summary and "Preview resulting task."

On a phone the list's main action, New automation, offers the presets; the editor hides the tab bar, keeps Run now (or Discard draft for a new one) in the navigation bar and the save bar at the bottom.

Provide history separate from development-board tasks.

An automation can also work through items ([automations.md](automations.md)): the editor adds where it runs (one project, several, a scope), what it works on (a task you write, or GitHub issues), how each item runs (one prompt, or assess then implement), how far (local commits, push, pull request) and its pace (at once, per day, review backlog, cost, allowed hours). Its Items card and Automations › Activity list items grouped by outcome. New automation offers presets.

### Settings

Hosts, devices, projects, Pi profiles, adapters, notifications, backups, diagnostics.

On a phone Settings is an inset-grouped list of its sections with a one-line summary each; a section is a screen with Back to Settings.

Host detail shows capabilities, connectivity, checkout location, checkout mappings, and version compatibility. The connected Git provider (GitHub App or Personal Access Token connections) owns the active repository list, PR/issue/board APIs, and linked-branch creation, even with no hosts online. A host's checkout location defaults to `~/Projects`; saving it does not scan. Preparing a checkout previews reuse or a clone for confirmation. Clearing the location disables new managed clones without removing existing checkouts. A Model sign-in card lists the model providers Pi knows on the host and whether each is signed in; Sign in (or Use an API key) runs Pi's own provider login on the host and relays its links and questions, so a login that expired needs no terminal. `/login [provider]` in a session opens the same dialog, and an authentication error from Pi in a transcript offers a button for it. The credential lives in the host's Pi `auth.json`, so every session on that host uses it.

## 16. Notifications and presence

Attention state is authoritative; OS notifications are projections. See [notifications.md](notifications.md).

One stable notification identity per session, updated in place and cleared when nothing is waiting on the owner (a question, a failure, a review, a finished turn, an expiring prompt cache). The most urgent wait is the one shown.

A tap opens the exact actionable request, from a cold start, a running app or through sign-in; only same-origin app paths are opened. A tap on an older notification shows that request's outcome, not the next approval. Opening one session of a family does not mark the others read, and a question still waiting stays actionable after it is opened.

Content: project and session, the kind of wait, the question or the first line of the last reply, exact deep link, and, as the app icon badge, a count of sessions that need a look (needs input, failed, or finished and unread; never running).

Routing:

1. Computers always receive.
2. Phones and tablets receive only once no computer has seen input for the away time (a setting, default 5 minutes). Computer input is the web app's own input and, on macOS, the host agent's system-wide input idle time.
3. Nothing new is sent for a session someone is watching.
4. Nothing is sent to a device whose app is visible and focused; the app shows the wait as a toast instead (except for the session on screen).

Use expiring foreground/recent-interaction leases. Socket connection alone is not presence.

A held notification is delivered when presence changes, with one timer for the moment it would change by the clock alone.

A notification that ends never alerts and never reads "Seen" or "Resolved": a device with PiFi running closes it over its socket (`notifications.close`), and elsewhere it is silently replaced in place by the session's name and last words (every push must show something). Document platform limitations rather than promising guaranteed cross-device clearing.

Quiet hours and previews are the operating system's (Focus, notification previews), not PiFi's.

The phone's More has one **Notifications** entry (Settings has the same) that states this device's real condition: Install on Home Screen, Enable notifications, Blocked in system settings, Reconnect notifications, or On. Setup explains the away delay, offers a test and shows which device is subscribed. Never ask for permission on boot. A granted subscription is checked again on return to the foreground and after recovery, without registering duplicates. A delivery the push service accepted is not proof the notification was seen.

## 17. Security, pairing, and reliability

Single sign-on (required off localhost) or passkeys for browsers; terminals approved from a signed-in browser. Separate revocable device credentials. Separate host enrollment.

Provider credentials stay on execution hosts.

Authenticate connections, validate messages, restrict origins, protect browser mutations, and avoid shell interpolation of task content.

Custom server adapters are trusted code. Web renderers receive restricted capabilities.

Process privilege equals host-agent OS-user privilege; Docker coordinator deployment does not sandbox execution.

Persist dispatch receipts and reconcile uncertain launches.

On coordinator restart, hosts continue execution and replay events.

On host loss, show unreachable; do not fabricate completion or start a replacement elsewhere.

Use structured redacted logs, health endpoints, migrations, retention settings, and consistent backup/restore.

## 18. UI state requirements

Every primary view must implement:

- Initial loading.
- Empty state with next action.
- Reconnecting with last-known-data indication.
- Host unavailable.
- Permission/interaction pending.
- Unsupported capability.
- Recoverable error with retry.
- Irrecoverable error with diagnostics.
- Successful mutation feedback.

Do not disable Send without explaining why.

Do not discard drafts on navigation, transient errors, or reconnect.

Do not use optimistic success for dispatch, destructive workspace actions, or approval resolution before acknowledgment.

Preserve browser Back behavior and accessible focus after drawers/sheets close.

## 19. Verification

Automated tests must cover:

- Real Pi question/answer, resume, abort.
- Simultaneous terminal/web access to one native session.
- Interaction-answer races.
- Dispatch deduplication after lost acknowledgment.
- Coordinator restart during execution.
- Host/process interruption.
- Repo-local worktrees and external discovery.
- Scheduler timezones, overlap, missed runs, dependencies.
- Takeover racing an automatic continuation.
- Adapter failure without approval bypass.
- Enrollment expiration, reuse, and revocation.

Browser tests cover all four primary views at specified sizes:

- Desktop coding.
- Mobile coding.
- Desktop board.
- Mobile board.

The daily loop is verified on a real stack with a terminal session: a notification link opens the correct request, approve and block continue Pi, a stale link after another device answered cannot approve a successor, an existing worktree opens without creating anything, an explicit start on another host, search, a review comment on a real edit, rotation with a draft, and a reconnect with a question waiting.

Verify keyboard-only use, no accidental full-page horizontal overflow, mobile keyboard behavior, draft persistence, deep links, and notification routing.

Use real mobile/browser verification for OS notification behavior. If unavailable, mark that acceptance item unverified rather than substituting a simulated pass.

## 20. Delivery and implementation order

Implement:

1. Protocol, persistence, host connection.
2. Real Pi runtime and capability contract.
3. Shared-session web/terminal vertical slice.
4. Workspaces and worktrees.
5. Adapters and representative plugin compatibility.
6. Tasks, dispatch, takeover, review.
7. Scheduling, webhooks, dependencies, continuation.
8. Complete four primary UI views.
9. Attention, presence, push, pairing.
10. Compose, operations, backup/restore, acceptance verification.

Deliver runnable code, migrations, deployment files, adapter SDK/examples, tests, documentation, and an acceptance report.

Do not begin with disconnected polished mock screens. Do not label a feature complete because its button exists.

If upstream APIs prevent a requirement, identify the exact limitation and supported fallback. Never conceal a new conversation, lost approval, duplicate execution, or unsupported plugin interaction behind apparent success.
