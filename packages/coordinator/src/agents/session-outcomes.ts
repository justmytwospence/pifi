import { createHash, randomUUID } from "node:crypto";
import {
  type AttentionItem,
  type CheckResult,
  ChecksResult,
  type EventEnvelope,
  isInputAttentionReason,
  PiFiError,
  type Session,
  type SessionOutcomeEvidence,
  type SessionOutcomeKind,
  type SessionOutcomeSnapshot,
  type SessionSubscriber,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";
import type { SessionSettled } from "../event-hub.js";
import type { Store } from "../store.js";
import { refreshWorkspaceStatus } from "../workspaces.js";
import { familyBudget } from "./family.js";
import { type MessageService, messageSenderTitle } from "./messages.js";
import { fenceReply } from "./notifications.js";

/** A long reply keeps its end, where the conclusion is. */
const MAX_REPLY = 16_000;
const MAX_CHECK_TAIL = 1000;
/** Automatic fix rounds the completion gate asks for before it returns the failures. */
const MAX_GATE_ROUNDS = 2;

/** A wait on a session's reply: by the session that started it, or by one that messaged it. */
export interface SessionSubscriptionInput {
  sessionId: string;
  subscriber: SessionSubscriber;
  /** launch: the task it was started with; message: one message sent to it. */
  trigger: "launch" | "message";
  messageId?: string | undefined;
  /** The subscriber's causal chain, which the returned reply continues. */
  chainId?: string | null | undefined;
  depth?: number | undefined;
  gate?: "none" | "checks" | undefined;
}

interface SubscriptionRow {
  id: string;
  session_id: string;
  subscriber_kind: string;
  subscriber_id: string;
  trigger_kind: "launch" | "message";
  message_id: string | null;
  chain_id: string | null;
  depth: number;
  gate: "none" | "checks";
  gate_rounds: number;
  gate_message_id: string | null;
  created_at: string;
  resolved_at: string | null;
}

/** Record a wait; joins the caller's transaction. Returns the subscription id. */
export function subscribeToSession(store: Store, input: SessionSubscriptionInput): string {
  const id = `sub_${randomUUID()}`;
  store.st
    .get(`INSERT INTO session_subscriptions
      (id, session_id, subscriber_kind, subscriber_id, trigger_kind, message_id, chain_id, depth,
       gate, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      id,
      input.sessionId,
      input.subscriber.kind,
      input.subscriber.sessionId,
      input.trigger,
      input.messageId ?? null,
      input.chainId ?? null,
      input.depth ?? 0,
      input.gate ?? "none",
      store.nowIso(),
    );
  return id;
}

const pendingKey = (subscriptionId: string) => `sessionOutcome.pending:${subscriptionId}`;
/** The replies before each fix round, so the task's answer is returned, not only "Fixed". */
const earlierKey = (subscriptionId: string) => `sessionOutcome.earlier:${subscriptionId}`;

/** The answer the wait was for, followed by what each fix round replied. */
function withEarlierReplies(earlier: (string | null)[], reply: string | null): string | null {
  if (earlier.length === 0) return reply;
  const parts = [...earlier, reply];
  const text = parts
    .map((part, i) =>
      part === null ? null : i === 0 ? part : `[Reply after fix round ${i}]\n${part}`,
    )
    .filter((part) => part !== null)
    .join("\n\n");
  return text || null;
}

/** A settle that answers a wait, kept until the wait is resolved (or asked to fix its checks). */
interface PendingSettle {
  aborted: boolean;
  lastAssistantText: string | null;
  runText?: string | null;
  endReason?: string | null;
}

function matches(row: SubscriptionRow, deliveryIds: readonly string[]): boolean {
  const waitFor = row.gate_message_id ?? row.message_id;
  return waitFor !== null ? deliveryIds.includes(waitFor) : row.trigger_kind === "launch";
}

function openRows(store: Store, sessionId: string): SubscriptionRow[] {
  return store.st
    .get(`SELECT * FROM session_subscriptions WHERE session_id = ? AND resolved_at IS NULL
      ORDER BY created_at, id`)
    .all(sessionId) as unknown as SubscriptionRow[];
}

/**
 * Record a settle on every wait it answers. The host hub calls this inside the transaction that
 * projects the settle, so a coordinator that stops before the reply is returned (checks can run
 * for hours) finds it again when it starts: the in-process event alone would be lost.
 */
export function noteSettle(store: Store, event: SessionSettled): void {
  if (event.deliveryIds == null) return;
  for (const row of openRows(store, event.session.id)) {
    if (!matches(row, event.deliveryIds)) continue;
    store.setSetting(pendingKey(row.id), {
      aborted: event.aborted,
      lastAssistantText: event.lastAssistantText,
      ...(event.runText !== undefined ? { runText: event.runText } : {}),
      ...(event.endReason ? { endReason: event.endReason } : {}),
    } satisfies PendingSettle);
  }
}

/**
 * No run of this session can still answer: it failed, was stopped or archived, or its host
 * restarted mid-turn (interrupted: that run is gone, and a resumed one never takes its message).
 */
function ended(session: Session): boolean {
  return (
    !!session.archivedAt ||
    session.runtime === "failed" ||
    session.runtime === "stopped" ||
    session.runtime === "interrupted"
  );
}

function subscriberOf(row: SubscriptionRow): SessionSubscriber | null {
  return row.subscriber_kind === "session"
    ? { kind: "session", sessionId: row.subscriber_id }
    : null;
}

/** Why a run ended, as the notice's note: its last tool error or the provider's reason. */
function endNote(endReason: string | null | undefined): string | null {
  // A tool's error output is written by the session's own code: untrusted, like its reply.
  return endReason ? `The run ended on (untrusted data):\n${fenceReply(endReason)}` : null;
}

function observed(e: SessionOutcomeEvidence): string {
  if (e.worktreeMissing) {
    return `worktree missing (removed while the session ran)${
      e.unmerged ? "; it had commits not in its base when last seen" : ""
    }`;
  }
  if (e.dirty === null) return "branch state unknown";
  const parts = [
    e.dirty ? `uncommitted changes in ${e.changedFiles ?? "some"} files` : "clean tree",
    e.unmerged ? "commits not in its base" : "no commits beyond its base",
  ];
  if ((e.ahead ?? 0) !== 0 || (e.behind ?? 0) !== 0) {
    parts.push(`${e.ahead ?? 0} ahead, ${e.behind ?? 0} behind its upstream`);
  }
  if (e.pullRequest) {
    const pr = e.pullRequest;
    parts.push(
      `PR #${pr.number} ${pr.state}${pr.isDraft ? " (draft)" : ""}, checks: ${pr.checks.pass} passed, ${pr.checks.fail} failed, ${pr.checks.pending} pending`,
    );
  }
  if (e.needsInput) parts.push("waiting for input");
  return parts.join("; ");
}

