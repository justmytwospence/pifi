# Agent orchestration and policies

This describes the phase 3 implementation under development, not a reviewed or shipped release. Policies are guardrails for managed Pi actions, not an OS sandbox: trusted extensions and code running as the host user can bypass interception. Use host OS permissions and isolation appropriate to the agent's access.

## Agent tools and inbox

The managed bridge registers these Pi tools:

- `pifi_create_task` creates a Ready task in the caller's project, with an objective, optional acceptance criteria and dependencies, parent, host/profile hints and finish notification. By default its parent is the calling session's task. Ready does not mean immediate execution: automation, dependencies, capacity and workspace gates still apply.
- `pifi_start_session` starts another session of the caller's project on a branch, in that branch's own worktree (created when the branch has none), on the caller's host: `branch`, `prompt`, `context` (`fresh`, or `fork` to carry the caller's conversation into it), optional `base` and `title`, and `gate` (`none`, or `checks`, below). The new session's first message says who started it and why; its reply comes back on its own (below). It is refused when the branch already has a session (message that one instead), when the caller was itself started by a session (one level only), when the caller already has 6 live sessions it started, and past the reply-chain limit. The session shows "Started by" with a link to its starter.
- `pifi_send` sends to a session in `steer` or `queue` mode. Use `replyTo` when replying to a message. Pairwise rate and causal-depth limits constrain loops. `awaitReply` returns the recipient's final reply to that message; it is on by default for sessions the caller started.
- `pifi_inbox` reads the recipient's durable messages: by default the ones it has not read yet, or with `after` everything from a cursor on. Ordinary deliveries inject an identifying header, not the message body; read the inbox for the body.
- `pifi_peers` lists the other sessions of the caller's project, with `relation` `child` for one it started and `parent` for the one that started it, and `pifi_read_session` reads another session's recent transcript from the same project. Both are read-only, and both pass the same `request`-phase rules (`peers.read`, `session.read`).

### Replies that come back

A session started with `pifi_start_session`, or sent a message with a reply awaited, returns its reply to the sender as an inbox notice when the run that handled the task or message settles. The host reports which PiFi messages each run took in, so a reply is matched to the turn that handled it, not to whichever turn ended next. The notice says how the turn ended (replied, interrupted, failed, ended without replying), quotes the last reply (its last 16,000 characters, where the conclusion is; `pifi_read_session` returns a reply of that length whole), and adds what PiFi observed about the branch rather than what the session claims: uncommitted changes, commits beyond its base, ahead and behind its upstream, the pull request and its checks, whether it waits for input, and open approvals. Returned replies continue the sender's reply chain, so the chain limit of 4 also stops two sessions asking each other back and forth without a person. Reply return needs a host with `sessionSpawn.v1`; an older host refuses `awaitReply` and `pifi_start_session`.

With `gate: "checks"`, a reply only counts once the project's configured checks pass in the new session's worktree. When they fail, the session is told which failed and asked to fix them, at most twice; after that the reply comes back with the failures attached. A project without checks returns the reply at once.

The board nests subtasks, and parent cycles are rejected. Finish subscriptions survive restarts. A child reaching Review, Done or Failed generates a bounded notice with its title, outcome, last reply and open permission IDs; it is also in the inbox. Messages wait while an idle terminal has a draft, or while a dialog is open; a working session takes them into or after its turn whatever is in the editor. After ten minutes a held message is delivered anyway: an idle session with a stale draft starts a turn on it (the draft stays in the editor), and one with a dialog still open only gets it appended.

Tool-call identity deduplicates task and message creation, and completion notices are captured durably. Confirmed delivery IDs are deduplicated, but if Pi enqueue is ambiguous, delivery is marked uncertain and is not automatically retried. This is not exactly-once Pi execution; inspect the inbox and session before acting on uncertainty.

## Rules and approvals

Settings > Policies manages and tests CEL rules at session, profile and server scope. Rules can return ALLOW, ASK or DENY and maintain bounded counters. Session rules are considered before profile and server rules; a session ALLOW can override a profile ASK, not a DENY or server ASK. Evaluation errors fail closed. The enforced phases are `tool_call` before a Pi tool and `request` for agent actions. Built-in guardrails cover destructive shell actions and continuation budgets; shell classification is conservative, not a complete security boundary.

ASK creates an interaction answered through the existing PiFi interaction flow. Pi shows the approval URL and waits. A grant is scoped to the root task (or session without a task), rule revision and normalized action fingerprint: it may apply to the matching action in a child, but is not blanket permission. Changes to a rule or action do not inherit that grant.

## Budgets and rollout

Provider/model pairs can be classified cheap or expensive; unclassified models count as expensive. Budget checks happen at settlement before automated continuations, using available token and cost accounting. The built-in soft rule asks at 80%; the built-in hard rule denies an automated continuation at the configured limit for expensive or unclassified models. Continuation count and time limits still apply. **Pre-provider `model_request` enforcement is deferred:** a running turn can exceed a budget, and this integration cannot cap spending inside that turn.

Feature negotiation is optional for compatibility. Old hosts remain browsable, but protected launches refuse unsupported hosts. Policy-capable launches require Pi `>=1.5.0 <1.9.0` and an active, configured bridge; host capability alone is not proof. Legacy live Pi processes remain visibly unprotected until explicitly reloaded or restarted. The session shows this above its status line, with Reload Pi or Restart Pi. Initialization, evaluation errors and a 30-second loss of coordinator communication fail closed. A healthy human approval wait itself is not limited to 30 seconds. See [compatibility.md](compatibility.md) and [operations.md](operations.md#upgrading).

## Enrolled sessions

A Pi the user started in their own terminal and [enrolled](terminal-sessions.md#sessions-you-start-yourself) runs without policy hooks and shows as unprotected. Its host binds it with the coordinator for agent tools and message delivery only, never as policy-protected or policy-required, whatever rules apply. Its `pifi_*` tool calls still pass the `request`-phase rules on the coordinator; a rule that answers ASK fails the call, since the session cannot wait for an approval. Policies guard PiFi-launched work; installing `tool_call` hooks in the user's own Pi would block its tools whenever the coordinator is unreachable. Remote prompts to such a session run its tools unguarded, as typing in its terminal does.
