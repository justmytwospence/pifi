import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { isIP } from "node:net";
import {
  ADAPTER_CONTRACT_FEATURE,
  AGENT_FRAME_MAX_BYTES,
  type AgentMethod,
  AgentReceiptPeekRequest,
  type AgentRequestFrame,
  type AgentResultFrame,
  CHECKOUT_PROVISION_FEATURE,
  CoordinatorToHost,
  DEVICE_PROMPT_FEATURE,
  FILE_INDEX_FEATURE,
  GIT_CONFLICTS_FEATURE,
  GIT_GRAPH_FEATURE,
  GIT_LOG_FEATURE,
  HOST_ACTIVITY_FEATURE,
  HOST_QUEUE_ACTIVITY_FEATURE,
  HOST_TOOL_FEATURES,
  HostAgentRequestFrame,
  type HostEvent,
  type HostEventType,
  type HostSessionFeed,
  type HostToCoordinator,
  type HostToolPolicyContext,
  hostToolFeature,
  LEDGER_FEATURE,
  LEDGER_WORK_FEATURE,
  LedgerFacts,
  LOCAL_SHELL_GATE_FEATURE,
  MCP_FEATURE,
  MCP_SIGN_IN_FEATURE,
  MEDIA_FEATURE,
  newId,
  OVERSEER_FEATURE,
  type Panel,
  PI_KEYMAP_FEATURE,
  PiFiError,
  type PiKeybindings,
  PROJECT_SETTINGS_FEATURE,
  PROVIDER_SIGN_IN_FEATURE,
  type ProjectSettingsManifest,
  projectHostEvent,
  QUEUE_CLEAR_FEATURE,
  QUOTA_WINDOWS_FEATURE,
  type Receipt,
  reconnectDelay,
  SESSION_FEED_FEATURE,
  SESSION_SLEEP_FEATURE,
  SESSION_SPAWN_FEATURE,
  type StreamDelta,
  SUGGESTION_HANDOFF_FEATURE,
  type TermCoordinatorMsg,
  type TermServerToViewer,
  WORKSPACE_LANDED_FEATURE,
  WORKSPACE_NEW_BRANCH_FEATURE,
  WORKSPACE_PUSH_FEATURE,
  WORKSPACE_REBASE_FEATURE,
  withoutHandoff,
  withoutQuota,
} from "@pifi/protocol";
import WebSocket from "ws";
import { checkoutCommandType } from "./checkout-provision.js";
import type { HostDb } from "./db/index.js";
import type { Logger } from "./logger.js";

/** Acked outbox rows are kept this long for diagnostics. */
export const OUTBOX_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Acked rows past retention are pruned at most this often, not on every ack. */
const OUTBOX_PRUNE_INTERVAL_MS = 60_000;
/** Outbox rows read and sent per step of a replay. */
const FLUSH_PAGE = 500;
const ACKED_META = "outbox.ackedHostSeq";
const AGENT_FEATURES = ["agentRequests.v1", "policies.v1", LOCAL_SHELL_GATE_FEATURE] as const;
/**
 * Host features the coordinator gates commands on; not negotiated in `welcome`. The link sends only
 * those of them the hello lists (`main.ts`), so a feature missing there is never advertised.
 */
export const HOST_FEATURES: readonly string[] = [
  QUEUE_CLEAR_FEATURE,
  MCP_FEATURE,
  MCP_SIGN_IN_FEATURE,
  DEVICE_PROMPT_FEATURE,
  PROVIDER_SIGN_IN_FEATURE,
  OVERSEER_FEATURE,
  GIT_LOG_FEATURE,
  GIT_GRAPH_FEATURE,
  FILE_INDEX_FEATURE,
  CHECKOUT_PROVISION_FEATURE,
  MEDIA_FEATURE,
  PROJECT_SETTINGS_FEATURE,
  SESSION_SPAWN_FEATURE,
  SESSION_SLEEP_FEATURE,
  GIT_CONFLICTS_FEATURE,
  WORKSPACE_PUSH_FEATURE,
  WORKSPACE_LANDED_FEATURE,
  WORKSPACE_REBASE_FEATURE,
  WORKSPACE_NEW_BRANCH_FEATURE,
];

