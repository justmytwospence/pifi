import {
  ADAPTER_CONTRACT_FEATURE,
  AdapterInfo,
  AGENT_FRAME_MAX_BYTES,
  AgentRequestFrame,
  AgentResultFrame,
  AttentionReason,
  CHECKOUT_PROVISION_FEATURE,
  CompletedUsageWatermark,
  type CoordinatorToHost,
  contributionSlot,
  DEVICE_PROMPT_FEATURE,
  Diagnostic,
  endedByLettingGo,
  FILE_INDEX_FEATURE,
  GIT_CONFLICTS_FEATURE,
  GIT_GRAPH_FEATURE,
  GIT_LOG_FEATURE,
  HOST_ACTIVITY_FEATURE,
  HOST_QUEUE_ACTIVITY_FEATURE,
  HOST_TOOL_FEATURES,
  type Host,
  HostAgentRequestFrame,
  HostCommand,
  type HostEvent,
  type HostFeed,
  type HostSessionFeed,
  HostToCoordinator,
  type HostToolPolicyContext,
  hostToolFeature,
  Interaction,
  isInputAttentionReason,
  isLiveRuntime,
  LEDGER_FEATURE,
  LEDGER_WORK_FEATURE,
  LedgerEvidenceBatch,
  LedgerFacts,
  MCP_FEATURE,
  MCP_SIGN_IN_FEATURE,
  MEDIA_FEATURE,
  newId,
  OVERSEER_FEATURE,
  Panel,
  PI_KEYMAP_FEATURE,
  PiFiError,
  PROJECT_SETTINGS_FEATURE,
  PROTOCOL_VERSION,
  PROVIDER_SIGN_IN_FEATURE,
  type Profile,
  QUEUE_CLEAR_FEATURE,
  QUOTA_WINDOWS_FEATURE,
  type Receipt,
  SAFE_ID,
  SESSION_FEED_FEATURE,
  SESSION_FEED_TTL_MS,
  SESSION_SLEEP_FEATURE,
  SESSION_SPAWN_FEATURE,
  Session,
  StreamDelta,
  SUGGESTION_HANDOFF_FEATURE,
  type TermCoordinatorMsg,
  type TermServerToViewer,
  TranscriptItem,
  UNTITLED_SESSION_TITLE,
  validateContribution,
  validateContributionCard,
  WORKSPACE_LANDED_FEATURE,
  WORKSPACE_NEW_BRANCH_FEATURE,
  WORKSPACE_PUSH_FEATURE,
  WORKSPACE_REBASE_FEATURE,
  Workspace,
  withoutQuota,
} from "@pifi/protocol";
import type { Logger } from "pino";
import type { WebSocket } from "ws";
import { z } from "zod";
import { noteSettle } from "./agents/session-outcomes.js";
import type { AttentionService } from "./attention.js";
import { safeEqualHex, sha256 } from "./auth.js";
import { COORDINATOR_VERSION } from "./context.js";
import type { EventHub } from "./event-hub.js";
import { githubForBranch } from "./github.js";
import type { LedgerService } from "./ledger/service.js";
import type { PresenceService } from "./presence.js";
import { letGoArchives } from "./session-retention.js";
import { linkSubagentItem } from "./sessions/subagents.js";
import type { Store } from "./store.js";

export interface HostHubOptions {
  unreachableAfterMs: number;
  commandTimeoutMs: number;
  pingIntervalMs?: number;
  helloTimeoutMs?: number;
  presence?: PresenceService;
  /**
   * The Time ledger, fed by `ledger.facts` and `ledger.evidence` events. Interactions reach it
   * from the store's interaction writes.
   */
  ledger?: LedgerService;
  /** Hash of this machine's boot ID; a host reporting the same runs on the coordinator's machine. */
  machineId?: string | null;
}

// biome-ignore lint/suspicious/noConfusingVoidType: A ready synchronous guard returns void.
type BeforeSend = () => void | { defer: true; reason: string };

interface Pending {
  hostId: string;
  frame: string;
  command: HostCommand;
  /** A live read or a workspace tool can only be sent and answered on the socket it started on. */
  boundSocket?: WebSocket;
  beforeSend?: BeforeSend;
  deferred: boolean;
  sent: boolean;
  resolve: (r: Receipt) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

interface Conn {
  socket: WebSocket;
  alive: boolean;
  features: Set<string>;
  /**
   * Another runtime's latest session snapshot on this connection (`sessionFeed.v1`), in memory only, with when it
   * arrived on the monotonic clock: it goes with the connection and ages out (`SESSION_FEED_TTL_MS`).
   */
  feed?: { value: HostSessionFeed; receivedAt: number };
  checkoutProvision: boolean;
  /** The host answers `workspace.log` and `workspace.diff` with `rev`. */
  gitLog: boolean;
  /** The host answers `workspace.graph` and diffs off-branch commits. */
  gitGraph: boolean;
  /** The host answers `workspace.paths` and `workspace.graph` with `file`. */
  fileIndex: boolean;
  /** The host answers `session.clearQueue`. */
  queueClear: boolean;
  /** The host answers `session.mcp` and `session.mcpAction`. */
  mcp: boolean;
  /** The host answers `session.mcpSignIn`. */
  mcpSignIn: boolean;
  /** The host answers `session.devicePrompt`. */
  devicePrompt: boolean;
  /** The host answers `projectSettings.*` and reports watched checkouts' settings. */
  projectSettings?: boolean;
  /** The host answers `workspace.status` with `landed` and `workspace.remove` with `checkInUse`. */
  workspaceLanded?: boolean;
  /** The host answers `host.providers` and `host.providerSignIn`. */
  providerSignIn: boolean;
  /** The host runs the Desk (`session.start` with `role: "overseer"`). */
  overseer: boolean;
  /** The host answers `media.read`. */
  media: boolean;
  /** The host answers `session.fork` and reports the deliveries each settled run took in. */
  sessionSpawn?: boolean;
  /** The host answers `session.sleep` (and checks on its side that nothing would be lost). */
  sessionSleep?: boolean;
  /** The host answers `workspace.conflicts`. */
  gitConflicts?: boolean;
  /** The host answers `workspace.push`. */
  push?: boolean;
  /** The host answers `workspace.rebase`, `workspace.restore` and a leased push. */
  rebase?: boolean;
  /** The host refuses an existing branch when a worktree command carries `requireNew`. */
  newBranch?: boolean;
}

export type AgentRequestHandler = (
  authenticatedHostId: string,
  frame: AgentRequestFrame,
  hostPolicyContext?: HostToolPolicyContext,
) => Promise<AgentResultFrame>;

// Negotiated support is a snapshot of initialized implementation availability at hello.

/** Enrolled Pis are gone: drop an older host's (or an older row's) evidence of one. */
function withoutEnrolment(s: Session): Session {
  const { external: _external, place: _place, treeNavigation: _tree, ...rest } = s;
  return rest;
}

/** Session fields the host is authoritative for; the rest belong to the coordinator. */
const HOST_SESSION_FIELDS = [
  "viewers",
  "background",
  "launch",
  "title",
  "subtitle",
  "cwd",
  "nativeHandle",
  "runtime",
  "runtimeDetail",
  "endedBy",
  "queue",
  "stats",
  "model",
  "thinking",
  "compacting",
  "promptCache",
  "mcp",
  "connectorStale",
  "connectorUpdatePending",
  "piRefresh",
  "terminalWait",
  "runError",
  "lastAssistantText",
  "adapterGeneration",
  "lastActivityAt",
  "terminal",
  "bridge",
] as const;

/** Where host terminal frames go (the coordinator's TerminalHub). */
export interface TerminalSink {
  frame(hostId: string, streamId: string, msg: TermServerToViewer): void;
  disconnected(hostId: string): void;
}

const FALLBACK_PROFILE: Profile = {
  id: "prf_unknown",
  name: "Unknown",
  provider: null,
  model: null,
  thinking: null,
  projectTrust: "ask",
  extraArgs: [],
};

const WsOpen = 1;

/** A worktree command that must refuse an existing branch (a host without the feature would check it out). */
function requiresNewBranch(command: HostCommand): boolean {
  if (command.type === "workspace.create") return command.requireNew === true;
  return (
    command.type === "dispatch.start" &&
    "createFrom" in command.workspace &&
    command.workspace.createFrom.requireNew === true
  );
}

function uncertainCheckout(code: "host_unreachable" | "timeout") {
  return new PiFiError(code, "Clone outcome is unknown. Check checkout status before retrying.", {
    checkCheckoutStatus: true,
  });
}

/**
 * The host link: authenticates `/ws/host`, projects host events into the store (deduped by
 * eventId, acked by hostSeq), forwards stream deltas, tracks connectivity and correlates
 * command receipts.
 */
export class HostHub {
  private conns = new Map<string, Conn>();
  private pending = new Map<string, Pending>();
  private unreachableTimers = new Map<string, NodeJS.Timeout>();
  private everConnected = new Set<string>();
  /** Partial workspace updates for paths the coordinator has not recorded yet. */
  private workspaceBuffer = new Map<string, Record<string, unknown>>();
  private pingTimer: NodeJS.Timeout | null = null;
  private terminalSink: TerminalSink | null = null;
  private agentHandler: AgentRequestHandler | null = null;
  private importedCheckoutHandler: ((session: Session) => void) | null = null;
  private availableAgentFeatures: ReadonlySet<string> = new Set();

