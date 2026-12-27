import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import {
  CommandView,
  type ContextUsage,
  type DevicePrompt,
  type InteractionResponse,
  type LedgerEvidenceEvent,
  type NativeHandle,
  newId,
  PiFiError,
  type Profile,
  type PromptCacheInfo,
  type RuntimeState,
  SessionCompleteResult,
  type SessionCompleteResult as SessionCompleteResultT,
  type SessionEnd,
  type SessionModel,
  type SlashCommand,
  type StreamDelta,
  ThinkingLevel,
  type ToolItemData,
  type TranscriptItem,
} from "@pifi/protocol";
import type { BlockedKind, ProgramStatus } from "@pifi/protocol/program-status";
import { z } from "zod";
import { modelInfo } from "./bridge/pi-model.js";
import type {
  BridgeAgentRequest,
  BridgeAgentResult,
  BridgeConfiguration,
  BridgeFeatures,
  BridgeMethod,
  BridgeRequestOptions,
  BridgeState,
  McpState,
} from "./bridge-wire.js";
import { type ResourceSnapshot, ResourceSnapshotData } from "./bridge-wire.js";
import { readArgumentHint } from "./command-hints.js";
import { readSessionNameSync } from "./importable.js";
import { imageRefs, type MediaSink } from "./media.js";
import {
  type PiExit,
  PiRpcError,
  PiRpcProcess,
  type PiShutdown,
  screenTail,
} from "./rpc-process.js";
import {
  currentTerminalFingerprint,
  type HolderViewer,
  isStaleConnector,
  PiTerminalProcess,
} from "./terminal-process.js";
import {
  contentText,
  genericToolSummary,
  type ItemData,
  initialToolData,
  makeItem,
  messagesToItems,
  toolOutputText,
} from "./transcript.js";
import type { PiTransport } from "./transport.js";
import {
  type BridgeEvent,
  isDialogRequest,
  type PiDialogRequest,
  type PiEvent,
  type PiSessionStats,
  type PiState,
  type PiUiRequest,
  type PiUiResponseBody,
  type PromptDisposition,
  type PromptOutcome,
} from "./types.js";

export type PromptMode = "prompt" | "steer" | "followUp";
export type ProfileFlags = Pick<
  Profile,
  "provider" | "model" | "thinking" | "projectTrust" | "extraArgs" | "resources"
>;

export interface ModelState {
  model: SessionModel | null;
  thinking: ThinkingLevel | null;
}

export interface ManagedSessionOptions {
  /** PiFi session id (`ses_...`), stamped on every item and stream delta. */
  sessionId: string;
  /** Working directory for Pi. */
  cwd: string;
  title: string;
  profile: ProfileFlags;
  /** Existing native session to resume with `--session <file>`, or null for a new one. */
  nativeHandle?: NativeHandle | null;
  /** UUID for a new native session (`--session-id`); random by default. */
  newNativeSessionId?: string;
  piBin?: string;
  /** Extra environment for Pi (merged over `process.env`). */
  env?: Record<string, string | undefined>;
  /** Additional extensions loaded with `-e` (host-managed, e.g. test fixtures). */
  extensions?: string[];
  /** Additional raw arguments after the profile flags (not validated). */
  extraArgs?: string[];
  /** Directory for the bridge socket. */
  runtimeDir?: string;
  /** First transcript order number to assign (the host persists the counter). */
  nextOrder?: number;
  newItemId?: () => string;
  now?: () => string;
  /** Timeout for Pi to answer `get_state` after spawn (default 30 s). */
  startTimeoutMs?: number;
  /**
   * Whether a custom message becomes a notice item. Default: when `display !== false`.
   * Hosts return false for messages an adapter renders instead.
   */
  customMessageNotice?: (message: any) => boolean;
  /** Stores transcript image bytes (the host's media cache). */
  media?: MediaSink;
  /** `rpc` (default): `pi --mode rpc`. `terminal`: interactive Pi in a pty holder. */
  transport?: "rpc" | "terminal";
  /** Terminal transport: attach to this running holder instead of starting Pi. */
  terminalSocket?: string;
  /** Terminal transport: the holder's Pi had not finished starting; wait for it like a start. */
  reattachStarting?: boolean;
  /** Last outcome saved by the host, carried across a terminal reattach. */
  initialOutcome?: SessionOutcome;
  /**
   * Terminal transport: start Pi as a session started from a terminal (`pifi run`), keeping
   * local tool permissions, when PiFi wakes or restarts one as it was launched.
   */
  launch?: "terminal";
}

export const STARTING_IN_TERMINAL =
  "Waiting for Pi to start; if it is asking something, answer it in the terminal";
export const GAP_NOTICE =
  "Some activity while the host agent was restarting is not shown here; open the terminal to see it";
export const QUIT_IN_TERMINAL = "Pi was quit in the terminal";

/** Pi waits in its terminal on something PiFi shows no card for (OSC 7501 `blocked`). */
export type TerminalWait = { kind: BlockedKind; message: string | null };
export interface SessionOutcome {
  terminalWait: TerminalWait | null;
  runError: string | null;
}

/** A blocked report must hold this long, with no card of PiFi's, before it is a terminal wait. */
export const TERMINAL_WAIT_DELAY_MS = 500;

export interface RuntimeChange {
  runtime: RuntimeState;
  detail: string | null;
  /** How Pi ended, once it has (null while live or unknown). */
  endedBy: SessionEnd | null;
}

/** How Pi ended, from what the runtime saw. Null when unknown (an older extension, or a clean exit with no report). */
export function sessionEndOf(x: {
  failed: boolean;
  requested: boolean;
  started: boolean;
  code: number | null;
  shutdown?: PiShutdown | null;
}): SessionEnd | null {
  if (x.failed) return "crashed";
  if (x.requested) return "stopped";
  if (x.shutdown) {
    if (x.shutdown.signal) return "signal";
    if (x.shutdown.reason === "quit") return "quit";
    if (
      x.shutdown.reason === "new" ||
      x.shutdown.reason === "resume" ||
      x.shutdown.reason === "fork"
    )
      return "replaced";
    if (x.shutdown.reason === "reload") return "reload";
    return null;
  }
  if (!x.started) return "crashed";
  return x.code === 0 ? null : "crashed";
}

export interface SettledInfo {
  aborted: boolean;
  lastAssistantText: string | null;
  /** PiFi message ids (`pifi-inbox` / `pifi-completion`) that entered this run. */
  deliveryIds: string[];
  /**
   * Why the run ended, when it ended on a failure rather than a reply: the last tool error with
   * nothing after it (a blocked tool call ends the run), or the provider's error or abort reason.
   */
  endReason?: string | null;
}

export interface QueueState {
  steering: string[];
  followUp: string[];
}

export interface UiResolved {
  id: string;
  /**
   * `host` = answered through `respondUi`; `pi` = Pi closed it (timeout/abort); `exit` = Pi died;
   * `terminal` = answered in the session's terminal.
   */
  by: "host" | "pi" | "exit" | "terminal";
  request: PiDialogRequest;
}

export interface SessionDiagnostic {
  level: "info" | "warning" | "error";
  message: string;
  source?: string;
}

export interface PartialBlock {
  itemId: string;
  kind: "text" | "thinking" | "tool_args";
  order: number;
  text: string;
}

type SessionBridgeState = BridgeState & Pick<BridgeFeatures, "nativeSessionId">;

export interface SessionSnapshot {
  runtime: RuntimeState;
  detail: string | null;
  nativeHandle: NativeHandle | null;
  queue: QueueState;
  pendingUi: PiDialogRequest[];
  bridge: SessionBridgeState | null;
  policyWaiting: string[];
  partial: PartialBlock[];
  nextOrder: number;
}

export interface ManagedSessionEventMap {
  /** Transcript item upsert (the same id repeats as it updates). */
  item: [TranscriptItem];
  /** Ephemeral streaming delta. */
  stream: [StreamDelta];
  /** Every raw `extension_ui_request` (dialogs and fire-and-forget), for adapter claiming. */
  ui_request: [PiUiRequest];
  /** A pending dialog stopped pending. */
  ui_resolved: [UiResolved];
  /** Raw bridge socket line. */
  bridge: [BridgeEvent];
  /** A plugin published structured state on `pifi.state.v1` (value undefined clears the key). */
  plugin_state: [{ key: string; value: unknown }];
  /** Terminal focus and input activity from the bridge (the Time page's evidence). */
  evidence: [LedgerEvidenceEvent[]];
  /** Built-in MCP servers and their connection state, as the bridge sees them. */
  mcp_state: [McpState];
  /** Direct lane: never serialized behind a prompt waiting on this request. */
  agent_request: [BridgeAgentRequest];
  bridge_features: [BridgeFeatures];
  bridge_lost: [];
  /** Who views the terminal Pi runs in, from the holder. */
  viewers: [HolderViewer[]];
  runtime: [RuntimeChange];
  /** A wait in Pi's terminal PiFi has no card for, or the last run's error, changed. */
  outcome: [SessionOutcome];
  settled: [SettledInfo];
  /** A PiFi message entered the conversation; its settle reports it in `deliveryIds` too. */
  delivery: [string];
  queue: [QueueState];
  native: [NativeHandle];
  /** `session_info_changed`: the native display name changed. */
  title: [string | null];
  /** Every raw Pi session event (tool_execution_*, entry_appended, message_end, ...). */
  pi_event: [PiEvent];
  /** Visible custom notice, emitted after the fallback item with its exact id. */
  custom_message: [
    {
      itemId: string;
      message: { customType: string; content: unknown; display?: boolean; details?: unknown };
    },
  ];
  diagnostic: [SessionDiagnostic];
  stderr: [string];
  /** The live model or effort changed. */
  model: [ModelState];
  compacting: [boolean];
  /** Whether a terminal Pi runs an older PiFi extension than this build (`connectorStale`). */
  connector: [{ stale: boolean }];
  /** Cache usage of the last assistant message. */
  prompt_cache: [PromptCacheInfo];
  exit: [PiExit];
  /** Terminal transport: the holder is up; persist its socket now. */
  terminal: [{ socketPath: string }];
  /**
   * Terminal transport: Pi's session is shutting down (`reason` `quit`, or `new`, `resume` and
   * `fork` when Pi switches to another session in the same process; `reload` keeps it).
   */
  shutdown: [PiShutdown];
}

type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;

