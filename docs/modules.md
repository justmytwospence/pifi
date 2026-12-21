# Modules

PiFi's core knows four kinds of thing that come in more than one variety. A **module** is the code that adds one variety.

| Family | The question it answers | Built in | Where its modules run |
|---|---|---|---|
| Host | Where does the work run? | A machine running the host agent | On that machine |
| Client | Where do you look at it? | The web app, the phone and the CLI; herdr, tmux, Zellij and Rex as client modules | On the client's machine, signed in as a device |
| Scope | What work is it? | Projects you choose; GitHub issues and Projects boards | Coordinator-side catalog worker (`@pifi/catalog-github`) with a GitHub App or PAT |
| Trigger | What starts unattended work? | Cron, once, webhook, and another task finishing | Wherever the caller is: a trigger is an HTTP request or a schedule |
| Source of work | Where does an automation's work come from? | A task you write; GitHub issues | In the coordinator: a registered source ([automations.md](automations.md)) |
| Session feed | Which sessions does another runtime run? | None; Pi Roam through its `pifi.sessions` plugin ([modules/roam](../modules/roam/README.md)) | In that runtime and on its host: a local snapshot the host agent forwards |

Hosts, [clients](clients.md) and [scopes](scopes.md) are in [the model](model.md); triggers start automations ([spec.md](spec.md)).

## Module, plugin, adapter

Three words, one rule each:

- A **module** plugs into PiFi. It adds a kind of host, client, scope or trigger.
- A **plugin** plugs into another program: a Pi plugin, a herdr plugin, a tmux plugin. PiFi has no plugins of its own. A module can contain one: the herdr client module is a herdr plugin (`modules/herdr`) plus a driver for the PiFi CLI's client daemon. The Zellij and Rex modules (`modules/zellij`, `modules/rex`) are a launcher script (and, for Zellij, a key binding) plus their drivers.
- An **adapter** translates between one Pi plugin and PiFi: it turns that plugin's dialogs and state into portable UI ([adapters.md](adapters.md)). The plugin owns it.

What belongs to core and what to each of these is the [ownership contract](plugin-boundaries.md).

## Where modules run

The coordinator never runs code: it keeps state, decides what runs where and relays. So a module is never loaded into it. A module is a process somewhere else that speaks one of the coordinator's contracts, with its own revocable credential:

- a client module runs on the machine it shows things on and signs in as a device (`pifi login`);
- the GitHub catalog worker (`@pifi/catalog-github`) runs alongside the coordinator in an isolated IPC process and holds GitHub App or PAT credentials in the coordinator data directory;
- a trigger module is whatever sends the request: another service, a CI job, a cron line.

Core never branches on a kind's name. It records what a module reports and what you chose for it, and it asks about capabilities (a host's features, a client's capabilities in its hello), not about who is asking. With a module absent, everything else works: without the GitHub module a scope is projects you choose, and without a client module there is the web app.

## What another project can write today

**A source of work or a recipe.** Inside the coordinator, not as an outside process: sources (`packages/coordinator/src/automations/work/sources.ts`) and recipes (`recipes.ts`) are core registries keyed by kind. A source turns an automation and one target project into candidates with stable keys (and says whether it is polled or runs per firing); a recipe says what task an item starts as and what happens each time that task reaches Review. Core reads them by kind and never branches on a source's name ([automations.md](automations.md)).