  constructor(
    private readonly store: Store,
    private readonly hub: EventHub,
    private readonly attention: AttentionService,
    private readonly log: Logger,
    private readonly opts: HostHubOptions,
  ) {}

  /** Mark every known host disconnected (coordinator start) and arm unreachable timers. */
  start(): void {
    for (const h of this.store.hosts.list("revoked_at IS NULL")) {
      if (h.connectivity === "connected") this.setConnectivity(h.id, "reconnecting");
      if (h.connectivity !== "unreachable") this.armUnreachable(h.id);
    }
    const interval = this.opts.pingIntervalMs ?? 20_000;
    this.pingTimer = setInterval(() => this.heartbeat(), interval);
    this.pingTimer.unref();
  }

  stop(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    for (const t of this.unreachableTimers.values()) clearTimeout(t);
    this.unreachableTimers.clear();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(
        p.command.type === "checkout.provision" && p.sent
          ? uncertainCheckout("host_unreachable")
          : new PiFiError("host_unreachable", "Coordinator shutting down"),
      );
    }
    this.pending.clear();
    for (const c of this.conns.values()) c.socket.close(1001, "coordinator stopping");
    this.conns.clear();
  }

  setTerminalSink(sink: TerminalSink): void {
    this.terminalSink = sink;
  }

  setImportedCheckoutHandler(handler: ((session: Session) => void) | null): void {
    this.importedCheckoutHandler = handler;
  }

  /**
   * Every connected, unrevoked host's current session snapshot (another runtime's sessions, read-only), each with
   * the host's id from its authenticated link. Expired, superseded and disconnected ones are left out.
   */
  sessionFeeds(now = performance.now()): HostFeed[] {
    const out: HostFeed[] = [];
    for (const [hostId, conn] of this.conns) {
      const feed = conn.feed;
      if (!feed || now - feed.receivedAt > SESSION_FEED_TTL_MS) continue;
      if (!this.isCurrentSocket(hostId, conn.socket)) continue;
      const host = this.store.hosts.get(hostId);
      if (!host || host.revokedAt) continue;
      out.push({ ...feed.value, hostId });
    }
    return out;
  }

  supportsCheckoutProvision(hostId: string): boolean {
    const conn = this.conns.get(hostId);
    return !!conn && this.isCurrentSocket(hostId, conn.socket) && conn.checkoutProvision;
  }

  /** Separate request lane: never await agent tools behind host events or command receipts. */
  setAgentHandler(handler: AgentRequestHandler | null): void {
    this.agentHandler = handler;
    this.availableAgentFeatures = handler ? new Set(["agentRequests.v1"]) : new Set();
  }

  /** Affects future hellos only; never mutate an established connection's negotiation. */
  setAvailableAgentFeatures(features: ReadonlySet<string>): void {
    if (features.has("policies.v1") && !features.has("agentRequests.v1"))
      throw new Error("policies.v1 requires agentRequests.v1");
    if (features.size && !this.agentHandler) throw new Error("Agent features require a handler");
    this.availableAgentFeatures = new Set(features);
  }

  negotiatedFeatures(hostId: string): ReadonlySet<string> {
    return new Set(this.conns.get(hostId)?.features);
  }

  /** Send a terminal relay frame; false when the host is not connected. */
  sendTerm(hostId: string, streamId: string, msg: TermCoordinatorMsg): boolean {
    const conn = this.conns.get(hostId);
    if (!conn || conn.socket.readyState !== WsOpen) return false;
    this.sendFrame(conn.socket, { type: "term", streamId, msg });
    return true;
  }

  /** The host is connected and can run the Desk. */
  canRunOverseer(hostId: string): boolean {
    return this.conns.get(hostId)?.overseer === true;
  }

  isConnected(hostId: string): boolean {
    return this.conns.get(hostId)?.socket.readyState === WsOpen;
  }

  /** The host is connected and negotiated `feature` on this connection. */
  supports(hostId: string, feature: string): boolean {
    return this.isConnected(hostId) && this.conns.get(hostId)?.features.has(feature) === true;
  }

  /** The host is connected and answers the `projectSettings.*` commands. */
  supportsProjectSettings(hostId: string): boolean {
    return this.isConnected(hostId) && this.conns.get(hostId)?.projectSettings === true;
  }

  /** The host is connected and reads pending device sign-ins (`session.devicePrompt`). */
  supportsDevicePrompt(hostId: string): boolean {
    return this.isConnected(hostId) && this.conns.get(hostId)?.devicePrompt === true;
  }

  /** The host is connected and reports `git.landed` and refuses removing a worktree in use. */
  supportsWorkspaceLanded(hostId: string): boolean {
    return this.isConnected(hostId) && this.conns.get(hostId)?.workspaceLanded === true;
  }

  /** The host is connected and answers `media.read`. */
  supportsMedia(hostId: string): boolean {
    return this.isConnected(hostId) && this.conns.get(hostId)?.media === true;
  }

  /** The host is connected and predicts merge conflicts (`workspace.conflicts`). */
  supportsGitConflicts(hostId: string): boolean {
    return this.isConnected(hostId) && this.conns.get(hostId)?.gitConflicts === true;
  }

  /** The host is connected, forks sessions into other worktrees and reports settled deliveries. */
  supportsSessionSpawn(hostId: string): boolean {
    return this.isConnected(hostId) && this.conns.get(hostId)?.sessionSpawn === true;
  }

  /** The host is connected and sleeps idle sessions itself (`session.sleep`). */
  supportsSessionSleep(hostId: string): boolean {
    return this.isConnected(hostId) && this.conns.get(hostId)?.sessionSleep === true;
  }

  /** The host is connected and pushes worktree branches (`workspace.push`). */
  supportsPush(hostId: string): boolean {
    return this.isConnected(hostId) && this.conns.get(hostId)?.push === true;
  }

  /** The host is connected and rebases and restores worktree branches (`workspace.rebase`). */
  supportsRebase(hostId: string): boolean {
    return this.isConnected(hostId) && this.conns.get(hostId)?.rebase === true;
  }

  connectedHostIds(): string[] {
    return [...this.conns.keys()].filter((id) => this.isConnected(id));
  }

  /** Close a host's link (revocation). */
  disconnect(hostId: string, reason: string): void {
    const c = this.conns.get(hostId);
    if (!c) return;
    this.sendFrame(c.socket, {
      type: "reject",
      error: { code: "forbidden", message: reason },
    });
    c.socket.close(4403, reason);
  }