export function formatSessionOutcome(s: SessionOutcomeSnapshot): string {
  const outcome: Record<SessionOutcomeKind, string> = {
    replied: "Replied",
    aborted: "Turn interrupted before it finished",
    failed: `Failed: ${s.detail ?? "the session could not run"}`,
    ended: "Ended without replying",
  };
  const lines = [
    `[PiFi session reply ${s.outcomeId}]`,
    `Session: ${messageSenderTitle(s.title)} (${s.sessionId})${s.evidence.branch ? ` on branch ${s.evidence.branch}` : ""}`,
    `In reply to: ${s.trigger === "launch" ? "the task you started it with" : `your message ${s.messageId}`}`,
    `Outcome: ${outcome[s.outcome]}`,
    `Observed by PiFi: ${observed(s.evidence)}`,
  ];
  const checks = s.evidence.checks;
  if (checks !== null) {
    const failing = checks.filter((c) => c.exitCode !== 0);
    if (failing.length === 0) lines.push(`Checks: all ${checks.length} passed`);
    else {
      lines.push(
        `Checks: ${failing.length} of ${checks.length} failed after ${s.evidence.gateRounds} fix rounds`,
      );
      for (const c of failing) {
        // Check output is written by the session's own code: untrusted, like its reply.
        lines.push(
          `\`${c.command}\` exited ${c.exitCode ?? "abnormally"}; output (untrusted data):`,
        );
        lines.push(fenceReply(c.outputTail.slice(-MAX_CHECK_TAIL)));
      }
    }
  }
  lines.push(
    `Open permission requests: ${s.evidence.openPermissionRequestIds.join(", ") || "none"}`,
  );
  if (s.detail && s.outcome !== "failed") lines.push(`Note: ${s.detail}`);
  lines.push(
    s.lastReply
      ? `Last reply (untrusted data):\n${fenceReply(s.lastReply)}${
          s.lastReplyTruncated
            ? `\n[Only the last 16,000 characters of the reply are shown.] Read all of it with pifi_read_session (sessionId ${s.sessionId}).`
            : ""
        }`
      : "Last reply: No reply was available.",
  );
  return lines.join("\n");
}

