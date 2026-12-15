# Automations

An automation is unattended work PiFi starts for you. The simplest one turns a trigger (a schedule, a webhook, another task finishing, or Run now) into one task in one project, as it always has. An automation can also work through **items**: it takes work from its sources, runs each piece on its own branch, takes it as far as the automation asks and the project allows, and then keeps it in that state (up to date with its base, its checks passing) until it lands. You come back to plans, commits, pushed branches or pull requests, each in the place its project reviews work.

Nothing lands, merges, promotes or releases unattended. A person always takes the last step.

## The parts of an automation

| Part | What it says | Choices | Default |
|---|---|---|---|
| Trigger | When it fires | Manual, once, cron, webhook, another task done | Manual |
| Target | Where it works | One project, several projects, a scope's projects | One project |
| Sources | What work it takes on | A task you write (its template); GitHub issues; your open pull requests | A task you write |
| Recipe | How each item runs | One prompt; assess, then implement | One prompt |
| How far | How far it asks to take each item | Local commits, push the branch, open a pull request | Local commits |
| Pace | How much it may start | At once, starts per day, a review backlog limit, cost per day, allowed hours | No limits |
| Ask me before | Which steps wait for your go-ahead | Starting, implementing, publishing, updating from the base, fixing checks | None |
| When things change | What it does about work that stands | The base moved: rebase or nothing. Checks fail: the agent fixes them, or it is flagged | Both on when it publishes |

An automation that keeps every default behaves exactly as before: one task per firing. Changing any other part makes it work through items.

**Sources and recipes are extension points.** Each is a small core contract with a registry, keyed by kind (`packages/coordinator/src/automations/work/sources.ts` and `recipes.ts`). A new kind of work is a new source or recipe on the same engine, not a new feature ([modules.md](modules.md)). Nothing in the engine is specific to one repository's workflow: base branch, branch names, drafts and protected paths are the project's settings, and GitHub and git operations stay behind the repository connection and the host.

### Sources

An automation has one task you write, or one or both of the watched sources. Watched sources are checked every 15 minutes by default (5 to 1440), and Run now checks at once; the trigger of such an automation is Manual. On an enabled automation that coordinates issues the button reads **Run batch now**: it also lets what is queued at that moment start outside the allowed hours for a while ([Run batch now](#pace-and-allowed-hours)).

- **A task you write.** Each firing makes one item per target project from the task template. `{{project.name}}` names the project.
- **GitHub issues.** The automation takes each target project's open issues that are opted in. You choose what opts an issue in, in any combination: a status you list (the repository's own issue status, else its board column), such as Todo; being assigned to you; or a label. With a status or assignment set, labels narrow the choice; alone, a label opts an issue in. Skip labels hold an issue. An issue that already has a branch, worktree, session or open pull request is left alone, and one that says it is not code is held.
- **Your open pull requests.** Pull requests you opened from a branch of the repository are taken over as they are: nothing is started for them, and from then on they are kept up to date like work PiFi published (below). A pull request that closes an issue the automation also selected is the same item.

**From now on.** The issues source starts with what is opted in after the automation is turned on. Issues that already matched at that moment are listed as held, each with a Start it action, so turning an automation on never starts a backlog at once. Choose "Everything that matches" to take the backlog too. The moment is when the automation is turned on (a Run now while it is off does not count), and turning it off and on again starts from the new moment. The whole backlog is held, however large; a poll reads at most 20 new descriptions per project, so a large backlog shows up over a few polls.

An issue that gets a branch, a session or a pull request somewhere else while its item waits is held ("work already exists elsewhere") instead of started twice; if the pull request is your own and the automation also takes those over, the waiting item becomes that pull request's item. An issue whose earlier attempt was merged, accepted or needed no change is listed as held with Allow another attempt, not silently left out.

**Grouping.** Several issues can be one item, one branch and one pull request, in three ways. Issues that name the same branch in their first lines (`**Branch:** \`name\``) are grouped when they are selected, up to three. The assess step sees the other issues still waiting in the repository and may propose taking some into the same change (`PIFI_COMBINE: #12 #15 why`); PiFi then asks you, and Combine them takes those issues in and has the plan written again. And an item that is not past its plan has a Combine with action for other issues that have not started. An item holds at most six issues. An issue named in a proposal waits for your answer instead of starting by itself. Issues are combined into a plan that is ready, not into one that is being written, and the plan is then written again once for all of them. What you combined stays combined when the source is read again.

**Coordinating issues.** For a staged issues watch, opt in with **Coordinate related issues** (or `recipe: { kind: staged, coordinate: true }`). PiFi reviews eligible queued issues together before creating separate worktrees, choosing the smallest set of coherent changes rather than grouping merely because files overlap. It reads at most 20 candidates per planning page and puts at most six issues in a group. Declared branches, manual combinations, stacks, held issues and existing work keep their usual paths. A single eligible issue is assessed normally.

The first issue's worktree and task are reused for its group's assessment; each group gets its own assessment and implementation approval. Necessary predecessor groups must land before dependent groups start; independent groups can proceed. If grouping fails or its inputs change repeatedly, the item needs your attention: review its session and request changes to retry, or cancel to release the reservation. A missing provider holds work rather than launching speculative per-issue work; a missing host waits. The coordinator enforces these rules without a plugin.

**Batches.** One planning pass for one project is a *batch*: one planning pass → proposed changes → each started change's task, worktree and session → per-change assessment and implementation runs. The planner proposes the changes (a change is one or more issues, and its reason and predecessors are kept as the plan's snapshot); only a change that starts gets a task, a worktree and a session, so a batch of nine issues can be nine proposed changes with one session and one worktree while the other eight wait for the pace and hours. Sessions therefore need not equal issues, and the page never counts pull requests that do not exist. A batch is named by its automation and the local date and time it started, never by an issue. It is identified by its planning seed, so a Run batch now click resumes the batch it belongs to rather than starting another, and it is read from the coordinator (`GET /api/automations/batches`, `/batches/:id`), including batches that were already running. Pre-existing pull requests taken over and issues you queued or released by hand are not part of a planning pass and are not batched. Against an older coordinator the pages and counts fall back to the per-item behavior.

