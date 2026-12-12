# Architecture

PiFi has three kinds of components. The [README](../README.md#how-it-fits-together) shows how they fit together in a deployment; this page shows what is inside them.

```mermaid
flowchart TB
  accTitle: Inside PiFi's components
  accDescr: Clients (the web app, the Pi terminal and the CLI) call the coordinator's REST API. The coordinator holds the event log, tasks and dispatcher, scheduler, attention and push, and sign-in, and its host hub exchanges commands and events with each host agent's coordinator link. In the host agent, a command router drives the session supervisor, which runs one Pi process per live session over a bridge socket, alongside the adapter registry and git worktrees.
  subgraph clients["Clients"]
    web["Web app (React PWA)"]
    tui["Pi terminal (pifi tui, herdr)"]
    cli["CLI"]
  end

  subgraph coordinator["Coordinator (Fastify, SQLite WAL)"]
    api["REST API + /ws/client"]
    events["Event log (global sequence)"]
    tasks["Tasks, runs, dispatcher"]
    sched["Scheduler, automations, webhooks"]
    attn["Attention, presence, Web Push"]
    auth["Owner, devices, passkeys, OIDC"]
    hub["Host hub (/ws/host)"]
  end

  subgraph host["Host agent (per machine, runs as the OS user)"]
    link["Coordinator link + outbox"]
    router["Command router + receipts"]
    sup["Session supervisor"]
    adapters["Adapter registry"]
    git["Git worktrees, files, checks"]
  end

  pi["Pi processes<br/>(pi --mode rpc, one per live session)"]

  web & tui & cli --> api
  api --- events
  hub <-->|"commands + receipts / events + acks"| link
  link --- router --> sup --> pi
  sup --- adapters
  router --- git
  pi -. "bridge socket" .-> sup
```

## Who owns what

For the core, module, plugin and adapter boundary and feature checklist, see [the ownership contract](plugin-boundaries.md); for the kinds of host, client, scope and trigger and who can add one, see [modules](modules.md).

| Area | Owner |
|---|---|
| Tasks, automations, dispatch decisions, scopes, devices, clients and their bindings, notifications | Coordinator |
| Which session is a branch's primary, subagent parents, where a session was started | Coordinator |
| Branches and their stages | Nobody: derived from workspaces, sessions and tracked issues ([model.md](model.md)) |
| Pi processes, interactions, filesystem and git state | Host |
| Native conversation history (Pi's session files) | Pi |
| Issues, assignees, board columns | GitHub (a tracked-issue snapshot in the coordinator; see [scopes.md](scopes.md)) |
| Transcript items for display | Coordinator (a cache built from host events) |
| Transcript images | Pi (its session file); the host and the coordinator each keep a cache |
| Run facts (prompts, usage, timing) | Pi's session files; each host reads them and reports them |
| Presence history, terminal evidence, and the visits, sittings and waits derived from them | Coordinator ([time.md](time.md)) |

## Reliability rules

- **Ordered, durable events.** Hosts write each event to a local outbox before sending it and resend unacknowledged events after reconnecting. The coordinator assigns one global sequence number; clients reconnect with a cursor and get the missed events or a snapshot. Streaming text is sent live but not stored.
- **Durable commands run once.** Commands carry an ID, and hosts store write receipts, so a resend returns the stored result. A task launch is recorded before it is sent and carries a dispatch key the host remembers, so a lost reply or a restart never starts work twice. An uncertain launch is reconciled with its host, never moved to another host.
- **Control is versioned.** Taking over a run increments its control revision; hosts reject automated commands that carry an older revision.
- **Interactions are answered once.** An answer must match the interaction's ID and revision; a second answer gets the first one's result.
- **Nothing is replayed after a crash.** An interrupted session keeps its Pi conversation and waits for you to resume it.

## Live host activity

An optional local producer owns host activity and scheduling, scoped to one OS user and machine. Its only input to PiFi is a strict v1 display snapshot: `~/.cache/pi-host-activity/v1/<hostname hash>/current.json`, with at most 256 rows and 256 KiB. The host agent validates the private directory and file, schema and freshness on demand, without loading a plugin or inspecting sessions or processes. A fresh empty snapshot is distinct from a missing, invalid or stale one. The host advertises `hostQueueActivity.v1`, distinct from existing input-idle reporting (`hostActivity.v1`).

The authenticated owner device asks the coordinator to read one connected host, independent of sessions and without merging hosts. The receipt is bound to that socket and neither saved nor retried on reconnect. The host checks freshness and reports the sample's age. The coordinator and browser conservatively age it by elapsed time, so clock differences between devices do not invalidate a fresh sample. Activity is not an outbox or sync event, a session payload, or part of the transcript or agent API. PiFi does not persist it. Without a producer or a supporting host, the live view is unavailable; previous clients continue to use the same session data and controls. See [the authorization boundary](auth.md#reading-the-host-queue).

## Orchestration and external services

The coordinator persists task hierarchy, agent inbox messages, policy rules and approvals. The host binds bridge requests to the actual session and forwards them over the authenticated host link; Pi does not receive a device token. Task and message creation use tool-call identity for deduplication, but a lost Pi enqueue receipt can leave delivery uncertain: execution is not exactly once. See [policies.md](policies.md).

GitHub operations run in an isolated coordinator-side worker (`@pifi/catalog-github`) using GitHub App or PAT credentials stored in the coordinator data directory; hosts need only `git` and Pi. See [github.md](github.md).

## Pi integration

Each live session is one Pi process: by default interactive Pi in a terminal holder, controlled through an extension ([terminal-sessions.md](terminal-sessions.md)); as a fallback, `pi --mode rpc`, spoken to over JSON lines on stdin and stdout. PiFi also loads a small bridge extension into every Pi it starts; it reports when an extension opens a dialog, including terminal-only dialogs that RPC mode cannot show, so PiFi can say so instead of hiding it. Supported capabilities and known limits are listed in [compatibility.md](compatibility.md).

## Packages

| Package | Role |
|---|---|
| `protocol` | Shared zod schemas and types: entities, events, host and client wire formats, REST API |
| `pi-runtime` | Pi RPC client, session runtime, version gate and the bridge extension |
| `adapter-sdk` | Adapter manifest, hooks, registry and portable UI components |
| `adapter-examples` | An example adapter for adapter authors |
| `host-agent` | The host agent: Pi supervisor, worktrees, outbox, dispatch, enrollment |
| `coordinator` | The coordinator: sign-in, tasks, scheduler, attention, push, operations |
| `web` | The web app (desktop and mobile layouts) |
| `terminal` | Coordinator client library: REST, live sync, the Pi terminal relay client |
| `cli` | The `pifi` command |
| `test-fixtures` | Mock model and identity provider, isolated Pi environments for tests |