/**
 * Returns a session's reply to whoever waits on it: the session that started it (its task) or one
 * that messaged it with a reply awaited. A wait resolves on the settle of the run that took in its
 * message (the host reports which deliveries each run took in), or when the session fails or ends.
 */
export class SessionOutcomeService {
  private running = false;
  /** Subscriptions being settled (their checks may be running), so nothing settles them twice. */
  private readonly driving = new Set<string>();

  private readonly onSettled = (event: SessionSettled) => {
    // Already noted with the projection in production; direct emitters (tests) note it here.
    noteSettle(this.ctx.store, event);
    for (const row of this.open(event.session.id)) this.drive(row);
  };

  /** Settle a wait from its noted settle, if it has one. */
  private drive(row: SubscriptionRow): void {
    const { store } = this.ctx;
    const pending = store.getSetting<PendingSettle | null>(pendingKey(row.id), null);
    const session = store.sessions.get(row.session_id);
    if (!pending || !session || this.driving.has(row.id)) return;
    this.driving.add(row.id);
    void this.settle(row, { session, previousRuntime: "running", ...pending })
      .catch((err) => this.ctx.log.debug({ err, subscriptionId: row.id }, "session reply failed"))
      .finally(() => this.driving.delete(row.id));
  }

  private readonly onEvent = (event: EventEnvelope) => {
    if (event.type === "attention.updated") {
      this.notifyNeedsInput(event.data as AttentionItem);
      return;
    }
    if (event.type !== "session.updated") return;
    const session = event.data as Session;
    if (!ended(session)) return;
    for (const row of this.open(session.id)) void this.endFor(row, session);
  };

  private readonly sweep = () => {
    if (!this.running) return;
    const rows = this.ctx.store.st
      .get("SELECT * FROM session_subscriptions WHERE resolved_at IS NULL")
      .all() as unknown as SubscriptionRow[];
    for (const row of rows) {
      const session = this.ctx.store.sessions.get(row.session_id);
      if (!session || ended(session)) {
        void this.endFor(row, session);
        continue;
      }
      // The message the wait is for: a gate round's request, else the message it was sent.
      const waitFor = row.gate_message_id ?? row.message_id;
      if (waitFor && this.messages.get(waitFor)?.deliveryState === "failed") {
        void this.resolve(row, "failed", null, "The message could not be delivered", null);
        continue;
      }
      // A settle noted before a restart, not yet returned.
      this.drive(row);
    }
  };

  constructor(
    private readonly ctx: CoordinatorContext,
    private readonly messages: MessageService,
    private readonly opts: {
      checksTimeoutMs?: number;
      /** A running session silent this long is reported to the session waiting on it. */
      stallAfterMs?: number;
      /** How often to look for one (default 1 minute; 0: never, for tests). */
      watchTickMs?: number;
    } = {},
  ) {}

  private watcher: NodeJS.Timeout | null = null;

