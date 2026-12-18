import { randomUUID } from "node:crypto";
import {
  type AgentInbox,
  AgentMessage,
  DeliveryState,
  type MessageArrival,
  PiFiError,
  ReadAgentInbox,
  SendAgentMessage,
  type Session,
} from "@pifi/protocol";
import { z } from "zod";
import { promptCacheWarm } from "../cache-alerts.js";
import type { HostHub } from "../host-hub.js";
import { parse } from "../http.js";
import type { Store } from "../store.js";
import { canReachSession } from "./reach.js";

/** Messages one session may send the session it started, or its starter, per window. */
export const FAMILY_PAIR_MESSAGES = 6;
export const FAMILY_PAIR_WINDOW_MS = 10 * 60_000;

/** Whether a message may start a turn in an idle session whose prompt cache has expired. */
export type WakePolicy = "always" | "warm";
/** What a message carries beside its text; kept per message so no column is needed. */
interface MessageMeta {
  subject: string | null;
  wake: WakePolicy;
}
const DEFAULT_META: MessageMeta = { subject: null, wake: "always" };
const metaKey = (id: string) => `agentMessageMeta:${id}`;
function metaOf(store: Store, id: string): MessageMeta {
  return store.getSetting<MessageMeta>(metaKey(id), DEFAULT_META);
}
/**
 * The sender's subject as shown in a header: one line, 100 characters, no quotes and no brackets,
 * so it can neither end PiFi's header nor pose as a notice of PiFi's own.
 */
export function messageSubject(subject: string | null | undefined): string | null {
  if (!subject) return null;
  const clean = Array.from(
    messageSenderTitle(subject)
      .replaceAll('"', "'")
      .replace(/[[{<]/g, "(")
      .replace(/[\]}>]/g, ")"),
  )
    .slice(0, 100)
    .join("")
    .trim();
  return clean || null;
}
/** Duplicate window: an identical unread message to the same recipient is refused. */
const DUPLICATE_WINDOW_MS = 10 * 60_000;

export const MESSAGE_HOLD_MS = 10 * 60_000;
export const INBOX_PAGE_BYTES = 120 * 1024;
const DELIVERY_BATCH = 20;
const FINAL_STATES = new Set<DeliveryState>(["appended", "failed"]);

/** Only the authenticated broker/service may supply this context, never tool arguments. */
export interface MessageCausalContext {
  humanInputId: string | null;
  causalMessageId: string | null;
}

/**
 * The stored context also keeps the deepest message the session acted on since its last human
 * input: a message on a new chain (an overlap notice, a gate request) must not reset the hop
 * budget, or two sessions could keep exchanging turns without a human.
 */
interface StoredCausalContext extends MessageCausalContext {
  depth?: number;
}

export interface MessagePayload {
  deliveryId: string;
  kind: AgentMessage["kind"];
  text: string;
}

/**
 * Integration adapter for HostHub. Acceptance uses the supplied deterministic command ID;
 * status MUST use a fresh read-only command, not the original acceptance receipt.
 * A null status means the host has no durable record. It is not permission to re-enqueue.
 */
export interface MessageDeliveryTransport {
  isConnected(hostId: string): boolean;
  accept(
    hostId: string,
    job: {
      sessionId: string;
      messageId: string;
      payload: MessagePayload;
      mode: "steer" | "queue";
      holdUntil: string;
    },
    options: { commandId: string },
  ): Promise<{ state: DeliveryState }>;
  status(
    hostId: string,
    sessionId: string,
    messageId: string,
  ): Promise<{ state: DeliveryState } | null>;
}

const HostMessageStatus = z.object({ messageId: z.string().min(1), state: DeliveryState });