**A trigger.** This contract is open and stable. Create an automation with a webhook trigger, and send `POST /api/hooks/<automationId>` with the automation's bearer token and a JSON body. The automation's filters match dot-paths of the body, and its task template substitutes `{{payload.<dot.path>}}`, so a service that already sends webhooks needs only a target URL and a token ([operations.md](operations.md#webhooks)). A retried delivery with the same `Idempotency-Key` is one occurrence.

**A session feed.** Open, and read-only by contract. Another agent runtime on a host (Pi Roam, with `modules/roam`) writes a snapshot of its sessions to `~/.local/state/pifi-feeds/<source>.json` while `<source>.enabled` exists there (both private, 0600 in a 0700 folder of the host's user): per session an opaque id, a one-line title, a status (`working`, `idle`, `failed`, `stopped`, `unread`), a last activity time and how many open requests wait on the owner (`null` when unknown), at most 200, `partial` when cut. The host agent forwards the latest fresh one (`sessionFeed.v1`, an ephemeral frame, never the outbox) when `session-feed.json` in its state directory names this enrollment, the source, its label and where a session opens (an HTTPS origin or `null`, and an arrival path prefix). The coordinator keeps it in memory per connection for 35 seconds and serves it to devices at `GET /api/session-feeds`; the web app lists the rows in their own sections and opens a session in its runtime. PiFi stores none of it, never sends to, answers for, marks or starts those sessions, and works the same without any feed. Shapes and checks: `packages/protocol/src/session-feed.ts`.

**A client.** Nearly open. A client module for a terminal multiplexer is a **driver** in the PiFi CLI (`packages/cli/src/clients/`) plus whatever small plugin the multiplexer needs to start it. One generic client daemon (`pifi clients daemon --kind <kind>`) does everything else for every kind: it reports the client, reads what it mirrors, decides which sessions to show (one view per active branch), closes only the views it opened, remembers views you closed, reports focus as presence and answers Open in…. A driver only lays out and focuses:

- `focus()`: whether someone is attached, and the focused pane (optionally `paneIds`, the focused pane of every attached client: the daemon never closes those);
- `open({ argv, title, cwd, group })`: a new tab or window running `argv` (`<launcher> tui <session> [--auto]`), never focused, grouped by checkout as the multiplexer likes; it throws `NotAttached` when it cannot open now, and the daemon tries again later;
- optionally `rename(pane, title)` (titles flow from PiFi to a tab the daemon opened, never back) and `watch(onChange, onEnd)` for focus events (without it, focus is polled every 5 seconds; a stream that keeps ending is retried after 1, 2, 4 ... 30 s);
- optionally `alive()`: whether the multiplexer session answers (default: `focus()` resolves); views that vanish while it does not were not closed by you;
- optionally `heldViews()`: the sessions of views the multiplexer restored after a restart but has not started yet (Zellij's held panes), which count as open;
- per-kind hooks a view calls in its own pane: `onAttach`, `onStatus`, `onLeave` (herdr uses them to report the agent and its resume command, Zellij to set the pane's resurrect command). Status and resume otherwise travel in-band: `pifi tui` writes OSC 7501 and OSC 7577, which Rex reads itself.

The four built-in drivers are `herdr.ts`, `tmux.ts`, `zellij.ts` and `rex.ts`, registered in `registry.ts` and detected in the order herdr, Zellij, Rex, tmux (Zellij inside tmux is Zellij). Each registered driver gets a `pifi <kind>` command group (`daemon`, `status`, `pair`, `new`, the same as `pifi clients ... --kind <kind>`); a module with `newHere` also gets `new --here`, which opens a tab where you are and starts the picker there (herdr's action, which runs outside any pane). Each is a few hundred lines at most: the multiplexer's CLI or socket for layout and focus, nothing more.

What a pane shows is a **view**: `pifi tui` (and `pifi run`, for the Pi it started) registers itself in the local views directory with its client and pane (`PIFI_CLIENT_ID` and `PIFI_PANE_ID` name them for any kind, else a driver detects its multiplexer), and the daemon reads that directory, never multiplexer metadata. Closing a view is `SIGTERM` to its process and only detaches ([clients.md](clients.md#views)).

A module outside this repository can still use nothing but the public API, as the CLI's daemon does:

1. sign in as a device (`pifi login`, or the device enrollment API);
2. report each session it runs in with `PUT /api/clients/<kind>:<name>@<machine>` and a body of `kind`, `name`, `machine` and the sessions it `shows`; any lowercase `kind` is accepted; optionally set `PIFI_CLIENT_ID` (`<kind>:<name>` or `<kind>:<name>@<machine>`) and `PIFI_PANE_ID` in panes so `pifi tui` and `pifi run` register their views under that client without multiplexer-specific code in PiFi;
3. read what the client mirrors from the synced state (`clients` and `scopes` over `/ws/client`, with the capability `scopes.v1`), never from its name;
4. show a session by running `pifi tui <session>` in a pane, and open work with `POST /api/branches/open`.
5. optionally, take part in **Open in…** (API level 26): after a successful report, send the transient `client.open.register` frame (`clientId`, `version: 1`, a plain-text `layout`) on the same `/ws/client` connection. Core then sends that socket, and only that one, `client.open.request` frames (`phase: "preview"` or `"open"`, `requestId`, `clientId`, `sessionIds`, `expiresAt`) and expects one `client.open.result` per request (`requestId`, `clientId`, `phase`, and unique per-session status rows with no paths or raw errors). A preview is read-only; an open is acknowledged within two minutes or its rows become `unconfirmed`. Registration is per connection and never stored: it ends on disconnect, re-hello, reassignment, revocation or forget, and a client that did not register is never sent a request. Drop an expired or misdirected request, and answer a repeated one from your cached result rather than opening again. Core owns which sessions are eligible (`liveTerminal`, `packages/protocol/src/client-open.ts`); the client owns where they go on its machine. The web app reaches this through `GET /api/clients/open-destinations`, `POST /api/clients/<id>/open-preview`, `POST /api/clients/<id>/open` and `GET /api/clients/<id>/open/<requestId>`.

What is not shared yet is the logic that decides which sessions a mirror opens (one tab per active branch): it lives in the CLI (`packages/cli/src/clients/plan.ts` and `packages/cli/src/mirror`), not in the [client SDK](client-sdk.md).

**A host.** The host agent's protocol is the contract, and there is one implementation of it. Nothing yet lets a module create, wake or destroy a host on demand, which is what a sandbox or cloud host would need.

**A scope.** Not yet. GitHub is the only source, served by the coordinator-side `@pifi/catalog-github` worker behind `RepositoryProvider` (with GitHub's shapes in the protocol). A generalized contract for scope sources waits for a second provider to shape it.
