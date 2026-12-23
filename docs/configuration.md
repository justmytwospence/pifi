# Configuration as code

PiFi can be configured from a file, so that what you set in the web app lives in version control next to your deployment: a `pifi.yaml` mounted into the coordinator, and `PIFI_*` environment variables for single settings. Whatever the file declares is applied by the coordinator, kept in sync when the file changes, and **locked in the web app**: the file wins. Everything it does not mention stays editable in the web app as before.

Nothing changes unless you turn it on. Without `PIFI_CONFIG` the coordinator behaves as it always has.

## Turning it on

Put the file (or a folder of files) where the coordinator can read it, mount it read-only, and point `PIFI_CONFIG` at it:

```yaml
services:
  pifi:
    volumes:
      - ./data:/data
      - ./config:/config:ro
    environment:
      - PIFI_CONFIG=/config
```

`PIFI_CONFIG` names one file, or a folder. A folder is read as every `*.yaml` and `*.yml` file in it, in name order, merged by top-level key; the same key (or the same name inside a section) in two files is an error that names both. Split it however you like: one file per project, one for automations, one for settings.

Start the file with a version and, for completion and validation in your editor, the schema:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/justmytwospence/pifi/dev/docs/schema/pifi-config.schema.json
version: 1
```

[`docs/schema/pifi-config.schema.json`](schema/pifi-config.schema.json) is generated from the same definition the coordinator validates with.

## Layers

From weakest to strongest:

1. PiFi's built-in defaults, and what is stored from the web app.
2. `pifi.yaml`.
3. `PIFI_*` environment variables, for the scalar settings listed [below](#environment-variables). Lists and objects (automations, scopes, rules, projects) are file-only.

Things in the file are named, never identified by PiFi's ids, so the same file works on every deployment: projects by `owner/repo`, hosts, profiles, scopes, automations and custom rules by name, built-in rules by id, and Git provider connections by `<kind>:<account>` (such as `pat:octocat`).

## An example

```yaml
version: 1

settings:
  automations:
    maxConcurrent: 3
  sessions:
    archiveEndedAfterDays: 7
    # Idle held sessions sleep (their Pi stops, they are not archived) after this many minutes;
    # a message or opening them wakes them. 0 never sleeps.
    sleepIdleAfterMinutes: 60

hosts:
  MacBook-Pro:
    checkoutRoot: ~/Projects

projects:
  acme/web:
    defaultHost: MacBook-Pro
    delivery:
      ceiling: pr
      base: develop
      branchTemplate: "feature/{number}-{slug}"
      protectedPaths: [.tools/, .env*]
      # Unattended work does nothing visible on GitHub outside these hours.
      publishHours:
        timezone: America/Los_Angeles
        spans:
          - { days: [mon], start: "17:00", end: "24:00" }
          - { days: [tue, wed, thu], start: "00:00", end: "24:00" }

automations:
  workdays:
    project: acme/web
    host: MacBook-Pro
    template: { title: Work the queue, objective: "" }
    sources:
      - { kind: issues, assigned: true, since: now }
      - { kind: branches }
    recipe: { kind: staged, coordinate: true }
    deliver: pr
    gates: { implement: ask }
    reactions: { baseMoved: rebase, checksFailed: fix }
    limits:
      activeHours:
        timezone: America/Los_Angeles
        spans:
          - { days: [tue, wed, thu], start: "04:00", end: "08:00" }
```

## What the file can declare

| Key | What | Identified by |
|---|---|---|
| `server` | Install settings: public URL, listen address, proxies, single sign-on. Read once when PiFi starts, mapped onto the `PIFI_*` variables below. Changing them needs a restart. | fixed keys |
| `settings` | Server-wide settings, one section per settings page: `automations`, `sessions`, `askPifi`, `time` (plan fees), `policies` (model classifications). | section |
| `hosts` | A host's checkout location. | host name |
| `profiles` | Pi profiles: provider, model, thinking, project trust, extra arguments, resources. | profile name |
| `policies` | `rules` (your own, by name) and `builtIns` (PiFi's rules by id: whether they are on, and their priority). | rule name, built-in id |
| `projects` | Project settings: default host and profile, concurrency, setup and checks, workspace sharing, worktree folder, and the whole delivery profile including `publishHours`. | `owner/repo` |
| `scopes` | Scopes, optionally fed by a GitHub source. | scope name |
| `automations` | Automations, with everything the editor sets. | automation name |

Hosts, projects and connections are things PiFi discovers; the file configures them but never creates them. A host that has not enrolled, or a project the catalog does not list yet, is a warning in Settings > Configuration, and its settings are applied when it appears.

What stays out of the file because it is state, not configuration: devices and sign-in, the Git provider connections themselves, tasks, runs, sessions, automation items and decisions.

For a staged issues watch, `coordinate: true` opts into grouping eligible issues into coherent changes before separate worktrees are started. It defaults to false and requires an issues source. See [automations](automations.md) for eligibility, dependencies and retry behavior.

### Hours

Allowed hours (`limits.activeHours` of an automation) and publish hours (`delivery.publishHours` of a project) use the same format: a time zone and spans of the week. Allowed hours restrict new starts, not already-started work or later approvals; publish hours independently restrict publishing.

```yaml
timezone: America/Los_Angeles
spans:
  - { days: [tue, wed, thu], start: "04:00", end: "08:00" }
  - { start: "22:00", end: "06:00" }      # every day; across midnight