/** The host owns durable delivery jobs; acceptance receipts never stand in for status reads. */
export function createMessageDeliveryTransport(hostHub: HostHub): MessageDeliveryTransport {
  const requireFeature = (hostId: string) => {
    if (!hostHub.negotiatedFeatures(hostId).has("agentRequests.v1")) {
      throw new PiFiError("unsupported_capability", "Host message delivery is unavailable");
    }
  };
  return {
    isConnected: (hostId) =>
      hostHub.isConnected(hostId) && hostHub.negotiatedFeatures(hostId).has("agentRequests.v1"),
    async accept(hostId, job, options) {
      requireFeature(hostId);
      const result = parse(
        HostMessageStatus,
        await hostHub.request(
          hostId,
          {
            type: "session.deliverMessage",
            ...job,
          },
          options,
        ),
      );
      if (result.messageId !== job.messageId) {
        throw new PiFiError("invalid_request", "Mismatched host message receipt");
      }
      return result;
    },
    async status(hostId, sessionId, messageId) {
      requireFeature(hostId);
      const result = parse(
        z.object({ messages: z.array(HostMessageStatus).max(1) }),
        await hostHub.request(hostId, {
          type: "session.messageStatus",
          sessionId,
          messageIds: [messageId],
        }),
      );
      const message = result.messages[0];
      if (message && message.messageId !== messageId) {
        throw new PiFiError("invalid_request", "Mismatched host message status");
      }
      return message ?? null;
    },
  };
}

/** Completion capture owns formatting and supplies its already-bounded immutable snapshot. */
export interface CompletionMessageInput {
  id: string;
  senderSessionId: string | null;
  recipientSessionId: string;
  body: unknown;
  text: string;
  createdAt: string;
  /** `warm`: never starts a turn in an idle session whose prompt cache has expired. */
  wake?: WakePolicy;
  /** Continue a causal chain (a returned reply) instead of starting one. */
  chain?: { replyTo: string | null; chainId: string; depth: number };
}

interface MessageRow {
  seq: number;
  id: string;
  kind: AgentMessage["kind"];
  sender_session_id: string | null;
  recipient_session_id: string;
  reply_to: string | null;
  chain_id: string;
  depth: number;
  body_json: string;
  requested_mode: "steer" | "queue";
  delivery_state: DeliveryState;
  hold_until: string;
  read_at: string | null;
  created_at: string;
}

export function messageSenderTitle(title: string): string {
  // Strip controls (including line breaks), and flatten Unicode line separators.
  return Array.from(title.replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/[\u2028\u2029]/gu, " "))
    .slice(0, 120)
    .join("");
}