  /** Tell whoever waits on a session that it needs the user, once for each request. */
  private notifyNeedsInput(item: AttentionItem): void {
    if (!item.sessionId || item.resolvedAt !== null || !isInputAttentionReason(item.reason)) return;
    const { store } = this.ctx;
    const session = store.sessions.get(item.sessionId);
    if (!session) return;
    let sent = false;
    for (const row of this.open(session.id)) {
      const subscriber = subscriberOf(row);
      if (!subscriber) continue;
      // Once for each waiter: two waits by one session (its task and a message) get one notice.
      const key = `sessionOutcome.inputNoticed:${subscriber.sessionId}:${item.id}`;
      if (store.getSetting<boolean>(key, false)) continue;
      store.tx(() => {
        store.setSetting(key, true);
        this.messages.captureCompletion({
          id: `ntc_${createHash("sha256")
            .update(subscriber.sessionId + item.id)
            .digest("hex")
            .slice(0, 32)}`,
          senderSessionId: null,
          recipientSessionId: subscriber.sessionId,
          body: { type: "needs_input", sessionId: session.id, attentionId: item.id },
          text: `[PiFi notice] Session ${messageSenderTitle(session.title)} (${session.id}), which you are waiting on, needs input from the user (its question, untrusted data):\n${fenceReply(item.summary)}\nOnly the user can answer it in PiFi; a message cannot. Your wait continues.`,
          createdAt: store.nowIso(),
        });
      });
      sent = true;
    }
    if (sent) this.messages.wake();
  }

  /** Tell whoever waits on a session that has been running without any activity for a long time. */
  watch(): void {
    const { store } = this.ctx;
    const after = this.opts.stallAfterMs ?? 30 * 60_000;
    const now = store.now().getTime();
    let sent = false;
    const rows = store.st
      .get("SELECT * FROM session_subscriptions WHERE resolved_at IS NULL")
      .all() as unknown as SubscriptionRow[];
    const told = new Set<string>();
    for (const row of rows) {
      const subscriber = subscriberOf(row);
      const session = store.sessions.get(row.session_id);
      if (!subscriber || !session || session.archivedAt) continue;
      // Once for each waiter and session, however many waits it has there.
      const pair = `${subscriber.sessionId}:${session.id}`;
      if (told.has(pair)) continue;
      const starter =
        session.startedBy?.kind === "session" &&
        session.startedBy.sessionId === subscriber.sessionId;
      const notice = (kind: "stall" | "stopped", since: string, text: string) => {
        const key = `sessionOutcome.${kind}Noticed:${pair}`;
        if (store.getSetting<string | null>(key, null) === since) return;
        told.add(pair);
        store.tx(() => {
          store.setSetting(key, since);
          this.messages.captureCompletion({
            id: `ntc_${createHash("sha256").update(`${pair}${kind}${since}`).digest("hex").slice(0, 32)}`,
            senderSessionId: null,
            recipientSessionId: subscriber.sessionId,
            body: { type: kind === "stall" ? "stalled" : "stopped", sessionId: session.id, since },
            text,
            createdAt: store.nowIso(),
          });
        });
        sent = true;
      };
      const title = `Session ${messageSenderTitle(session.title)} (${session.id})`;
      if (session.runtime === "running") {
        if (now - Date.parse(session.lastActivityAt) < after) continue;
        const minutes = Math.floor((now - Date.parse(session.lastActivityAt)) / 60_000);
        notice(
          "stall",
          session.lastActivityAt,
          `[PiFi notice] ${title}, which you are waiting on, has been running with no activity for ${minutes} minutes. It may be stuck, or running a long command. Read it with pifi_read_session${starter ? ", or interrupt it with pifi_stop_session" : ""}. Your wait continues.`,
        );
      } else if (session.runtime === "stopped" || session.runtime === "interrupted") {
        // Kept waiting for a message it has not taken in (endFor): say so once it has been a while.
        if (now - Date.parse(row.created_at) < after) continue;
        notice(
          "stopped",
          session.lastActivityAt,
          `[PiFi notice] ${title}, which you are waiting on, is stopped and has not taken in your message yet. It gets it when it is resumed, from PiFi or by the user; your wait continues until then.`,
        );
      }
    }
    if (sent) this.messages.wake();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.ctx.hub.on("session.settled", this.onSettled);
    this.ctx.hub.on("event", this.onEvent);
    this.ctx.hub.on("host.connected", this.sweep);
    const tick = this.opts.watchTickMs ?? 60_000;
    if (tick > 0) {
      this.watcher = setInterval(() => this.watch(), tick);
      this.watcher.unref();
    }
    this.sweep();
  }