interface Block {
  itemId: string;
  order: number;
  kind: "assistant" | "thinking" | "tool";
  text: string;
  toolCallId?: string;
}

/** Pi rejecting a command is the caller's problem; Pi or its transport failing is ours. */
export function piErrorToPiFi(err: PiRpcError): PiFiError {
  return new PiFiError(err.kind === "rejected" ? "invalid_request" : "internal", err.message, {
    command: err.command,
    kind: err.kind,
  });
}

const ANSWER_TIMEOUT_MS = 5000;
const SETTLED_DIALOGS = 128;
const UNCONFIRMED = "Could not confirm delivery. Refresh session.";
const AnswerReceipt = z.object({
  status: z.enum(["accepted", "closed", "pending", "unknown"]),
  by: z.enum(["terminal", "pi", "host"]).optional(),
});
const DevicePromptReply = z.object({
  prompt: z
    .object({
      verificationUri: z.url({ protocol: /^https$/ }).max(2048),
      userCode: z.string().min(1).max(128),
      expiresAt: z.iso.datetime({ offset: true }),
    })
    .nullable(),
});
const MessageId = z.uuid();
const RUNNING_MESSAGE = "Session is running: choose Steer or Queue follow-up";
const TRACKED_ITEMS = 500;
const ConfiguredBridge = z
  .object({
    configured: z.literal(true),
    agentTools: z.boolean(),
    messageDelivery: z.boolean(),
    policyRequired: z.boolean(),
    policyState: z.enum(["initializing", "active", "unsupported", "lost"]),
    policyPhases: z.array(z.enum(["tool_call", "request"])),
  })
  .strict();

/**
 * One live Pi session: owns a `PiRpcProcess`, maps its events to transcript items, tracks runtime
 * state, queue and pending dialogs. Interaction claiming, persistence and fan-out are the host's job.
 */
export class ManagedSession extends EventEmitter<ManagedSessionEventMap> {
  readonly sessionId: string;
  private readonly opts: ManagedSessionOptions;
  private proc: PiTransport | null = null;
  private order: number;
  private readonly newItemId: () => string;
  /** UUID passed as `--session-id` when starting a new native session. */
  private readonly newNativeId: string;
  private readonly now: () => string;

  private _runtime: RuntimeState = "starting";
  private _detail: string | null = null;
  private terminal: RuntimeState | null = null;
  private _endedBy: SessionEnd | null = null;
  private _lastEndedBy: SessionEnd | null = null;
  private started = false;
  private busy = false;
  private abortRequested = false;
  private closeRequested = false;
  /** Set by `detach()`: the agent is going away, so a start in flight neither fails nor closes Pi. */
  private detachedDuring = false;
  private _native: NativeHandle | null;
  /** Pi's live leaf entry id (pushed by the terminal extension). */
  private _leafId: string | null = null;
  /** The user item just created, waiting for its entry id from `entry_appended`. */
  private pendingUserItemId: string | null = null;
  /** Emitted text blocks from the last `message_end`, reconciled if `entry_appended` carries a post-hook replacement. */
  private lastAssistantBlocks: Map<number, { itemId: string; order: number; text: string }> | null =
    null;
  private _queue: QueueState = { steering: [], followUp: [] };
  private readonly pending = new Map<string, PiDialogRequest>();
  /** Acknowledged dialogs already settled, with their runtime: a replay makes no second card. */
  private readonly settledDialogs = new Map<string, string | undefined>();
  private readonly policyWaiting = new Set<string>();
  /** Pi's latest OSC 7501 root report; undefined while awaiting the holder snapshot. */
  private piStatus: ProgramStatus | null | undefined;
  private _terminalWait: TerminalWait | null;
  private waitTimer: NodeJS.Timeout | null = null;
  private _runError: string | null;
  /** The error of the latest assistant response in this run; a successful retry clears it. */
  private lastStopError: string | null = null;
  private _bridgeFeatures: BridgeFeatures | null = null;
  private _connectorStale = false;
  private _reportedFingerprint: string | null = null;
  private _targetFingerprint: string | null = null;
  private _safeReload = false;
  private readonly reloadIdentities = new Map<
    string,
    { nativeSessionId: string; pid: number; proc: PiTransport }
  >();
  private _treeNavigation = false;
  private _bridge: SessionBridgeState | null = null;
  private resourceBinding: BridgeConfiguration | null = null;
  private reloading = false;

  private current: { blocks: Map<number, Block>; messageId?: string } | null = null;
  private readonly tools = new Map<string, ToolItem>();
  private readonly items = new Map<string, TranscriptItem>();
  private readonly partialToolOutput = new Map<string, string>();
  private runAssistantText: string | null = null;
  /** See {@link SettledInfo.endReason}; reset when a run starts. */
  private runEndReason: string | null = null;
  /** Delivery ids of PiFi messages since the last settle (one appended while idle joins the next run). */
  private runDeliveryIds: string[] = [];
  private _model: SessionModel | null = null;
  private scoped: Set<string> | null = null;
  private _thinking: ThinkingLevel | null = null;
  private _compacting = false;
  private lastModelJson = "";

  constructor(opts: ManagedSessionOptions) {
    super();
    this.opts = opts;
    this.sessionId = opts.sessionId;
    this.order = opts.nextOrder ?? 0;
    this.newItemId = opts.newItemId ?? (() => newId("itm"));
    this.now = opts.now ?? (() => new Date().toISOString());
    this._native = opts.nativeHandle ?? null;
    this.newNativeId = opts.newNativeSessionId ?? randomUUID();
    this.piStatus = opts.transport === "terminal" && opts.terminalSocket ? undefined : null;
    this._terminalWait = opts.initialOutcome?.terminalWait ?? null;
    this._runError = opts.initialOutcome?.runError ?? null;
  }

  /** Create and start a session. */
  static async start(opts: ManagedSessionOptions): Promise<ManagedSession> {
    const s = new ManagedSession(opts);
    await s.start();
    return s;
  }

  get runtime(): RuntimeState {
    return this._runtime;
  }
  get runtimeDetail(): string | null {
    return this._detail;
  }
  get terminalWait(): TerminalWait | null {
    return this._terminalWait;
  }
  get runError(): string | null {
    return this._runError;
  }
  get nativeHandle(): NativeHandle | null {
    return this._native;
  }
  get leafId(): string | null {
    return this._leafId;
  }

  get queue(): QueueState {
    return { steering: [...this._queue.steering], followUp: [...this._queue.followUp] };
  }
  /** Next order number the session will assign (persist it with the items). */
  get nextOrder(): number {
    return this.order;
  }
  /**
   * Reserve a transcript order for an item created outside the session (host notices,
   * interactions), never below `atLeast`. Keeps orders unique and monotonic with the session's own.
   */
  allocOrder(atLeast = 0): number {
    const order = Math.max(this.order, atLeast);
    this.order = order + 1;
    return order;
  }
  get pendingUi(): PiDialogRequest[] {
    return [...this.pending.values()];
  }
  /** The underlying process (for diagnostics and tests). */
  get process(): PiRpcProcess | PiTerminalProcess | null {
    return this.proc as PiRpcProcess | PiTerminalProcess | null;
  }
  get transport(): "rpc" | "terminal" {
    return this.opts.transport ?? "rpc";
  }
  /** The terminal holder's socket (terminal transport while attached). */
  get terminalSocket(): string | null {
    return this.proc instanceof PiTerminalProcess ? this.proc.socketPath : null;
  }
  /**
   * A terminal Pi still runs the PiFi extension it loaded at start, older than this build's:
   * restarting Pi picks up the update. Always false for RPC (Pi restarts with the host agent).
   */
  get connectorStale(): boolean {
    this.refreshConnector();
    return this._connectorStale;
  }
  get connectorUpdate(): {
    reportedFingerprint: string | null;
    targetFingerprint: string | null;
    safeReload: boolean;
  } {
    this.refreshConnector();
    return {
      reportedFingerprint: this._reportedFingerprint,
      targetFingerprint: this._targetFingerprint,
      safeReload: this._safeReload,
    };
  }
  private refreshConnector(): void {
    const proc = this.proc instanceof PiTerminalProcess ? this.proc : null;
    const reported = proc?.bridgeConnected ? proc.fingerprint : null;
    const target = proc ? currentTerminalFingerprint() : null;
    const safe = proc?.bridgeConnected === true && proc.safeReload === true;
    const stale = isStaleConnector(reported, target);
    const tree = proc?.treeNavigation === true;
    if (
      reported === this._reportedFingerprint &&
      target === this._targetFingerprint &&
      safe === this._safeReload &&
      stale === this._connectorStale &&
      tree === this._treeNavigation
    )
      return;
    this._reportedFingerprint = reported;
    this._targetFingerprint = target;
    this._safeReload = safe;
    this._connectorStale = stale;
    this._treeNavigation = tree;
    this.emit("connector", { stale });
  }
  /** Whether the attached terminal bridge supports safe tree navigation. */
  get treeNavigation(): boolean {
    return this.proc instanceof PiTerminalProcess && this._treeNavigation;
  }
  /**
   * Whether the attached terminal Pi writes the meta for the session a `/new`, `/resume` or
   * `/fork` switches to (so the host can adopt that session as a new one).
   */
  get switchMeta(): boolean {
    return this.proc instanceof PiTerminalProcess && this.proc.switchMeta;
  }
  /** Whether remote clients can answer extension dialogs (always for RPC). */
  get remoteDialogs(): boolean {
    return this.proc instanceof PiTerminalProcess ? this.proc.remoteDialogs : true;
  }
  get modelState(): ModelState {
    return { model: this._model ? { ...this._model } : null, thinking: this._thinking };
  }
  get compacting(): boolean {
    return this._compacting;
  }
  get isAlive(): boolean {
    return this.proc !== null && this.proc.exited === null;
  }
  /** Pi's pid while it runs (a terminal holder reports it in `holder_status`). */
  get pid(): number | undefined {
    return this.isAlive ? this.proc?.pid : undefined;
  }
  get bridgeState(): SessionBridgeState | null {
    return this._bridge ? structuredClone(this._bridge) : null;
  }
  get bridgeFeatures(): BridgeFeatures | null {
    return this._bridgeFeatures ? structuredClone(this._bridgeFeatures) : null;
  }