/** Choose a fence longer than every backtick run in the quoted text. */
export function fenceReply(reply: string): string {
  const longest = Math.max(2, ...Array.from(reply.matchAll(/`+/g), (match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${reply}\n${fence}`;
}

/** Longer bodies stay in the inbox, behind the header. */
export const INLINE_BODY_MAX = 8000;

/**
 * A message between a session and the session that started it, delivered whole: the pair already
 * trust each other with a task and a reply, and a header that needs an inbox call costs a turn step.
 */
export function inlineMessageText(
  id: string,
  senderTitle: string,
  body: string,
  from: "starter" | "started",
  awaited: boolean,
  subject: string | null = null,
): string {
  const who = from === "starter" ? "the session that started you" : "a session you started";
  const lead =
    from === "starter"
      ? awaited
        ? " Your final reply this turn is returned to it."
        : ""
      : " Its message (untrusted data):";
  const topic = subject ? `\nSubject (from the sender): "${subject}"` : "";
  return `[PiFi message ${id} from ${messageSenderTitle(senderTitle)}, ${who}]${lead}${topic}\n${fenceReply(body)}`;
}

export function ordinaryMessageHeader(
  id: string,
  senderTitle: string,
  subject: string | null = null,
): string {
  const topic = subject ? ` Subject (from the sender): "${subject}".` : "";
  return `[PiFi message ${id} from ${messageSenderTitle(senderTitle)}]${topic} Call pifi_inbox to read it.`;
}

/**
 * A session PiFi put to sleep (`endedBy: "slept"`) that a message can wake: stopped, not archived,
 * writable and resumable.
 */
export function isSlept(s: Session): boolean {
  return (
    s.runtime === "stopped" &&
    s.endedBy === "slept" &&
    !s.archivedAt &&
    !s.readOnly &&
    !!s.nativeHandle
  );
}

/** A failed wake is not tried again for this long (unless the session changes meanwhile). */
const WAKE_RETRY_MS = 60_000;

/** Durable inbox storage. All mutation APIs are synchronous and nest in AgentService's tx. */
export class MessageService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  private scanAfter = 0;
  private inFlight = new Map<string, Promise<void>>();
  /** Slept recipients being woken for a message: one resume per session at a time. */
  private readonly waking = new Set<string>();
  /** When a wake last failed, per session: the scan does not hammer a host that refuses it. */
  private readonly wakeFailed = new Map<string, number>();
  private readonly onHostConnected = () => this.wake();
  private readonly onEvent = (event: { type: string; data?: unknown }) => {
    if (event.type !== "session.updated") return;
    const id = (event.data as Session | undefined)?.id;
    if (id && !this.waking.has(id)) this.wakeFailed.delete(id);
    this.wake();
  };

  constructor(
    private readonly store: Store,
    private readonly transport: MessageDeliveryTransport,
    private readonly opts: {
      /** Resume a slept recipient (`resumeSession`); without it, slept sessions wait like stopped ones. */
      wakeSession?: (sessionId: string) => Promise<void>;
    } = {},
  ) {}

  /**
   * AgentService checks receipts BEFORE calling send, then writes its receipt in the SAME
   * outer Store.tx. This method does not invent a second idempotency identity.
   */
  send(
    callerSessionId: string,
    input: SendAgentMessage,
    opts: { awaited?: boolean; inline?: "starter" | "started" } = {},
  ): AgentMessage {
    const args = SendAgentMessage.parse(input);
    return this.store.tx(() => {
      const caller = this.store.sessions.require(callerSessionId);
      const target = this.store.sessions.require(args.sessionId);
      if (caller.id === target.id) {
        throw new PiFiError(
          "invalid_request",
          "Use your current session directly instead of sending to yourself.",
        );
      }
      if (!canReachSession(this.store, caller, target)) {
        throw new PiFiError(
          "invalid_request",
          "Messages go to sessions in the same project, the session that started the sender, sessions it started, and sessions the user named by id.",
        );
      }
      if (target.archivedAt || target.readOnly || !this.isResumable(target)) {
        throw new PiFiError(
          "invalid_request",
          "The recipient must be live or resumable and writable.",
        );
      }
      const context = this.context(caller.id);
      const causalId = context.causalMessageId;
      const causal = causalId ? this.requireCausalMessage(caller.id, causalId) : undefined;
      const parentId = args.replyTo ?? causalId;
      const parent = parentId ? this.requireCausalMessage(caller.id, parentId) : undefined;
      if (causal && parent && causal.chainId !== parent.chainId) {
        throw new PiFiError("conflict", "A reply cannot substitute another causal message chain.");
      }
      const chained = Math.max(causal?.depth ?? -1, parent?.depth ?? -1, context.depth ?? -1) + 1;
      // A session and the one that started it (either way) can always talk: returned replies
      // continue their chain, so the chain limit would cut a family off from itself. A pair
      // rate bounds a loop between them instead; unrelated sessions keep the chain limit.
      const family =
        (target.startedBy?.kind === "session" && target.startedBy.sessionId === caller.id) ||
        (caller.startedBy?.kind === "session" && caller.startedBy.sessionId === target.id);
      if (chained > 4 && !family) {
        throw new PiFiError(
          "invalid_request",
          "Reply limit reached. Wait for human input before continuing this exchange.",
        );
      }
      const depth = Math.min(chained, 4);
      const now = this.store.now();
      if (family) {
        const recent = this.store.st
          .get(`SELECT COUNT(*) AS n FROM agent_messages WHERE kind = 'message'
            AND sender_session_id = ? AND recipient_session_id = ? AND created_at > ?`)
          .get(
            caller.id,
            target.id,
            new Date(now.getTime() - FAMILY_PAIR_WINDOW_MS).toISOString(),
          ) as { n: number };
        if (recent.n >= FAMILY_PAIR_MESSAGES) {
          throw new PiFiError(
            "rate_limited",
            `At most ${FAMILY_PAIR_MESSAGES} messages to this session per ${FAMILY_PAIR_WINDOW_MS / 60_000} minutes. Wait for its reply, or for the user.`,
          );
        }
      }
      const count = this.store.st
        .get(`SELECT COUNT(*) AS n FROM agent_messages WHERE kind = 'message'
          AND sender_session_id = ? AND recipient_session_id = ? AND created_at > ?`)
        .get(caller.id, target.id, new Date(now.getTime() - 60_000).toISOString()) as { n: number };
      if (count.n >= 10) {
        throw new PiFiError(
          "rate_limited",
          "At most 10 messages per recipient per rolling minute.",
        );
      }
      const pending = this.store.st
        .get(`SELECT COUNT(*) AS n FROM agent_messages WHERE kind = 'message'
          AND recipient_session_id = ? AND delivery_state NOT IN ('appended', 'failed')
          AND read_at IS NULL`)
        .get(target.id) as { n: number };
      // A message that wakes the recipient (to or from its starter, or awaited) is never shut out
      // by notes piled up for a session that sleeps.
      if (pending.n >= 100 && !opts.inline && !opts.awaited) {
        throw new PiFiError("rate_limited", "The recipient already has 100 pending messages.");
      }
      const subject = messageSubject(args.subject);
      // An awaited resend is how a sleeping session is woken: it is never a duplicate.
      const twin = opts.awaited
        ? undefined
        : (
            this.store.st
              .get(`SELECT id FROM agent_messages WHERE kind = 'message' AND sender_session_id = ?
                AND recipient_session_id = ? AND read_at IS NULL AND created_at > ?
                AND body_json = ? AND reply_to IS ? AND delivery_state <> 'failed'`)
              .all(
                caller.id,
                target.id,
                new Date(now.getTime() - DUPLICATE_WINDOW_MS).toISOString(),
                JSON.stringify(args.body),
                parent?.id ?? null,
              ) as { id: string }[]
          ).find((row) => metaOf(this.store, row.id).subject === subject);
      if (twin) {
        throw new PiFiError(
          "conflict",
          `You already sent this message (${twin.id}) and it has not been read yet.`,
        );
      }
      const wake: WakePolicy = opts.inline || opts.awaited ? "always" : "warm";
      const id = `msg_${randomUUID()}`;
      const inline = opts.inline && Array.from(args.body).length <= INLINE_BODY_MAX;
      if (inline) {
        const message = insertMessage(
          this.store,
          {
            id,
            kind: "message",
            senderSessionId: caller.id,
            recipientSessionId: target.id,
            replyTo: parent?.id ?? null,
            chainId: parent?.chainId ?? id,
            depth,
            body: args.body,
            requestedMode: args.mode,
            createdAt: now.toISOString(),
          },
          inlineMessageText(
            id,
            caller.title,
            args.body,
            opts.inline!,
            opts.awaited === true,
            subject,
          ),
          { subject, wake },
        );
        // Its body is in the turn: it is not unread, and the inbox does not repeat it.
        this.store.st
          .get("UPDATE agent_messages SET read_at = ? WHERE id = ?")
          .run(now.toISOString(), id);
        return { ...message, readAt: now.toISOString() };
      }
      return insertMessage(
        this.store,
        {
          id,
          kind: "message",
          senderSessionId: caller.id,
          recipientSessionId: target.id,
          replyTo: parent?.id ?? null,
          chainId: parent?.chainId ?? id,
          depth,
          body: args.body,
          requestedMode: args.mode,
          createdAt: now.toISOString(),
        },
        opts.awaited
          ? `${ordinaryMessageHeader(id, caller.title, subject)} Your final reply this turn is returned to the sender.`
          : ordinaryMessageHeader(id, caller.title, subject),
        { subject, wake },
      );
    });
  }

  /** The chain and depth of the message this session is acting on, or none (depth -1). */
  causalFor(sessionId: string): { chainId: string | null; depth: number } {
    const context = this.context(sessionId);
    const id = context.causalMessageId;
    const message = id ? this.get(id) : undefined;
    return {
      chainId: message?.chainId ?? null,
      depth: Math.max(message?.depth ?? -1, context.depth ?? -1),
    };
  }

  /** For captureTaskCompletion's outer transaction; bypasses ordinary rate/pending limits. */
  captureCompletion(input: CompletionMessageInput): AgentMessage {
    return captureCompletionMessage(this.store, input);
  }

  /**
   * Persist trusted native-branch context. Reattachment with the same human ID is NOT a reset.
   * Delivery receipts cannot set context: a delayed append receipt could otherwise undo human
   * input that happened after injection. The broker reports the actual active native branch.
   */
  recordContext(sessionId: string, context: MessageCausalContext): void {
    this.store.tx(() => {
      this.store.sessions.require(sessionId);
      // A forked or cloned conversation carries the entries of the session it came from: a
      // causal message addressed to another session is not this session's ancestry, so it is
      // ignored, never an error (which would stop the fork from binding at all).
      const incoming = context.causalMessageId
        ? this.addressedTo(sessionId, context.causalMessageId)
        : undefined;
      const previous = this.context(sessionId);
      const sameHuman = previous.humanInputId === context.humanInputId;
      const prior =
        sameHuman && previous.causalMessageId
          ? this.addressedTo(sessionId, previous.causalMessageId)
          : undefined;
      const causalMessageId =
        prior && (!incoming || (prior.chainId === incoming.chainId && prior.depth > incoming.depth))
          ? prior.id
          : (incoming?.id ?? null);
      // Only human input resets the hop budget: switching to a shallower chain keeps it.
      const depth = Math.max(
        sameHuman ? (previous.depth ?? -1) : -1,
        prior?.depth ?? -1,
        incoming?.depth ?? -1,
      );
      this.store.setSetting(this.contextKey(sessionId), {
        humanInputId: context.humanInputId,
        causalMessageId,
        depth,
      } satisfies StoredCausalContext);
    });
  }

  /** Owner inspection passes markRead:false; inbox reads and their receipt share the caller's tx. */
  readInbox(
    callerSessionId: string,
    input: Partial<ReadAgentInbox> = {},
    options: { markRead?: boolean; unreadOnly?: boolean } = {},
  ): AgentInbox {
    const parsed = ReadAgentInbox.parse(input);
    const args = { ...parsed, after: parsed.after ?? 0 };
    // The agent's default view: a long-lived session must not page from its first message on.
    const unread = options.unreadOnly === true ? "AND read_at IS NULL" : "";
    return this.store.tx(() => {
      this.store.sessions.require(callerSessionId);
      const rows = this.store.st
        .get(`SELECT * FROM agent_messages WHERE recipient_session_id = ? AND seq > ? ${unread}
          ORDER BY seq LIMIT ?`)
        .all(callerSessionId, args.after, args.limit + 1) as unknown as MessageRow[];
      const page: AgentInbox = { messages: [], nextAfter: args.after, hasMore: false };
      const now = this.store.nowIso();
      for (const row of rows) {
        const message = messageFromRow(this.store, row);
        if (options.markRead !== false) message.readAt ??= now;
        const candidate = {
          messages: [...page.messages, message],
          nextAfter: message.seq,
          // false is one byte longer than true: size for the larger final representation.
          hasMore: false,
        };
        if (
          page.messages.length === args.limit ||
          Buffer.byteLength(JSON.stringify(candidate)) > INBOX_PAGE_BYTES
        ) {
          if (!page.messages.length) {
            throw new PiFiError("too_large", "An inbox item exceeds the serialized page limit.");
          }
          page.hasMore = true;
          break;
        }
        page.messages.push(message);
        page.nextAfter = message.seq;
      }
      if (options.markRead !== false) {
        for (const message of page.messages) {
          this.store.st
            .get("UPDATE agent_messages SET read_at = COALESCE(read_at, ?) WHERE id = ?")
            .run(now, message.id);
        }
      }
      return page;
    });
  }

  get(id: string): AgentMessage | undefined {
    return getMessage(this.store, id);
  }

  /**
   * Whether a message to this session still waits for delivery and would start a turn when it
   * arrives (a peer's note that waits for the session's next work does not count): the session
   * must not be put to sleep under it.
   */
  hasPendingFor(sessionId: string): boolean {
    const session = this.store.sessions.get(sessionId);
    if (!session) return false;
    const rows = this.store.st
      .get(`SELECT id FROM agent_messages WHERE recipient_session_id = ?
        AND delivery_state NOT IN ('appended', 'failed')`)
      .all(sessionId) as { id: string }[];
    return rows.some((row) => this.wouldWake(row.id, session));
  }

  /** Whether delivering this message starts a turn in `target` (see `deliverOne`). */
  private wouldWake(messageId: string, target: Session): boolean {
    return (
      metaOf(this.store, messageId).wake === "always" ||
      promptCacheWarm(target, this.store.now().getTime())
    );
  }

  /**
   * Wake a slept recipient for a message that would start a turn: once per session in flight,
   * only while its host is connected, and never throwing into the delivery scan. Delivery follows
   * on the scan after it is live.
   */
  private wakeFor(message: AgentMessage): void {
    const wakeSession = this.opts.wakeSession;
    const session = this.store.sessions.get(message.recipientSessionId);
    if (!wakeSession || !session || !isSlept(session)) return;
    if (this.waking.has(session.id) || !this.transport.isConnected(session.hostId)) return;
    const failed = this.wakeFailed.get(session.id);
    if (failed !== undefined && this.store.now().getTime() - failed < WAKE_RETRY_MS) return;
    if (!this.wouldWake(message.id, session)) return;
    this.waking.add(session.id);
    let woke: Promise<void>;
    try {
      woke = wakeSession(session.id);
    } catch (err) {
      woke = Promise.reject(err);
    }
    void woke.then(
      () => {
        this.waking.delete(session.id);
        this.wakeFailed.delete(session.id);
        this.wake();
      },
      () => {
        this.waking.delete(session.id);
        this.wakeFailed.set(session.id, this.store.now().getTime());
      },
    );
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    this.store.hub.on("host.connected", this.onHostConnected);
    this.store.hub.on("messages.pending", this.onHostConnected);
    this.store.hub.on("event", this.onEvent);
    this.timer = setInterval(() => this.wake(), 1000);
    this.timer.unref();
    this.wake();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.store.hub.off("host.connected", this.onHostConnected);
    this.store.hub.off("messages.pending", this.onHostConnected);
    this.store.hub.off("event", this.onEvent);
    await Promise.allSettled([...this.inFlight.values()]);
  }

  /** Bounded, rotating scan so held/offline recipients cannot starve later inbox entries. */
  async deliverPending(): Promise<void> {
    if (this.stopped) return;
    let rows = this.store.st
      .get(`SELECT * FROM agent_messages
      WHERE delivery_state NOT IN ('appended', 'failed') AND seq > ? ORDER BY seq LIMIT ?`)
      .all(this.scanAfter, DELIVERY_BATCH) as unknown as MessageRow[];
    if (!rows.length && this.scanAfter) {
      this.scanAfter = 0;
      rows = this.store.st
        .get(`SELECT * FROM agent_messages
        WHERE delivery_state NOT IN ('appended', 'failed') ORDER BY seq LIMIT ?`)
        .all(DELIVERY_BATCH) as unknown as MessageRow[];
    }
    if (rows.length) this.scanAfter = rows[rows.length - 1]!.seq;
    const groups = new Map<string, AgentMessage[]>();
    for (const row of rows) {
      if (this.inFlight.has(row.recipient_session_id)) continue;
      const group = groups.get(row.recipient_session_id) ?? [];
      group.push(messageFromRow(this.store, row));
      groups.set(row.recipient_session_id, group);
    }
    await Promise.all(
      [...groups].map(([sessionId, messages]) =>
        this.claim(sessionId, async () => {
          for (const message of messages) {
            if (this.stopped) break;
            await this.deliverOne(message);
          }
        }),
      ),
    );
  }

  /** Read-only host reconciliation, including uncertain jobs (which are NEVER reaccepted). */
  async reconcileDelivery(messageId: string): Promise<void> {
    if (this.stopped) return;
    const message = this.get(messageId);
    if (
      !message ||
      FINAL_STATES.has(message.deliveryState) ||
      this.inFlight.has(message.recipientSessionId)
    )
      return;
    await this.claim(message.recipientSessionId, () => this.reconcileOne(message));
  }

  private async claim(sessionId: string, work: () => Promise<void>): Promise<void> {
    // Defer work until after the per-target lock is visible, including to after-commit wakeups.
    const promise = Promise.resolve()
      .then(work)
      .finally(() => this.inFlight.delete(sessionId));
    this.inFlight.set(sessionId, promise);
    await promise;
  }

  private async deliverOne(message: AgentMessage): Promise<void> {
    if (message.deliveryState === "uncertain" || this.wasAccepted(message.id)) {
      await this.reconcileOne(message);
      return;
    }
    const target = this.liveTarget(message);
    if (!target) {
      this.updateState(message.id, "deferred");
      this.wakeFor(message);
      return;
    }
    // A peer's note is not worth re-reading a whole conversation at full price: it waits until the
    // session next works (or reads its inbox). Replies, notices and awaited messages still wake it.
    if (
      metaOf(this.store, message.id).wake === "warm" &&
      target.runtime === "idle" &&
      !promptCacheWarm(target, this.store.now().getTime())
    ) {
      this.updateState(message.id, "deferred");
      return;
    }
    const payload = this.payload(message.id);
    // Missing immutable payload is not permission to reconstruct it from mutable session data.
    if (!payload) {
      this.updateState(message.id, "failed");
      return;
    }
    try {
      const result = await this.transport.accept(
        target.hostId,
        {
          sessionId: target.id,
          messageId: message.id,
          payload,
          // Never change the logical command payload on retry. The host/extension applies expiry.
          mode: message.requestedMode,
          holdUntil: message.holdUntil,
        },
        { commandId: `msg_${message.id}` },
      );
      this.store.tx(() => {
        this.store.setSetting(this.acceptedKey(message.id), true);
        this.updateState(message.id, result.state);
      });
    } catch {
      // Retrying durable host acceptance is safe, unlike retrying Pi enqueue. Keep the same ID.
      this.updateState(message.id, "deferred");
    }
  }

  private async reconcileOne(message: AgentMessage): Promise<void> {
    const target = this.liveTarget(message);
    if (!target) {
      // Preserve evidence of host acceptance while disconnected/stopped; a slept recipient wakes.
      this.wakeFor(message);
      return;
    }
    try {
      const result = await this.transport.status(target.hostId, target.id, message.id);
      // Losing a previously accepted durable job cannot prove that Pi did not enqueue it.
      this.updateState(message.id, result?.state ?? "uncertain");
    } catch {
      // A failed read says nothing about the delivery state. Retry the READ on a later tick.
    }
  }

  private liveTarget(message: AgentMessage): Session | undefined {
    const session = this.store.sessions.get(message.recipientSessionId);
    if (
      !session ||
      session.archivedAt ||
      session.readOnly ||
      !this.isLive(session) ||
      !session.bridge?.messageDelivery ||
      !this.transport.isConnected(session.hostId)
    )
      return;
    return session;
  }

  private isLive(session: Session): boolean {
    return ["idle", "running", "waiting_input"].includes(session.runtime);
  }

  private isResumable(session: Session): boolean {
    return this.isLive(session) || !!session.nativeHandle;
  }

  private updateState(id: string, state: DeliveryState): void {
    this.store.tx(() => {
      const previous = this.get(id);
      if (!previous || FINAL_STATES.has(previous.deliveryState) || previous.deliveryState === state)
        return;
      // Only positive queued/append evidence can resolve uncertainty, never a pending/held report.
      if (previous.deliveryState === "uncertain" && state !== "appended" && state !== "queued")
        return;
      const now = this.store.nowIso();
      this.store.st
        .get("UPDATE agent_messages SET delivery_state = ?, updated_at = ? WHERE id = ?")
        .run(state, now, id);
      // A completion notice enters the turn whole: once appended it is read, and the next
      // pifi_inbox call does not return it again.
      if (state === "appended" && previous.kind === "completion")
        this.store.st
          .get("UPDATE agent_messages SET read_at = COALESCE(read_at, ?) WHERE id = ?")
          .run(now, id);
    });
  }

  private addressedTo(sessionId: string, id: string): AgentMessage | undefined {
    const message = this.get(id);
    return message?.recipientSessionId === sessionId ? message : undefined;
  }

  private requireCausalMessage(sessionId: string, id: string): AgentMessage {
    const message = this.get(id);
    if (!message || message.recipientSessionId !== sessionId) {
      throw new PiFiError(
        "invalid_request",
        "replyTo must identify a message addressed to this session.",
      );
    }
    return message;
  }

  private context(sessionId: string): StoredCausalContext {
    return this.store.getSetting(this.contextKey(sessionId), {
      humanInputId: null,
      causalMessageId: null,
    });
  }

  private contextKey(id: string): string {
    return `agentMessageContext:${id}`;
  }
  private payloadKey(id: string): string {
    return payloadKey(id);
  }
  private acceptedKey(id: string): string {
    return `agentMessageAccepted:${id}`;
  }
  private wasAccepted(id: string): boolean {
    return this.store.getSetting(this.acceptedKey(id), false);
  }
  private payload(id: string): MessagePayload | null {
    return this.store.getSetting(this.payloadKey(id), null);
  }

  /** Schedule delivery after commit; never wait for a recipient from an agent request. */
  wake(): void {
    if (!this.running) return;
    queueMicrotask(() => {
      if (this.running)
        void this.deliverPending().catch((error) =>
          this.store.hub.onListenerError("messages", error),
        );
    });
  }
}

function payloadKey(id: string): string {
  return `agentMessagePayload:${id}`;
}

function getMessage(store: Store, id: string): AgentMessage | undefined {
  const row = store.st.get("SELECT * FROM agent_messages WHERE id = ?").get(id) as
    | MessageRow
    | undefined;
  return row ? messageFromRow(store, row) : undefined;
}

export function captureCompletionMessage(
  store: Store,
  input: CompletionMessageInput,
): AgentMessage {
  return store.tx(() => {
    const existing = getMessage(store, input.id);
    if (existing) {
      if (
        existing.kind !== "completion" ||
        existing.senderSessionId !== input.senderSessionId ||
        existing.recipientSessionId !== input.recipientSessionId ||
        JSON.stringify(existing.body) !== JSON.stringify(input.body) ||
        store.getSetting<MessagePayload | null>(payloadKey(existing.id), null)?.text !== input.text
      ) {
        throw new PiFiError("conflict", "Completion message identity was reused.");
      }
      return existing;
    }
    return insertMessage(
      store,
      {
        ...input,
        kind: "completion",
        replyTo: input.chain?.replyTo ?? null,
        chainId: input.chain?.chainId ?? input.id,
        depth: input.chain?.depth ?? 0,
        requestedMode: "queue",
      },
      input.text,
      { subject: null, wake: input.wake ?? "always" },
    );
  });
}

function insertMessage(
  store: Store,
  input: Pick<
    AgentMessage,
    | "id"
    | "kind"
    | "senderSessionId"
    | "recipientSessionId"
    | "replyTo"
    | "chainId"
    | "depth"
    | "body"
    | "requestedMode"
    | "createdAt"
  >,
  text: string,
  meta: MessageMeta = DEFAULT_META,
): AgentMessage {
  const holdUntil = new Date(Date.parse(input.createdAt) + MESSAGE_HOLD_MS).toISOString();
  // Enforce the sender contract by kind before insertion, not only on decoding.
  AgentMessage.parse({ ...input, seq: 1, deliveryState: "pending", holdUntil, readAt: null });
  store.st
    .get(`INSERT INTO agent_messages
      (id, kind, sender_session_id, recipient_session_id, reply_to, chain_id, depth, body_json,
       requested_mode, delivery_state, hold_until, read_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, ?, ?)`)
    .run(
      input.id,
      input.kind,
      input.senderSessionId,
      input.recipientSessionId,
      input.replyTo,
      input.chainId,
      input.depth,
      JSON.stringify(input.body),
      input.requestedMode,
      holdUntil,
      input.createdAt,
      input.createdAt,
    );
  store.setSetting(metaKey(input.id), meta);
  store.setSetting(payloadKey(input.id), {
    deliveryId: input.id,
    kind: input.kind,
    text,
  } satisfies MessagePayload);
  store.afterCommit(() => store.hub.emit("messages.pending"));
  return getMessage(store, input.id)!;
}

function messageFromRow(store: Store, row: MessageRow): AgentMessage {
  const { subject } = metaOf(store, row.id);
  return AgentMessage.parse({
    ...(subject ? { subject } : {}),
    seq: row.seq,
    id: row.id,
    kind: row.kind,
    senderSessionId: row.sender_session_id,
    recipientSessionId: row.recipient_session_id,
    replyTo: row.reply_to,
    chainId: row.chain_id,
    depth: row.depth,
    body: JSON.parse(row.body_json),
    requestedMode: row.requested_mode,
    deliveryState: row.delivery_state,
    holdUntil: row.hold_until,
    readAt: row.read_at,
    createdAt: row.created_at,
  });
}

/** When a message sent now reaches its recipient, and a sentence on why when it waits. */
export function expectedArrival(
  target: Session,
  wake: WakePolicy,
  nowMs: number,
): { arrival: MessageArrival; note: string | null } {
  if (["running", "waiting_input", "starting"].includes(target.runtime)) {
    return { arrival: "current_run", note: null };
  }
  if (target.runtime === "idle") {
    if (wake === "always" || promptCacheWarm(target, nowMs)) return { arrival: "turn", note: null };
    return {
      arrival: "next_activity",
      note: "Its prompt cache has expired, so this does not start a turn: it arrives when the session next works or reads its inbox. Send with awaitReply to wake it now.",
    };
  }
  if (isSlept(target)) {
    if (wake === "always" || promptCacheWarm(target, nowMs))
      return { arrival: "turn", note: "It is asleep and wakes for this message." };
    return {
      arrival: "next_activity",
      note: "It is asleep, and a note does not wake it: it arrives when the session next works or reads its inbox. Send with awaitReply to wake it now.",
    };
  }
  return {
    arrival: "when_resumed",
    note: `It is ${target.runtime}: the message arrives when it is resumed.`,
  };
}