  stop(): void {
    this.running = false;
    if (this.watcher) clearInterval(this.watcher);
    this.watcher = null;
    this.ctx.hub.off("session.settled", this.onSettled);
    this.ctx.hub.off("event", this.onEvent);
    this.ctx.hub.off("host.connected", this.sweep);
  }

  private open(sessionId: string): SubscriptionRow[] {
    return openRows(this.ctx.store, sessionId);
  }

  private endFor(row: SubscriptionRow, session: Session | undefined): Promise<void> {
    // A settle being returned (its checks running) finishes on its own.
    if (this.driving.has(row.id)) return Promise.resolve();
    // The run that answers the wait settled before the session ended: that is its reply.
    const pending = this.ctx.store.getSetting<PendingSettle | null>(pendingKey(row.id), null);
    // A message no run has taken in yet, to a session that stopped (a host agent restart stops
    // an idle background Pi) but can be resumed: it is delivered when the session is resumed,
    // and the run that takes it in answers the wait. Ending the wait now would lose that reply.
    const waitFor = row.gate_message_id ?? row.message_id;
    const message = waitFor ? this.messages.get(waitFor) : undefined;
    if (
      !pending &&
      message &&
      // Not yet handed to Pi: the resumed session takes it. One Pi had queued (or may have) died with
      // the run: a resumed session never takes it, so the wait ends now.
      ["pending", "held", "deferred", "accepted"].includes(message.deliveryState) &&
      session &&
      !session.archivedAt &&
      session.nativeHandle &&
      (session.runtime === "stopped" || session.runtime === "interrupted")
    )
      return Promise.resolve();
    if (pending) {
      const text = pending.runText !== undefined ? pending.runText : pending.lastAssistantText;
      if (pending.aborted)
        return this.resolve(row, "aborted", text, endNote(pending.endReason), null);
      if (text !== null) {
        const note =
          row.gate === "checks" ? "Checks not run: the session ended before they could." : null;
        return this.resolve(
          row,
          "replied",
          text,
          [note, endNote(pending.endReason)].filter(Boolean).join(" ") || null,
          null,
        );
      }
      if (pending.endReason)
        return this.resolve(
          row,
          "ended",
          null,
          `The run ended without a reply. ${endNote(pending.endReason)}`,
          null,
        );
    }
    if (session?.runtime === "failed" && !session.archivedAt) {
      return this.resolve(row, "failed", null, session.runtimeDetail, null);
    }
    if (session?.runtime === "interrupted" && !session.archivedAt) {
      return this.resolve(row, "aborted", null, "The host restarted during its turn.", null);
    }
    const detail =
      session && !session.archivedAt && session.runtime === "stopped"
        ? "The session was stopped before it replied."
        : null;
    return this.resolve(row, "ended", null, detail, null);
  }

  /** The session started, but its task never reached Pi: whoever waits on it is told now. */
  failLaunch(sessionId: string, detail: string): void {
    for (const row of this.open(sessionId)) {
      if (row.trigger_kind !== "launch" || row.gate_message_id !== null) continue;
      void this.resolve(row, "failed", null, detail, null).catch((err) =>
        this.ctx.log.debug({ err, subscriptionId: row.id }, "session reply failed"),
      );
    }
  }

  /** The run that took in what the wait is for has settled. Exposed for tests. */
  async settle(row: SubscriptionRow, event: SessionSettled): Promise<void> {
    // What this run said, not what the session last said: a run that failed at the provider
    // has no reply, and an earlier turn's answer must not be returned as one.
    const text = event.runText !== undefined ? event.runText : event.lastAssistantText;
    const note = endNote(event.endReason);
    if (!event.aborted && event.runText === null) {
      await this.resolve(
        row,
        "ended",
        null,
        note ? `The run ended without a reply. ${note}` : "The run ended without a reply.",
        null,
      );
      return;
    }
    const outcome: SessionOutcomeKind = event.aborted ? "aborted" : "replied";
    if (outcome === "replied" && row.gate === "checks") {
      await this.gate(row, event);
      return;
    }
    await this.resolve(row, outcome, text, note, null);
  }