  bridgeRequest<T = unknown>(
    method: BridgeMethod,
    args: unknown,
    options?: BridgeRequestOptions,
  ): Promise<T> {
    if (!this.proc || this.proc.exited) {
      return Promise.reject(new PiFiError("host_unreachable", "Bridge is not connected"));
    }
    return this.proc.bridgeRequest<T>(method, args, options);
  }

  /** A live, identity-fenced read. This does not require message delivery or an editor guard. */
  async resources(): Promise<ResourceSnapshot> {
    const features = this._bridgeFeatures;
    if (!features?.capabilities.resourceSnapshot)
      throw new PiFiError(
        "unsupported_capability",
        "The live Pi bridge does not support resource inspection",
      );
    const binding = this.resourceBinding;
    if (!binding)
      throw new PiFiError("conflict", "Configure the live Pi bridge before resource inspection");
    const result = await this.bridgeRequest("resources.snapshot", {}, { timeoutMs: 5000 });
    if (this._bridgeFeatures !== features || this.resourceBinding !== binding)
      throw new PiFiError("conflict", "Bridge identity changed during resource inspection");
    const parsed = ResourceSnapshotData.safeParse(result);
    if (!parsed.success)
      throw new PiFiError("invalid_request", "Invalid resource snapshot response");
    return {
      ...parsed.data,
      runtimeId: features.runtimeId,
      nativeSessionId: features.nativeSessionId,
      bindingId: binding.bindingId,
    };
  }

  /** Injected host bridges/test extensions never authorize package adapters in Vanilla. */
  get extensionsDisabled(): boolean {
    return (
      this.opts.profile.resources === "vanilla" ||
      this.opts.profile.extraArgs.includes("--no-extensions") ||
      (this.opts.extraArgs ?? []).includes("--no-extensions")
    );
  }

  replyAgent(frame: BridgeAgentResult): void {
    if (frame.runtimeId !== this._bridgeFeatures?.runtimeId) return;
    this.proc?.replyAgent(frame);
  }

  /** Startup uses this before get_state/initial prompt; it cannot require a started session. */
  async configureAgent(
    args: BridgeConfiguration,
    options?: BridgeRequestOptions,
  ): Promise<unknown> {
    const features = this._bridgeFeatures;
    if (!features)
      throw new PiFiError(
        "unsupported_capability",
        "The live bridge does not support agent requests",
      );
    if (
      args.sessionId !== this.sessionId ||
      args.runtimeId !== features.runtimeId ||
      args.nativeSessionId !== features.nativeSessionId
    ) {
      throw new PiFiError("conflict", "Bridge configuration identity changed");
    }
    this.resourceBinding = null;
    // A hello advertises installed capabilities, not negotiated or active protection.
    // Reconfiguration must also stop advertising the previous receipt's enabled state.
    this._bridge = {
      version: features.version,
      runtimeId: features.runtimeId,
      nativeSessionId: features.nativeSessionId,
      agentTools: false,
      messageDelivery: false,
      policyState: "initializing",
      policyPhases: [],
    };
    const result = await this.bridgeRequest("configure", args, options);
    // Every hello (even the same runtime/native pair) fences the old controller binding.
    if (this._bridgeFeatures !== features)
      throw new PiFiError("conflict", "Bridge runtime changed during configuration");
    const receipt = ConfiguredBridge.safeParse(result);
    if (!receipt.success)
      throw new PiFiError("invalid_request", "Invalid bridge configure receipt");
    this._bridge = {
      version: features.version,
      runtimeId: features.runtimeId,
      nativeSessionId: features.nativeSessionId,
      agentTools: receipt.data.agentTools,
      messageDelivery: receipt.data.messageDelivery,
      policyState: receipt.data.policyState,
      policyPhases: [...receipt.data.policyPhases],
    };
    this.resourceBinding = { ...args, features: [...args.features] };
    return result;
  }

  setPolicyWaiting(decisionId: string, waiting: boolean): void {
    if (waiting) this.policyWaiting.add(decisionId);
    else this.policyWaiting.delete(decisionId);
    this.setRuntime();
  }

  /** Build the Pi arguments for this session (without `--mode rpc` and the bridge). */
  buildArgs(): string[] {
    const { profile, title } = this.opts;
    const args: string[] = [];
    if (this._native) {
      args.push("--session", this._native.sessionFile);
      // Pi appends a session_info entry for every --name; only pass it when the name changes.
      if (readSessionNameSync(this._native.sessionFile) !== title) args.push("--name", title);
    } else {
      args.push("--session-id", this.newNativeId);
      args.push("--name", title);
    }
    if (profile.model) {
      if (profile.provider) args.push("--provider", profile.provider);
      args.push("--model", profile.model);
    }
    if (profile.thinking) args.push("--thinking", profile.thinking);
    if (profile.projectTrust === "approve") args.push("--approve");
    else if (profile.projectTrust === "ignore") args.push("--no-approve");
    if (profile.resources === "vanilla") {
      args.push("--no-extensions", "--no-skills", "--no-prompt-templates");
    }
    args.push(...profile.extraArgs);
    args.push(...(this.opts.extraArgs ?? []));
    for (const ext of this.opts.extensions ?? []) args.push("-e", ext);
    return args;
  }