  /**
   * Send a command and resolve with its receipt (ok or error). Rejects `host_unreachable` when
   * the host is not connected and `timeout` after `timeoutMs`. Commands still awaiting a receipt
   * are normally re-sent with the same commandId when the host reconnects. Checkout grants,
   * live activity reads and private device sign-in reads are single-send and tied to the current
   * connection.
   */
  send(
    hostId: string,
    command: HostCommand,
    opts: {
      timeoutMs?: number;
      commandId?: string;
      preserveLaunchCommand?: boolean;
      beforeSend?: BeforeSend;
    } = {},
  ): Promise<Receipt> {
    const provision = command.type === "checkout.provision";
    const activity = command.type === "host.activity";
    // Never sent twice: a replacement connection must not repeat a save or a command.
    const bound =
      activity || command.type === "session.devicePrompt" || hostToolFeature(command.type) !== null;
    const validated = HostCommand.safeParse(command);
    if (!validated.success) {
      return Promise.reject(
        provision
          ? new PiFiError("invalid_request", "Invalid checkout provision command")
          : validated.error,
      );
    }
    let parsed = validated.data;
    const conn = this.conns.get(hostId);
    if (!conn || !this.isCurrentSocket(hostId, conn.socket)) {
      const name = this.store.hosts.get(hostId)?.name ?? hostId;
      return Promise.reject(
        new PiFiError("host_unreachable", `Host ${name} is not connected`, { hostId }),
      );
    }
    if (
      (parsed.type === "session.start" || parsed.type === "dispatch.start") &&
      !parsed.policyRequired &&
      !opts.preserveLaunchCommand &&
      !conn.features.has("policies.v1")
    ) {
      // Only a fresh optional command can omit the field. Never rewrite a persisted launch
      // on replacement/reconnect, even from explicit false to absent.
      const { policyRequired: _policyRequired, ...legacy } = parsed;
      parsed = legacy;
    }
    if (!this.supportsCommand(conn, parsed)) {
      return Promise.reject(
        new PiFiError(
          "unsupported_capability",
          requiresNewBranch(parsed) && conn.newBranch !== true
            ? "Host cannot check that the branch is new: update it, or use a branch that does not exist"
            : `Host does not support ${parsed.type}`,
        ),
      );
    }
    if ((provision || bound) && opts.commandId !== undefined) {
      return Promise.reject(
        new PiFiError(
          "invalid_request",
          provision
            ? "Checkout provision requires a fresh command ID"
            : `${activity ? "Host activity" : command.type} requires a fresh command ID`,
        ),
      );
    }
    const commandId = opts.commandId ?? newId("cmd");
    if (parsed.type === "session.prompt" && /^cont_.+_\d+$/.test(commandId) && !opts.beforeSend) {
      return Promise.reject(new PiFiError("stale_control", "Continuation requires a send guard"));
    }
    const existing = this.pending.get(commandId);
    if (existing) {
      return new Promise((resolve, reject) => {
        const prevResolve = existing.resolve;
        const prevReject = existing.reject;
        existing.resolve = (r) => {
          prevResolve(r);
          resolve(r);
        };
        existing.reject = (e) => {
          prevReject(e);
          reject(e);
        };
      });
    }
    const frame = JSON.stringify({
      type: "command",
      commandId,
      command: parsed,
    } satisfies CoordinatorToHost);
    const timeoutMs = opts.timeoutMs ?? this.opts.commandTimeoutMs;
    return new Promise<Receipt>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(commandId);
        reject(
          provision && pending.sent
            ? uncertainCheckout("timeout")
            : new PiFiError("timeout", `Host did not answer ${parsed.type} in time`, {
                hostId,
                commandId,
              }),
        );
      }, timeoutMs);
      timer.unref();
      const pending: Pending = {
        hostId,
        frame,
        command: parsed,
        ...(bound ? { boundSocket: conn.socket } : {}),
        beforeSend: opts.beforeSend,
        deferred: false,
        sent: false,
        resolve,
        reject,
        timer,
      };
      this.pending.set(commandId, pending);
      this.sendPending(commandId, pending, conn.socket);
    });
  }

  /** Retry only held frames, never commands already sent and awaiting a receipt. */
  retryDeferred(hostId: string): void {
    const conn = this.conns.get(hostId);
    if (!conn || !this.isCurrentSocket(hostId, conn.socket)) return;
    for (const [id, pending] of [...this.pending]) {
      if (pending.hostId === hostId && pending.deferred) {
        this.sendPending(id, pending, conn.socket);
      }
    }
  }

  private sendPending(commandId: string, pending: Pending, socket: WebSocket): void {
    // A reconnect snapshot or commit callback may outlive a timeout/withdrawal/receipt.
    if (
      this.pending.get(commandId) !== pending ||
      (pending.boundSocket && (pending.boundSocket !== socket || pending.sent)) ||
      !this.isCurrentSocket(pending.hostId, socket)
    )
      return;
    // A guard may commit store writes: do not recursively pump this frame from those writes.
    pending.deferred = false;
    try {
      // A replacement host connection may have downgraded since the original capability check.
      const command = pending.command;
      if (command.type === "checkout.provision" && pending.sent)
        throw uncertainCheckout("host_unreachable");
      if (
        pending.sent &&
        (pending.command.type === "session.reload" ||
          pending.command.type === "session.reloadAdapters")
      ) {
        throw new PiFiError(
          "conflict",
          "Reload may have started; check the session before retrying",
        );
      }
      const readiness = pending.beforeSend?.();
      if (readiness?.defer) {
        pending.deferred = true;
        return;
      }
    } catch (error) {
      clearTimeout(pending.timer);
      if (this.pending.get(commandId) === pending) this.pending.delete(commandId);
      pending.reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    // The synchronous guard may itself have withdrawn the command or closed the connection.
    if (this.pending.get(commandId) === pending && this.isCurrentSocket(pending.hostId, socket)) {
      pending.sent = true;
      if (pending.command.type !== "checkout.provision") {
        socket.send(pending.frame);
        return;
      }
      const failed = () => {
        if (this.pending.get(commandId) !== pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(commandId);
        pending.reject(uncertainCheckout("host_unreachable"));
      };
      try {
        socket.send(pending.frame, (err) => {
          if (err) failed();
        });
      } catch {
        failed();
      }
    }
  }

  private supportsCommand(conn: Conn, command: HostCommand): boolean {
    if (
      command.type === "checkout.preview" ||
      command.type === "checkout.provision" ||
      command.type === "checkout.locate"
    ) {
      return conn.checkoutProvision;
    }
    if (command.type === "session.deliverMessage" || command.type === "session.messageStatus") {
      return conn.features.has("agentRequests.v1");
    }
    if (command.type === "workspace.log") return conn.gitLog;
    if (command.type === "workspace.paths") return conn.fileIndex;
    if (command.type === "workspace.graph")
      return conn.gitGraph && (command.file === undefined || conn.fileIndex);
    if (command.type === "session.clearQueue") return conn.queueClear;
    if (command.type === "session.mcp" || command.type === "session.mcpAction") return conn.mcp;
    if (command.type === "session.mcpSignIn") return conn.mcpSignIn;
    if (command.type === "session.devicePrompt") return conn.devicePrompt === true;
    if (command.type === "host.activity") return conn.features.has(HOST_QUEUE_ACTIVITY_FEATURE);
    const tool = hostToolFeature(command.type);
    if (tool) return conn.features.has(tool);
    if (command.type === "host.providers" || command.type === "host.providerSignIn")
      return conn.providerSignIn;
    if (command.type === "session.start" && command.role === "overseer" && !conn.overseer)
      return false;
    if (command.type === "media.read") return conn.media;
    if (command.type === "session.fork") return conn.sessionSpawn === true;
    if (command.type === "session.sleep") return conn.sessionSleep === true;
    if (command.type === "workspace.conflicts") return conn.gitConflicts === true;
    if (command.type === "workspace.push") {
      return command.lease === undefined ? conn.push === true : conn.rebase === true;
    }
    if (command.type === "workspace.rebase" || command.type === "workspace.restore") {
      return conn.rebase === true;
    }
    if (requiresNewBranch(command)) return conn.newBranch === true;
    if (command.type.startsWith("projectSettings.")) return conn.projectSettings === true;
    if (command.type === "workspace.diff" && command.rev !== undefined) return conn.gitLog;
    if (
      (command.type === "session.start" || command.type === "dispatch.start") &&
      command.policyRequired !== undefined
    ) {
      return conn.features.has("agentRequests.v1") && conn.features.has("policies.v1");
    }
    return true;
  }

  /**
   * Withdraw a command still awaiting its receipt from a host that is not connected, so it is not
   * re-sent on reconnect. Its caller sees `host_unreachable` with `{withdrawn: true}`. Returns
   * whether it was withdrawn (a connected host may already be running it: nothing is withdrawn).
   */
  withdraw(commandId: string, reason: string): boolean {
    const p = this.pending.get(commandId);
    if (!p || this.isConnected(p.hostId)) return false;
    clearTimeout(p.timer);
    this.pending.delete(commandId);
    p.reject(new PiFiError("host_unreachable", reason, { commandId, withdrawn: true }));
    return true;
  }

  /** Withdraw every pending command for a disconnected host whose id matches. Returns the count. */
  withdrawMatching(hostId: string, match: (commandId: string) => boolean, reason: string): number {
    if (this.isConnected(hostId)) return 0;
    let n = 0;
    for (const [id, p] of this.pending) {
      if (p.hostId !== hostId || !match(id)) continue;
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(new PiFiError("host_unreachable", reason, { commandId: id, withdrawn: true }));
      n++;
    }
    return n;
  }

  /** `send` and unwrap: returns `result` or throws a PiFiError with the host's code. */
  async request<T = unknown>(
    hostId: string,
    command: HostCommand,
    opts: { timeoutMs?: number; commandId?: string; beforeSend?: BeforeSend } = {},
  ): Promise<T> {
    const r = await this.send(hostId, command, opts);
    if (r.ok) return r.result as T;
    if (command.type === "host.activity")
      throw new PiFiError("internal", "Invalid host activity response");
    throw new PiFiError(r.error.code, r.error.message, r.error.details);
  }

  // ---- socket handling -------------------------------------------------------------------

  handleSocket(socket: WebSocket): void {
    let hostId: string | null = null;
    const helloTimer = setTimeout(() => {
      if (!hostId) socket.close(4400, "hello timeout");
    }, this.opts.helloTimeoutMs ?? 10_000);
    helloTimer.unref();

    socket.on("message", (raw) => {
      if (hostId && !this.isCurrentSocket(hostId, socket)) return;
      let json: unknown;
      let frame: HostToCoordinator;
      try {
        json = JSON.parse(raw.toString());
        const loose = json as { type?: unknown } | null;
        if (
          hostId &&
          loose?.type === "agent.request" &&
          Buffer.byteLength(raw.toString()) > AGENT_FRAME_MAX_BYTES
        ) {
          this.invalidAgentRequest(hostId, socket, json, "Agent request exceeds 128 KiB");
          return;
        }
        frame = HostToCoordinator.parse(json);
      } catch {
        // Parse errors can quote private labels, credentials or other frame content.
        this.log.warn({ hostId }, "invalid host frame");
        if (!hostId) {
          this.reject(socket, "invalid_request", "Expected hello");
        } else {
          this.invalidAgentRequest(hostId, socket, json, "Invalid agent request");
        }
        return;
      }
      if (!hostId) {
        if (frame.type !== "hello") {
          this.reject(socket, "unauthorized", "Expected hello");
          return;
        }
        clearTimeout(helloTimer);
        hostId = this.onHello(socket, frame);
        return;
      }
      if (!this.isCurrentSocket(hostId, socket)) return;
      try {
        this.onFrame(hostId, socket, frame);
      } catch (err) {
        this.log.error({ err, hostId, type: frame.type }, "host frame handling failed");
      }
    });

    socket.on("pong", () => {
      if (!hostId) return;
      const c = this.conns.get(hostId);
      if (c && c.socket === socket) c.alive = true;
    });

    socket.on("close", () => {
      clearTimeout(helloTimer);
      if (!hostId) return;
      const c = this.conns.get(hostId);
      if (!c || c.socket !== socket) return;
      this.conns.delete(hostId);
      this.onDisconnected(hostId);
    });
    socket.on("error", (err) => this.log.warn({ err, hostId }, "host socket error"));
  }

  private reject(
    socket: WebSocket,
    code: "unauthorized" | "forbidden" | "invalid_request",
    message: string,
  ) {
    this.sendFrame(socket, { type: "reject", error: { code, message } });
    socket.close(4401, message);
  }

  private sendFrame(socket: WebSocket, frame: CoordinatorToHost): void {
    if (socket.readyState === WsOpen) socket.send(JSON.stringify(frame));
  }

  private onHello(
    socket: WebSocket,
    hello: Extract<HostToCoordinator, { type: "hello" }>,
  ): string | null {
    const hash = this.store.hostCredentialHash(hello.hostId);
    if (!hash || !safeEqualHex(hash, sha256(hello.credential))) {
      this.reject(socket, "unauthorized", "Unknown host credential");
      return null;
    }
    const host = this.store.hosts.get(hello.hostId);
    if (!host || host.revokedAt) {
      this.reject(socket, "forbidden", "This host was revoked");
      return null;
    }
    if (hello.protocolVersion !== PROTOCOL_VERSION) {
      this.reject(
        socket,
        "invalid_request",
        `Protocol ${hello.protocolVersion} is not supported (coordinator speaks ${PROTOCOL_VERSION})`,
      );
      return null;
    }
    const hostId = hello.hostId;
    const old = this.conns.get(hostId);
    const features = new Set(
      [
        ...this.availableAgentFeatures,
        ADAPTER_CONTRACT_FEATURE,
        HOST_ACTIVITY_FEATURE,
        HOST_QUEUE_ACTIVITY_FEATURE,
        ...HOST_TOOL_FEATURES,
        PI_KEYMAP_FEATURE,
        QUOTA_WINDOWS_FEATURE,
        SUGGESTION_HANDOFF_FEATURE,
        LEDGER_FEATURE,
        LEDGER_WORK_FEATURE,
        SESSION_FEED_FEATURE,
      ].filter((f) => hello.features?.includes(f)),
    );
    if (!features.has(LEDGER_FEATURE)) features.delete(LEDGER_WORK_FEATURE);
    const checkoutProvision = hello.features?.includes(CHECKOUT_PROVISION_FEATURE) === true;
    // A clone grant or activity read must not be replayed, even on replacement.
    this.rejectConnectionBoundCommands(hostId);
    this.conns.set(hostId, {
      socket,
      alive: true,
      features,
      checkoutProvision,
      gitLog: hello.features?.includes(GIT_LOG_FEATURE) === true,
      gitGraph: hello.features?.includes(GIT_GRAPH_FEATURE) === true,
      fileIndex: hello.features?.includes(FILE_INDEX_FEATURE) === true,
      queueClear: hello.features?.includes(QUEUE_CLEAR_FEATURE) === true,
      mcp: hello.features?.includes(MCP_FEATURE) === true,
      mcpSignIn: hello.features?.includes(MCP_SIGN_IN_FEATURE) === true,
      devicePrompt: hello.features?.includes(DEVICE_PROMPT_FEATURE) === true,
      providerSignIn: hello.features?.includes(PROVIDER_SIGN_IN_FEATURE) === true,
      overseer: hello.features?.includes(OVERSEER_FEATURE) === true,
      media: hello.features?.includes(MEDIA_FEATURE) === true,
      sessionSpawn: hello.features?.includes(SESSION_SPAWN_FEATURE) === true,
      sessionSleep: hello.features?.includes(SESSION_SLEEP_FEATURE) === true,
      gitConflicts: hello.features?.includes(GIT_CONFLICTS_FEATURE) === true,
      push: hello.features?.includes(WORKSPACE_PUSH_FEATURE) === true,
      rebase: hello.features?.includes(WORKSPACE_REBASE_FEATURE) === true,
      newBranch: hello.features?.includes(WORKSPACE_NEW_BRANCH_FEATURE) === true,
      projectSettings: hello.features?.includes(PROJECT_SETTINGS_FEATURE) === true,
      workspaceLanded: hello.features?.includes(WORKSPACE_LANDED_FEATURE) === true,
    });
    if (old && old.socket !== socket) old.socket.close(4000, "replaced by a newer connection");
    const t = this.unreachableTimers.get(hostId);
    if (t) clearTimeout(t);
    this.unreachableTimers.delete(hostId);

    this.store.tx(() => {
      const updated: Host = {
        ...host,
        name: hello.name,
        platform: hello.platform,
        agentVersion: hello.agentVersion,
        piVersion: hello.piVersion,
        piCompatible: hello.piCompatible,
        checkoutProvision,
        capabilities: hello.capabilities,
        connectivity: "connected",
        lastSeenAt: this.store.nowIso(),
        coordinatorMachine: !!hello.machine && hello.machine === this.opts.machineId,
      };
      this.store.putHost(updated);
      this.syncSessionConnectivity(hostId, "connected");
      for (const s of this.store.sessions.list("host_id = ?", [hostId])) {
        this.attention.resolve({ sessionId: s.id, reason: "host_unreachable" });
      }
    });

    this.sendFrame(socket, {
      type: "welcome",
      coordinatorVersion: COORDINATOR_VERSION,
      ackedHostSeq: this.store.ackedHostSeq(hostId),
      ...(hello.features === undefined ? {} : { features: [...features] }),
    });
    // Snapshot first: the setControl frames sent below would otherwise go out twice.
    const resend = [...this.pending.entries()].filter(([id, p]) => {
      if (p.hostId !== hostId) return false;
      if (this.supportsCommand(this.conns.get(hostId)!, p.command)) return true;
      // A replacement may be older than the original host. Do not replay new commands to it.
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(new PiFiError("unsupported_capability", "Replacement host lacks command support"));
      return false;
    });
    const sent = new Set<string>();
    // The host learns current control before any re-sent automated command can run.
    for (const run of this.store.activeRunsOnHost(hostId)) {
      if (!run.sessionId || run.state === "queued") continue;
      const commandId = `ctl_${run.dispatchKey}_${run.controlRevision}`;
      const existing = this.pending.get(commandId);
      if (existing) {
        this.sendPending(commandId, existing, socket);
        sent.add(commandId);
        continue;
      }
      this.send(
        hostId,
        {
          type: "session.setControl",
          sessionId: run.sessionId,
          controlRevision: run.controlRevision,
          mode: run.controlMode,
        },
        { commandId },
      ).catch((err) =>
        this.log.warn({ err, hostId, runId: run.id }, "session.setControl on reconnect failed"),
      );
    }
    // Welcome pumps held frames as well as replaying unacknowledged writes, once each.
    for (const [id, p] of resend) if (!sent.has(id)) this.sendPending(id, p, socket);
    const reconnect = this.everConnected.has(hostId);
    this.everConnected.add(hostId);
    this.log.info({ hostId, name: hello.name, reconnect }, "host connected");
    this.hub.emit("host.connected", { hostId, reconnect });
    return hostId;
  }

  private onFrame(hostId: string, socket: WebSocket, frame: HostToCoordinator): void {
    switch (frame.type) {
      case "hello":
        return;
      case "agent.request":
        void this.onAgentRequest(hostId, socket, frame).catch((err) =>
          this.log.warn({ err, hostId, requestId: frame.requestId }, "agent response failed"),
        );
        return;
      case "event": {
        this.applyHostEvent(hostId, frame.hostSeq, frame.event);
        this.sendFrame(socket, { type: "ack", hostSeq: this.store.ackedHostSeq(hostId) });
        return;
      }
      case "stream": {
        const d = StreamDelta.safeParse(frame.delta);
        if (d.success) this.hub.emit("stream", d.data);
        return;
      }
      case "receipt": {
        const p = this.pending.get(frame.receipt.commandId);
        if (!p || p.hostId !== hostId) return;
        if (p.boundSocket && (p.boundSocket !== socket || !p.sent)) return;
        clearTimeout(p.timer);
        this.pending.delete(frame.receipt.commandId);
        p.resolve(frame.receipt);
        return;
      }
      case "pong":
        return;
      case "activity":
        this.opts.presence?.noteHostActivity(hostId, frame.idleMs);
        return;
      case "sessionFeed": {
        const conn = this.conns.get(hostId);
        if (!conn || conn.socket !== socket || !conn.features.has(SESSION_FEED_FEATURE)) return;
        const host = this.store.hosts.get(hostId);
        if (!host || host.revokedAt) return;
        if (frame.feed === null) {
          delete conn.feed;
          return;
        }
        // An older snapshot than the one held never replaces it.
        if (conn.feed && frame.feed.generatedAt < conn.feed.value.generatedAt) return;
        conn.feed = { value: frame.feed, receivedAt: performance.now() };
        return;
      }
      case "piKeymap": {
        const host = this.store.hosts.get(hostId);
        if (!host || host.revokedAt) return;
        if (JSON.stringify(host.piKeybindings ?? null) === JSON.stringify(frame.keybindings))
          return;
        this.store.putHost({ ...host, piKeybindings: frame.keybindings });
        return;
      }
      case "projectSettings":
        if (!this.conns.get(hostId)?.projectSettings) return;
        this.hub.emit("projectSettings.reported", {
          hostId,
          commonDir: frame.commonDir,
          settings: frame.settings,
        });
        return;
      case "usage":
        // Legacy hosts (<=0.24) may still emit usage frames; subscription usage is adapter-owned.
        return;
      case "term":
        this.terminalSink?.frame(hostId, frame.streamId, frame.msg);
        return;
    }
  }

  private isCurrentSocket(hostId: string, socket: WebSocket): boolean {
    const host = this.store.hosts.get(hostId);
    return (
      this.conns.get(hostId)?.socket === socket &&
      socket.readyState === WsOpen &&
      !!host &&
      !host.revokedAt
    );
  }

  /** Malformed requests with usable correlation ids receive an error, not a link rejection. */
  private invalidAgentRequest(
    hostId: string,
    socket: WebSocket,
    json: unknown,
    message: string,
  ): void {
    if (!this.isCurrentSocket(hostId, socket)) return;
    if ((json as { type?: unknown } | null)?.type !== "agent.request") return;
    const correlation = json as Record<string, unknown>;
    const ids = z
      .object({
        requestId: AgentRequestFrame.shape.requestId,
        runtimeId: AgentRequestFrame.shape.runtimeId,
      })
      .safeParse({
        requestId: correlation.requestId,
        runtimeId: correlation.runtimeId,
      });
    if (!ids.success) return;
    this.sendFrame(socket, {
      type: "agent.result",
      ...ids.data,
      ok: false,
      error: { code: "invalid_request", message },
    });
  }

  private async onAgentRequest(
    hostId: string,
    socket: WebSocket,
    input: HostAgentRequestFrame,
  ): Promise<void> {
    let frame = input;
    let response: AgentResultFrame;
    try {
      if (!this.isCurrentSocket(hostId, socket)) return;
      // Only the authenticated host wire may carry this proof. Reparse, then separate it
      // before constructing the strict Pi/base frame passed to the service.
      const { policyContext, ...base } = HostAgentRequestFrame.parse(input);
      frame = AgentRequestFrame.parse(base);
      const features = this.conns.get(hostId)!.features;
      if (
        !features.has("agentRequests.v1") ||
        (frame.method.startsWith("policy.") && !features.has("policies.v1"))
      ) {
        throw new PiFiError("unsupported_capability", "Agent request feature was not negotiated");
      }
      const session = this.ownedSession(hostId, frame.sessionId);
      if (!session) throw new PiFiError("not_found", `Session ${frame.sessionId} not found`);
      if (
        (frame.method === "task.create" ||
          frame.method === "message.send" ||
          frame.method === "overseer.act") &&
        !frame.toolCallId
      ) {
        throw new PiFiError("invalid_request", "Mutating agent tools require toolCallId");
      }
      if (!this.agentHandler)
        throw new PiFiError("unsupported_capability", "Agent requests are unavailable");
      response = AgentResultFrame.parse(await this.agentHandler(hostId, frame, policyContext));
      if (response.requestId !== frame.requestId || response.runtimeId !== frame.runtimeId) {
        throw new PiFiError("internal", "Agent handler returned mismatched correlation ids");
      }
      if (Buffer.byteLength(JSON.stringify(response)) > AGENT_FRAME_MAX_BYTES) {
        throw new PiFiError("invalid_request", "Agent result exceeds 128 KiB");
      }
    } catch (err) {
      const error =
        err instanceof PiFiError
          ? err.toBody()
          : { code: "internal" as const, message: "Agent request failed" };
      response = {
        type: "agent.result",
        requestId: frame.requestId,
        runtimeId: frame.runtimeId,
        ok: false,
        error,
      };
      // Error details are also untrusted output and must fit the transport's size bound.
      try {
        if (Buffer.byteLength(JSON.stringify(response)) > AGENT_FRAME_MAX_BYTES)
          throw new Error("oversized error");
      } catch {
        response = {
          type: "agent.result",
          requestId: frame.requestId,
          runtimeId: frame.runtimeId,
          ok: false,
          error: { code: "invalid_request", message: "Invalid agent error result" },
        };
      }
    }
    // A slow policy status/ASK must never reply over a replacement or revoked connection.
    if (this.isCurrentSocket(hostId, socket)) this.sendFrame(socket, response);
  }

  private heartbeat(): void {
    for (const [hostId, c] of this.conns) {
      if (!c.alive) {
        this.log.warn({ hostId }, "host missed heartbeat; terminating link");
        c.socket.terminate();
        continue;
      }
      c.alive = false;
      try {
        c.socket.ping();
      } catch {
        // closing
      }
    }
  }

  // ---- connectivity ----------------------------------------------------------------------

  private rejectConnectionBoundCommands(hostId: string): void {
    for (const [id, pending] of this.pending) {
      if (pending.hostId !== hostId) continue;
      if (pending.command.type !== "checkout.provision" && !pending.boundSocket) continue;
      clearTimeout(pending.timer);
      this.pending.delete(id);
      if (pending.boundSocket) {
        pending.reject(
          new PiFiError(
            "host_unreachable",
            pending.command.type === "host.activity"
              ? "Host connection changed during the activity read"
              : "The host's connection changed before it answered",
          ),
        );
        continue;
      }
      pending.reject(
        pending.sent
          ? uncertainCheckout("host_unreachable")
          : new PiFiError(
              "host_unreachable",
              "Checkout connection lost before sending the clone request",
            ),
      );
    }
  }

  private onDisconnected(hostId: string): void {
    this.rejectConnectionBoundCommands(hostId);
    this.terminalSink?.disconnected(hostId);
    this.log.info({ hostId }, "host disconnected");
    this.setConnectivity(hostId, "reconnecting");
    this.armUnreachable(hostId);
    this.hub.emit("host.disconnected", { hostId });
  }

  private armUnreachable(hostId: string): void {
    const prev = this.unreachableTimers.get(hostId);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      this.unreachableTimers.delete(hostId);
      if (this.isConnected(hostId)) return;
      this.markUnreachable(hostId);
    }, this.opts.unreachableAfterMs);
    t.unref();
    this.unreachableTimers.set(hostId, t);
  }

  private markUnreachable(hostId: string): void {
    const host = this.store.hosts.get(hostId);
    if (!host) return;
    this.store.tx(() => {
      this.setConnectivity(hostId, "unreachable");
      for (const run of this.store.activeRunsOnHost(hostId)) {
        if (!run.sessionId) continue;
        this.attention.raise({
          reason: "host_unreachable",
          sessionId: run.sessionId,
          taskId: run.taskId,
          summary: `Host ${host.name} is unreachable`,
        });
      }
    });
  }

  private setConnectivity(hostId: string, connectivity: Host["connectivity"]): void {
    this.store.tx(() => {
      const host = this.store.hosts.get(hostId);
      if (!host) return;
      if (host.connectivity !== connectivity) {
        this.store.putHost({
          ...host,
          connectivity,
          lastSeenAt: connectivity === "reconnecting" ? this.store.nowIso() : host.lastSeenAt,
        });
      }
      this.syncSessionConnectivity(hostId, connectivity);
    });
  }

  private syncSessionConnectivity(hostId: string, connectivity: Host["connectivity"]): void {
    for (const s of this.store.sessions.list("host_id = ? AND archived_at IS NULL", [hostId])) {
      if (s.connectivity !== connectivity) this.store.putSession({ ...s, connectivity });
    }
  }

  // ---- event projection ------------------------------------------------------------------

  /** Dedupe, project and record one host event, all in one transaction. */
  applyHostEvent(hostId: string, hostSeq: number, ev: HostEvent): void {
    this.store.tx(() => {
      if (this.store.hasSeenHostEvent(hostId, ev.eventId)) {
        this.store.setAckedHostSeq(hostId, hostSeq);
        return;
      }
      const r = this.store.savepoint(() => this.project(hostId, ev));
      if (!r.ok) {
        const message = r.error instanceof Error ? r.error.message : String(r.error);
        this.log.warn({ hostId, type: ev.type, err: r.error }, "host event rejected");
        this.store.appendEvent(
          "diagnostic",
          { hostId, sessionId: ev.sessionId },
          {
            sessionId: null,
            adapterId: null,
            level: "error",
            message: `Rejected ${ev.type} event from host: ${message.slice(0, 500)}`,
            at: this.store.nowIso(),
          },
        );
      }
      this.store.markHostEventSeen(hostId, ev.eventId);
      this.store.setAckedHostSeq(hostId, hostSeq);
    });
  }

  private project(hostId: string, ev: HostEvent): void {
    const raw = (ev.data ?? {}) as Record<string, unknown>;
    switch (ev.type) {
      case "session.updated":
        this.projectSession(hostId, ev, raw);
        return;
      case "transcript.item": {
        let item = TranscriptItem.parse(raw);
        if (item.kind === "notice" && item.data.card) {
          validateContributionCard(item.data.card);
        }
        const session = this.ownedSession(hostId, item.sessionId);
        if (item.kind === "subagent") item = linkSubagentItem(this.store, hostId, session, item);
        this.store.upsertItem(item);
        this.store.appendEvent(
          "transcript.item",
          { hostId, sessionId: item.sessionId, projectId: session?.projectId ?? undefined },
          item,
        );
        return;
      }
      case "interaction.updated":
        this.projectInteraction(hostId, Interaction.parse(raw));
        return;
      case "ledger.facts": {
        const ledger = this.opts.ledger;
        if (!ledger) return;
        const facts = LedgerFacts.parse(raw);
        if (!this.negotiatedFeatures(hostId).has(LEDGER_WORK_FEATURE)) {
          for (const session of facts.sessions) {
            delete session.work;
            delete session.replaceWorkSources;
          }
        }
        ledger.rows.ingestFacts(hostId, facts, ledger.resolve);
        return;
      }
      case "ledger.evidence": {
        const batch = LedgerEvidenceBatch.parse(raw);
        if (ev.sessionId && this.ownedSession(hostId, ev.sessionId)) {
          this.opts.ledger?.rows.addTerminalEvidence(hostId, ev.sessionId, batch.events);
        }
        return;
      }
      case "panel.updated": {
        let panel = Panel.parse(raw);
        if (panel.contribution) {
          const { id, ...descriptor } = panel.contribution;
          if (panel.slot !== contributionSlot(id))
            throw new Error("Contribution slot does not match id");
          if (panel.node !== null) {
            const checked = validateContribution(id, {
              ...descriptor,
              title: panel.title,
              node: panel.node,
              mobileFallback: panel.mobileFallback,
              ...(panel.state === undefined ? {} : { state: panel.state }),
            });
            if (JSON.stringify(checked.descriptor) !== JSON.stringify(panel.contribution)) {
              throw new Error("Contribution descriptor mismatch");
            }
          }
        }
        const session = this.ownedSession(hostId, panel.sessionId);
        // Readings of the account behind the tracker go to the forecasts, not to the panel.
        const quota = panel.contribution?.tracker?.quota;
        if (quota) {
          if (session && panel.node !== null)
            this.opts.ledger?.rows.recordQuota(hostId, quota, this.store.now().getTime());
          panel = withoutQuota(panel);
        }
        const previousSeq = this.store.panelEventSeq(panel);
        if (panel.node === null && !panel.webRenderer)
          this.store.deletePanel(panel.sessionId, panel.adapterId, panel.slot);
        else this.store.upsertPanel(panel);
        const env = this.store.appendEvent(
          "panel.updated",
          { hostId, sessionId: panel.sessionId, projectId: session?.projectId ?? undefined },
          panel,
        );
        this.store.supersedePanelEvent(panel, previousSeq, env.seq);
        return;
      }
      case "adapters.updated": {
        const adapters = AdapterInfo.array().parse(raw.adapters ?? []);
        if (Object.hasOwn(raw, "renderers")) {
          const supplied = raw.renderers;
          if (!supplied || typeof supplied !== "object" || Array.isArray(supplied))
            throw new Error("Renderers must be an object");
          const renderers: Record<string, string> = {};
          let total = 0;
          for (const [id, html] of Object.entries(supplied)) {
            if (!adapters.some((a) => a.id === id && a.status === "active" && a.webRenderer))
              throw new Error(`Renderer ${id} has no active advertised adapter`);
            if (typeof html !== "string") throw new Error(`Renderer ${id} must be HTML text`);
            const size = Buffer.byteLength(html, "utf8");
            if (size > 256 * 1024) throw new Error(`Renderer ${id} exceeds 256 KiB`);
            total += size;
            if (total > 8 * 1024 * 1024) throw new Error("Renderers exceed 8 MiB");
            renderers[id] = html;
          }
          this.store.setHostAdapters(hostId, adapters);
          this.store.replaceRenderers(hostId, renderers);
        } else {
          // Older hosts can still provide inline HTML on adapter info entries.
          this.store.setHostAdapters(hostId, adapters);
          const renderers = (raw.renderers ?? {}) as Record<string, unknown>;
          const rawAdapters = (Array.isArray(raw.adapters) ? raw.adapters : []) as Record<
            string,
            unknown
          >[];
          for (const a of adapters) {
            const fromList = rawAdapters.find((x) => x?.id === a.id);
            const html =
              (typeof renderers[a.id] === "string" ? (renderers[a.id] as string) : null) ??
              (typeof fromList?.webRendererHtml === "string" ? fromList.webRendererHtml : null);
            if (html !== null) this.store.setRenderer(hostId, a.id, html);
            else if (!a.webRenderer) this.store.setRenderer(hostId, a.id, null);
          }
        }
        this.store.appendEvent("adapters.updated", { hostId }, { hostId, adapters });
        return;
      }
      case "diagnostic": {
        const d = Diagnostic.parse({ sessionId: null, adapterId: null, at: ev.at, ...raw });
        this.store.appendEvent("diagnostic", { hostId, sessionId: d.sessionId ?? undefined }, d);
        // Adapter `attention(reason, summary)` arrives as an extra `attention` key.
        const att = raw.attention as { reason?: unknown; summary?: unknown } | undefined;
        const sessionId = d.sessionId ?? ev.sessionId ?? null;
        const owned =
          att && typeof att === "object" && sessionId
            ? this.ownedSession(hostId, sessionId)
            : undefined;
        if (att && owned && sessionId) {
          const given = att.reason ?? "needs_input";
          const parsed = AttentionReason.safeParse(given);
          const reason = parsed.success ? parsed.data : "unsupported_interaction";
          // A question from a session whose Pi has stopped cannot be answered.
          if (isInputAttentionReason(reason) && !isLiveRuntime(owned.runtime)) return;
          this.attention.raise({
            reason,
            sessionId,
            summary:
              typeof att.summary === "string" && att.summary.trim()
                ? att.summary.slice(0, 500)
                : d.message,
          });
        }
        return;
      }
      case "workspace.updated":
        this.projectWorkspace(hostId, raw);
        return;
      case "workspace.deleted": {
        // Hosts send `{id: <path>, path}`: match by path first, then by workspace id.
        const path = typeof raw.path === "string" ? raw.path : null;
        const key = String(raw.id ?? "");
        const ws =
          (path ? this.store.workspaceByPath(hostId, path) : undefined) ??
          this.store.workspaceByPath(hostId, key) ??
          this.store.workspaces.get(key);
        if (!ws) return;
        if (ws.hostId !== hostId) throw new PiFiError("forbidden", "Workspace of another host");
        this.store.archiveWorkspace(ws);
        return;
      }
    }
  }

  private ownedSession(hostId: string, sessionId: string) {
    const s = this.store.sessions.get(sessionId);
    if (s && s.hostId !== hostId) {
      throw new PiFiError("forbidden", `Session ${sessionId} belongs to another host`);
    }
    return s;
  }

  private projectSession(hostId: string, ev: HostEvent, raw: Record<string, unknown>): void {
    const partial = Session.partial().parse(raw);
    const id = partial.id ?? ev.sessionId;
    if (!id) throw new PiFiError("invalid_request", "session.updated without id");
    const existing = this.ownedSession(hostId, id);
    // Ids end up in command lines and file names: a new one must be safe there.
    if (!existing && !SAFE_ID.test(id))
      throw new PiFiError("invalid_request", "session.updated with an unsafe session id");
    const host = this.store.hosts.get(hostId);
    const connectivity = host?.connectivity ?? "connected";
    let next: Session;
    if (existing) {
      next = { ...existing, connectivity };
      for (const k of HOST_SESSION_FIELDS) {
        if (partial[k] !== undefined) (next as Record<string, unknown>)[k] = partial[k];
      }
      // Never lose a native handle we already know.
      if (!next.nativeHandle && existing.nativeHandle) next.nativeHandle = existing.nativeHandle;
    } else {
      const now = this.store.nowIso();
      const ws = partial.cwd ? this.store.workspaceContaining(hostId, partial.cwd) : undefined;
      next = Session.parse({
        title: UNTITLED_SESSION_TITLE,
        subtitle: null,
        cwd: "",
        nativeHandle: null,
        profileSnapshot:
          this.store.profiles.list(undefined, [], "created_at, rowid")[0] ?? FALLBACK_PROFILE,
        runtime: "idle",
        runtimeDetail: null,
        runId: null,
        taskId: null,
        provenance: "created",
        readOnly: false,
        lastActivityAt: now,
        archivedAt: null,
        queue: { steering: [], followUp: [] },
        stats: null,
        lastAssistantText: null,
        createdAt: now,
        ...partial,
        // Coordinator-owned: a host never makes a session Ask PiFi, or credits it.
        role: undefined,
        startedBy: undefined,
        // A hand-started session's placement comes from known workspaces, not host-supplied IDs.
        workspaceId:
          (partial.provenance === "imported" ? ws?.id : (partial.workspaceId ?? ws?.id)) ?? null,
        projectId:
          (partial.provenance === "imported"
            ? ws?.projectId
            : (partial.projectId ?? ws?.projectId)) ?? null,
        id,
        hostId,
        connectivity,
      });
    }
    next = withoutEnrolment(next);
    if (partial.runtime !== undefined && !isLiveRuntime(partial.runtime)) {
      next.connectorUpdatePending = false;
    }
    if (next.bridge) {
      // Bind owns native identity even before Pi has created a session file. Preserve it across
      // partial/older host projections whose bridge schema does not yet include that field.
      const bridge = next.bridge as NonNullable<Session["bridge"]> & { nativeSessionId?: string };
      const previousBridge = existing?.bridge as typeof bridge | undefined;
      if (bridge.runtimeId === previousBridge?.runtimeId && previousBridge?.nativeSessionId) {
        next.bridge = {
          ...bridge,
          nativeSessionId: previousBridge.nativeSessionId,
        } as typeof bridge;
      }
      if (!this.negotiatedFeatures(hostId).has("agentRequests.v1")) {
        next.bridge = { ...next.bridge!, agentTools: false, messageDelivery: false };
      }
      const host = this.store.hosts.require(hostId);
      const protection =
        this.negotiatedFeatures(hostId).has("policies.v1") &&
        host.capabilities?.agentRequests === true &&
        host.capabilities.policies === true &&
        (next.nativeHandle === null ||
          next.nativeHandle.sessionId === next.bridge!.nativeSessionId) &&
        this.store.db
          .prepare(`SELECT 1 FROM policy_runtime_boundaries
          WHERE session_id=? AND native_session_id=? AND runtime_id=? AND host_id=?`)
          .get(id, next.bridge!.nativeSessionId, next.bridge!.runtimeId, hostId);
      if (!protection)
        next.bridge = {
          ...next.bridge!,
          policyState:
            next.bridge!.policyState === "active" ? "unsupported" : next.bridge!.policyState,
          policyPhases: [],
        };
    }
    const prev = existing?.runtime;
    // An archived session whose Pi comes back (resumed in a terminal) is work again.
    if (existing?.archivedAt && prev && !isLiveRuntime(prev) && isLiveRuntime(next.runtime))
      next.archivedAt = null;
    if (isLiveRuntime(next.runtime)) {
      if (next.releasedAt) next.releasedAt = null;
    } else if (
      prev &&
      isLiveRuntime(prev) &&
      next.archivedAt === null &&
      (endedByLettingGo(next.endedBy) || !!next.releasedAt) &&
      letGoArchives(this.store, next)
    ) {
      next.archivedAt = this.store.nowIso();
    }
    const finished = (prev === "running" || prev === "waiting_input") && next.runtime === "idle";
    const settled = (raw.settled ?? null) as {
      aborted?: boolean;
      lastAssistantText?: string;
      watermark?: unknown;
      deliveryIds?: unknown;
      endReason?: unknown;
    } | null;
    const completed = CompletedUsageWatermark.safeParse(settled?.watermark);
    const watermark =
      finished &&
      completed.success &&
      completed.data &&
      partial.stats?.watermark &&
      completed.data.runtimeId === partial.stats.watermark.runtimeId &&
      completed.data.settleSeq === partial.stats.watermark.settleSeq
        ? completed.data
        : undefined;
    const previousWatermark = existing?.stats?.watermark;
    const unchangedWatermark =
      previousWatermark &&
      next.stats?.watermark &&
      previousWatermark.runtimeId === next.stats.watermark.runtimeId &&
      previousWatermark.settleSeq === next.stats.watermark.settleSeq &&
      existing?.stats?.tokens === next.stats.tokens &&
      existing?.stats?.costUsd === next.stats.costUsd;
    if (next.stats && (next.runtime !== "idle" || (finished ? !watermark : !unchangedWatermark))) {
      // Old hosts still settle, but inherited, busy or mismatched totals never prove freshness.
      const { watermark: _, ...stats } = next.stats;
      next.stats = stats;
    }
    const failed = next.runtime === "failed" && prev !== "failed";
    // A session that started and went idle without a turn has nothing to review.
    const produced = (next.stats?.tokens ?? 0) > 0 || !!next.lastAssistantText || !!next.runError;
    if (((finished && produced) || failed) && !next.unreadSince && !this.beingViewed(id)) {
      next.unreadSince = this.store.nowIso();
    }
    if (existing && JSON.stringify(existing) === JSON.stringify(next)) return;
    this.store.putSession(next);
    if (
      next.provenance === "imported" &&
      next.projectId === null &&
      next.workspaceId === null &&
      next.archivedAt === null &&
      next.cwd &&
      (next.cwd !== existing?.cwd || existing.archivedAt !== null) &&
      this.supportsCheckoutProvision(hostId)
    ) {
      this.store.afterCommit(() => this.importedCheckoutHandler?.(next));
    }
    // Its Pi is gone: questions it asked can no longer be answered.
    if (!isLiveRuntime(next.runtime)) this.attention.endSessionInput(id);
    if (partial.bridge !== undefined) {
      // Recheck the current guard only after the bridge projection is durable.
      this.store.afterCommit(() => this.retryDeferred(hostId));
    }
    if ((prev === "running" || prev === "waiting_input") && next.runtime === "idle") {
      const payload = {
        session: next,
        ...(watermark ? { watermark } : {}),
        previousRuntime: prev,
        aborted: settled?.aborted ?? next.runtimeDetail === "aborted",
        lastAssistantText: settled?.lastAssistantText ?? next.lastAssistantText,
        ...(settled ? { runText: settled.lastAssistantText ?? null } : {}),
        // Why the run ended, when it ended on a failure (newer hosts only).
        ...(typeof settled?.endReason === "string" && settled.endReason
          ? { endReason: settled.endReason.slice(0, 2000) }
          : {}),
        // Only a host that reports deliveries says which messages a run took in.
        deliveryIds:
          settled && Array.isArray(settled.deliveryIds)
            ? settled.deliveryIds.filter((v): v is string => typeof v === "string").slice(0, 100)
            : null,
      };
      // Durable with the projection: a coordinator restart before the run is evaluated finds
      // an unevaluated settle (see RunsService.recover).
      if (next.runId) this.store.noteRunSettle(next.runId);
      // Durable too: a reply being returned (its checks can run for hours) survives a restart.
      noteSettle(this.store, payload);
      this.store.afterCommit(() => this.hub.emit("session.settled", payload));
    }
  }

  /** Whether a device has this session open in the foreground right now. */
  private beingViewed(sessionId: string): boolean {
    return this.opts.presence?.isViewed(sessionId) ?? false;
  }

  private projectInteraction(hostId: string, i: Interaction): void {
    const session = this.ownedSession(hostId, i.sessionId);
    const existing = this.store.interactions.get(i.id);
    if (i.permission?.kind === "policy" || existing?.permission?.kind === "policy") {
      throw new PiFiError("forbidden", "Policy interactions are coordinator-owned");
    }
    if (existing && JSON.stringify(existing) === JSON.stringify(i)) return;
    this.store.putInteraction(i, { hostId, projectId: session?.projectId ?? undefined });
    this.reconcileInputAttention(i);
  }

  /** Keep `needs_input` / `unsupported_interaction` attention in line with interaction state. */
  reconcileInputAttention(i: Interaction): void {
    const session = this.store.sessions.get(i.sessionId);
    // A late report from a session whose Pi has stopped: nothing can answer it any more.
    if (
      session &&
      !isLiveRuntime(session.runtime) &&
      i.permission?.kind !== "policy" &&
      (i.state === "pending" || (i.state === "unsupported" && !i.resolution))
    ) {
      this.attention.endSessionInput(i.sessionId);
      return;
    }
    if (i.state !== "unsupported") {
      // Closed (answered, expired, canceled): a terminal-only dialog it was stops waiting too.
      this.attention.resolve({
        sessionId: i.sessionId,
        reason: "unsupported_interaction",
        interactionId: i.id,
      });
    }
    if (i.state === "pending") {
      this.attention.raise({
        reason: "needs_input",
        sessionId: i.sessionId,
        interactionId: i.id,
        summary: i.title,
      });
      return;
    }
    if (i.state === "unsupported") {
      // A person chose one of its alternatives (stop or message): nothing is waiting any more.
      if (i.resolution) {
        this.attention.resolve({
          sessionId: i.sessionId,
          reason: "unsupported_interaction",
          interactionId: i.id,
        });
        return;
      }
      this.attention.raise({
        reason: "unsupported_interaction",
        sessionId: i.sessionId,
        interactionId: i.id,
        summary: i.title || "Terminal-only interface requested",
      });
      return;
    }
    const open = this.attention.open({ sessionId: i.sessionId, reason: "needs_input" })[0];
    if (!open || open.interactionId !== i.id) return;
    const other = this.store.interactions
      .list("session_id = ? AND state = 'pending'", [i.sessionId], "created_at")
      .find((x) => x.id !== i.id);
    if (other) {
      this.attention.raise({
        reason: "needs_input",
        sessionId: other.sessionId,
        interactionId: other.id,
        summary: other.title,
      });
    } else {
      this.attention.resolve({ sessionId: i.sessionId, reason: "needs_input" });
    }
  }

  private projectWorkspace(hostId: string, raw: Record<string, unknown>): void {
    const partial = Workspace.partial().parse(raw);
    const existing =
      (partial.id ? this.store.workspaces.get(partial.id) : undefined) ??
      (partial.path ? this.store.workspaceByPath(hostId, partial.path) : undefined);
    if (!existing) {
      const full = Workspace.safeParse({ ...raw, hostId });
      if (full.success) {
        this.store.putWorkspace({
          ...full.data,
          github: githubForBranch(full.data.github, full.data.branch, this.store),
        });
        return;
      }
      if (partial.path) {
        const key = `${hostId}\u0000${partial.path}`;
        this.workspaceBuffer.set(key, { ...(this.workspaceBuffer.get(key) ?? {}), ...partial });
        if (this.workspaceBuffer.size > 200) {
          this.workspaceBuffer.delete(this.workspaceBuffer.keys().next().value!);
        }
      }
      return;
    }
    if (existing.hostId !== hostId) throw new PiFiError("forbidden", "Workspace of another host");
    const next: Workspace = {
      ...existing,
      branch: partial.branch !== undefined ? partial.branch : existing.branch,
      git: partial.git ?? existing.git,
      setup: partial.setup ?? existing.setup,
      github: partial.github
        ? githubForBranch(
            partial.github,
            partial.branch !== undefined ? partial.branch : existing.branch,
            this.store,
          )
        : githubForBranch(
            existing.github,
            partial.branch !== undefined ? partial.branch : existing.branch,
            this.store,
          ),
      updatedAt: partial.updatedAt ?? this.store.nowIso(),
    };
    if (JSON.stringify(next) === JSON.stringify(existing)) return;
    this.store.putWorkspace(next);
  }

  /** Merge buffered host updates into a newly recorded workspace. */
  takeBufferedWorkspace(hostId: string, path: string): Partial<Workspace> | undefined {
    const key = `${hostId}\u0000${path}`;
    const v = this.workspaceBuffer.get(key);
    this.workspaceBuffer.delete(key);
    return v as Partial<Workspace> | undefined;
  }
}