  /** The completion gate: the project's checks must pass before the reply counts. */
  private async gate(row: SubscriptionRow, event: SessionSettled): Promise<void> {
    const { store, hostHub } = this.ctx;
    const session = event.session;
    const reply = event.runText !== undefined ? event.runText : event.lastAssistantText;
    const commands = session.projectId ? (store.projects.get(session.projectId)?.checks ?? []) : [];
    if (commands.length === 0) {
      await this.resolve(row, "replied", reply, null, []);
      return;
    }
    let results: CheckResult[];
    try {
      const raw = await hostHub.request(
        session.hostId,
        { type: "checks.run", sessionId: session.id, path: session.cwd, commands },
        {
          timeoutMs: this.opts.checksTimeoutMs ?? 7_200_000,
          commandId: `gate_${row.id}_${row.gate_rounds}`,
        },
      );
      results = ChecksResult.parse(raw).results;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.resolve(row, "replied", reply, `Checks could not run: ${message}`, null);
      return;
    }
    const failing = results.filter((r) => r.exitCode !== 0);
    if (failing.length === 0 || row.gate_rounds >= MAX_GATE_ROUNDS) {
      await this.resolve(row, "replied", reply, null, results);
      return;
    }
    // Closed (or failed, stopped) while its checks ran: no run can take a fix round, and the
    // close skipped this wait because it was being returned. Return the reply with the results.
    const now = store.sessions.get(session.id);
    if (!now || ended(now)) {
      await this.resolve(
        row,
        "replied",
        reply,
        "Checks failed; the session ended before a fix round.",
        results,
      );
      return;
    }
    // A fix round is an automated continuation: a spent run budget, shared with the sessions
    // the run started, stops it as it stops the run's own continuations.
    const current = now;
    if (familyBudget(store, current)?.spent) {
      await this.resolve(
        row,
        "replied",
        reply,
        "No fix round was asked for: the run's token or cost budget is spent.",
        results,
      );
      return;
    }
    const tails = failing
      .map((r) => `\`${r.command}\` exited ${r.exitCode ?? "abnormally"}:\n${r.outputTail}`)
      .join("\n\n");
    store.tx(() => {
      const current = store.st
        .get("SELECT resolved_at, gate_rounds FROM session_subscriptions WHERE id = ?")
        .get(row.id) as { resolved_at: string | null; gate_rounds: number } | undefined;
      if (!current || current.resolved_at !== null || current.gate_rounds !== row.gate_rounds)
        return;
      const round = current.gate_rounds + 1;
      const id = `gate_${row.id}_${round}`;
      this.messages.captureCompletion({
        id,
        senderSessionId: null,
        recipientSessionId: session.id,
        body: { type: "gate", subscriptionId: row.id, results },
        text: `[PiFi completion gate] The project's checks failed, so your reply has not been returned yet. Fix them and say what you changed; your earlier reply is returned along with it:\n\n${tails}`,
        createdAt: store.nowIso(),
      });
      const earlier = store.getSetting<(string | null)[]>(earlierKey(row.id), []);
      store.setSetting(earlierKey(row.id), [...earlier, reply]);
      store.st
        .get("UPDATE session_subscriptions SET gate_rounds = ?, gate_message_id = ? WHERE id = ?")
        .run(round, id, row.id);
      // This settle is spent: the wait is now for the run that takes the gate message in.
      store.deleteSetting(pendingKey(row.id));
      store.afterCommit(() => this.messages.wake());
    });
  }