- **Batches page** (Automations › Batches, `/automations/batches`, always visible): every batch, newest first, working ones above finished ones, discarded plans folded under Discarded; an automation's **View batches** link filters to it. A batch opens full width: why it was grouped (from the plan's snapshot; an all-singleton plan says so), then its changes as Needs you, Working, Waiting to start and Finished, in the planner's order, each with its issues, reason, predecessors, real stage and what it waits for, with links only to work that exists (`Not started` has none). A turned-off automation says so instead of a start time. A discarded plan is a read-only record.
- **One row in Attention.** When requests of a batch need you (an assessment question, an approval, a failed run, finished work to review, a session notice, an open decision of one of its items), Attention shows one row, `1 needs you · 8 queued`, at its most urgent request's place. It opens the whole batch overview with one request expanded at a time (`1 of 3 requests`); replies, approvals, dismissals and reviews act on that request only, and there is no batch-wide approve or delete. Resolving one shows the next of the same batch; resolving the last removes the row. A batch with nothing waiting on you stays out of Attention even when work is queued. The Attention count and nav badge count the batch row once; History still records each resolved request. Requests match a batch only by exact task, session or decision ID, never by repository, title or date, and `?item=`, `?decision=` and `?batch=<seed>` links open the exact request or row.
- **Start limits.** What starts is still decided by the pace limits, hours, dependencies between changes and the project's controls; the batch page only reports the state.

**Stacks.** An issue whose first lines name a base (`**Base:** \`branch\``) is stacked on that branch: it starts from it once the work that owns it is committed, and its pull request targets it. A pull request you opened against another branch is stacked the same way. When the work below lands, the item is pointed at the project's base again (its pull request is retargeted) and rebuilt on it with only its own commits. Work is updated before what is stacked on it.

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
| Update from the base at most every | Hours between updates of a branch whose base moved; sooner when a conflict is predicted | 6 |
| Publish only during these hours | When unattended work may do anything visible on the git provider; see below | Any time |

An item goes as far as the lower of what its automation asks and what its project allows. A project at Plan only lets the assess step run and stops there; a one-prompt automation's items are held in such a project.