export interface AgentRequestOptions {
  toolCallId?: string;
  /** Restricts an existing tool call to its committed receipt; never authorizes execution. */
  receiptReplay?: AgentRequestFrame["receiptReplay"];
  /** Trusted bridge context, supplied by the broker rather than tool arguments. */
  context?: AgentRequestFrame["context"];
  /** Host-only tool attestation, never sourced from local frame/args fields. */
  policyContext?: HostToolPolicyContext;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Fixed request deadline from the local channel; retries must retain it. */
  deadlineAt?: string;
}

interface PendingAgentRequest {
  runtimeId: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

export type HelloInfo = Omit<
  Extract<HostToCoordinator, { type: "hello" }>,
  "type" | "hostId" | "credential"
>;

export interface CoordinatorLinkOptions {
  db: HostDb;
  coordinatorUrl: string;
  hostId: string;
  credential: string;
  /** Hello payload, evaluated on every connect. */
  hello: () => HelloInfo;
  /** An override sends an ephemeral receipt only on the command's original socket. */
  onCommand: (
    commandId: string,
    command: unknown,
    sendReceipt?: (receipt: Receipt) => void,
  ) => void;
  /** Terminal relay frames from the coordinator. */
  onTerm?: (streamId: string, msg: TermCoordinatorMsg) => void;
  log: Logger;
  /** Reconnect delays; the last value repeats (default RECONNECT_BACKOFF_MS). */
  backoffMs?: readonly number[];
  /** Interval for the WebSocket keepalive ping (default 20 s). */
  pingIntervalMs?: number;
}

export interface OutboxRow {
  hostSeq: number;
  eventId: string;
  event: HostEvent;
  createdAt: string;
}

/** What callers pass to `emit()`; `eventId` and `at` are filled in. */
export type HostEventInput = {
  type: HostEventType;
  data: unknown;
  sessionId?: string;
  projectId?: string;
  taskId?: string;
  at?: string;
};

export interface CoordinatorLinkEvents {
  connected: [];
  welcome: [{ coordinatorVersion: string; ackedHostSeq: number; features?: string[] }];
  disconnected: [{ code: number; reason: string }];
  rejected: [{ code: string; message: string }];
}

/** Convert `http(s)://host/x` to `ws(s)://host/x/ws/host`. */
export function hostSocketUrl(coordinatorUrl: string): string {
  const u = new URL(coordinatorUrl);
  if (u.protocol === "http:") u.protocol = "ws:";
  else if (u.protocol === "https:") u.protocol = "wss:";
  u.pathname = `${u.pathname.replace(/\/+$/, "")}/ws/host`;
  u.search = "";
  u.hash = "";
  return u.toString();
}

/** Whether data that must stay private (activity, clone grants, session feeds) may travel this link. */
export function allowsPrivateCommand(coordinatorUrl: string): boolean {
  const parsed = new URL(coordinatorUrl);
  if (parsed.protocol === "https:") return true;
  if (parsed.protocol !== "http:") return false;
  // Check the literal authority too: WHATWG URL normalizes shorthand and integer IPv4 forms.
  // Never allow a hostname (including localhost) to qualify based on DNS.
  const host = /^http:\/\/(\[[0-9a-f:]+\]|[0-9.]+)(?=[:/?#]|$)/i.exec(coordinatorUrl)?.[1];
  return (
    host !== undefined &&
    ((host.startsWith("[") && parsed.hostname === "[::1]") ||
      (isIP(host) === 4 && host.startsWith("127.") && host === parsed.hostname))
  );
}

/**
 * The host's outbound link to the coordinator. Durable events go through the SQLite outbox:
 * `emit()` inserts a row (inside the caller's transaction when there is one) and the link sends
 * rows in `hostSeq` order after commit. After `welcome {ackedHostSeq}` every row above the
 * coordinator's ack is replayed in order, so each event arrives exactly once per ack cycle
 * (the coordinator also dedupes by `eventId`). Streams and receipts are sent only while
 * connected; the coordinator re-sends unanswered commands, and receipts are deduped by id.
 */
export class CoordinatorLink {
  /** Link lifecycle notifications (`connected`, `welcome`, `disconnected`, `rejected`). */
  readonly events = new EventEmitter<CoordinatorLinkEvents>();
  private readonly opts: CoordinatorLinkOptions;
  private readonly db: HostDb;
  private ws: WebSocket | null = null;
  /** True between `welcome` and close: events may be sent. */
  private ready = false;
  /** Highest hostSeq sent on the current connection. */
  private sentUpTo = 0;
  private attempt = 0;
  private stopped = true;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private lastPong = Date.now();
  private lastPruneAt = 0;
  private flushScheduled = false;
  private advertisedFeatures = new Set<string>();
  private hostFeatures = new Set<string>();
  private features = new Set<string>();
  private pendingAgent = new Map<string, PendingAgentRequest>();

  constructor(opts: CoordinatorLinkOptions) {
    this.opts = opts;
    this.db = opts.db;
  }

  get connected(): boolean {
    return this.ready;
  }

  get negotiatedFeatures(): ReadonlySet<string> {
    return new Set(this.features);
  }

  get url(): string {
    return hostSocketUrl(this.opts.coordinatorUrl);
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  /** Close the socket and stop reconnecting. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopPing();
    const ws = this.ws;
    this.ws = null;
    this.ready = false;
    this.features.clear();
    this.failAgentRequests(new PiFiError("host_unreachable", "Host link stopped"));
    if (!ws) return;
    await new Promise<void>((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) return resolve();
      const timer = setTimeout(() => {
        ws.terminate();
        resolve();
      }, 2000);
      ws.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        ws.close(1000, "host agent stopping");
      } catch {
        ws.terminate();
      }
    });
  }

  /** Drop the current connection (it reconnects after the backoff). For tests and diagnostics. */
  dropConnection(): void {
    this.ws?.terminate();
  }

  // ---- outbox ----

  /**
   * Persist a durable event in the outbox and send it once committed. Call inside the same
   * `db.tx()` as the state change that caused it.
   */
  emit(input: HostEventInput, opts: { coalesce?: string } = {}): OutboxRow {
    const event: HostEvent = {
      eventId: newId("evt"),
      type: input.type,
      at: input.at ?? new Date().toISOString(),
      data: input.data,
      hostId: this.opts.hostId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
    };
    const createdAt = new Date().toISOString();
    // A coalesced event replaces the unacked ones with its key: a backlog built while the
    // coordinator is away or slow holds one row per key, not one per update.
    if (opts.coalesce) {
      this.db.run("DELETE FROM outbox WHERE coalesce_key = ? AND host_seq > ?", [
        opts.coalesce,
        this.ackedHostSeq(),
      ]);
    }
    const { lastInsertRowid } = this.db.run(
      "INSERT INTO outbox (event_id, json, created_at, coalesce_key) VALUES (?, ?, ?, ?)",
      [event.eventId, JSON.stringify(event), createdAt, opts.coalesce ?? null],
    );
    this.db.afterCommit(() => this.scheduleFlush());
    return { hostSeq: lastInsertRowid, eventId: event.eventId, event, createdAt };
  }

  /** Outbox rows above `afterSeq`, in order. */
  pending(afterSeq = this.ackedHostSeq(), limit = -1): OutboxRow[] {
    return this.db
      .all<{ host_seq: number; event_id: string; json: string; created_at: string }>(
        "SELECT host_seq, event_id, json, created_at FROM outbox WHERE host_seq > ? ORDER BY host_seq LIMIT ?",
        [afterSeq, limit],
      )
      .map((r) => ({
        hostSeq: r.host_seq,
        eventId: r.event_id,
        event: JSON.parse(r.json) as HostEvent,
        createdAt: r.created_at,
      }));
  }

  ackedHostSeq(): number {
    return Number(this.db.getMeta(ACKED_META) ?? 0);
  }

  lastHostSeq(): number {
    const r = this.db.get<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'outbox'");
    return r?.seq ?? 0;
  }

  // ---- ephemeral frames ----

  sendStream(delta: StreamDelta): void {
    if (this.ready) this.send({ type: "stream", delta });
  }

  /** Send a terminal relay frame now if connected. */
  sendTerm(streamId: string, msg: TermServerToViewer): boolean {
    return this.ready ? this.send({ type: "term", streamId, msg }) : false;
  }

  /** Send a receipt now if connected (stored receipts are resent on a duplicate command). */
  sendReceipt(receipt: Receipt): boolean {
    if (!this.ready) return false;
    return this.send({ type: "receipt", receipt });
  }

  /**
   * Ephemeral request lane, independent of commands and the durable event outbox. Callers may
   * retry after reconnect with the same toolCallId; each attempt has a fresh transport id.
   */
  async requestAgent(
    sessionId: string,
    nativeSessionId: string,
    runtimeId: string,
    method: AgentMethod,
    args: unknown,
    opts: AgentRequestOptions = {},
  ): Promise<unknown> {
    if (!this.ready) throw new PiFiError("host_unreachable", "Host link is not ready");
    if (!this.features.has("agentRequests.v1")) {
      throw new PiFiError("unsupported_capability", "Coordinator does not support agent requests");
    }
    if (method.startsWith("policy.") && !this.features.has("policies.v1")) {
      throw new PiFiError("unsupported_capability", "Coordinator does not support policies");
    }
    if (opts.signal?.aborted) throw opts.signal.reason ?? new Error("Agent request aborted");
    if (this.pendingAgent.size >= 256) {
      throw new PiFiError("rate_limited", "Too many pending agent requests");
    }
    const timeoutMs = opts.timeoutMs ?? 30_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
      throw new PiFiError("invalid_request", "A finite positive request timeout is required");
    const suppliedDeadline = opts.deadlineAt === undefined ? Infinity : Date.parse(opts.deadlineAt);
    if (!HostAgentRequestFrame.shape.deadlineAt.safeParse(opts.deadlineAt).success)
      throw new PiFiError("invalid_request", "Invalid agent request deadline");
    const deadline = Math.min(Date.now() + Math.min(timeoutMs, 30_000), suppliedDeadline);
    if (deadline <= Date.now()) throw new PiFiError("timeout", "Agent request deadline expired");
    const parsed = HostAgentRequestFrame.safeParse({
      type: "agent.request",
      requestId: randomUUID(),
      sessionId,
      nativeSessionId,
      runtimeId,
      context: opts.context ?? { humanInputId: null, causalMessageId: null },
      toolCallId: opts.toolCallId,
      // Preserve even an explicitly supplied marker so schema validation cannot discard it
      // on a disallowed method and turn a receipt-only request into ordinary execution.
      ...(Object.hasOwn(opts, "receiptReplay") ? { receiptReplay: opts.receiptReplay } : {}),
      method,
      args,
      deadlineAt: new Date(deadline).toISOString(),
      ...(opts.policyContext === undefined ? {} : { policyContext: opts.policyContext }),
    });
    if (
      !parsed.success ||
      (method === "receipt.peek" && !AgentReceiptPeekRequest.safeParse(args).success) ||
      ((method === "task.create" ||
        method === "session.spawn" ||
        method === "session.stop" ||
        method === "message.send" ||
        method === "overseer.act" ||
        method === "receipt.peek" ||
        opts.receiptReplay !== undefined) &&
        !opts.toolCallId)
    ) {
      throw new PiFiError("invalid_request", "Invalid agent request or missing toolCallId");
    }
    const frame = parsed.data;
    // Check the ENRICHED host frame's actual UTF-8 size, including trusted policy context.
    let encoded: string;
    try {
      encoded = JSON.stringify(frame);
    } catch {
      throw new PiFiError("invalid_request", "Agent request is not JSON serializable");
    }
    if (Buffer.byteLength(encoded) > AGENT_FRAME_MAX_BYTES) {
      throw new PiFiError("invalid_request", "Agent request exceeds 128 KiB");
    }
    return new Promise((resolve, reject) => {
      const finish = (error: Error) => {
        const pending = this.pendingAgent.get(frame.requestId);
        if (!pending) return;
        this.pendingAgent.delete(frame.requestId);
        pending.cleanup();
        reject(error);
      };
      const abort = () => finish(opts.signal?.reason ?? new Error("Agent request aborted"));
      const timer = setTimeout(
        () => finish(new PiFiError("timeout", "Agent request timed out")),
        Math.max(0, deadline - Date.now()),
      );
      timer.unref();
      this.pendingAgent.set(frame.requestId, {
        runtimeId,
        resolve,
        reject,
        cleanup: () => {
          clearTimeout(timer);
          opts.signal?.removeEventListener("abort", abort);
        },
      });
      opts.signal?.addEventListener("abort", abort, { once: true });
      if (!this.send(frame, encoded))
        finish(new PiFiError("host_unreachable", "Agent request send failed"));
    });
  }

  private failAgentRequests(error: Error): void {
    for (const pending of this.pendingAgent.values()) {
      pending.cleanup();
      pending.reject(error);
    }
    this.pendingAgent.clear();
  }

  private onAgentResult(frame: AgentResultFrame): void {
    const pending = this.pendingAgent.get(frame.requestId);
    if (!pending || pending.runtimeId !== frame.runtimeId) return;
    this.pendingAgent.delete(frame.requestId);
    pending.cleanup();
    if (frame.ok) pending.resolve(frame.result);
    else pending.reject(new PiFiError(frame.error.code, frame.error.message, frame.error.details));
  }

  // ---- internals ----

  private connect(): void {
    if (this.stopped) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url, { handshakeTimeout: 15000, perMessageDeflate: false });
    } catch (err) {
      this.opts.log.warn({ err: (err as Error).message }, "cannot open coordinator link");
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.on("open", () => {
      if (this.ws !== ws) return;
      this.lastPong = Date.now();
      const hello = this.opts.hello();
      this.advertisedFeatures = new Set(
        (hello.features ?? AGENT_FEATURES).filter(
          (f) =>
            f === ADAPTER_CONTRACT_FEATURE ||
            f === HOST_ACTIVITY_FEATURE ||
            (f === HOST_QUEUE_ACTIVITY_FEATURE && allowsPrivateCommand(this.opts.coordinatorUrl)) ||
            // They carry file contents, commands and output.
            (HOST_TOOL_FEATURES.some((known) => known === f) &&
              allowsPrivateCommand(this.opts.coordinatorUrl)) ||
            f === PI_KEYMAP_FEATURE ||
            f === QUOTA_WINDOWS_FEATURE ||
            f === SUGGESTION_HANDOFF_FEATURE ||
            (f === SESSION_FEED_FEATURE && allowsPrivateCommand(this.opts.coordinatorUrl)) ||
            f === LEDGER_FEATURE ||
            f === LEDGER_WORK_FEATURE ||
            AGENT_FEATURES.some((known) => known === f),
        ),
      );
      this.hostFeatures = new Set((hello.features ?? []).filter((f) => HOST_FEATURES.includes(f)));
      this.send({
        ...hello,
        type: "hello",
        hostId: this.opts.hostId,
        credential: this.opts.credential,
        features: [...this.advertisedFeatures, ...this.hostFeatures],
      });
      this.startPing(ws);
      this.events.emit("connected");
    });
    ws.on("message", (raw) => {
      if (this.ws !== ws) return;
      this.lastPong = Date.now();
      let json: unknown;
      try {
        json = JSON.parse(raw.toString());
      } catch {
        // JSON parser errors may quote the malformed frame (including clone credentials).
        this.opts.log.warn("invalid coordinator frame");
        return;
      }
      const agent = json as { type?: unknown; requestId?: unknown; runtimeId?: unknown } | null;
      if (
        agent?.type === "agent.result" &&
        Buffer.byteLength(raw.toString()) > AGENT_FRAME_MAX_BYTES
      ) {
        if (typeof agent.requestId === "string" && typeof agent.runtimeId === "string") {
          this.onAgentResult({
            type: "agent.result",
            requestId: agent.requestId,
            runtimeId: agent.runtimeId,
            ok: false,
            error: { code: "invalid_request", message: "Agent result exceeds 128 KiB" },
          });
        }
        return;
      }
      const parsed = CoordinatorToHost.safeParse(json);
      if (parsed.success) {
        this.onFrame(parsed.data);
        return;
      }
      if (
        agent?.type === "agent.result" &&
        typeof agent.requestId === "string" &&
        typeof agent.runtimeId === "string"
      ) {
        this.onAgentResult({
          type: "agent.result",
          requestId: agent.requestId,
          runtimeId: agent.runtimeId,
          ok: false,
          error: { code: "invalid_request", message: "Invalid agent result" },
        });
        return;
      }
      const loose = json as { type?: unknown; commandId?: unknown; command?: unknown } | null;
      if (loose?.type === "command") {
        // Let the router answer an invalid command with an invalid_request receipt.
        if (typeof loose.commandId === "string")
          this.dispatchCommand(loose.commandId, loose.command);
        else this.opts.log.warn("invalid coordinator command frame");
        return;
      }
      this.opts.log.warn({ err: parsed.error.message }, "invalid coordinator frame");
    });
    ws.on("pong", () => {
      this.lastPong = Date.now();
    });
    ws.on("error", (err) => {
      this.opts.log.debug({ err: err.message }, "coordinator link error");
    });
    ws.on("close", (code, reasonBuf) => {
      if (this.ws !== ws) return;
      this.ws = null;
      const wasReady = this.ready;
      this.ready = false;
      this.features.clear();
      this.failAgentRequests(new PiFiError("host_unreachable", "Coordinator disconnected"));
      this.stopPing();
      const reason = reasonBuf.toString();
      if (wasReady) this.opts.log.info({ code, reason }, "coordinator link closed");
      this.events.emit("disconnected", { code, reason });
      this.scheduleReconnect();
    });
  }

  private dispatchCommand(commandId: string, command: unknown): void {
    const checkout = checkoutCommandType(command);
    if (checkout) {
      if (!this.ready) return;
      if (!this.hostFeatures.has(CHECKOUT_PROVISION_FEATURE)) {
        this.sendReceipt({
          commandId,
          ok: false,
          error: {
            code: "unsupported_capability",
            message: "Checkout provisioning is not advertised on this link.",
          },
        });
        return;
      }
      if (checkout === "checkout.provision" && !allowsPrivateCommand(this.opts.coordinatorUrl)) {
        this.sendReceipt({
          commandId,
          ok: false,
          error: {
            code: "forbidden",
            message: "Checkout cloning requires an HTTPS or literal loopback coordinator URL.",
          },
        });
        return;
      }
    }
    const type = String((command as { type?: unknown } | null)?.type);
    const activity = type === "host.activity";
    const feature = activity ? HOST_QUEUE_ACTIVITY_FEATURE : hostToolFeature(type);
    try {
      if (feature) {
        const socket = this.ws;
        if (!this.ready || !socket) return;
        if (!allowsPrivateCommand(this.opts.coordinatorUrl) || !this.features.has(feature)) {
          this.sendReceipt({
            commandId,
            ok: false,
            error: {
              code: "unsupported_capability",
              message: activity
                ? "Host queue activity was not negotiated"
                : `${feature} was not negotiated on this link`,
            },
          });
          return;
        }
        // A command of the old link must never publish its receipt on a replacement link.
        this.opts.onCommand(commandId, command, (receipt) => {
          if (this.ws === socket) this.sendReceipt(receipt);
        });
      } else if (type === "session.devicePrompt") {
        // It carries a sign-in code: only the socket that asked gets it.
        const socket = this.ws;
        this.opts.onCommand(commandId, command, (receipt) => {
          if (this.ws === socket) this.sendReceipt(receipt);
        });
      } else {
        this.opts.onCommand(commandId, command);
      }
    } catch (err) {
      if (activity) this.opts.log.error("host activity command dispatch failed");
      else if (feature) this.opts.log.error({ type }, "host tool command dispatch failed");
      else if (checkout) this.opts.log.error("checkout command dispatch failed");
      else this.opts.log.error({ err: (err as Error).message }, "command dispatch failed");
    }
  }

  private onFrame(frame: CoordinatorToHost): void {
    switch (frame.type) {
      case "welcome": {
        if (this.ready) return;
        this.features = new Set(
          (frame.features ?? []).filter((f) => this.advertisedFeatures.has(f)),
        );
        this.attempt = 0;
        const acked = frame.ackedHostSeq;
        this.db.tx(() => {
          this.recordAck(acked);
          // The coordinator saw more than we ever wrote (our DB was reset): never reuse those seqs.
          if (acked > this.lastHostSeq()) {
            this.db.run("INSERT OR REPLACE INTO sqlite_sequence (name, seq) VALUES ('outbox', ?)", [
              acked,
            ]);
          }
        });
        this.sentUpTo = acked;
        this.ready = true;
        this.opts.log.info({ ackedHostSeq: acked }, "coordinator link ready");
        this.events.emit("welcome", {
          coordinatorVersion: frame.coordinatorVersion,
          ackedHostSeq: acked,
          ...(frame.features === undefined ? {} : { features: [...this.features] }),
        });
        this.flush();
        return;
      }
      case "agent.result":
        this.onAgentResult(frame);
        return;
      case "ack":
        this.db.tx(() => this.recordAck(frame.hostSeq));
        return;
      case "command":
        this.dispatchCommand(frame.commandId, frame.command);
        return;
      case "ping":
        this.send({ type: "pong" });
        return;
      case "term":
        try {
          this.opts.onTerm?.(frame.streamId, frame.msg);
        } catch (err) {
          this.opts.log.warn({ err: (err as Error).message }, "terminal frame failed");
        }
        return;
      case "reject":
        this.ready = false;
        this.features.clear();
        this.failAgentRequests(
          new PiFiError(frame.error.code, frame.error.message, frame.error.details),
        );
        this.opts.log.warn({ error: frame.error }, "coordinator rejected the host link");
        this.events.emit("rejected", { code: frame.error.code, message: frame.error.message });
        return;
    }
  }

  /** Record a cumulative ack and prune acked rows older than the retention window. */
  private recordAck(hostSeq: number): void {
    const prev = this.ackedHostSeq();
    if (hostSeq > prev) this.db.setMeta(ACKED_META, String(hostSeq));
    // The prune reads every acked row; once a minute is plenty for a diagnostics window.
    const now = Date.now();
    if (now - this.lastPruneAt < OUTBOX_PRUNE_INTERVAL_MS) return;
    this.lastPruneAt = now;
    const cutoff = new Date(Date.now() - OUTBOX_RETENTION_MS).toISOString();
    this.db.run("DELETE FROM outbox WHERE host_seq <= ? AND created_at < ?", [
      Math.max(prev, hostSeq),
      cutoff,
    ]);
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      this.flush();
    });
  }

  /** Send every committed outbox row above `sentUpTo`, in order. */
  private flush(): void {
    if (!this.ready) return;
    const rows = this.pending(this.sentUpTo, FLUSH_PAGE);
    for (const row of rows) {
      // Invalidate before either dropping or projecting a queued work replay.
      const ledgerFacts =
        row.event.type === "ledger.facts" ? LedgerFacts.safeParse(row.event.data) : null;
      if (
        ledgerFacts?.success &&
        (!this.features.has(LEDGER_WORK_FEATURE) || !this.features.has(LEDGER_FEATURE)) &&
        ledgerFacts.data.sessions.some((s) => s.work || s.replaceWorkSources)
      ) {
        this.db.setMeta("ledger.workRules", "invalidated");
      }
      // An older coordinator rejects event types it does not know: drop ledger events for it.
      if (row.event.type.startsWith("ledger.") && !this.features.has(LEDGER_FEATURE)) {
        this.sentUpTo = row.hostSeq;
        continue;
      }
      // A coordinator from before contract v2 gets each event in the shape it can parse.
      let event = this.features.has(ADAPTER_CONTRACT_FEATURE)
        ? row.event
        : projectHostEvent(row.event);
      // Also for rows queued before this coordinator was known: it would refuse the whole panel.
      if (event.type === "panel.updated" && !this.features.has(QUOTA_WINDOWS_FEATURE))
        event = { ...event, data: withoutQuota(event.data as Panel) };
      if (event.type === "panel.updated" && !this.features.has(SUGGESTION_HANDOFF_FEATURE))
        event = { ...event, data: withoutHandoff(event.data as Panel) };
      if (
        ledgerFacts?.success &&
        event.type === "ledger.facts" &&
        !this.features.has(LEDGER_WORK_FEATURE)
      ) {
        if (ledgerFacts.data.sessions.some((s) => s.work || s.replaceWorkSources)) {
          event = {
            ...event,
            data: {
              ...ledgerFacts.data,
              sessions: ledgerFacts.data.sessions.map((s) => {
                const { work: _work, replaceWorkSources: _replace, ...basic } = s;
                return basic;
              }),
            },
          };
        }
      }
      if (!this.send({ type: "event", hostSeq: row.hostSeq, event })) return;
      this.sentUpTo = row.hostSeq;
    }
    // A long replay is sent a page per turn of the event loop, so pings and acks get through.
    if (rows.length === FLUSH_PAGE) {
      this.flushScheduled = true;
      setImmediate(() => {
        this.flushScheduled = false;
        this.flush();
      });
    }
  }

  /** Report how long this machine has seen no input; only once the coordinator accepted it. */
  sendActivity(idleMs: number): boolean {
    if (!this.ready || !this.features.has(HOST_ACTIVITY_FEATURE)) return false;
    return this.send({ type: "activity", idleMs });
  }

  /** Report this host's Pi keybindings; only once the coordinator accepted the feature. */
  sendPiKeymap(keybindings: PiKeybindings | null): boolean {
    if (!this.ready || !this.features.has(PI_KEYMAP_FEATURE)) return false;
    return this.send({ type: "piKeymap", keybindings });
  }

  /** Send another runtime's session snapshot (or null to clear it); only once the coordinator took it. */
  sendSessionFeed(feed: HostSessionFeed | null): boolean {
    if (!this.ready || !this.features.has(SESSION_FEED_FEATURE)) return false;
    return this.send({ type: "sessionFeed", feed });
  }

  /** Report a watched checkout's project settings (only the coordinator's own watch asks). */
  sendProjectSettings(commonDir: string, settings: ProjectSettingsManifest): boolean {
    if (!this.ready) return false;
    return this.send({ type: "projectSettings", commonDir, settings });
  }

  private send(frame: HostToCoordinator, encoded?: string): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(encoded ?? JSON.stringify(frame));
      return true;
    } catch (err) {
      this.opts.log.debug({ err: (err as Error).message }, "send failed");
      return false;
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = reconnectDelay(this.attempt, this.opts.backoffMs);
    this.attempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    // Not unref'd: while the coordinator is down, this timer is what keeps a host agent alive.
  }

  private startPing(ws: WebSocket): void {
    this.stopPing();
    const interval = this.opts.pingIntervalMs ?? 20000;
    this.pingTimer = setInterval(() => {
      if (Date.now() - this.lastPong > interval * 2.5) {
        this.opts.log.warn("coordinator link silent; reconnecting");
        ws.terminate();
        return;
      }
      try {
        ws.ping();
      } catch {
        // closing
      }
    }, interval);
    this.pingTimer.unref?.();
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }
}