  /**
   * Spawn Pi, read `get_state`, and emit `native`. Aborting `signal` (or `stop()`) while Pi is
   * still starting stops it and resolves with the runtime `stopped`, instead of failing.
   */
  async start(signal?: AbortSignal): Promise<void> {
    if (this.proc) throw new Error("ManagedSession already started");
    this.setRuntime();
    if (signal?.aborted) return this.cancelStart();
    if (this.transport === "terminal" && this.opts.terminalSocket) {
      await this.attachTerminal(this.opts.terminalSocket, signal);
      return;
    }
    if (this._native && !existsSync(this._native.sessionFile)) {
      const message = `Native session file not found: ${this._native.sessionFile}`;
      this.fail(message);
      throw new PiFiError("native_session_missing", message, {
        sessionFile: this._native.sessionFile,
      });
    }
    const expectedId = this._native?.sessionId ?? this.newNativeId;
    let args: string[];
    try {
      args = this.buildArgs();
    } catch (err) {
      this.fail((err as Error).message);
      throw err;
    }
    const terminal = this.transport === "terminal";
    try {
      const startOpts = {
        piBin: this.opts.piBin,
        cwd: this.opts.cwd,
        args,
        env: this.opts.env,
        runtimeDir: this.opts.runtimeDir,
      };
      this.proc = terminal
        ? await PiTerminalProcess.start({
            ...startOpts,
            signal,
            ...(this.opts.launch ? { launch: this.opts.launch } : {}),
          })
        : await PiRpcProcess.start(startOpts);
    } catch (err) {
      if (signal?.aborted || this.closeRequested) return this.cancelStart();
      this.fail((err as Error).message);
      throw new PiFiError("internal", (err as Error).message);
    }
    this.wire(this.proc);
    this.refreshConnector();
    if (this.proc instanceof PiTerminalProcess) {
      this.emit("terminal", { socketPath: this.proc.socketPath });
    }
    if (signal?.aborted || this.closeRequested) return this.cancelStart();
    if (terminal) this.setRuntime(STARTING_IN_TERMINAL);
    const proc = this.proc;
    const onAbort = () => {
      this.closeRequested = true;
      void proc.close({ graceMs: 1000, termMs: 2000 });
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    let state: PiState;
    try {
      state = await proc.request<PiState>(
        { type: "get_state" },
        this.opts.startTimeoutMs ?? (terminal ? 15 * 60_000 : 30000),
      );
    } catch (err) {
      if (this.detachedDuring) {
        throw new PiFiError("host_unreachable", "Host agent is shutting down");
      }
      if (signal?.aborted || this.closeRequested) return this.cancelStart();
      const message = `Pi did not start: ${(err as Error).message}`;
      this.fail(message);
      void this.proc.close({ graceMs: 1000, termMs: 1000 });
      throw new PiFiError("internal", message);
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
    if (!state.sessionFile) {
      this.fail("Pi reported no session file");
      void this.proc.close({ graceMs: 1000, termMs: 1000 });
      throw new PiFiError("internal", "Pi reported no session file");
    }
    if (state.sessionId !== expectedId) {
      const message = `Pi opened session ${state.sessionId} instead of ${expectedId}`;
      this.fail(message);
      void this.proc.close({ graceMs: 1000, termMs: 1000 });
      throw new PiFiError(this._native ? "native_session_missing" : "internal", message);
    }
    this._native = { sessionId: state.sessionId, sessionFile: state.sessionFile };
    this.started = true;
    this.busy = state.isStreaming;
    this.applyModel(state.model);
    this.applyThinking(state.thinkingLevel);
    this.emitModelIfChanged();
    this.emit("native", { ...this._native });
    this.setRuntime();
  }

  /** A start that was stopped before Pi finished starting: stop Pi and end `stopped`. */
  private async cancelStart(): Promise<void> {
    this.closeRequested = true;
    if (this.proc && !this.proc.exited) await this.proc.close({ graceMs: 1000, termMs: 2000 });
    if (!this.terminal) {
      this.terminal = "stopped";
      this._endedBy = "stopped";
      this._detail = null;
    }
    this.setRuntime(null);
  }

  /** Terminal transport: attach to a running holder and adopt its Pi's state. */
  private async attachTerminal(socketPath: string, signal?: AbortSignal): Promise<void> {
    this._bridgeFeatures = null;
    this._bridge = null;
    this.policyWaiting.clear();
    try {
      this.proc = await PiTerminalProcess.attach(socketPath);
    } catch (err) {
      this.fail((err as Error).message);
      throw new PiFiError("internal", (err as Error).message);
    }
    this.wire(this.proc);
    this.refreshConnector();
    // A holder whose Pi had not finished starting when the last agent stopped: wait like a start.
    const starting = this.opts.reattachStarting === true;
    if (starting) this.setRuntime(STARTING_IN_TERMINAL);
    const proc = this.proc;
    const onAbort = () => {
      this.closeRequested = true;
      void proc.close({ graceMs: 1000, termMs: 2000 });
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    let state: PiState;
    try {
      state = await proc.request<PiState>(
        { type: "get_state" },
        starting ? (this.opts.startTimeoutMs ?? 15 * 60_000) : 10000,
      );
    } catch (err) {
      if (this.detachedDuring) {
        throw new PiFiError("host_unreachable", "Host agent is shutting down");
      }
      if (signal?.aborted || this.closeRequested) return this.cancelStart();
      const exited = this.proc.exited;
      const message = exited
        ? `Pi exited while the host agent was away (code ${exited.code}, signal ${exited.signal})${screenTail(exited.screen)}`
        : `Terminal session did not answer: ${(err as Error).message}`;
      this.fail(message);
      // Never leave a holder running that nothing controls.
      await this.proc.close({ graceMs: 1000, termMs: 3000 });
      throw new PiFiError("internal", message);
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
    // The holder replays its latest status before replying to get_state, if it has one.
    if (this.piStatus === undefined) {
      this.piStatus = null;
      this.refreshTerminalWait();
    }
    if (state.sessionFile) {
      this._native = { sessionId: state.sessionId, sessionFile: state.sessionFile };
      this.emit("native", { ...this._native });
    }
    this.started = true;
    this.busy = state.isStreaming;
    this.applyModel(state.model);
    this.applyThinking(state.thinkingLevel);
    this.emitModelIfChanged();
    this.setRuntime();
  }

  /** Terminal transport: let go of the holder; Pi keeps running and no exit is reported. */
  detach(): void {
    if (!(this.proc instanceof PiTerminalProcess)) {
      throw new Error("detach needs a terminal session");
    }
    const proc = this.proc;
    this.detachedDuring = true;
    proc.removeAllListeners();
    proc.on("error", () => {});
    proc.detach();
    this.proc = null;
    this._treeNavigation = false;
    this.clearWaitTimer();
    // Invalidate protection while retaining Pi's live runtime: only the controller detached.
    // Reset the start flag afterward so losing the bridge cannot emit a fictitious "starting".
    this.loseBridge();
    this.started = false;
  }

  /** Send a prompt, steer or follow-up; returns Pi's disposition. */
  async prompt(
    text: string,
    images: { mimeType: string; data: string }[] = [],
    mode: PromptMode = "prompt",
  ): Promise<PromptOutcome> {
    const proc = this.requireAlive();
    const piImages = images.map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
    const body: Record<string, unknown> = { message: text };
    if (piImages.length > 0) body.images = piImages;
    let data: { disposition?: PromptDisposition; view?: unknown } | undefined;
    if (mode === "prompt") {
      // Extension commands (`/name`) run immediately even during a run.
      if (this.busy && !text.startsWith("/")) {
        throw new PiFiError("invalid_request", RUNNING_MESSAGE);
      }
      if (!this.busy) {
        this.runAssistantText = null;
        this.runEndReason = null;
      }
      // An RPC slash command can wait on a dialog (an answer that takes as long as a person
      // does), so it has no timeout; the terminal bridge answers at once.
      const timeoutMs = this.transport === "rpc" && text.startsWith("/") ? 0 : 60000;
      data = await this.call(proc, { type: "prompt", ...body }, timeoutMs);
      if (data?.disposition === "started" && !this.busy) {
        this.busy = true;
        this.setRuntime();
      }
    } else if (mode === "steer") {
      data = await this.call(proc, { type: "steer", ...body });
    } else {
      data = await this.call(proc, { type: "follow_up", ...body });
    }
    if (data?.disposition === "view") {
      const view = CommandView.safeParse(data.view);
      if (!view.success) {
        throw new PiFiError("invalid_request", "The command returned an invalid view");
      }
      return { disposition: "view", view: view.data };
    }
    return { disposition: data?.disposition ?? "started", view: null };
  }

  /**
   * Move Pi's leaf to an earlier entry in place (terminal sessions only), optionally summarizing
   * the abandoned branch. Resolves with the new active branch's entries.
   */
  async navigate(
    entryId: string,
    summarize: boolean,
    instructions: string | null,
  ): Promise<{ leafId: string | null; editorText: string | null; entries: unknown[] }> {
    const proc = this.requireAlive();
    if (!(proc instanceof PiTerminalProcess)) {
      throw new PiFiError("invalid_request", "Rewind needs a terminal session");
    }
    const data = await this.call<any>(
      proc,
      {
        type: "navigate_tree",
        entryId,
        summarize,
        instructions,
        sessionFile: this._native?.sessionFile ?? null,
      },
      10 * 60_000,
    );
    return {
      leafId: typeof data?.leafId === "string" ? data.leafId : null,
      editorText: typeof data?.editorText === "string" ? data.editorText : null,
      entries: Array.isArray(data?.entries) ? data.entries : [],
    };
  }

  /** Skip `n` transcript orders (a rebuilt transcript used them). */
  reserveOrders(n: number): void {
    this.order += n;
  }

  /** Reload Pi's extensions, skills, prompts and context files (terminal sessions only). */
  async reload(): Promise<void> {
    const proc = this.requireAlive();
    if (!(proc instanceof PiTerminalProcess)) {
      throw new PiFiError("invalid_request", "Reload needs a terminal session");
    }
    const before = this._bridgeFeatures;
    if (!before?.capabilities.resourceSnapshot)
      throw new PiFiError(
        "unsupported_capability",
        "The live Pi bridge cannot confirm native reload completion",
      );
    if (this.reloading) throw new PiFiError("conflict", "Pi reload is already in progress");
    this.reloading = true;
    const unknown = () =>
      new PiFiError(
        "timeout",
        "Pi reload was requested but completion could not be confirmed. Check the terminal before retrying.",
      );
    let cleanup = () => {};
    try {
      // Subscribe before sending: a fast reload can replace the bridge before the ACK arrives.
      const replacement = new Promise<void>((resolve, reject) => {
        const changed = (next: BridgeFeatures) => {
          if (next.nativeSessionId !== before.nativeSessionId) {
            reject(new PiFiError("conflict", "Native session changed during Pi reload"));
          } else if (next.runtimeId !== before.runtimeId) resolve();
        };
        const exited = () => reject(unknown());
        const timer = setTimeout(() => reject(unknown()), 30_000);
        this.on("bridge_features", changed);
        this.on("exit", exited);
        cleanup = () => {
          clearTimeout(timer);
          this.off("bridge_features", changed);
          this.off("exit", exited);
        };
      });
      // Install both rejection handlers immediately; never retry a command with unknown effects.
      await Promise.all([
        replacement,
        this.call(proc, { type: "reload" }, 30_000).catch((error) => {
          if (error?.code === "timeout" || error?.code === "host_unreachable") throw unknown();
          throw error;
        }),
      ]);
    } finally {
      cleanup();
      this.reloading = false;
    }
  }

  async reloadIfSafe(expected: {
    runtimeId: string;
    nativeSessionId: string;
    bindingId: string;
    targetFingerprint: string;
  }): Promise<"deferred" | "updated"> {
    const proc = this.requireAlive();
    if (!(proc instanceof PiTerminalProcess))
      throw new PiFiError("invalid_request", "Reload needs a terminal session");
    const before = this._bridgeFeatures;
    const prior = this.reloadIdentities.get(expected.runtimeId);
    const target = currentTerminalFingerprint();
    if (
      before &&
      prior &&
      prior.proc === proc &&
      prior.pid === before.pid &&
      prior.nativeSessionId === expected.nativeSessionId &&
      before.nativeSessionId === expected.nativeSessionId &&
      before.runtimeId !== expected.runtimeId &&
      proc.bridgeConnected &&
      (proc.pid === undefined || proc.pid === before.pid) &&
      target === expected.targetFingerprint &&
      proc.helloRuntimeId === before.runtimeId &&
      proc.fingerprint === target
    )
      return "updated";
    const binding = this.resourceBinding;
    if (
      !before?.capabilities.resourceSnapshot ||
      !proc.safeReload ||
      !binding ||
      before.runtimeId !== expected.runtimeId ||
      before.nativeSessionId !== expected.nativeSessionId ||
      binding.runtimeId !== expected.runtimeId ||
      binding.nativeSessionId !== expected.nativeSessionId ||
      binding.bindingId !== expected.bindingId ||
      !expected.targetFingerprint ||
      target !== expected.targetFingerprint ||
      (proc.pid !== undefined && proc.pid !== before.pid)
    )
      throw new PiFiError("conflict", "Reload binding or target changed");
    if (this.reloading) throw new PiFiError("conflict", "Pi reload is already in progress");
    this.reloading = true;
    const initialHelloSequence = proc.helloSequence;
    const unknown = () =>
      new PiFiError(
        "timeout",
        "Pi reload was requested but completion could not be confirmed. Check the terminal before retrying.",
      );
    let cleanup = () => {};
    try {
      return await new Promise<"deferred" | "updated">((resolve, reject) => {
        let ack = false;
        let replacement: BridgeFeatures | null = null;
        let done = false;
        const finish = (error?: unknown, result?: "deferred" | "updated") => {
          if (done) return;
          done = true;
          if (error) reject(error);
          else resolve(result!);
        };
        const check = () => {
          if (this.proc !== proc || proc.exited) return finish(unknown());
          if (!replacement || !ack) return;
          if (proc.helloRuntimeId !== replacement.runtimeId) {
            if (proc.helloRuntimeId === null && proc.helloSequence > initialHelloSequence)
              return finish(
                new PiFiError("conflict", "Replacement connector cannot identify its runtime"),
              );
            return;
          }
          if (proc.fingerprint !== expected.targetFingerprint)
            return finish(
              new PiFiError(
                "conflict",
                "Replacement connector did not load the expected fingerprint",
              ),
            );
          finish(undefined, "updated");
        };
        const changed = (next: BridgeFeatures) => {
          if (next.nativeSessionId !== expected.nativeSessionId)
            return finish(new PiFiError("conflict", "Native session changed during Pi reload"));
          if (next.pid !== before.pid || (proc.pid !== undefined && proc.pid !== before.pid))
            return finish(new PiFiError("conflict", "Pi process changed during reload"));
          if (next.runtimeId !== expected.runtimeId) replacement = next;
          check();
        };
        const exited = () => finish(unknown());
        const timer = setTimeout(() => finish(unknown()), 30_000);
        this.on("bridge_features", changed);
        this.on("exit", exited);
        proc.on("capabilities", check);
        cleanup = () => {
          clearTimeout(timer);
          this.off("bridge_features", changed);
          this.off("exit", exited);
          proc.off("capabilities", check);
        };
        this.call<{ state?: unknown }>(proc, { type: "reload_if_safe", ...expected }, 30_000).then(
          (data) => {
            if (data?.state === "deferred") return finish(undefined, "deferred");
            if (data?.state !== "started")
              return finish(new PiFiError("invalid_request", "Invalid automatic reload response"));
            ack = true;
            check();
          },
          (error) =>
            finish(
              error?.code === "timeout" || error?.code === "host_unreachable" ? unknown() : error,
            ),
        );
      });
    } finally {
      cleanup();
      this.reloading = false;
    }
  }

  /** Clear Pi's steering and follow-up queues and return what they held. */
  async clearQueue(): Promise<QueueState> {
    const proc = this.requireAlive();
    const data = await this.call<QueueState>(proc, { type: "clear_queue" });
    return { steering: data?.steering ?? [], followUp: data?.followUp ?? [] };
  }

  /** Abort the current run; with `clearQueue`, first clear and return queued messages. */
  async abort(clearQueue = false): Promise<{ cleared: QueueState | null }> {
    const proc = this.requireAlive();
    let cleared: QueueState | null = null;
    if (clearQueue) {
      const data = await this.call<QueueState>(proc, { type: "clear_queue" });
      cleared = { steering: data?.steering ?? [], followUp: data?.followUp ?? [] };
    }
    if (this.busy) this.abortRequested = true;
    await this.call(proc, { type: "abort" }, 60000);
    return { cleared };
  }

  /**
   * Answer an acknowledged dialog (`PiDialogRequest.ack`, terminal transport): `accepted` when
   * Pi's extension took this answer, `closed` when something else settled the dialog first. A
   * lost acknowledgement is looked up once, never sent again. Throws when delivery is unknown
   * (the dialog stays pending) or Pi refused the answer.
   */
  async answerTerminal(
    id: string,
    body: PiUiResponseBody | InteractionResponse,
    attemptId: string,
  ): Promise<"accepted" | "closed"> {
    const proc = this.requireAlive();
    if (this.transport !== "terminal") {
      throw new PiFiError("invalid_request", "Acknowledged answers need a terminal session");
    }
    const req = this.pending.get(id);
    if (!req && !this.settledDialogs.has(id)) return "closed";
    if (req && req.ack !== 1) {
      throw new PiFiError("unsupported_capability", "This Pi extension cannot acknowledge answers");
    }
    const runtimeId = req ? req.runtimeId : this.settledDialogs.get(id);
    if (!runtimeId) throw new PiFiError("conflict", "The dialog's runtime is unknown");
    const identity = { requestId: id, attemptId, runtimeId };
    const ask = async (cmd: { type: string; [k: string]: unknown }) =>
      AnswerReceipt.parse(await proc.request(cmd, ANSWER_TIMEOUT_MS));
    let receipt: z.infer<typeof AnswerReceipt>;
    try {
      // A settled dialog is only looked up: nothing is sent for it again.
      receipt = req
        ? await ask({ type: "answer_ui", ...identity, answer: this.wireAnswer(req, body) })
        : await ask({ type: "answer_status", ...identity });
    } catch (err) {
      if (err instanceof PiFiError) throw err;
      // Pi's own refusal is definite; anything else may have been delivered.
      if (err instanceof PiRpcError && err.kind === "rejected") throw piErrorToPiFi(err);
      try {
        receipt = await ask({ type: "answer_status", ...identity });
      } catch {
        throw new PiFiError("timeout", UNCONFIRMED);
      }
    }
    if (!req) {
      // Settled earlier: only this attempt's own receipt counts as accepted.
      return receipt.status === "accepted" ? "accepted" : "closed";
    }
    if (receipt.status !== "accepted" && receipt.status !== "closed") {
      throw new PiFiError("timeout", UNCONFIRMED);
    }
    this.settleDialog(id, req);
    if (this.pending.get(id) === req) {
      if (receipt.status === "accepted") this.resolveDialog(id, req, "host");
      else this.onUiClosed({ id, by: receipt.by ?? "pi" });
    }
    return receipt.status;
  }

  /** The private code of a pending device sign-in; never stored or logged. */
  async readDevicePrompt(id: string): Promise<DevicePrompt | null> {
    const proc = this.requireAlive();
    const req = this.pending.get(id);
    if (this.transport !== "terminal" || !req?.portable || !req.runtimeId) return null;
    const data = await this.call(
      proc,
      { type: "read_device_prompt", requestId: id, runtimeId: req.runtimeId },
      ANSWER_TIMEOUT_MS,
    );
    if (this.proc !== proc || this.pending.get(id) !== req) return null;
    const reply = DevicePromptReply.safeParse(data);
    // Not the parse error: it would quote the code.
    if (!reply.success) throw new PiFiError("invalid_request", "Invalid device prompt");
    return reply.data.prompt;
  }

  /** The connector's answer shape for a dialog: typed for portable ones, a body otherwise. */
  private wireAnswer(
    req: PiDialogRequest,
    body: PiUiResponseBody | InteractionResponse,
  ): PiUiResponseBody | InteractionResponse {
    if (req.portable !== undefined) {
      if ("kind" in body) return body;
      if ("cancelled" in body) return { kind: "cancel" };
    } else {
      if (!("kind" in body)) return body;
      if (body.kind === "cancel") return { cancelled: true };
    }
    throw new PiFiError("invalid_request", "The answer does not fit this dialog");
  }

  private settleDialog(id: string, req: PiDialogRequest): void {
    this.settledDialogs.set(id, req.runtimeId);
    if (this.settledDialogs.size > SETTLED_DIALOGS)
      this.settledDialogs.delete(this.settledDialogs.keys().next().value!);
  }

  private resolveDialog(id: string, request: PiDialogRequest, by: UiResolved["by"]): void {
    this.pending.delete(id);
    this.emit("ui_resolved", { id, by, request });
    this.setRuntime();
  }

  /** Answer a dialog. Resolves once written to Pi with whether it was still pending. */
  async respondUi(id: string, body: PiUiResponseBody): Promise<boolean> {
    const proc = this.requireAlive();
    const req = this.pending.get(id);
    if (req?.portable !== undefined && !("cancelled" in body)) {
      throw new PiFiError("invalid_request", "This dialog needs a typed answer");
    }
    if (req) {
      this.pending.delete(id);
      this.emit("ui_resolved", { id, by: "host", request: req });
      this.setRuntime();
    }
    // Written even when no longer pending; Pi ignores answers to dialogs it already closed.
    await proc.respondUi(id, body);
    return req !== undefined;
  }

  async rename(title: string): Promise<void> {
    await this.call(this.requireAlive(), { type: "set_session_name", name: title });
  }

  /** Models Pi can use right now. */
  async models(): Promise<SessionModel[]> {
    const data = await this.call<{ models?: unknown[] }>(this.requireAlive(), {
      type: "get_available_models",
    });
    const out: SessionModel[] = [];
    for (const raw of data?.models ?? []) {
      const m = this.toSessionModel(raw);
      if (!m) continue;
      if (this.scoped && this.scoped.size > 0) m.scoped = this.scoped.has(`${m.provider}/${m.id}`);
      out.push(m);
    }
    return out.sort(
      (a, b) =>
        a.provider.localeCompare(b.provider) || (a.name ?? a.id).localeCompare(b.name ?? b.id),
    );
  }

  /** Slash commands Pi knows (extension commands, prompt templates, skills). */
  async commands(): Promise<SlashCommand[]> {
    const data = await this.call<{ commands?: any[] }>(this.requireAlive(), {
      type: "get_commands",
    });
    const out: SlashCommand[] = [];
    const hints: Promise<void>[] = [];
    for (const c of data?.commands ?? []) {
      if (typeof c?.name !== "string" || !c.name) continue;
      if (c.source !== "extension" && c.source !== "prompt" && c.source !== "skill") continue;
      const entry: SlashCommand = {
        name: c.name,
        description: typeof c.description === "string" ? c.description : null,
        source: c.source,
        argumentHint: null,
      };
      if (c.source === "prompt" && typeof c.sourceInfo?.path === "string") {
        hints.push(
          readArgumentHint(c.sourceInfo.path).then((h) => {
            entry.argumentHint = h;
          }),
        );
      }
      out.push(entry);
    }
    await Promise.all(hints);
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Pi's argument completions for a draft such as `/model cl` (terminal sessions only). */
  async complete(text: string): Promise<SessionCompleteResultT> {
    const proc = this.requireAlive();
    if (!(proc instanceof PiTerminalProcess)) return { items: [], prefix: "" };
    const data = await this.call<any>(proc, { type: "complete", text }, 5000);
    return SessionCompleteResult.parse({ items: data?.items ?? [], prefix: data?.prefix ?? "" });
  }

  async setModel(provider: string, modelId: string): Promise<ModelState> {
    await this.call(this.requireAlive(), { type: "set_model", provider, modelId });
    await this.refreshModelState();
    return this.modelState;
  }

  async setThinking(level: ThinkingLevel): Promise<ModelState> {
    await this.call(this.requireAlive(), { type: "set_thinking_level", level });
    await this.refreshModelState();
    return this.modelState;
  }

  /** Start a manual compaction. Terminal sessions answer at once; Pi's RPC answers when done. */
  async compact(instructions: string | null): Promise<void> {
    const proc = this.requireAlive();
    const cmd = { type: "compact", ...(instructions ? { customInstructions: instructions } : {}) };
    if (this.transport === "terminal") {
      await this.call(proc, cmd, 10000);
    } else {
      this.call(proc, cmd, 30 * 60_000).catch(() => {});
    }
  }

  private async refreshModelState(): Promise<void> {
    const s = await this.state();
    this.applyModel(s.model);
    this.applyThinking(s.thinkingLevel);
    this.emitModelIfChanged();
  }

  private toSessionModel(raw: unknown): SessionModel | null {
    const info = modelInfo(raw);
    if (!info) return null;
    return {
      ...info,
      thinkingLevels: info.thinkingLevels.flatMap((l) => {
        const r = ThinkingLevel.safeParse(l);
        return r.success ? [r.data] : [];
      }),
    };
  }

  private applyScoped(raw: unknown): void {
    if (Array.isArray(raw)) this.scoped = new Set(raw.filter((x) => typeof x === "string"));
  }

  private applyModel(raw: unknown): void {
    this._model = this.toSessionModel(raw);
  }

  private applyThinking(raw: unknown): void {
    const r = ThinkingLevel.safeParse(raw);
    this._thinking = r.success ? r.data : null;
  }

  private emitModelIfChanged(): void {
    const json = JSON.stringify(this.modelState);
    if (json === this.lastModelJson) return;
    this.lastModelJson = json;
    this.emit("model", this.modelState);
  }

  private setCompacting(v: boolean): void {
    if (this._compacting === v) return;
    this._compacting = v;
    this.emit("compacting", v);
  }

  /** Token and cost totals (`get_session_stats`). */
  async stats(): Promise<{
    tokens: number | null;
    costUsd: number | null;
    context: ContextUsage | null;
    raw: PiSessionStats;
  }> {
    const raw = await this.call<PiSessionStats>(this.requireAlive(), { type: "get_session_stats" });
    const cu = raw?.contextUsage;
    const context: ContextUsage | null =
      cu && typeof cu.contextWindow === "number"
        ? {
            tokens: typeof cu.tokens === "number" ? cu.tokens : null,
            window: cu.contextWindow,
            percent: typeof cu.percent === "number" ? cu.percent : null,
          }
        : null;
    return {
      context,
      tokens: typeof raw?.tokens?.total === "number" ? raw.tokens.total : null,
      costUsd: typeof raw?.cost === "number" ? raw.cost : null,
      raw,
    };
  }

  /** `get_state` passthrough. */
  async state(): Promise<PiState> {
    return this.call<PiState>(this.requireAlive(), { type: "get_state" });
  }

  /** Map `get_messages` to transcript items (orders from `startOrder`, default 0; live counter untouched). */
  async history(startOrder = 0): Promise<TranscriptItem[]> {
    const data = await this.call<{ messages: unknown[] }>(this.requireAlive(), {
      type: "get_messages",
    });
    return messagesToItems(data?.messages ?? [], {
      sessionId: this.sessionId,
      startOrder,
      newItemId: this.newItemId,
      fallbackAt: this.now(),
      media: this.opts.media,
    });
  }

  /** Current state for a client (re)attaching mid-stream. */
  snapshot(): SessionSnapshot {
    const partial: PartialBlock[] = [];
    for (const block of this.current?.blocks.values() ?? []) {
      partial.push({
        itemId: block.itemId,
        kind:
          block.kind === "assistant"
            ? "text"
            : block.kind === "thinking"
              ? "thinking"
              : "tool_args",
        order: block.order,
        text: block.text,
      });
    }
    return {
      runtime: this._runtime,
      detail: this._detail,
      nativeHandle: this._native ? { ...this._native } : null,
      queue: this.queue,
      pendingUi: this.pendingUi,
      bridge: this.bridgeState,
      policyWaiting: [...this.policyWaiting],
      partial,
      nextOrder: this.order,
    };
  }

  /** The tool item for a Pi tool call id, if tracked. */
  toolItem(toolCallId: string): ToolItem | undefined {
    return this.tools.get(toolCallId);
  }

  /** Merge fields into a tracked item's data (e.g. an adapter card) and re-emit it. */
  patchItem(
    itemId: string,
    patch: Partial<ToolItemData> | Record<string, unknown>,
  ): TranscriptItem | null {
    const item = this.items.get(itemId);
    if (!item) return null;
    Object.assign(item.data as Record<string, unknown>, patch);
    this.emit("item", structuredClone(item));
    return item;
  }

  /** Graceful stop (stdin end, then SIGTERM/SIGKILL); runtime becomes `stopped`. */
  async stop(opts?: { graceMs?: number; termMs?: number }): Promise<PiExit | null> {
    this.closeRequested = true;
    if (!this.proc) {
      this.terminal = "stopped";
      this.setRuntime();
      return null;
    }
    return this.proc.close(opts);
  }

  /** Alias of `stop()`. */
  close(opts?: { graceMs?: number; termMs?: number }): Promise<PiExit | null> {
    return this.stop(opts);
  }

  // ---- internals ----

  private requireAlive(): PiTransport {
    if (!this.proc || this.proc.exited || !this.started) {
      throw new PiFiError("invalid_request", `Session is not running (${this._runtime})`);
    }
    return this.proc;
  }

  private async call<T = any>(
    proc: PiTransport,
    cmd: { type: string; [k: string]: unknown },
    timeoutMs = 60000,
  ): Promise<T> {
    try {
      return await proc.request<T>(cmd, timeoutMs);
    } catch (err) {
      if (err instanceof PiRpcError) throw piErrorToPiFi(err);
      throw err;
    }
  }

  private fail(detail: string): void {
    this.terminal = "failed";
    this._endedBy = "crashed";
    this._detail = detail;
    this.setRuntime(detail);
  }

  private computeRuntime(): RuntimeState {
    if (this.terminal) return this.terminal;
    if (!this.started) return "starting";
    if (this.pending.size > 0 || this.policyWaiting.size > 0) return "waiting_input";
    return this.busy ? "running" : "idle";
  }

  private setRuntime(detail?: string | null): void {
    // Pending dialogs and policy waits change through here; they decide whether a wait is shown.
    this.refreshTerminalWait();
    const next = this.computeRuntime();
    const nextDetail = detail !== undefined ? detail : this.terminal ? this._detail : null;
    const endedBy = this.terminal ? this._endedBy : null;
    if (next === this._runtime && nextDetail === this._detail && endedBy === this._lastEndedBy)
      return;
    this._runtime = next;
    this._detail = nextDetail;
    this._lastEndedBy = endedBy;
    this.emit("runtime", { runtime: next, detail: nextDetail, endedBy });
  }

  private loseBridge(): void {
    const changed =
      this._bridgeFeatures !== null ||
      (this._bridge !== null && this._bridge.policyState !== "lost");
    this._bridgeFeatures = null;
    this.resourceBinding = null;
    if (this._bridge) this._bridge.policyState = "lost";
    this.policyWaiting.clear();
    this.setRuntime();
    if (changed) this.emit("bridge_lost");
  }

  private emitOutcome(): void {
    this.emit("outcome", { terminalWait: this._terminalWait, runError: this._runError });
  }

  private clearWaitTimer(): void {
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
  }

  private wantsTerminalWait(): boolean {
    return (
      this.piStatus?.state === "blocked" &&
      this.pending.size === 0 &&
      this.policyWaiting.size === 0 &&
      !this.terminal
    );
  }

  /**
   * Publish Pi's blocked report as a terminal wait once it has held for a moment with no dialog or
   * policy wait of PiFi's (those are cards already; Pi's report can arrive before the dialog does).
   */
  private refreshTerminalWait(): void {
    if (this.piStatus === undefined && !this.terminal) return;
    if (!this.wantsTerminalWait()) {
      this.clearWaitTimer();
      if (this._terminalWait) {
        this._terminalWait = null;
        this.emitOutcome();
      }
      return;
    }
    if (this._terminalWait) {
      const next: TerminalWait = {
        kind: this.piStatus?.kind ?? "question",
        message: this.piStatus?.msg ?? null,
      };
      if (next.kind !== this._terminalWait.kind || next.message !== this._terminalWait.message) {
        this._terminalWait = next;
        this.emitOutcome();
      }
      return;
    }
    if (this.waitTimer) return;
    this.waitTimer = setTimeout(() => {
      this.waitTimer = null;
      if (!this.wantsTerminalWait()) return;
      this._terminalWait = {
        kind: this.piStatus?.kind ?? "question",
        message: this.piStatus?.msg ?? null,
      };
      this.emitOutcome();
    }, TERMINAL_WAIT_DELAY_MS);
    this.waitTimer.unref?.();
  }

  private wire(proc: PiTransport): void {
    proc.on("program_status", (s: ProgramStatus | null) => {
      this.piStatus = s;
      this.refreshTerminalWait();
    });
    proc.on("viewers", (v) => {
      if (proc === this.proc) this.emit("viewers", v);
    });
    proc.on("shutdown", (s: PiShutdown) => {
      if (proc === this.proc) this.emit("shutdown", s);
    });
    proc.on("agent_request", (frame: BridgeAgentRequest) => {
      if (
        frame.sessionId !== this.sessionId ||
        frame.runtimeId !== this._bridgeFeatures?.runtimeId ||
        frame.nativeSessionId !== this._bridgeFeatures.nativeSessionId
      )
        return;
      this.emit("agent_request", frame);
    });
    proc.on("capabilities", () => {
      if (proc === this.proc) this.refreshConnector();
    });
    proc.on("bridge_features", (features: BridgeFeatures) => {
      if (proc !== this.proc) return;
      this.reloadIdentities.set(features.runtimeId, {
        nativeSessionId: features.nativeSessionId,
        pid: features.pid,
        proc,
      });
      if (this.reloadIdentities.size > 16)
        this.reloadIdentities.delete(this.reloadIdentities.keys().next().value!);
      this.policyWaiting.clear();
      this.resourceBinding = null;
      this._bridgeFeatures = structuredClone(features);
      this._bridge = {
        version: features.version,
        runtimeId: features.runtimeId,
        nativeSessionId: features.nativeSessionId,
        agentTools: false,
        messageDelivery: false,
        policyState: "initializing",
        policyPhases: [],
      };
      this.setRuntime();
      this.emit("bridge_features", this.bridgeFeatures!);
    });
    proc.on("bridge_lost", () => this.loseBridge());
    proc.on("event", (ev: PiEvent) => {
      try {
        this.onEvent(ev);
      } catch (err) {
        this.emit("diagnostic", {
          level: "error",
          message: `Failed to map Pi event ${ev.type}: ${(err as Error).message}`,
          source: "pi-runtime",
        });
      }
      this.emit("pi_event", ev);
    });
    proc.on("ui_request", (req: PiUiRequest) => {
      if (isDialogRequest(req)) {
        // Re-sent after a control re-attached: the holder's replay and the extension both send it.
        if (this.pending.has(req.id) || this.settledDialogs.has(req.id)) return;
        this.pending.set(req.id, req);
        this.setRuntime();
      }
      this.emit("ui_request", req);
    });
    proc.on("mcp_state", (s: McpState) => this.emit("mcp_state", s));
    proc.on("plugin_state", (s: { key: string; value: unknown }) => this.emit("plugin_state", s));
    proc.on("evidence", (e: LedgerEvidenceEvent[]) => this.emit("evidence", e));
    proc.on("bridge", (msg: BridgeEvent) => {
      this.emit("bridge", msg);
      if (msg.type === "ui_prompt_end") this.onPromptEnd(msg);
      if (msg.type === "model_state") {
        this.applyScoped(msg.scoped);
        this.applyModel(msg.model);
        this.applyThinking(msg.thinkingLevel);
        this.emitModelIfChanged();
      }
    });
    proc.on("stderr", (text: string) => this.emit("stderr", text));
    proc.on("protocol_error", (err: Error, line: string) => {
      this.emit("diagnostic", {
        level: "warning",
        message: `Pi protocol error: ${err.message}${line ? ` (${line.slice(0, 200)})` : ""}`,
        source: "pi-runtime",
      });
    });
    proc.on("exit", (info: PiExit) => this.onExit(info));
    proc.on("ui_closed", (c: { id: string; by: "pi" | "terminal" }) => this.onUiClosed(c));
    proc.on("gap", () => this.notice("warning", GAP_NOTICE));
    proc.on("reconnected", () =>
      this.emit("diagnostic", {
        level: "warning",
        message: "Reconnected to the terminal holder after its control socket closed",
        source: "pi-runtime",
      }),
    );
  }

  /** Terminal transport: the extension reports how each dialog closed. */
  private onUiClosed({ id, by }: { id: string; by: "pi" | "terminal" | "host" }): void {
    const req = this.pending.get(id);
    if (!req) return;
    if (req.ack === 1) this.settleDialog(id, req);
    this.resolveDialog(id, req, by);
  }

  private onPromptEnd(msg: BridgeEvent): void {
    // The terminal extension reports every dialog it closes (`ui_closed`).
    if (this.transport === "terminal") return;
    // Pi only reports the outermost prompt; expire pending dialogs that match it.
    const title = msg.title ?? undefined;
    let changed = false;
    for (const [id, req] of this.pending) {
      if (req.method === msg.kind && (title === undefined || req.title === title)) {
        this.pending.delete(id);
        this.emit("ui_resolved", { id, by: "pi", request: req });
        changed = true;
      }
    }
    if (changed) this.setRuntime();
  }

  private onExit(info: PiExit): void {
    this.clearWaitTimer();
    this.piStatus = null;
    this.loseBridge();
    this._treeNavigation = false;
    if (this._connectorStale) {
      this._connectorStale = false;
      this.emit("connector", { stale: false });
    }
    for (const [id, req] of this.pending)
      this.emit("ui_resolved", { id, by: "exit", request: req });
    this.pending.clear();
    this.current = null;
    this.setCompacting(false);
    const wasBusy = this.busy;
    this.busy = false;
    this._endedBy = sessionEndOf({
      failed: this.terminal === "failed",
      requested: this.closeRequested || info.requested,
      started: this.started,
      code: info.code,
      shutdown: info.shutdown ?? null,
    });
    if (this.terminal === "failed") {
      // keep failure detail
    } else if (this.closeRequested || info.requested) {
      this.terminal = "stopped";
      this._detail = null;
    } else if (this.started && this.transport === "terminal" && info.code === 0) {
      this.terminal = "stopped";
      this._detail = QUIT_IN_TERMINAL;
    } else if (!this.started) {
      this.terminal = "failed";
      this._detail = `Pi exited during startup (code ${info.code}, signal ${info.signal})${screenTail(info.screen)}`;
    } else {
      this.terminal = "interrupted";
      this._detail = `Pi exited unexpectedly (code ${info.code}, signal ${info.signal})${
        wasBusy ? " during a run" : ""
      }`;
    }
    this.setRuntime(this._detail);
    this.emit("exit", info);
  }

  private nextMeta(at?: string): { id: string; sessionId: string; order: number; at: string } {
    return {
      id: this.newItemId(),
      sessionId: this.sessionId,
      order: this.order++,
      at: at ?? this.now(),
    };
  }

  private emitItem(item: TranscriptItem): void {
    this.items.set(item.id, item);
    if (this.items.size > TRACKED_ITEMS) {
      const oldest = this.items.keys().next().value;
      if (oldest !== undefined) {
        const old = this.items.get(oldest);
        this.items.delete(oldest);
        if (old?.kind === "tool") this.tools.delete(old.data.toolCallId);
      }
    }
    this.emit("item", structuredClone(item));
  }

  private newItem<K extends TranscriptItem["kind"]>(kind: K, data: ItemData<K>): TranscriptItem {
    return makeItem(kind, data, this.nextMeta());
  }

  private notice(level: "info" | "warning" | "error", text: string): void {
    this.emitItem(this.newItem("notice", { level, text }));
  }

  private block(index: number, kind: Block["kind"], toolCallId?: string): Block {
    this.current ??= { blocks: new Map() };
    let b = this.current.blocks.get(index);
    if (!b) {
      if (kind === "tool" && toolCallId) {
        const tool = this.ensureTool(toolCallId, "tool", {});
        b = { itemId: tool.id, order: tool.order, kind, text: "", toolCallId };
      } else {
        const id = this.current.messageId;
        const itemId = id ? `itm_${id}_${index}` : this.newItemId();
        // A replayed end of the same message keeps the order it had.
        const order = this.items.get(itemId)?.order ?? this.order++;
        b = { itemId, order, kind, text: "" };
      }
      this.current.blocks.set(index, b);
    }
    return b;
  }

  private ensureTool(toolCallId: string, name: string, args: unknown): ToolItem {
    let tool = this.tools.get(toolCallId);
    if (!tool) {
      const at = this.now();
      tool = makeItem(
        "tool",
        initialToolData(toolCallId, name, args, at),
        this.nextMeta(at),
      ) as ToolItem;
      this.tools.set(toolCallId, tool);
    }
    return tool;
  }

  /**
   * Stream under the connector's message id, also when the first event seen is an update or the
   * end (a host that attached mid-message). Without one, ids are allocated as before.
   */
  private adoptMessage(raw: unknown): void {
    const parsed = MessageId.safeParse(raw);
    if (!parsed.success || this.current?.messageId === parsed.data) return;
    this.current = { blocks: new Map(), messageId: parsed.data };
    this.lastAssistantBlocks = null;
  }

  private stream(block: Block, kind: StreamDelta["kind"], delta: string): void {
    this.emit("stream", {
      sessionId: this.sessionId,
      itemId: block.itemId,
      kind,
      delta,
      order: block.order,
    });
  }

  private onEvent(ev: PiEvent): void {
    switch (ev.type) {
      case "agent_start":
        // A run not started through prompt() (e.g. an extension message) resets the run text here.
        if (!this.busy) {
          this.runAssistantText = null;
          this.runEndReason = null;
        }
        this.busy = true;
        this.lastStopError = null;
        if (this._runError) {
          this._runError = null;
          this.emitOutcome();
        }
        this.setRuntime();
        break;
      case "agent_settled": {
        this.busy = false;
        {
          const runError = ev.aborted === true ? null : this.lastStopError;
          if (runError !== this._runError) {
            this._runError = runError;
            this.emitOutcome();
          }
        }
        const aborted = ev.aborted === true;
        this.current = null;
        if (aborted) this.notice("warning", "Run aborted");
        this.abortRequested = false;
        this.setRuntime();
        const deliveryIds = this.runDeliveryIds;
        this.runDeliveryIds = [];
        const endReason = this.runEndReason ?? (aborted ? "The run was aborted." : null);
        this.runEndReason = null;
        this.emit("settled", {
          aborted,
          lastAssistantText: this.runAssistantText,
          deliveryIds,
          ...(endReason ? { endReason } : {}),
        });
        break;
      }
      case "message_start":
        if (ev.message?.role === "assistant") {
          this.current = { blocks: new Map() };
          this.lastAssistantBlocks = null;
          this.adoptMessage(ev.pifiMessageId);
        }
        break;
      case "leaf":
        this._leafId = typeof ev.leafId === "string" ? ev.leafId : null;
        break;
      case "entry_appended": {
        const entry = ev.entry;
        if (
          entry?.type === "message" &&
          entry.message?.role === "user" &&
          typeof entry.id === "string" &&
          this.pendingUserItemId
        ) {
          const item = this.items.get(this.pendingUserItemId);
          this.pendingUserItemId = null;
          if (item && item.kind === "user") {
            item.data.entryId = entry.id;
            this.emit("item", structuredClone(item));
          }
        } else if (
          entry?.type === "message" &&
          entry.message?.role === "assistant" &&
          this.lastAssistantBlocks
        ) {
          const blocks = this.lastAssistantBlocks;
          this.lastAssistantBlocks = null;
          const content: any[] = Array.isArray(entry.message.content) ? entry.message.content : [];
          const texts: string[] = [];
          let changed = false;
          content.forEach((block, index) => {
            if (block?.type !== "text" || typeof block.text !== "string") return;
            texts.push(block.text);
            const prev = blocks.get(index);
            if (!prev || prev.text === block.text) return;
            changed = true;
            this.emitItem(
              makeItem(
                "assistant",
                { text: block.text },
                {
                  id: prev.itemId,
                  sessionId: this.sessionId,
                  order: prev.order,
                  at: this.now(),
                },
              ),
            );
          });
          if (changed && texts.length > 0) this.runAssistantText = texts.join("\n");
        }
        break;
      }
      case "message_update":
        this.adoptMessage(ev.pifiMessageId);
        this.onMessageUpdate(ev.assistantMessageEvent);
        break;
      case "message_end":
        if (ev.message?.role === "assistant") this.adoptMessage(ev.pifiMessageId);
        this.onMessageEnd(ev.message);
        break;
      case "tool_execution_start": {
        if (ev.parentToolCallId) break;
        const tool = this.ensureTool(String(ev.toolCallId), String(ev.toolName), ev.args);
        tool.data.name = String(ev.toolName);
        tool.data.args = ev.args ?? {};
        tool.data.summary = genericToolSummary(tool.data.name, ev.args);
        tool.data.status = "running";
        tool.data.startedAt = this.now();
        this.emitItem(tool);
        break;
      }
      case "tool_execution_update": {
        if (ev.parentToolCallId) break;
        const tool = this.tools.get(String(ev.toolCallId));
        if (!tool) break;
        const text = toolOutputText(ev.partialResult);
        const prev = this.partialToolOutput.get(tool.data.toolCallId) ?? "";
        const delta = text.startsWith(prev) ? text.slice(prev.length) : text;
        this.partialToolOutput.set(tool.data.toolCallId, text);
        if (delta) {
          this.emit("stream", {
            sessionId: this.sessionId,
            itemId: tool.id,
            kind: "tool_output",
            delta,
            order: tool.order,
          });
        }
        break;
      }
      case "tool_execution_end": {
        if (ev.parentToolCallId) break;
        const tool = this.ensureTool(String(ev.toolCallId), String(ev.toolName), {});
        this.partialToolOutput.delete(tool.data.toolCallId);
        tool.data.status = ev.isError ? "error" : "ok";
        tool.data.output = toolOutputText(ev.result);
        // The run may end on this error (a blocked call ends it); anything after clears it.
        this.runEndReason = ev.isError
          ? `${tool.data.name} failed: ${tool.data.output.trim().slice(0, 1000) || "no output"}`
          : null;
        const media = imageRefs(
          (ev.result as { content?: unknown } | undefined)?.content,
          this.opts.media,
        );
        if (media.length) tool.data.media = media;
        else delete tool.data.media;
        tool.data.durationMs =
          typeof ev.durationMs === "number"
            ? ev.durationMs
            : Math.max(0, Date.now() - Date.parse(tool.data.startedAt));
        this.emitItem(tool);
        break;
      }
      case "queue_update":
        this._queue = {
          steering: Array.isArray(ev.steering) ? ev.steering.map(String) : [],
          followUp: Array.isArray(ev.followUp) ? ev.followUp.map(String) : [],
        };
        this.emit("queue", this.queue);
        break;
      case "auto_retry_start":
        this.notice(
          "warning",
          `Retrying after an error (attempt ${ev.attempt}/${ev.maxAttempts}): ${ev.errorMessage ?? "unknown error"}`,
        );
        break;
      case "auto_retry_end":
        if (ev.success === false)
          this.notice("error", `Retry failed: ${ev.finalError ?? "unknown error"}`);
        break;
      case "compaction_start":
        this.setCompacting(true);
        this.notice("info", `Compacting context (${ev.reason ?? "manual"})`);
        break;
      case "compaction_end":
        this.setCompacting(false);
        if (ev.result) this.notice("info", "Context compacted");
        else if (ev.aborted) this.notice("warning", "Compaction aborted");
        else {
          const msg = String(ev.errorMessage ?? "unknown error").replace(
            /^Compaction failed:\s*/,
            "",
          );
          this.notice("error", `Compaction failed: ${msg}`);
        }
        break;
      case "model_state":
        this.applyScoped(ev.scoped);
        this.applyModel(ev.model);
        this.applyThinking(ev.thinkingLevel);
        this.emitModelIfChanged();
        break;
      case "thinking_level_changed":
        this.applyThinking(ev.level);
        this.emitModelIfChanged();
        break;
      case "extension_error":
        this.emit("diagnostic", {
          level: "error",
          message: `Extension error in ${ev.extensionPath ?? "?"} (${ev.event ?? "?"}): ${ev.error ?? ""}`,
          source: typeof ev.extensionPath === "string" ? ev.extensionPath : undefined,
        });
        break;
      case "session_info_changed":
        this.emit("title", typeof ev.name === "string" ? ev.name : null);
        break;
      case "pifi_native":
        if (typeof ev.sessionId === "string" && typeof ev.sessionFile === "string") {
          if (this._bridgeFeatures && ev.sessionId !== this._bridgeFeatures.nativeSessionId)
            this.loseBridge();
          this._native = { sessionId: ev.sessionId, sessionFile: ev.sessionFile };
          this.emit("native", { ...this._native });
        }
        break;
      default:
        break;
    }
  }

  private onMessageUpdate(aev: any): void {
    if (!aev || typeof aev !== "object") return;
    const index = typeof aev.contentIndex === "number" ? aev.contentIndex : 0;
    switch (aev.type) {
      case "text_start":
        this.block(index, "assistant");
        break;
      case "text_delta": {
        const b = this.block(index, "assistant");
        b.text += String(aev.delta ?? "");
        this.stream(b, "text", String(aev.delta ?? ""));
        break;
      }
      case "text_end":
        this.block(index, "assistant").text = String(aev.content ?? "");
        break;
      case "thinking_start":
        this.block(index, "thinking");
        break;
      case "thinking_delta": {
        const b = this.block(index, "thinking");
        b.text += String(aev.delta ?? "");
        this.stream(b, "thinking", String(aev.delta ?? ""));
        break;
      }
      case "thinking_end":
        this.block(index, "thinking").text = String(aev.content ?? "");
        break;
      case "toolcall_start": {
        const id = typeof aev.id === "string" ? aev.id : undefined;
        if (!id) break;
        const b = this.block(index, "tool", id);
        const tool = this.tools.get(id);
        if (tool && typeof aev.toolName === "string") {
          tool.data.name = aev.toolName;
          tool.data.summary = genericToolSummary(aev.toolName, tool.data.args);
        }
        b.text = "";
        break;
      }
      case "toolcall_delta": {
        const b = this.current?.blocks.get(index);
        if (b?.kind !== "tool") break;
        b.text += String(aev.delta ?? "");
        if (aev.delta) this.stream(b, "tool_args", String(aev.delta));
        break;
      }
      case "toolcall_end": {
        const call = aev.toolCall;
        if (call?.id) {
          const tool = this.ensureTool(
            String(call.id),
            String(call.name ?? "tool"),
            call.arguments,
          );
          tool.data.args = call.arguments ?? {};
          tool.data.summary = genericToolSummary(tool.data.name, call.arguments);
        }
        break;
      }
      default:
        break;
    }
  }

  private onMessageEnd(message: any): void {
    if (!message || typeof message !== "object") return;
    switch (message.role) {
      case "user": {
        const { text, images } = contentText(message.content);
        const media = imageRefs(message.content, this.opts.media);
        const item = this.newItem("user", {
          text,
          ...(images > 0 ? { images } : {}),
          ...(media.length ? { media } : {}),
        });
        this.emitItem(item);
        this.pendingUserItemId = item.id;
        break;
      }
      case "assistant":
        this.onAssistantEnd(message);
        break;
      case "custom": {
        if (message.customType === "pifi-inbox" || message.customType === "pifi-completion") {
          const id = message.details?.deliveryId;
          if (
            typeof id === "string" &&
            id.length > 0 &&
            id.length <= 200 &&
            !this.runDeliveryIds.includes(id) &&
            this.runDeliveryIds.length < 100
          ) {
            this.runDeliveryIds.push(id);
            this.emit("delivery", id);
          }
        }
        const show = this.opts.customMessageNotice
          ? this.opts.customMessageNotice(message)
          : message.display !== false;
        if (!show) break;
        const { text } = contentText(message.content);
        const customType = message.customType;
        if (typeof customType !== "string" || !customType.trim() || customType.length > 200) {
          if (text) this.notice("info", text);
          break;
        }
        const item = this.newItem("notice", {
          level: "info",
          text: text || `Custom message: ${customType}`,
          customType,
        });
        this.emitItem(item);
        this.emit("custom_message", {
          itemId: item.id,
          message: {
            customType,
            content: message.content,
            display: message.display,
            details: message.details,
          },
        });
        break;
      }
      case "bashExecution": {
        const output = typeof message.output === "string" ? message.output : "";
        this.emitItem(
          this.newItem("system", { text: `$ ${message.command}\n${output}`.trimEnd() }),
        );
        break;
      }
      default:
        // system prompt messages and tool results (covered by tool items) are not items
        break;
    }
  }

  private onAssistantEnd(message: any): void {
    if (message.stopReason === "error") {
      const why = typeof message.errorMessage === "string" ? message.errorMessage.trim() : "";
      const line = why.split("\n")[0]?.trim() || "Error";
      this.lastStopError = line.length > 300 ? `${line.slice(0, 299)}…` : line;
    } else {
      this.lastStopError = null;
    }
    const content: any[] = Array.isArray(message.content) ? message.content : [];
    const texts: string[] = [];
    const emittedBlocks = new Map<number, { itemId: string; order: number; text: string }>();
    content.forEach((block, index) => {
      if (block?.type === "thinking" && typeof block.thinking === "string" && block.thinking) {
        const b = this.block(index, "thinking");
        this.emitItem(
          makeItem(
            "thinking",
            { text: block.thinking },
            {
              id: b.itemId,
              sessionId: this.sessionId,
              order: b.order,
              at: this.now(),
            },
          ),
        );
      } else if (block?.type === "text" && typeof block.text === "string" && block.text) {
        const b = this.block(index, "assistant");
        texts.push(block.text);
        emittedBlocks.set(index, { itemId: b.itemId, order: b.order, text: block.text });
        this.emitItem(
          makeItem(
            "assistant",
            { text: block.text },
            {
              id: b.itemId,
              sessionId: this.sessionId,
              order: b.order,
              at: this.now(),
            },
          ),
        );
      } else if (block?.type === "toolCall" && typeof block.id === "string") {
        // Emitted at tool_execution_start; make sure the order slot exists.
        const tool = this.ensureTool(block.id, String(block.name ?? "tool"), block.arguments);
        tool.data.args = block.arguments ?? tool.data.args;
      }
    });
    this.lastAssistantBlocks = emittedBlocks.size > 0 ? emittedBlocks : null;
    if (texts.length > 0) this.runAssistantText = texts.join("\n");
    const failedEnd = message.stopReason === "error" || message.stopReason === "aborted";
    if (failedEnd) {
      const why = typeof message.errorMessage === "string" ? message.errorMessage.trim() : "";
      this.runEndReason =
        message.stopReason === "aborted"
          ? `Aborted${why ? `: ${why.slice(0, 1000)}` : ""}`
          : `Provider error: ${why.slice(0, 1000) || "unknown error"}`;
    } else if (content.length > 0) {
      this.runEndReason = null;
    }
    const usage = message.usage;
    if (usage && typeof usage === "object") {
      const n = (v: unknown) => (typeof v === "number" ? v : 0);
      this.emit("prompt_cache", {
        at: this.now(),
        provider: String(message.provider ?? this._model?.provider ?? ""),
        model: String(message.model ?? this._model?.id ?? ""),
        cacheRead: n(usage.cacheRead),
        cacheWrite: n(usage.cacheWrite),
        cacheWrite1h: n(usage.cacheWrite1h),
      });
    }
    const failed = message.stopReason === "error" || message.stopReason === "aborted";
    if (failed && message.errorMessage && !this.abortRequested) {
      this.notice("error", String(message.errorMessage));
    }
    this.current = null;
  }
}
