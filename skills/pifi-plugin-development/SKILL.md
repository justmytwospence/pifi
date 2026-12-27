---
name: pifi-plugin-development
description: Develop new Pi plugins or change tools, commands, dialogs, structured results, entries, statuses, widgets, custom UI, or transport behavior with PiFi compatibility.
---

# PiFi plugin development

Before implementation, read [authoring](references/authoring.md) and [verification](references/verification.md).

For each new plugin or behavior change, assess and record the authoritative state and changed surfaces; classify each as adapter-backed, sufficiently supported by generic presentation, or explicitly documented terminal-only. Describe standalone, terminal and RPC behavior, behavior with an absent or failed adapter, and affected regression tests. Compatibility does not require identical terminal and web UI.

For maintained suite plugins, a terminal-only blocking interaction is a release failure. Use standard dialogs or publish a structured decision through the optional `pifi.remote-ui.v1` service. Cover the actual terminal path and the same decision after reconnect, not just RPC.

If a plugin starts work that outlives a Pi turn (background jobs, pipelines) and should count as agent time on the Time page, have it record that work as session entries and declare them in its adapter manifest's `ledger.work` (see [docs/adapters.md](https://github.com/justmytwospence/pifi/blob/dev/docs/adapters.md#agent-work-in-the-time-ledger-ledgerwork)); no PiFi-specific entry or code is needed.

Keep producer, adapter, regression tests and public documentation in one logical change. Report any unverified checks and limitations; do not claim compatibility on the strength of a single kind of test.