```

A span without `days` is every day. `end` may be `24:00`. A span across midnight belongs to the day it starts on. Outside allowed hours an automation starts nothing new; outside publish hours unattended work does nothing visible on the Git provider (no push, pull request, update or retarget) and waits, while local work continues.

## Secrets

A value may reference the environment: `${NAME}`, `${NAME:-fallback}`, and `$$` for a literal `$` (the export writes every `$` as `$$`). Interpolated values are strings. `pifi config plan` never shows a variable's value, only its name. Hidden files (a name starting with `.`) in a configuration folder are ignored. A variable that is not set and has no fallback is an error that names the file and line.

The secrets the coordinator reads from the environment can also be read from a file, which is how Docker and Kubernetes secrets arrive: `PIFI_OIDC_CLIENT_SECRET_FILE=/run/secrets/oidc` is the same as setting `PIFI_OIDC_CLIENT_SECRET` to the file's contents. A secret may come from one place only (the environment, its `_FILE`, or `server:` in the file); two is an error rather than a silent choice. This works without a `pifi.yaml` too.

## Environment variables

Install settings (`server:`) and their variables. The environment wins over the file.

| `server:` key | Variable |
|---|---|
| `publicUrl` | `PIFI_PUBLIC_URL` |
| `listen` | `PIFI_LISTEN` |
| `trustedOrigins` | `PIFI_TRUSTED_ORIGINS` |
| `trustedProxies` | `PIFI_TRUSTED_PROXIES` |
| `sharedDomain` | `PIFI_SHARED_DOMAIN` |
| `logLevel` | `PIFI_LOG_LEVEL` |
| `pairingOnly` | `PIFI_PAIRING_ONLY` |
| `hostEnrollSecret` | `PIFI_HOST_ENROLL_SECRET` (or `_FILE`) |
| `oidc.issuer` | `PIFI_OIDC_ISSUER` |
| `oidc.clientId` | `PIFI_OIDC_CLIENT_ID` |
| `oidc.clientSecret` | `PIFI_OIDC_CLIENT_SECRET` (or `_FILE`) |
| `oidc.label` | `PIFI_OIDC_LABEL` |
| `oidc.scopes` | `PIFI_OIDC_SCOPES` |
| `oidc.ownerEmail` | `PIFI_OIDC_OWNER_EMAIL` |
| `oidc.ownerSubject` | `PIFI_OIDC_OWNER_SUBJECT` |
| `oidc.ownerGroup` | `PIFI_OIDC_OWNER_GROUP` |

Settings. A variable sets the setting over what the file says, and the web app shows it as set by that variable. This works without a file.

| Setting | Variable |
|---|---|
| `settings.automations.maxConcurrent` | `PIFI_AUTOMATIONS_MAX_CONCURRENT` |
| `settings.sessions.archiveEndedAfterDays` | `PIFI_SESSIONS_ARCHIVE_ENDED_AFTER_DAYS` |
| `settings.sessions.keepUnreadDays` | `PIFI_SESSIONS_KEEP_UNREAD_DAYS` |
| `settings.sessions.archiveWhenClosed` | `PIFI_SESSIONS_ARCHIVE_WHEN_CLOSED` |
| `settings.sessions.removeLandedWorktrees` | `PIFI_SESSIONS_REMOVE_LANDED_WORKTREES` |
| `settings.sessions.sleepIdleAfterMinutes` | `PIFI_SESSIONS_SLEEP_IDLE_AFTER_MINUTES` |
| `settings.askPifi.enabled` | `PIFI_ASK_PIFI_ENABLED` |
| `settings.askPifi.host` | `PIFI_ASK_PIFI_HOST` (a host name, or `none`) |
| `settings.askPifi.profile` | `PIFI_ASK_PIFI_PROFILE` (a profile name, or `none`) |
| `settings.askPifi.instructions` | `PIFI_ASK_PIFI_INSTRUCTIONS` |
| `settings.askPifi.digestTime` | `PIFI_ASK_PIFI_DIGEST_TIME` (`HH:MM`, or `off`) |
| `settings.askPifi.timezone` | `PIFI_ASK_PIFI_TIMEZONE` |
| `settings.askPifi.needsInputMinutes` | `PIFI_ASK_PIFI_NEEDS_INPUT_MINUTES` |
| `settings.askPifi.wakeOn.failed` | `PIFI_ASK_PIFI_WAKE_ON_FAILED` |
| `settings.askPifi.wakeOn.review` | `PIFI_ASK_PIFI_WAKE_ON_REVIEW` |
| `settings.askPifi.wakeOn.needsInput` | `PIFI_ASK_PIFI_WAKE_ON_NEEDS_INPUT` |

## What "the file wins" means

- **Locked.** The coordinator refuses to change what the file declares, with a 409 that says where: `Set in pifi.yaml (automations.workdays); change it there.` The web app shows those inputs read-only with the same note, and a `Copy as YAML` button that gives you the thing in the file's own terms. Automations, scopes, profiles and rules are locked whole; projects, hosts and settings per field, so declaring `delivery.base` of a project leaves its other settings editable. Locks apply only while a configuration source is in use.
- **Running is not editing.** Run now, item actions, decisions, pausing dispatch, pinning sessions to a scope and syncing a scope are never locked.
- **Removing is removing.** Taking a whole automation, scope, profile or rule out of the file deletes it (only if the file declared it; things made in the web app are never deleted by the file). Taking a field out of a project, host or settings section unlocks it and keeps its value.
- **Taking over.** An automation, scope, profile or rule made in the web app (or built in, such as the Default and Vanilla profiles) with the same name as a new declaration becomes that declaration, keeping its history; an automation is taken over only with the same kind of target (and the same project for one project). A profile changes only in the fields the file names. When two automations share the name, the file does not guess: it is an error. Taking a taken-over thing out of the file unlocks it and keeps it; only what the file itself created is deleted.
- **Unchanged is untouched.** Applying compares what the file says with what is stored and writes only a difference.

## When the file is wrong

An invalid file never stops PiFi and never half-applies. The previous configuration stays in force, and the error, with its file, line and path, appears in Settings > Configuration, as a banner across the web app, and in the log. A name that does not resolve (an unknown host, profile, scope or connection referenced by an automation, scope, project or rule) is an error of the whole file. If PiFi starts with a broken file, it starts without applying it and what an earlier file declared stays locked, unless the file has a `server:` section: server settings are read only at start, so PiFi then refuses to start until the file is fixed rather than listen or sign in on defaults.

## Reloading

PiFi looks at the file every 5 seconds and applies it when its content changes. You can also send the coordinator `SIGHUP`, call `POST /api/config/reload`, run `pifi config reload`, or press Reload in Settings > Configuration. `server:` values are read once when the coordinator starts: changing them shows "restart PiFi to apply" and takes effect then.

## The command line

- `pifi config check [path]`: validate a file or folder offline (default `$PIFI_CONFIG`): schema, interpolation, duplicates, secrets. Prints `OK` or `<file>:<line>: <message>` and exits 1. Run it in CI before deploying.
- `pifi config plan [path]`: what the running coordinator would change if it applied this file or folder (create, update, take over, delete, with the fields), changing nothing. It reads the real data, so it also catches a name that does not resolve there.
- `pifi config status`: what is in force, when, and what it manages.
- `pifi config reload`: apply now and print the status.
- `pifi config export [--kind <k> --id <id>]`: print the current configuration as YAML, to start a file from what you have already set in the web app. The whole export is a valid configuration; trim it down to what you want locked.

## Quick Actions

Quick Actions are commands you name for a project and run in a session's worktree from the session's **Details** (or its menu): tests, a build, a deploy script. They are not part of `pifi.yaml`. Each host has its own list in `quick-actions.json` in the host agent's state directory (`PIFI_STATE_DIR`, else `~/Library/Application Support/pifi` on macOS and `~/.local/state/pifi` on Linux), so only someone with that machine's account decides what can run there. The web app cannot add, change or add arguments to a command, and a repository cannot ship one.

```json
{
  "version": 1,
  "projects": [
    {
      "projectId": "prj_01J...",
      "checkoutPath": "/Users/me/Projects/atlas",
      "actions": [
        { "id": "status", "label": "Git status", "command": "git status --short", "timeoutSeconds": 30 }
      ]
    }
  ]
}
```

- **The file** must be a regular file that belongs to the host's user and is closed to others (`chmod 600`), at most 128 KiB, outside the project's checkout. One mistake disables the whole file, and Details says where it is. It is read each time, so a change needs no restart.
- **`projectId`** is shown under Quick Actions while the project has none. **`checkoutPath`** is the real path of the project's main checkout, not of a worktree or a link; the actions apply to all its worktrees.
- **An action** has an `id` (lowercase letters, digits and hyphens), a `label`, a `command` run with `/bin/sh -c`, and an optional `timeoutSeconds` (1 to 1800, 600 by default). A project has at most 32.
- **Before it runs** you see the exact command, host, worktree, branch and time limit. What you confirm is good for one start within 5 minutes: when the command, the branch or the commit changed since, the host asks you to review it again. Uncommitted changes are not part of that check, and a command such as `pnpm test` runs whatever the checkout's own scripts say, as the host's user.
- **While it runs** no other action starts in that worktree and the worktree is not removed. It gets no input, and only `HOME`, `PATH`, `USER`, `LANG` and `TMPDIR` from the host agent's environment, so `PATH` may differ from your shell's. Cancel, the time limit and the end of the command stop everything it started; use a session for a server that should stay up.
- **Its output**, the last 16 KB, stays in the host agent's memory for 15 minutes and is neither stored nor logged. How the last run in each worktree ended is kept.
- **A restart** of the host agent stops running actions and marks them interrupted; nothing is run again. After a crash, what an interrupted action did is not known.

Only a browser signed in as you can list or run them, over a host link that is HTTPS or loopback.
