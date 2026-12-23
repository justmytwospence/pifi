# Time

Time is the page that shows where your attention went and what your agents did while you were elsewhere: attention, agent time, waiting and model cost, by project, for a day, the last 7 days or the last 30. The ranges roll: they end today (or on the day you step back to), so the current one is never half empty. It is for noticing whether your attention is going where you want it to, and for knowing what a project cost in your time and in model spend. Billing is not built on it yet.

The page has three views on one surface:

| View | Answers |
|---|---|
| **Breakdown** | Where did my attention, my agents' time and the money go? Pick a measure in the headline row (attention, agent-hours, waiting, cost or tokens) and group by project and Pi session, or, for cost and tokens, by model and effort level. A map of the whole range, the days (or hours) it is made of, and a table follow both. Point at anything to see its share everywhere; select a project to focus every view on it |
| **Timeline** | What did my days actually look like? The last seven days as a strip, and one day in full: where your attention was, how many agents were running or waiting, and a lane per Pi session or per project. Drag across the day to measure any stretch; the panel beside it totals that stretch |
| **Efficiency** | How much agent work does an hour of me buy, and where did agents wait on me? Leverage per project, whose agents waited and what you were on meanwhile, how fast you came back, and what slow returns cost in prompt cache |

The range, the scope and the focused project are in the address, so a view can be linked. The scope is the one Sessions and the Board use. `g m` opens the page.

### Reading the Breakdown

Every number on the page is a **measure**: Attention, Agent-hours, Waiting on you, Cost or Tokens. Select one in the headline row; **Where it went** becomes a map of the range sized by it, with a tile per group and the group's parts inside, and the table beside it sorts by it. A **Group by** switch above the map picks the groups: Project (its Pi sessions inside) or Model (its effort levels inside). The switch is only there for cost and tokens, because attention, agent time and waiting are not split by model. Ratios such as leverage, parallelism and cache hit are never tile sizes, since they do not add up; they are shown beside the numbers they come from. Estimated attention is the lighter part of a tile. Sessions and effort levels too small to draw fold into one faint tile per group.

- The headline numbers follow the pointer: a project or session in the map or the table, or a day in the bars, shows its own numbers there, with its name beside each label. Elsewhere they show the focused project, or the range.
- Point at a tile for all of its numbers (for a project, also its agent wall-clock, how parallel its agents ran, and its largest sessions). The same project lights up in the bars and the table, and pointing at either lights it in the map.
- Select a project to focus on it: its sessions fill the map, and every view follows. Select All projects above the map, or press Esc, to go back. Grouped by model, select a model (in the map or the table) to open its effort levels instead.
- With a project focused, pointing at a session in the map or in the sessions list lights it in both. Select it in the map to open it, or to open its day in the Timeline.
- Below the map, for the time measures, your attention grows up from the middle line and agent-hours down from it, each on its own scale. The narrow bar inside each agent-hours bar is wall-clock: how long at least one agent was running. A tall bar around a short core is a day of many agents at once. For cost and tokens, cost grows up (stacked by model when grouped by model) and tokens down, with cache reads as the narrow bar inside. Select a day (an hour, for a single day) to narrow the map to it; select it again, or its chip above the map, to see the whole range.
- **Plan fees**, above the table, sets what you pay each month.

### Working the Timeline

- Pick a day in the strip, or drag across part of a day to open just those hours.
- Pinch, or hold Ctrl or Cmd and scroll, to zoom around the pointer; scroll sideways to pan; double-click to fit the day.
- Drag across the day to select a stretch. The panel shows your attention, agent-hours, leverage, waiting and the split by project for exactly that stretch, and can zoom to it.
- Select a visit for what it was and what ended it, or a lane's name for that session's numbers and a link to it.
- Lanes can be Pi sessions or whole projects, sorted by first activity, your attention, agent time or waiting, and narrowed to sessions you visited. Subagents are hidden until you ask for them.

