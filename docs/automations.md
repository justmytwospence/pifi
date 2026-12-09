# Automations

An automation is unattended work PiFi starts for you. The simplest one turns a trigger (a schedule, a webhook, another task finishing, or Run now) into one task in one project, as it always has. An automation can also work through **items**: it takes work from a source, runs each piece as a task on its own branch, and takes it as far as the automation asks and the project allows. You come back to plans, commits, pushed branches or pull requests, each in the place its project reviews work.

Nothing lands, merges, promotes or releases unattended. A person always takes the last step.

## The parts of an automation

| Part | What it says | Choices | Default |
|---|---|---|---|
| Trigger | When it fires | Manual, once, cron, webhook, another task done | Manual |
| Target | Where it works | One project, several projects, a scope's projects | One project |
| Source | What work it takes on | A task you write (its template); GitHub issues | A task you write |
| Recipe | How each item runs | One prompt; assess, then implement | One prompt |
| How far | How far it asks to take each item | Local commits, push the branch, open a pull request | Local commits |
| Pace | How much it may start | At once, starts per day, a review backlog limit, cost per day, allowed hours | No limits |

An automation that keeps every default behaves exactly as before: one task per firing. Changing any other part makes it work through items.

**Sources and recipes are extension points.** Each is a small core contract with a registry, keyed by kind (`packages/coordinator/src/automations/work/sources.ts` and `recipes.ts`). A new kind of work is a new source or recipe on the same engine, not a new feature ([modules.md](modules.md)).

### Sources

- **A task you write.** Each firing makes one item per target project from the task template. `{{project.name}}` names the project.
- **GitHub issues.** The automation watches each target project's open issues and takes those that are opted in: an issue whose status (the repository's own issue status, else its board column) is one you list, such as Todo, or that is assigned to you. Required labels narrow it, and skip labels hold an issue. It checks every 15 minutes by default (5 to 1440), and Run now checks at once; its trigger is Manual. An issue that already has a branch, worktree, session or open pull request is left alone. Issues that name the same branch in their first lines (`**Branch:** \`name\``) become one item, up to three, and an issue that says it is not code is held.

### Recipes

- **One prompt.** The task is the automation's template, with `{{item.title}}`, `{{item.url}}`, `{{item.number}}`, `{{item.repository}}` and `{{item.body}}` for an issue.
- **Assess, then implement.** First the agent reads the issue and the code and writes a plan without changing anything, ending with `PIFI_OUTCOME: ready`, `plan` or `no_change`. If it is ready and the project allows more than a plan, the same task and session continue to implement it on the branch; otherwise the plan waits for you. The template's objective, if any, is added as extra instructions.

## The project decides how far

Each project has an **Unattended work** setting (Settings › Projects, the Unattended selector on each project in Settings › Scopes, or `pifi projects delivery`):

| Setting | Meaning | Default |
|---|---|---|
| Unattended work may | Plan only, commit locally, push the branch, or open a pull request | Commit locally |
| Base branch | Where work starts and pull requests target | The checkout's default |
| Branch name for issues | `{number}` and `{slug}` are filled in | `{number}-{slug}` |
| Open pull requests as drafts | | Yes |
| Preview URL | `{branch}` or `{slug}`; shown with pushed work | None |
| Never publish changes to | Globs (`*`, `**`, a trailing `/` for a folder) | None |

An item goes as far as the lower of what its automation asks and what its project allows. A project at Plan only lets the assess step run and stops there; a one-prompt automation's items are held in such a project.

## Items

Every piece of work an automation takes on is an item, shown in the automation's Items card and on **Automations › Activity** across all automations, grouped by outcome:

| Group | States |
|---|---|
| Ready to review | Committed locally, Branch pushed, Pull request open |
| Needs you | Plan ready, Needs you (with the reason), Waiting for your answer |
| In progress | Waiting to start (with the reason), Reading the issue, Implementing, Publishing |
| Held | Why it was not started: a skip label, marked as not code, no checkout, a branch that exists, the project allows plans only, earlier attempts did not land |
| Nothing to do, Failed, Landed | Nothing to change; failed; merged, or closed without merging |

An item starts as a task on a new worktree branch from the remote base, so it shows on the Board, in Sessions and in the issue's inventory like any branch. Its session's header names the automation.

**Publishing is PiFi's, not the agent's.** The agent is told not to push. When the task reaches Review, PiFi checks the worktree (uncommitted changes stop it), stops before publishing a change to a protected path, has the host push the branch with its own git credentials (never forced), and opens the pull request through the project's GitHub connection, so you are its author. The body closes the issue. PiFi then reads the commit's checks for an hour and follows the pull request: merged moves the task to Done, closed without merging cancels it. A key whose attempts were closed or failed twice is held until you allow another attempt.

Unattended work never answers questions. A run that waits on input for ten minutes shows as waiting for your answer and frees its slot.

## Pace and allowed hours

An automation's pace limits stop it from starting more: at most so many at once (and, across all automations, the number in the Automations list's footer, 3 by default), starts per day, how many may await your review, and cost per day. **Allowed hours** (such as 23:00-06:00 in your time zone) gate starting, not selecting, so the queue is visible ahead of time with the reason each item waits. When allowed hours end, an item whose task never launched goes back to the queue.

## Presets

New automation offers three presets that fill the editor:

- **Work on opted-in issues overnight.** Issues in Todo, assess then implement, open a pull request, 2 at once, 6 a day, stop when 6 await review, 23:00-06:00.
- **Start issues when they are opted in.** The same at any hour, checking every 5 minutes.
- **Run a chore across projects.** A task you write, run in each project of a scope, one item and branch per project.

Create an automation disabled and check it with **Preview**, which lists what it would start, hold or already has in progress, without writing anything.

## Ask PiFi

The morning digest includes what automations did in the last day, and the Ask page's side panel counts it.

## Limits of this release

github.com only. No Linear, no repositories without a remote, and notebook projects are not handled. Preview URLs come from a template, not GitHub deployments.