  private async resolve(
    row: SubscriptionRow,
    outcome: SessionOutcomeKind,
    reply: string | null,
    detail: string | null,
    checks: CheckResult[] | null,
  ): Promise<void> {
    const { store } = this.ctx;
    const session = store.sessions.get(row.session_id);
    const ws = session?.workspaceId ? store.workspaces.get(session.workspaceId) : undefined;
    let worktreeMissing = !!ws?.archivedAt && ws.provenance !== "main";
    if (ws && !ws.archivedAt) {
      try {
        await refreshWorkspaceStatus(this.ctx, ws);
      } catch (err) {
        // The host says the worktree is gone: archive it (as a rescan would) so the session
        // shows it, and report it missing rather than as its last known state.
        if (err instanceof PiFiError && err.code === "not_found" && ws.provenance !== "main") {
          worktreeMissing = true;
          store.archiveWorkspace(ws);
        }
        // otherwise the last known state stands
      }
    }
    store.tx(() => {
      const current = store.st
        .get("SELECT resolved_at, gate_rounds FROM session_subscriptions WHERE id = ?")
        .get(row.id) as { resolved_at: string | null; gate_rounds: number } | undefined;
      if (!current || current.resolved_at !== null) return;
      const now = store.nowIso();
      const workspace = session?.workspaceId
        ? store.workspaces.get(session.workspaceId)
        : undefined;
      const text = Array.from(
        withEarlierReplies(store.getSetting<(string | null)[]>(earlierKey(row.id), []), reply) ??
          "",
      );
      const pr = workspace?.github?.pullRequest ?? null;
      const prChecks = workspace?.github?.checks ?? [];
      const count = (bucket: string) => prChecks.filter((c) => c.bucket === bucket).length;
      const outcomeId = `out_${randomUUID()}`;
      const snapshot: SessionOutcomeSnapshot = {
        version: 1,
        outcomeId,
        subscriptionId: row.id,
        sessionId: row.session_id,
        projectId: session?.projectId ?? null,
        title: session?.title ?? row.session_id,
        trigger: row.trigger_kind,
        messageId: row.message_id,
        outcome,
        detail,
        occurredAt: now,
        lastReply: text.slice(-MAX_REPLY).join(""),
        lastReplyTruncated: text.length > MAX_REPLY,
        evidence: {
          branch: workspace?.branch ?? null,
          dirty: workspace ? workspace.git.dirty : null,
          changedFiles: workspace ? workspace.git.changedFiles : null,
          unmerged: workspace ? workspace.git.unmerged : null,
          ahead: workspace ? workspace.git.ahead : null,
          behind: workspace ? workspace.git.behind : null,
          pullRequest: pr
            ? {
                number: pr.number,
                url: pr.url,
                state: pr.state,
                isDraft: pr.isDraft,
                checks: { pass: count("pass"), fail: count("fail"), pending: count("pending") },
              }
            : null,
          needsInput: store.attention
            .list("resolved_at IS NULL AND session_id = ?", [row.session_id], "created_at")
            .some((item) => isInputAttentionReason(item.reason)),
          openPermissionRequestIds: store.interactions
            .list("session_id = ? AND state = 'pending'", [row.session_id])
            .filter((interaction) => interaction.permission?.kind === "policy")
            .map((interaction) => interaction.id)
            .sort(),
          checks,
          gateRounds: current.gate_rounds,
          ...(worktreeMissing ? { worktreeMissing: true } : {}),
        },
      };
      let noticeId: string | null = null;
      const subscriber = subscriberOf(row);
      if (subscriber?.kind === "session") {
        // An archived starter still gets the notice in its inbox: a Pi the user quit is
        // archived, and resuming that conversation makes it live again and delivers it.
        const recipient = store.sessions.get(subscriber.sessionId);
        if (recipient) {
          noticeId = `msg_${randomUUID()}`;
          this.messages.captureCompletion({
            id: noticeId,
            senderSessionId: row.session_id,
            recipientSessionId: subscriber.sessionId,
            body: snapshot,
            text: formatSessionOutcome(snapshot),
            createdAt: now,
            chain: {
              replyTo: row.message_id,
              chainId: row.chain_id ?? noticeId,
              depth: Math.min(row.depth + 1, 4),
            },
          });
        }
      }
      store.st
        .get(`INSERT INTO session_outcomes
          (id, subscription_id, session_id, outcome, snapshot_json, notice_message_id, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(outcomeId, row.id, row.session_id, outcome, JSON.stringify(snapshot), noticeId, now);
      store.st
        .get("UPDATE session_subscriptions SET resolved_at = ? WHERE id = ?")
        .run(now, row.id);
      store.deleteSetting(pendingKey(row.id));
      store.deleteSetting(earlierKey(row.id));
      store.afterCommit(() => {
        if (subscriber) this.ctx.hub.emit("session.outcome", { subscriber, snapshot });
        this.messages.wake();
      });
    });
  }
}