Beside the day chart is a **dial** of the same seven days: a 24-hour clock face with midnight at the top and a ring per day, the newest outermost. Arcs are your visits in project colors and the amber edge is where agents waited on you; point at it to read a moment in the centre, and select a ring to open that day. Its **7d / Day** switch shows the selected day alone instead, with a band for agents running inside your visits and waiting outside them.

### On a phone

Under 768 px wide the page keeps its three views and shows less in each. The view chips and the range sit under the title; the scope and the estimates switch are behind View options in the title bar. Charts answer a tap instead of a pointer: tap a bar to read that day or hour above the chart, and tap it again to clear it.

- **Breakdown**: attention, agent-hours and waiting first, then cost: the two phone views one after the other. Tap a number to chart it and to rank projects by it; tap a project to focus on it and list its Pi sessions.
- **Timeline**: the seven days as a dial, the day's You and Agents lanes, and the day's Pi sessions with the most attention first. Drag a finger along the lanes to read one moment; tap a session for its visits. Zooming, measuring a stretch, lanes per project and sorting need a larger screen.
- **Efficiency**: the same numbers, leverage and waiting as ranked lists, and how fast you came back.

## The words

- **Pi session**: one conversation, as everywhere in PiFi.
- **Run**: one agent turn, from a prompt to the agent settling. A steer during a run belongs to it. A run that is still open when the next prompt arrives more than an hour later was interrupted and ends at its last entry; a long tool call does not end it.
- **Visit**: one continuous stretch of your attention on one Pi session. A Pi session has many visits.
- **Sitting**: one continuous stretch of you working at all, across every session and device. A sitting is a sequence of visits less than five minutes apart. The gap between two visits in a sitting is **bridged time**: you were probably in another window or thinking. It is shown apart from attention and never added to it.

## What counts