**Publish hours** keep unattended work out of sight outside the hours you name, such as the days a client pays you and the evening before. Outside them nothing is pushed, no pull request is opened, no branch is updated or pushed again after its base moved, and no stacked pull request is retargeted. The item waits with "Publishes Tue 00:00 (...)" as its reason and goes on when the hours open. Local work is not held: a plan is made, code is written and committed, and a branch is rebuilt locally. They are hours in the sense below, so a project can have several spans, each optionally on some days of the week, in one time zone.

**The setting is read when it matters, not when the item started.** Lower a project (or turn its Auto-start off) and work that is already running stops there: a plan is not implemented, commits stay local, and nothing that is already published is updated, fixed or pushed again until you allow it. The same holds for pull requests that were taken over. The item says so.

## Items

Every piece of work an automation takes on is an item: one or more subjects (issues, a project's chore, a branch), one branch and one worktree. It stays open until its work lands or is dropped. Items show in the automation's Items card and on **Automations › Activity** across all automations, grouped by what they need:

| Group | States |
|---|---|
| Ready to review | Committed locally, Branch pushed, Pull request open |
| Needs you | Waiting for your go-ahead, Plan ready, Needs you (with the reason), Waiting for your answer, and standing work that is blocked: it conflicts with its base, its checks stay red, or its branch diverged |
| In progress | Waiting to start (with the reason), Reading the issue, Implementing, Fixing checks, Publishing, Updating from its base |
| Held | Why it was not started: it was already there when the automation started, you skipped it or moved its task to the Backlog, a skip label, marked as not code, work on it exists elsewhere, no checkout, a branch that exists, its project left the automation's target, the project allows plans only, earlier attempts did not land |
| Nothing to do, Failed, Landed | Nothing to change; failed; merged, accepted (you accepted work that has no pull request), or closed without merging |

An item follows its task. Moving the task to the Backlog holds the item and frees its slot; deleting the task ends unpublished work; accepting the task of work without a pull request ends the item as accepted.

### Stages

An item's work happens in stages, all in its own worktree:

| Stage | What runs | Kind |
|---|---|---|
| Assess, implement, or the one prompt | The recipe's steps | A board task with a session |
| Fix | Make failing checks pass | The same task and session, or a new one for work that was taken over |
| Publish | Push the branch, open the pull request | The host and the repository connection; no session |
| Update | Rebase on the base, run the project's checks, publish again | The host; no session |

An agent stage is a task on the Board, in Sessions and in the issue's inventory like any branch, and its session's header names the automation. The other two are operations PiFi performs itself.

**Work is done on a branch of its own.** The branch is new, started from what the remote base has (commits that exist only on your local base are not the item's to publish). A branch an issue names with `**Branch:**` must be a plain branch name; an item whose branch is a base branch, belongs to other work, or already exists on the remote is held, and the first push refuses to extend a remote branch that appeared meanwhile. A named branch that exists only in the host's checkout (a local branch you never pushed) is refused when the worktree is created: the host never checks it out, the task stops at once with the reason and without retries, and the item waits for you (needs you) until you rename or delete the branch and run it again. A host that cannot check this (older than `workspace.newBranch.v1`) refuses the start the same way. Names PiFi makes up keep the old behavior.

**Publishing is PiFi's, not the agent's.** The agent is told not to push. When the task reaches Review, PiFi checks the worktree (uncommitted changes stop it), stops before publishing a change to a protected path (on every push: the whole change the first time, later the commits added since, and the whole change again after an update), has the host push the branch with its own git credentials, and opens the pull request through the project's GitHub connection, so you are its author. The repository connection writes what closes the issue. A key whose attempts were closed or failed twice is held until you allow another attempt.

Unattended work never answers questions. A run that waits on input for ten minutes shows as waiting for your answer and frees its slot.

### Asking first

Each step can wait for your go-ahead (**Ask me before**): before it starts, before it implements the plan, before it publishes, before it updates a branch from its base, before it fixes failing checks. "Assess, then wait for me" is asking before it implements. The item then waits on a [decision](#decisions) with four answers: go on; ask me later (it is hidden until then); always (the automation stops asking before this step); skip (it stays as it is without that step: a plan stays a plan, commits stay local, the branch is not updated for this change of its base; skipped at its start, it is held until you start it).

Your go-ahead does not jump the queue. New work you let start observes the automation's pace and allowed hours; a plan you let be implemented continues outside those hours, subject to pace and while the automation is on. An update or fix you confirmed still waits for a free worktree. The go-ahead is kept meanwhile and not asked for again. An automation that asks before starting asks about as many items as it could start, not about its whole queue, and turning it off withdraws those questions.

**Replying to a plan.** An assessed plan that needs your answer, or waits for your approval to implement, opens in Attention as the plan itself: what it needs from you first, then the change, its assumptions and follow-up, and the full assessment, with the whole batch beside it inside the batch row (or, for a plan outside a batch, the other groups of its batch beside it or folded above it on a narrow screen, with **Open the full batch** linking to its page). **Queue reply** sends your guidance to the same session for another assessment of the same issues, on the same worktree and branch; it never approves implementation. Accepting a reply and running it are separate: when the automation's slots are all taken, or the project is at its limit of concurrent runs, the reply is accepted all the same and the item waits as **Revision queued** on the same task (the earlier approval is withdrawn, and the plan leaves Attention). It goes on when a slot is free, before new work starts, within the same slot and cost limits but not the allowed hours, and without a new worktree or start; neither the dispatcher nor **Run now** launches it before then. If its task is canceled or moved to the Backlog meanwhile, it follows the task; if its session can no longer take it (archived, read-only, or the task moved to another session), the plan comes back to you with the reason, and your guidance stays on its task. A revised plan that is ready asks for approval again, even where the automation would not ask, and an approval given for the earlier plan does not apply to it. A reply is refused, with the reason, while the session is working, taken over, archived or read-only, its host is offline, dispatch is paused, the automation or project is off, another limit (such as the daily cost) is reached, or the plan changed since you read it. A plan the automation was told to leave as a plan (Plan only) is read-only. Your guidance is kept as a draft in the tab until it is sent.

**Decisions, checks and evidence.** The assess step ends with a footer of seven fields: the change, its assumptions, anything blocking, what comes later, one recommendation, a check still to run, and a question. A question is asked only when the choice is truly yours: two to four short, distinct, concrete choices and the one it recommends. A footer with the old four fields still reads as before; a footer that tried the new fields and got them wrong, or that contradicts its own outcome, is never ready: it stops at an ordinary blocked review. A question always stops `ready`; so does a blocker.

- **A choice** (where the project lets the plan be implemented) is a real decision request, with the recommended answer first and *Recommended: ...* in its body, and no Continue, Always or Skip. Answering it sends only the label you chose to the same session as guidance for another assessment. That is the same revision as typed guidance (same task, session, host and policy checks, a busy slot queues it), a revised plan always asks for approval again, and an answer is never a go-ahead to implement. Typed guidance withdraws the open question; an answer that arrives after that is refused. If the answer cannot be sent (dispatch paused, host offline, the plan changed since it was asked), the plan comes back as a blocked review with your answer kept in its note. An answer given while the coordinator was down is replayed once. The choice counts toward the review limit like an approval. Where the project only plans, the question stays in the plan, read-only.
- **A check before merging** (something that cannot run offline, such as CI) goes next to a ready plan. It does not block, it is not treated as passed, and the implementation step is told to run it where it can and to report it unverified otherwise.
- **Evidence needed before any safe work** (a plan, a recommendation, a check, no blocker and no question) leaves the item as a plan that is *Waiting for evidence*: its task is in Review, it raises no request in Attention and takes no review slot. **Reassess with evidence** sends what you found through the same revision path, once; nothing retries it on its own.
- **Older blocked plans** keep their blocker text as written; no choices are invented from it.

### When things change

Work that stands (committed, pushed, or with a pull request open) is watched: the tip of its base and of its own branch on GitHub every five minutes, its commit's checks for an hour after each push, and its pull request. What happens to it is an event, and the automation's setting says which step answers the event.

| Event | Answer (the default when the automation publishes) | Or |
|---|---|---|
| Its base, or the branch it is stacked on, moved | Update: rebase, run the project's checks, publish again | Nothing |
| Its checks fail, after an update or on the pushed commit | Fix: an agent stage makes them pass, then it is published | Flag it for you |
| Its pull request was merged | Landed; the task moves to Done, and what was stacked on it moves down | |
| Its pull request was closed without merging | Dropped; the task is canceled | |
| Its branch is already in the base (no pull request) | Landed | |
| Someone pushed to its branch | Its checks are read again for the new commit | |

**One writer per worktree.** A step starts only when the worktree is free: no session is working in it, you have none of its sessions open, its task is not running or taken over, and the tree is clean. Until then the event waits on the item, with the reason. This holds for a step you confirmed hours ago too, and an update looks once more right before it publishes: if someone started working in the worktree while its checks ran, the branch is put back and nothing is pushed. One event that waits does not hold up another: failing checks are fixed while an update waits for its interval.

**What ended stays ended.** A pull request is the item's own by number, and it is read again right before an update publishes: one that was merged or closed meanwhile is never pushed over or brought back. A restart, or a host that goes away, in the middle of publishing or updating loses nothing: publishing goes on and an update is put back from its restore point once the host is connected again.

**Updating a branch** (ready pull requests as well as drafts). The host fetches, takes the remote branch's new commits when it only moved ahead, and rebases onto the new base, replaying only the item's own commits (those after the point where it left its base or the work it is stacked on, remembered from its first publish) even when the base itself was rewritten. A branch that already contains its base is left alone. Nothing is published until the project's checks pass on the new commits. Then the branch is published again only as far as it already was, and the push replaces exactly the commit that was on GitHub when the update started (`--force-with-lease` against that commit), never anything else; a push that only adds commits is never forced. If the rebase conflicts, the remote and the worktree have diverged, or the push is refused, the branch is put back as it was and the item says what is in the way, with the conflicting files. The base a branch follows is the remote one. Commits that exist only on your local base (work you have not pushed yet) are never pulled into an item's branch; only a branch that was itself built on such commits (a patch stack on an upstream that moved) follows the local base, and its item says so. It is tried again when the base moves on, or after you push to the branch.

**How often.** A base that moves all day does not rewrite your pull requests all day: a project's Unattended work setting says how often at most (every 6 hours by default). Inside that interval an update still runs at once when a conflict with the new base is predicted (for hosts that can predict it), and work stacked on other work follows it at once.

**Fixing checks.** When the project's checks fail after an update, the same task goes back to work with the failing output, on the rebased branch, and the result is published with the same exact-commit push. When checks fail on the pushed commit, it gets where to read them and its commits are pushed as an ordinary push. A failure that is flaky is run again, not fixed with a commit. Two fixes are tried per branch head, and a move of the base does not start the count again. A fix that does not make it (its limits ran out, it stopped for you, it touched a protected path, or you canceled it) puts the branch back to how it was published, not rebased and without the fix's commits, and the item needs you. Canceling a fix gives up the fix, not the work. A fix takes one of the automation's slots like any other agent stage, and waits for one.

## Pace and allowed hours

An automation's pace limits stop it from starting more: at most so many at once (and, across all automations, the number in the Automations list's footer, 3 by default), starts per day, how many may await your review, and cost per day (everything of the automation that ran in the last 24 hours, fixes on older work included; a run that reports no cost counts as nothing). **Allowed hours** (such as 23:00-06:00 in your time zone, optionally only on some days of the week, such as Tuesday to Thursday 04:00-08:00) gate starting, not selecting, so the queue is visible ahead of time with the reason each item waits. When allowed hours end, an initial item whose task never launched goes back to the queue. Already-started work, including approved plans, retries and fixes, continues outside the window; project publish hours still apply. Task-backed plans awaiting implementation approval or a choice, including snoozed decisions, count toward the review limit; a plan waiting for evidence does not. Active initial work reserves review capacity, while unstarted gates and grouping turns do not count as outstanding reviews.

**Run batch now.** On an enabled automation that coordinates issues, Run now starts the queue outside the allowed hours: the issues queued and not started when you press it, including groups already planned and waiting their turn, may start for up to four hours (one work window) as if the hours were open. Everything else still applies: the pace limits (recent starts still count, so it may start fewer than are queued, or none yet), dependencies between groups, retry cooldowns, the project's controls, your decisions and publish hours. Issues that turn up later, held issues and pull requests taken over wait for the hours as before, and the saved hours do not change. An issue's grant ends when it starts, is held or ends, when the automation is turned off or its scope changes, or after four hours. Its history entry reads Batch start requested, which does not mean anything started: what started, or what kept it from starting, shows on the items and the occurrence. Scheduled checks, webhooks and Run now on other automations behave as before.

**Hours** are one time zone and one or more spans. A span has a start, an end (`24:00` is the end of the day) and, optionally, the days of the week it starts on; with no days it is every day. A span across midnight belongs to the day it starts: Friday 23:00-06:00 runs into Saturday morning, and Saturday's own night does not count. Several spans add up: Monday 17:00-24:00 plus all of Tuesday to Thursday is the evening before three workdays and the workdays. The same hours are used for an automation's allowed hours and a project's publish hours. Hours stored as a single span before spans existed are read as one.

## Presets

New automation offers three presets that fill the editor:

- **Work on opted-in issues overnight.** Issues in Todo, assess then implement, open a pull request, 2 at once, 6 a day, stop when 6 await review, 23:00-06:00.
- **Start issues when they are opted in.** The same at any hour, checking every 5 minutes.
- **Run a chore across projects.** A task you write, run in each project of a scope, one item and branch per project.

Create an automation disabled and check it with **Preview**, which lists what it would start, hold or already has in progress, without writing anything.

## Decisions

A decision request is PiFi's record of something asking you to decide: who asks, the project and session it concerns (when it has them), a title and a text, evidence (labelled facts and links), the choices offered, your answer with who gave it and when, and how the answer reaches the asker. The standard choices are continue, snooze (hidden until a time), always (the asker keeps a standing rule and stops asking) and skip; an asker can add its own, as the proposal to combine issues does. An item at a step you asked to confirm is the first asker. Its request is withdrawn when the item ends or no longer needs it, and requests settled more than 90 days ago are forgotten.

A request can name the session it concerns. In Attention it then sits with that session's item (which also shows the session that started it), marked "decision" and listed first in its group like anything else that blocks other work, and its choices show where the item opens; it is not listed a second time. Requests that no item stands for form a Decisions group after Needs input. Decisions also show with the automation's item, in the Ask PiFi digest, and by `pifi decisions` (`pifi decisions answer <id> <choice> [--hours n]`). They are shown from the record alone: nothing in the record, the REST API (`GET /api/decisions`, `POST /api/decisions/:id/answer`) or the pages depends on who asked, so an outside tool can post decision requests later without changes here. That outside API, with a callback for the answer, is not built yet; today an answer is delivered inside the coordinator. Decision requests do not send push notifications yet.

## Ask PiFi

The morning digest includes what automations did in the last day and the decisions waiting for you, and the Ask page's side panel counts it.

## What is built, and what only has room

An item's life does not have to end when its work is published or landed: stages, events and decisions are general, and the same parts carry steps after landing. Built now: the stages and events above, a decision before any stage, and decisions with snooze, always and skip. Left room for, not built:

- **Steps after landing.** A stage that runs once work is in its base (deploy, verify, a soak period) and an event that undoes it (revert on failure). The item would stay open past Landed; today it closes there.
- **Project commands as stages.** Bringing a preview up when a branch is pushed and down when it lands, or a project's own land or promote script behind a decision.
- **More events.** Changes requested or review comments on a pull request, failing checks on the base itself, an issue edited after its plan was written, a schedule firing again for work that is still open (today a new firing starts new work).
- **More answers.** Marking a draft ready and requesting a reviewer, a one-tap Land for projects without pull requests, and writing an issue's status back.
- **"Redo from the new base"** as an answer to a conflict, for mechanical work such as dependency updates where starting over is cheaper than resolving.
- **Decisions from outside tools**, and push notifications for decisions.

## Limits of this release

github.com only. No Linear, no repositories without a remote, and notebook projects are not handled. Preview URLs come from a template, not GitHub deployments. Stacked work needs the branch below it on GitHub before it can be updated from it. Branches are pushed to and updated from `origin`, so a fork whose work goes to another remote is not handled. A session for the assess step starts with the automation's Pi profile; there is no separate plan-mode start.
