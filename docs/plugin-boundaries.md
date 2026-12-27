# Core, module, plugin and adapter ownership

PiFi should follow an evolving Pi setup without duplicating its workflows or promising to convert every custom terminal UI.

| Concern | Authority and placement |
|---|---|
| Hosts, sessions, workspaces, board tasks, dispatch, synchronization, review and notification delivery | PiFi core |
| Authorization, takeover, policy and their enforcement | PiFi core, never solely an optional plugin or module |
| Kinds of host, client, scope and trigger | A [module](modules.md) behind a core contract; core works with the module absent |
| Replaceable workflows within a Pi session | Pi and its plugins |
| Portable presentation of plugin semantics | Optional, plugin-owned adapters alongside the plugin |

A blocking decision belongs to the producer. Use the standard Pi dialogs first, then a typed `present` declaration for custom interactions. PiFi validates the shape and the answering controller; neither a display label nor an adapter authorizes an action. A current suite workflow must have a phone and web path. A third-party terminal-only component remains local.

## Examples

- Planning and Pi todo items belong to their plugins; a PiFi board task is a separate core lifecycle object, not a mirror of every todo.
- Pi background subprocess jobs and subagent workflows belong to their plugins; host-service and session lifecycle remain core. Existing core agent and task orchestration primitives remain core.
- Plugin approval interfaces can present a workflow, but core authorization, takeover and policy enforcement cannot depend on their presence. A trusted local permission handler can check ordinary shell calls through the generic managed-bridge contract. PiFi retains its own default shell check without positive evidence for that exact call; an adapter cannot provide permission, and a local check does not override explicit PiFi rules.
- Safe terminal connector updates are host-owned: the bridge guards the native reload, while the host schedules and verifies it. An optional synchronous `pi:reload-readiness:v1` event lets independent extensions hold a reload; absent listeners add no hold, and neither plugins nor adapters authorize it. Native reload refreshes all extensions, and failure returns to manual guidance without an automatic process restart.
- Repository membership and durable Project identity belong to core; a separate provider worker supplies catalog data and clone grants, while hosts own checkout paths and Git state. Without a provider, retain the last complete catalog and history; do not scan hosts to invent projects. Without host provisioning capability, existing verified checkouts remain usable.
- Per-project Pi plugin settings (`~/.pi/agent/projects/`, the pi-plugins "Project settings" guide) are host-owned, like checkout paths: hosts may differ, and core never syncs them. Each host reports a manifest per checkout, keyed by its Git common dir (file name, size, sha256; never contents), and project settings in the web app compare it file by file. One file moves between two hosts only when a person in a browser confirms it with both versions' hashes; the target host refuses the write if its copy changed since, keeps the replaced file in its state directory (`project-settings-backup/`) and leaves symlinked files alone. Core treats every file as opaque bytes: no plugin's names or formats appear in it. Hosts without `projectSettings.v1` report nothing and are listed as not reported.
- herdr, tmux, Zellij and Rex are client modules, and GitHub is a scope module. Core records what a client reports and what you bound it to, and what a scope's source syncs; it never branches on a module's kind. Without them, the web app and scopes of projects you choose still work.

Current adapters are plugin-owned. This contract does not call for migrating working policy or orchestration code. Generalize a primitive when two independent modules or plugins need it, not an entire plugin workflow.

## Feature checklist

For every meaningful plan or PR:

1. Name the authoritative state and the core, module, plugin and adapter responsibilities.
2. Describe behavior when the module, plugin or adapter is absent or fails, preserving generic evidence and safe core behavior.
3. Identify compatibility and regression tests, including relevant cross-repository checks.

Do not put plugin-ID or module-kind conditionals in coordinator or web core, workflow reducers in adapters, or fake prompts in place of plugin actions. Adapters translate; they do not become a second workflow authority.