- **Attention** is the time of your visits spent composing (typing), reviewing (reading a reply) and deciding (a dialog is open). **Watching** an agent run while looking at it is shown but not counted: nothing can verify you were watching.
- **Agent-hours** is the sum of run time over all sessions, subagents included as their own rows, plus background work that plugins declare (a [`ledger.work` rule](adapters.md#agent-work-in-the-time-ledger-ledgerwork), such as agent-started background jobs from pi-bg): within one session, the larger of 1 while a turn runs and the number of declared jobs running, so three jobs at once count three times. The part background work added is shown as "incl." under agent-hours. **Wall-clock** is the same time with overlaps counted once, background work included; their ratio is how parallel your work was. **Unattended** is agent time with no visit on that session.
- **Leverage** is agent-hours per attention hour. With no attention to divide by it is shown as a dash, not as zero.
- **Time to return** is how long an agent waited before you came back, for waits that began while you were working in Pi. Replies you were already watching arrive are left out, and so are returns after you had left.
- **Waiting on you** starts when a run settles (and the session's declared background work has finished), or a dialog opens, and ends at your next visit to that session (or the next prompt). A session you looked at and left is parked, not waiting. A wait is **contended** when it overlaps a sitting (you were working, on something else) and **away** when it does not (overnight, lunch): only contended waits are held against you. A wait counts for at most half an hour; after that the session is parked, because a session you left for a day is not a running cost of your attention. The time it took you to come back is still reported in full under Time to return. A wait nobody returned to for two weeks is also counted as abandoned. A run started by another agent, such as a background job, is not a wait.
- **Cache cost of waiting** is the cache write on the first call after a return that came more than five minutes after the agent settled, when the session file shows the cache missed.

## Asking about it

[Ask PiFi](overseer.md) can read the same ledger: ask it where your attention went this week, which project's agents waited on you most, or what a project cost. It gets totals, the split by project and by day, the models, and a project's sessions, with the same definitions as this page.

## Where the numbers come from

Host agents read each Pi session file (the first time they report, all of it) and send the runs in it: prompts, token usage and cost, the thinking level, timing, and how each ended. Background work comes from the same files: adapters declare which of their plugin's entries describe it, and the host reads them without running the plugin. PiFi's own extension in Pi reports whether the terminal has focus and when you type or scroll, as counts and times only, never what you typed. The web app and the terminal clients report which session you are viewing. The coordinator keeps all of this and derives visits, sittings and waits when you open the page, with fixed parameters (`LEDGER_PARAMS_VERSION` 2), so changing a parameter recomputes history.

Work can start before its Git remote or provider project exists. PiFi revisits unassigned history in bounded batches: once a connected host identifies a checkout that uniquely matches a listed repository, prior attention, agent-hours, cost and tokens can move from **Unassigned** to that project without changing the overall totals. Existing assignments are preserved; missing or ambiguous identities stay unassigned.

Background work is backfilled when both host and coordinator negotiate work support. A complete rescan replaces earlier work for each active adapter source in that session; history from adapters that are no longer available is retained. Basic run accounting continues with older peers.

Attention is **measured** where there is evidence, and **estimated** from prompt timing where there is none: the time before a prompt, up to five minutes and back to your previous prompt anywhere, is credited to that prompt's session. Estimated attention is drawn lighter everywhere, and the switch in the header counts it in the totals or leaves it out. Sessions started without PiFi's extension, and history before it was installed, have estimated attention only.

## Cost

Every call has an **API-equivalent** cost at list price, whatever you pay. If you pay a flat fee for a provider, set it under Plan fees on the Breakdown. The **subscription share** of a range is the fee prorated to the range and split among projects by their share of that provider's API-equivalent cost, so the shares add up to the fee. A provider Pi has no prices for (every call costs 0) has its fee split by tokens instead. Plans lists every provider there is usage for in any range.

Each call is also counted at the thinking (effort) level the session had when it was made, from Pi's own record of level changes. Group the Breakdown by Model to see cost or tokens by model and effort level; the table beside the map crosses the two. Calls from before a session recorded a level show as Not recorded.

## Subscription limits

**Limits** on the Breakdown (a section of Cost on a phone) shows what is left of each subscription now and whether it lasts until it resets. It does not depend on the range, scope or project the page shows, or on what usage costs.

- **Where it comes from.** A session's status plugin, such as pi-status-footer, reads your plan's limits with that host's own sign-in and hands the readings to PiFi with the time the provider gave them. PiFi asks no provider and sees no credential. Without such a plugin, or while no session runs, there are no new readings.
- **The forecast.** From the readings of the last 24 hours since the limit last reset, PiFi takes the rise in percentage points per hour and carries it on. 20% used an hour ago and 40% now is 20 points an hour, so the limit is reached in three hours: *At this pace, runs out in 3h 00m* if it resets later than that, else *Likely to last*. It needs three readings over at least half an hour, and is an estimate, not a promise by the provider.
- **When there is none**, it says why: *Collecting readings*, *No recent burn*, *Reset unknown*, *Stale* (nothing read for 15 minutes) or *Awaiting reset update* (the reset passed and no reading came after it).
- **One account on several hosts** counts once. A provider that names the account (Codex) is matched by an opaque key made from that name. Where none is named (Claude), each host stands alone, because equal percentages do not prove one account: **Link hosts** says which ones share it, and **Unlink** takes that back. A link is about hosts, so change it when you sign one of them in to another account.
- **What is kept.** One reading per limit and five minutes, for 35 days. A limit nobody has read for 7 days is no longer shown.

## What it does not cover

Only model calls recorded as assistant messages in Pi session files are counted. Calls a plugin makes on the side and records in its own entries (a classifier, a web search, a sidebar question) are not, so those providers' cost is understated. Subagent sessions are found through the entries that name their session files, and only under Pi's agent directory.

Effort levels come from the level changes Pi writes into the session file. When PiFi resumes a session with a different level than the file last recorded, Pi does not always write the change, so later calls in that session can be counted at the earlier level.

Time in a browser, on a call, or away from a terminal or PiFi is invisible. Sessions run through RPC have web evidence only. There are no rates, timesheets or invoices, and no Claude Code or Codex sessions.

## For operators

Hosts advertise `ledger.v1`; a host without it, or a coordinator that does not accept it, reports nothing and the page says so. Ledger tables are kept until you delete the database; they are not pruned with the event log.
