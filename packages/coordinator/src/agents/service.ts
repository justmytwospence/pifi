import { createHash } from "node:crypto";
import {
  AGENT_FRAME_MAX_BYTES,
  type AgentInbox,
  type AgentMessage,
  AgentReceiptPeekRequest,
  AgentRequestFrame,
  type AgentResultFrame,
  type AgentToolPolicyWait,
  CreateAgentTask,
  type ErrorBody,
  HostPolicyBoundary,
  HostToolPolicyContext,
  LOCAL_SHELL_GATE_FEATURE,
  OverseerAction,
  type Overview,
  PiFiError,
  PolicyEvaluation,
  ReadAgentInbox,
  ReadAgentPeers,
  ReadAgentSession,
  ReadOverview,
  ReadTime,
  SendAgentMessage,
  type Session,
  SpawnAgentSession,
  StopAgentSession,
  type TimeReport,
  titleFrom,
} from "@pifi/protocol";
import { z } from "zod";
import { parse } from "../http.js";
import type { PolicyOwner } from "../policies/contracts.js";
import { LIVE_RUNTIMES } from "../sessions/service.js";
import type { Store } from "../store.js";
import { createTask } from "../tasks/service.js";
import { expectedArrival, isSlept } from "./messages.js";
import { peersFor } from "./peers.js";
import { canReachSession } from "./reach.js";
import type { SessionSubscriptionInput } from "./session-outcomes.js";
import { readSessionExcerpt } from "./session-read.js";
import { assertMayStart } from "./spawn.js";

type ToolMethod =
  | "task.create"
  | "session.spawn"
  | "session.stop"
  | "message.send"
  | "inbox.read"
  | "peers.read"
  | "session.read"
  | "overview.read"
  | "time.read"
  | "overseer.act";

/** What each kind of session may call. The Desk acts on PiFi only; workers never on all of it. */
const WORKER_METHODS = new Set<ToolMethod>([
  "task.create",
  "session.spawn",
  "session.stop",
  "message.send",
  "inbox.read",
  "peers.read",
  "session.read",
]);
const OVERSEER_METHODS = new Set<ToolMethod>([
  "inbox.read",
  "overview.read",
  "time.read",
  "session.read",
  "overseer.act",
]);

/** The Desk's reads and actions, supplied by the coordinator (they need more than the store). */
export interface OverseerHandlers {
  check(args: OverseerAction): void;
  overview(args: ReadOverview): Overview;
  time(args: ReadTime): TimeReport;
  act(caller: Session, toolCallId: string, args: OverseerAction): unknown;
}
type StoredResult = { ok: true; result: unknown } | { ok: false; error: ErrorBody };

/** All methods are synchronous and join the AgentService receipt transaction. */
export interface AgentMessages {
  /** Validate/persist trusted human and causal IDs; never accept model-supplied ancestry. */
  recordContext(sessionId: string, context: AgentRequestFrame["context"]): void;
  send(
    callerSessionId: string,
    args: SendAgentMessage,
    opts?: { awaited?: boolean; inline?: "starter" | "started" },
  ): AgentMessage;
  /** The chain and depth of the message the session is acting on (depth -1: none). */
  causalFor(sessionId: string): { chainId: string | null; depth: number };
  /** Enforce the 120 KiB page limit and mark returned rows read atomically. */
  readInbox(
    callerSessionId: string,
    args: ReadAgentInbox,
    opts?: { unreadOnly?: boolean },
  ): AgentInbox;
  /** Wake delivery only; must not wait for the recipient or launch/resume it. */
  wake(): void;
}

/** Broker-only A.1 input. Identity is supplied by the authenticated frame, not args. */
const BindingArgs = z
  .object({
    version: z.literal(1),
    sessionFile: z.string().min(1).nullable(),
    mode: z.enum(["rpc", "terminal"]),
    capabilities: z
      .object({
        agentTools: z.boolean(),
        messageDelivery: z.boolean(),
        editorDraftGuard: z.boolean(),
        toolPolicy: z.boolean(),
      })
      .strict(),
    policyRequired: z.boolean(),
    // Legacy unprotected hosts remain readable; protected bindings must supply this proof.
    controllerEpoch: z.string().min(1).max(200).optional(),
    policyBoundary: HostPolicyBoundary.optional(),
    /** A Pi with local tool permissions (`pifi run`; named for enrolment): agent tools, never policies. */
    enrolled: z.literal(true).optional(),
  })
  .strict();

type BoundBridge = NonNullable<Session["bridge"]> & { nativeSessionId: string };

export interface AgentCallContext {
  caller: Session;
  target: Session | null;
  controlMode: "human" | "automation";
  controlRevision: number;
  targetControlMode: "human" | "automation" | null;
  targetControlRevision: number | null;
}

export interface AgentServiceOptions {
  store: Store;
  messages?: AgentMessages;
  scheduleDispatch(): void;
  /** Current authenticated host/welcome intersection; absent means legacy/unsupported. */
  negotiatedFeatures?: (hostId: string) => ReadonlySet<string>;
  /** Current launch scope/limits may strengthen, never weaken, the host's required latch. */
  launchRequirement?: (caller: Session) => { required: boolean };
  publicUrl?: () => string;
  /** Synchronous trusted-host attestation; joins the broker bind transaction. */
  bindPolicyBoundary?: (owner: PolicyOwner, boundary: HostPolicyBoundary) => void;
  /** Cancel decisions for an obsolete binding, including on a native branch switch. */
  onUnbind?: (sessionId: string, runtimeId: string) => void;
  /** Immediate verdict only: ASK never suspends a mutation or completes a tool receipt. */
  authorize?: (context: AgentCallContext, frame: AgentRequestFrame) => Promise<PolicyEvaluation>;
  /** Read-only final ALLOW/freshness fence; runs synchronously in the action savepoint. */
  assertAuthorization?: (context: AgentCallContext, frame: AgentRequestFrame) => void;
  /** Must enforce decision ownership by caller/native/runtime for status and cancel. */
  overseer?: OverseerHandlers;
  /** `pifi_start_session`; synchronous, inside the receipt transaction. */
  spawn?: (
    caller: Session,
    args: SpawnAgentSession,
    causal: { chainId: string | null; depth: number },
    toolCallId: string,
  ) => unknown;
  /** `pifi_stop_session`: interrupt or close a session the caller started. */
  stopStarted?: (caller: Session, args: StopAgentSession) => unknown;
  /** Reply return for awaited messages. */
  replyReturn?: {
    /** The host is connected and returns replies. */
    supported(hostId: string): boolean;
    /** The host is connected (an offline host's support is unknown until it is back). */
    connected(hostId: string): boolean;
    subscribe(input: SessionSubscriptionInput): string;
  };
  policyRequest?: (
    context: AgentCallContext,
    frame: AgentRequestFrame,
    hostPolicyContext?: HostToolPolicyContext,
  ) => Promise<unknown>;
}

const TOOL_METHODS = new Set<string>([...WORKER_METHODS, ...OVERSEER_METHODS]);
const TRANSIENT_ERRORS = new Set([
  "internal",
  "timeout",
  "host_unreachable",
  "rate_limited",
  "stale_control",
]);

/** Canonical JSON: argument object key order is not part of an invocation's identity. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function errorOf(error: unknown): PiFiError {
  if (error instanceof PiFiError) return error;
  if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) {
    return new PiFiError("timeout", "Agent request was canceled or timed out");
  }
  return new PiFiError("internal", "Agent request failed");
}

/** Authenticated host-only entry point. This is deliberately not a device/API endpoint. */
export class AgentService {
  private readonly bindings = new Map<
    string,
    {
      nativeSessionId: string;
      runtimeId: string;
      controllerEpoch?: string;
      agentTools: boolean;
      enrolled: boolean;
      localShellGate: boolean;
      /** An enrolled Pi's boundary refused at bind (it was not placed yet); retried per call. */
      offeredBoundary?: HostPolicyBoundary;
    }
  >();
  private readonly store: Store;

  constructor(private readonly options: AgentServiceOptions) {
    this.store = options.store;
  }

  async handle(
    authenticatedHostId: string,
    input: AgentRequestFrame,
    hostPolicyContext?: HostToolPolicyContext,
  ): Promise<AgentResultFrame> {
    const receivedAt = this.store.now().getTime();
    const envelope = {
      type: "agent.result" as const,
      requestId: input.requestId,
      runtimeId: input.runtimeId,
    };
    try {
      // Measure the original JSON, before Zod strips any unknown keys.
      const json = JSON.stringify(input);
      if (Buffer.byteLength(json) > AGENT_FRAME_MAX_BYTES) {
        throw new PiFiError("invalid_request", "Agent request exceeds 128 KiB");
      }
      const frame = parse(AgentRequestFrame, JSON.parse(json));
      if (frame.receiptReplay !== undefined && !TOOL_METHODS.has(frame.method)) {
        throw new PiFiError("invalid_request", "Receipt replay is restricted to agent tools");
      }
      if ((frame.method === "policy.evaluate") !== (hostPolicyContext !== undefined)) {
        throw new PiFiError(
          "forbidden",
          "Host policy context is required only for policy.evaluate",
        );
      }
      const trustedContext =
        hostPolicyContext === undefined
          ? undefined
          : parse(HostToolPolicyContext, hostPolicyContext);
      // Count the enriched wire envelope too; only parsed values enter this object.
      if (
        trustedContext !== undefined &&
        Buffer.byteLength(JSON.stringify({ ...frame, policyContext: trustedContext })) >
          AGENT_FRAME_MAX_BYTES
      ) {
        throw new PiFiError("invalid_request", "Agent request exceeds 128 KiB");
      }
      const caller = this.ownedCaller(authenticatedHostId, frame.sessionId);
      if (frame.method === "session.bind") {
        return { ...envelope, ok: true, result: this.store.tx(() => this.bind(caller, frame)) };
      }
      this.boundCaller(caller, frame);
      if (
        trustedContext?.localShellGate &&
        (!this.bindings.get(caller.id)?.localShellGate ||
          !this.options.negotiatedFeatures?.(authenticatedHostId).has(LOCAL_SHELL_GATE_FEATURE))
      ) {
        throw new PiFiError("forbidden", "Local shell gate evidence was not negotiated.");
      }
      if (!TOOL_METHODS.has(frame.method) && frame.method !== "receipt.peek") {
        if (!this.options.negotiatedFeatures?.(authenticatedHostId).has("policies.v1")) {
          throw new PiFiError("unsupported_capability", "Agent policies were not negotiated");
        }
        const context = this.callContext(caller, null);
        if (!this.options.policyRequest) {
          throw new PiFiError("unsupported_capability", "Agent policies are not installed");
        }
        return {
          ...envelope,
          ok: true,
          result: await this.options.policyRequest(context, frame, trustedContext),
        };
      }
      if (!this.bindings.get(caller.id)?.agentTools) {
        throw new PiFiError("unsupported_capability", "Bridge agent tools are unavailable");
      }
      if (!frame.toolCallId) {
        throw new PiFiError("invalid_request", "Agent tools require toolCallId");
      }
      if (frame.method !== "receipt.peek") {
        const allowed = caller.role === "overseer" ? OVERSEER_METHODS : WORKER_METHODS;
        if (!allowed.has(frame.method as ToolMethod)) {
          throw new PiFiError("forbidden", "This method is not available to this session");
        }
      }
      if (frame.method === "receipt.peek") {
        const peek = parse(AgentReceiptPeekRequest, frame.args);
        const { hash } = this.normalizedArguments(peek.method, peek.args);
        const receipt = this.receipt({ ...frame, method: peek.method }, hash);
        return {
          ...envelope,
          ok: true,
          result: receipt ? { found: true, requestHash: hash } : { found: false },
        };
      }
      if (frame.deadlineAt === undefined) {
        throw new PiFiError("invalid_request", "Agent tools require deadlineAt");
      }
      // This request's budget is fixed at ingress, including across an authorization await.
      const deadline = Math.min(Date.parse(frame.deadlineAt), receivedAt + 30_000);
      const method = frame.method as ToolMethod;
      const { args, argumentError, hash } = this.normalizedArguments(method, frame.args);
      if (frame.receiptReplay !== undefined) {
        // This marker can only narrow access to a past result, never authorize new work.
        if (frame.receiptReplay.requestHash !== hash) this.unavailableReceipt();
        const recorded = this.receipt(frame, hash, true);
        if (!recorded) this.unavailableReceipt();
        return { ...envelope, ...recorded };
      }
      const replay = this.receipt(frame, hash);
      if (replay) return { ...envelope, ...replay };
      this.assertDeadline(deadline);
      if (argumentError) {
        return {
          ...envelope,
          ...this.finish(frame, hash, deadline, () => {
            throw argumentError;
          }),
        };
      }
      const normalizedFrame = { ...frame, args };
      this.repinOfferedBoundary(caller, frame);
      let authorizedKey: string;
      try {
        const context = this.callContext(caller, this.target(method, caller, args));
        authorizedKey = this.contextKey(context);
        if (this.options.authorize) {
          const evaluation = parse(
            PolicyEvaluation,
            await this.options.authorize(context, normalizedFrame),
          );
          this.assertDeadline(deadline);
          if (evaluation.verdict === "DENY") {
            throw new PiFiError("forbidden", evaluation.reason);
          }
          if (evaluation.verdict === "ASK") {
            const wait: AgentToolPolicyWait = {
              type: "policy.required",
              decisionId: evaluation.decisionId,
              interactionId: evaluation.interactionId,
              interactionUrl: evaluation.interactionUrl,
            };
            return { ...envelope, ok: true, result: wait };
          }
        }
      } catch (error) {
        return {
          ...envelope,
          ...this.finish(frame, hash, deadline, () => {
            throw error;
          }),
        };
      }
      return {
        ...envelope,
        ...this.finish(frame, hash, deadline, () => {
          // Never hold SQLite open during authorization. Revalidate after await.
          const current = this.ownedCaller(authenticatedHostId, frame.sessionId);
          this.boundCaller(current, frame);
          const next = this.callContext(current, this.target(method, current, args));
          if (authorizedKey !== this.contextKey(next)) {
            throw new PiFiError(
              "stale_control",
              "Agent request context changed; retry authorization",
            );
          }
          this.options.assertAuthorization?.(next, normalizedFrame);
          this.options.messages?.recordContext(current.id, frame.context);
          return this.execute(method, current, frame.toolCallId!, args);
        }),
      };
    } catch (error) {
      return { ...envelope, ok: false, error: errorOf(error).toBody() };
    }
  }

  private ownedCaller(hostId: string, sessionId: string): Session {
    const host = this.store.hosts.require(hostId);
    if (host.revokedAt) throw new PiFiError("forbidden", "Host has been revoked");
    const caller = this.store.sessions.require(sessionId);
    if (caller.hostId !== hostId)
      throw new PiFiError("forbidden", "Session belongs to another host");
    if (caller.readOnly || caller.archivedAt) {
      throw new PiFiError("forbidden", "Agent tools require a writable, nonarchived session");
    }
    if (!LIVE_RUNTIMES.includes(caller.runtime)) {
      throw new PiFiError("conflict", "Agent caller is not live");
    }
    return caller;
  }

  private bind(caller: Session, frame: AgentRequestFrame): unknown {
    if (frame.toolCallId) {
      throw new PiFiError("invalid_request", "Session binding is broker-only, not an agent tool");
    }
    const args = parse(BindingArgs, frame.args);
    const negotiated = this.options.negotiatedFeatures?.(caller.hostId) ?? new Set<string>();
    if (!negotiated.has("agentRequests.v1")) {
      throw new PiFiError("unsupported_capability", "Agent requests were not negotiated");
    }
    const capabilities = args.capabilities;
    const enrolled = args.enrolled === true;
    if (enrolled && args.policyRequired) {
      throw new PiFiError("invalid_request", "An enrolled binding cannot carry policy enforcement");
    }
    const host = this.store.hosts.require(caller.hostId);
    // A Pi the user started is theirs: policies never apply to it, so rules never require them.
    const currentRequirement = enrolled ? undefined : this.options.launchRequirement?.(caller);
    const policyRequired = args.policyRequired || (currentRequirement?.required ?? false);
    const policyEnabled =
      !enrolled &&
      negotiated.has("policies.v1") &&
      host.capabilities?.agentRequests === true &&
      host.capabilities.policies === true &&
      capabilities.toolPolicy &&
      args.policyBoundary !== undefined &&
      this.options.bindPolicyBoundary !== undefined;
    if (policyRequired && !policyEnabled)
      throw new PiFiError("unsupported_capability", "Required policy enforcement is unavailable.");
    if (
      (policyEnabled || policyRequired || caller.bridge?.controllerEpoch) &&
      !args.controllerEpoch
    )
      throw new PiFiError(
        "invalid_request",
        "Protected session binding requires a host controller epoch.",
      );
    const owner = {
      authenticatedHostId: caller.hostId,
      sessionId: caller.id,
      nativeSessionId: frame.nativeSessionId,
      runtimeId: frame.runtimeId,
    };
    let offered: HostPolicyBoundary | undefined;
    if (policyEnabled) {
      this.options.bindPolicyBoundary!(owner, args.policyBoundary!);
    } else if (enrolled && args.policyBoundary && this.options.bindPolicyBoundary) {
      // An enrolled Pi pins its boundary only for `request`-phase checks of its agent tools. One
      // that cannot be verified yet still binds, and its tool calls retry the pin: a Pi started
      // in a new worktree binds before its session moves there from the main checkout.
      try {
        this.options.bindPolicyBoundary(owner, args.policyBoundary);
      } catch {
        offered = args.policyBoundary;
      }
    }
    const features =
      policyEnabled ||
      capabilities.agentTools ||
      (capabilities.messageDelivery && capabilities.editorDraftGuard)
        ? ["agentRequests.v1"]
        : [];
    if (policyEnabled) features.push("policies.v1");
    const localShellGate = policyEnabled && negotiated.has(LOCAL_SHELL_GATE_FEATURE);
    if (localShellGate) features.push(LOCAL_SHELL_GATE_FEATURE);
    const bridge: BoundBridge = {
      version: 1,
      runtimeId: frame.runtimeId,
      nativeSessionId: frame.nativeSessionId,
      ...(args.controllerEpoch === undefined ? {} : { controllerEpoch: args.controllerEpoch }),
      agentTools: false,
      messageDelivery: false,
      policyState: "initializing",
      policyPhases: [],
    };
    // A missing file is not a missing native identity. Never retain another native session's file.
    const nativeHandle =
      args.sessionFile !== null
        ? { sessionId: frame.nativeSessionId, sessionFile: args.sessionFile }
        : caller.nativeHandle?.sessionId === frame.nativeSessionId
          ? caller.nativeHandle
          : null;
    this.options.messages?.recordContext(caller.id, frame.context);
    const previous = this.bindings.get(caller.id);
    const obsolete =
      previous ??
      (caller.bridge
        ? {
            runtimeId: caller.bridge.runtimeId,
            nativeSessionId: (caller.bridge as BoundBridge).nativeSessionId,
            controllerEpoch: caller.bridge.controllerEpoch,
          }
        : undefined);
    if (
      obsolete &&
      (obsolete.runtimeId !== frame.runtimeId ||
        obsolete.nativeSessionId !== frame.nativeSessionId ||
        obsolete.controllerEpoch !== args.controllerEpoch)
    ) {
      this.store.afterCommit(() => this.options.onUnbind?.(caller.id, obsolete.runtimeId));
    }
    // The host must still configure the bridge and await its receipt before reporting active.
    this.store.putSession({
      ...caller,
      nativeHandle,
      bridge,
    });
    this.bindings.set(caller.id, {
      nativeSessionId: frame.nativeSessionId,
      runtimeId: frame.runtimeId,
      controllerEpoch: args.controllerEpoch,
      agentTools: capabilities.agentTools,
      enrolled,
      localShellGate,
      ...(offered ? { offeredBoundary: offered } : {}),
    });
    return {
      version: 1,
      sessionId: caller.id,
      runtimeId: frame.runtimeId,
      nativeSessionId: frame.nativeSessionId,
      features,
      policyRequired,
      sessionUrl:
        policyEnabled && this.options.publicUrl
          ? `${this.options.publicUrl().replace(/\/+$/, "")}/code/${encodeURIComponent(caller.id)}`
          : null,
    };
  }

  /** Pin a boundary an enrolled bind offered before its session was placed in its workspace. */
  private repinOfferedBoundary(caller: Session, frame: AgentRequestFrame): void {
    const binding = this.bindings.get(caller.id);
    const offered = binding?.offeredBoundary;
    if (!binding || !offered || !this.options.bindPolicyBoundary) return;
    const owner = {
      authenticatedHostId: caller.hostId,
      sessionId: caller.id,
      nativeSessionId: frame.nativeSessionId,
      runtimeId: frame.runtimeId,
    };
    try {
      this.store.tx(() => this.options.bindPolicyBoundary!(owner, offered));
      delete binding.offeredBoundary;
    } catch {
      // still unplaced or outside its workspace: the call reports the boundary
    }
  }

  private matchesBinding(caller: Session, nativeSessionId: string, runtimeId: string): boolean {
    const binding = this.bindings.get(caller.id);
    return (
      !!binding &&
      binding.nativeSessionId === nativeSessionId &&
      binding.runtimeId === runtimeId &&
      binding.controllerEpoch === caller.bridge?.controllerEpoch &&
      (caller.bridge as BoundBridge | undefined)?.nativeSessionId === nativeSessionId &&
      (caller.nativeHandle === null || caller.nativeHandle.sessionId === nativeSessionId) &&
      caller.bridge?.runtimeId === runtimeId
    );
  }

  hasEnrolledRequestBinding(caller: Session): boolean {
    const binding = this.bindings.get(caller.id);
    const features = this.options.negotiatedFeatures?.(caller.hostId);
    return (
      !!binding?.enrolled &&
      binding.agentTools &&
      !!features?.has("agentRequests.v1") &&
      features.has("policies.v1") &&
      this.matchesBinding(caller, binding.nativeSessionId, binding.runtimeId)
    );
  }

  private boundCaller(caller: Session, frame: AgentRequestFrame): void {
    if (!this.matchesBinding(caller, frame.nativeSessionId, frame.runtimeId)) {
      throw new PiFiError(
        "stale_control",
        "Agent session binding is missing or obsolete; bind again",
      );
    }
  }

  private arguments(method: ToolMethod, args: unknown): unknown {
    switch (method) {
      case "task.create":
        return parse(CreateAgentTask, args);
      case "session.spawn":
        return parse(SpawnAgentSession, args);
      case "session.stop":
        return parse(StopAgentSession, args);
      case "message.send":
        return parse(SendAgentMessage, args);
      case "inbox.read":
        return parse(ReadAgentInbox, args);
      case "peers.read":
        return parse(ReadAgentPeers, args);
      case "session.read":
        return parse(ReadAgentSession, args);
      case "overview.read":
        return parse(ReadOverview, args);
      case "time.read":
        return parse(ReadTime, args);
      case "overseer.act":
        return parse(OverseerAction, args);
    }
  }

  /** Keep defaults and permanent validation-error identity identical for all receipt paths. */
  private normalizedArguments(method: ToolMethod, input: unknown) {
    let args = input;
    let argumentError: PiFiError | undefined;
    try {
      args = this.arguments(method, input);
    } catch (error) {
      argumentError = errorOf(error);
    }
    return {
      args,
      argumentError,
      hash: createHash("sha256").update(canonical(args)).digest("hex"),
    };
  }

  private target(method: ToolMethod, caller: Session, args: unknown): Session | null {
    if (method === "peers.read" && !caller.projectId) {
      throw new PiFiError("invalid_request", "Start this session in a project to see its peers.");
    }
    if (method === "overseer.act") {
      if (!this.options.overseer) {
        throw new PiFiError("unsupported_capability", "Ask PiFi is not installed");
      }
      this.options.overseer.check(args as OverseerAction);
      return null;
    }
    if (method === "session.read") {
      const { sessionId } = args as ReadAgentSession;
      if (sessionId === caller.id) {
        throw new PiFiError("invalid_request", "Your own transcript is already in your context.");
      }
      const target = this.store.sessions.require(sessionId);
      if (target.role === "overseer") {
        throw new PiFiError("invalid_request", "Ask PiFi's own sessions cannot be read");
      }
      if (caller.role === "overseer") return target;
      if (!canReachSession(this.store, caller, target)) {
        throw new PiFiError(
          "invalid_request",
          "Sessions can read only sessions in the same project, the session that started them, sessions they started, and sessions the user named by id",
        );
      }
      return target;
    }
    if (method !== "message.send") return null;
    const { sessionId } = args as SendAgentMessage;
    if (sessionId === caller.id) {
      throw new PiFiError(
        "invalid_request",
        "Use your current session directly instead of sending to yourself.",
      );
    }
    const target = this.store.sessions.require(sessionId);
    if (!canReachSession(this.store, caller, target)) {
      throw new PiFiError(
        "invalid_request",
        "Agent messages go to sessions in the same project, the session that started you, sessions you started, and sessions the user named by id",
      );
    }
    if (
      target.readOnly ||
      target.archivedAt ||
      (!LIVE_RUNTIMES.includes(target.runtime) && !target.nativeHandle)
    ) {
      throw new PiFiError(
        "invalid_request",
        "Message target must be writable, nonarchived and live or resumable",
      );
    }
    return target;
  }

  private callContext(caller: Session, target: Session | null): AgentCallContext {
    const run = this.store.runForSession(caller);
    const targetRun = target ? this.store.runForSession(target) : undefined;
    return {
      caller,
      target,
      controlMode: run?.controlMode ?? "human",
      controlRevision: run?.controlRevision ?? 1,
      targetControlMode: target ? (targetRun?.controlMode ?? "human") : null,
      targetControlRevision: target ? (targetRun?.controlRevision ?? 1) : null,
    };
  }

  private contextKey(context: AgentCallContext): string {
    const identity = (session: Session | null) =>
      session && [
        session.id,
        session.hostId,
        session.projectId,
        session.taskId,
        session.runId,
        this.store.runForSession(session)?.id ?? null,
        session.cwd,
        // The bridge owns actor identity; file discovery/path changes are only metadata.
        session.bridge?.nativeSessionId ?? null,
        session.bridge?.runtimeId ?? null,
        session.bridge?.controllerEpoch ?? null,
        session.profileSnapshot,
        session.taskId ? (this.store.tasks.get(session.taskId)?.parentTaskId ?? null) : null,
      ];
    return canonical([
      identity(context.caller),
      identity(context.target),
      context.controlMode,
      context.controlRevision,
      context.targetControlMode,
      context.targetControlRevision,
    ]);
  }

  private unavailableReceipt(): never {
    throw new PiFiError(
      "conflict",
      "The recorded tool result is no longer available; no action was executed.",
    );
  }

  private receipt(
    frame: AgentRequestFrame,
    hash: string,
    replayOnly = false,
  ): StoredResult | undefined {
    const row = this.store.st
      .get(`SELECT request_hash, result_json FROM agent_call_receipts
      WHERE caller_session_id = ? AND native_session_id = ? AND tool_call_id = ? AND method = ?`)
      .get(frame.sessionId, frame.nativeSessionId, frame.toolCallId!, frame.method) as
      | { request_hash: string; result_json: string }
      | undefined;
    if (!row) {
      if (replayOnly) this.unavailableReceipt();
      return undefined;
    }
    if (row.request_hash !== hash) {
      if (replayOnly) this.unavailableReceipt();
      throw new PiFiError("conflict", "Agent call identity was reused with different arguments");
    }
    return JSON.parse(row.result_json) as StoredResult;
  }

  private assertDeadline(deadline: number): void {
    if (!Number.isFinite(deadline) || this.store.now().getTime() >= deadline) {
      throw new PiFiError("timeout", "Agent request deadline expired");
    }
  }

  private finish(
    frame: AgentRequestFrame,
    hash: string,
    deadline: number,
    action: () => unknown,
  ): StoredResult {
    return this.store.tx(() => {
      const replay = this.receipt(frame, hash);
      if (replay) return replay;
      const attempt = this.store.savepoint(() => {
        this.assertDeadline(deadline);
        return action();
      });
      let result: StoredResult;
      if (attempt.ok) result = { ok: true, result: attempt.value };
      else {
        const error = errorOf(attempt.error);
        result = { ok: false, error: error.toBody() };
        if (TRANSIENT_ERRORS.has(error.code)) return result;
      }
      this.store.st
        .get(`INSERT INTO agent_call_receipts
        (caller_session_id, native_session_id, tool_call_id, method, request_hash, result_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(
          frame.sessionId,
          frame.nativeSessionId,
          frame.toolCallId!,
          frame.method,
          hash,
          JSON.stringify(result),
          this.store.nowIso(),
        );
      return result;
    });
  }

  private execute(method: ToolMethod, caller: Session, toolCallId: string, args: unknown): unknown {
    if (method === "peers.read") return peersFor(this.store, caller, args as ReadAgentPeers);
    if (method === "session.spawn") {
      if (!this.options.spawn || !this.options.messages) {
        throw new PiFiError("unsupported_capability", "Starting sessions is not installed");
      }
      return this.options.spawn(
        caller,
        args as SpawnAgentSession,
        this.options.messages.causalFor(caller.id),
        toolCallId,
      );
    }
    if (method === "overview.read" || method === "time.read" || method === "overseer.act") {
      if (!this.options.overseer) {
        throw new PiFiError("unsupported_capability", "Ask PiFi is not installed");
      }
      if (method === "overview.read") return this.options.overseer.overview(args as ReadOverview);
      if (method === "time.read") return this.options.overseer.time(args as ReadTime);
      return this.options.overseer.act(caller, toolCallId, args as OverseerAction);
    }
    if (method === "session.stop") {
      if (!this.options.stopStarted) {
        throw new PiFiError("unsupported_capability", "Stopping sessions is not installed");
      }
      return this.options.stopStarted(caller, args as StopAgentSession);
    }
    if (method === "session.read") {
      const { sessionId } = args as ReadAgentSession;
      return readSessionExcerpt(this.store, this.store.sessions.require(sessionId), {
        limit: (args as ReadAgentSession).limit,
        query: (args as ReadAgentSession).query,
      });
    }
    if (method === "task.create") {
      if (!caller.projectId) {
        throw new PiFiError(
          "invalid_request",
          "Start this session in a project before creating a task.",
        );
      }
      // Its session counts as started by the caller: the same depth, caps, budget and rules.
      assertMayStart(this.store, caller, "create tasks");
      const input = args as CreateAgentTask;
      const parentTaskId = input.parentTaskId === undefined ? caller.taskId : input.parentTaskId;
      const task = createTask(
        { store: this.store },
        {
          projectId: caller.projectId,
          title: titleFrom(input.objective),
          objective: input.objective,
          acceptanceCriteria: input.acceptance,
          dependencies: input.dependencies,
          parentTaskId,
          state: "ready",
          policy: { hostId: input.hostId, profileId: input.profileId },
        },
        { kind: "manual" },
        { sessionId: caller.id, toolCallId },
      );
      if (input.notifyOnFinish) {
        this.store.st
          .get(`INSERT INTO task_subscriptions
          (child_task_id, subscriber_session_id, parent_task_id, created_at) VALUES (?, ?, ?, ?)`)
          .run(task.id, caller.id, parentTaskId, this.store.nowIso());
      }
      this.store.afterCommit(() => this.options.scheduleDispatch());
      return { task };
    }
    if (!this.options.messages) {
      throw new PiFiError("unsupported_capability", "Agent messages are not installed");
    }
    if (method === "inbox.read") {
      const page = args as ReadAgentInbox;
      // Without a cursor the tool returns what the session has not read yet.
      return this.options.messages.readInbox(caller.id, page, {
        unreadOnly: page.after === undefined,
      });
    }
    const input = args as SendAgentMessage;
    const target = this.store.sessions.require(input.sessionId);
    const own = target.startedBy?.kind === "session" && target.startedBy.sessionId === caller.id;
    const supported = this.options.replyReturn?.supported(target.hostId) === true;
    if (input.awaitReply === true && !supported) {
      // Transient, so the receipt is not stored: the same call works once the host is back.
      if (this.options.replyReturn && !this.options.replyReturn.connected(target.hostId)) {
        throw new PiFiError(
          "host_unreachable",
          "The recipient's host is offline, so no reply can be awaited now. Try again later, or send without awaitReply (it is delivered when the host is back).",
        );
      }
      throw new PiFiError(
        "unsupported_capability",
        "The recipient's host cannot return replies yet; update its PiFi.",
      );
    }
    // A slept session wakes for a message that starts a turn, and an awaited one always does.
    const live = (LIVE_RUNTIMES as readonly string[]).includes(target.runtime) || isSlept(target);
    if (input.awaitReply === true && !live) {
      throw new PiFiError(
        "invalid_request",
        `The recipient is ${target.runtime}, so no reply can be awaited. Send without awaitReply (it is delivered when the session is resumed), or ask the user to resume it.`,
      );
    }
    const awaited = supported && live && (input.awaitReply ?? own);
    // Between a session and the one that started it, the body goes in whole.
    const inline = own
      ? ("starter" as const)
      : caller.startedBy?.kind === "session" && caller.startedBy.sessionId === target.id
        ? ("started" as const)
        : undefined;
    const message = this.options.messages.send(caller.id, input, {
      awaited,
      ...(inline ? { inline } : {}),
    });
    if (awaited) {
      this.options.replyReturn!.subscribe({
        sessionId: target.id,
        subscriber: { kind: "session", sessionId: caller.id },
        trigger: "message",
        messageId: message.id,
        chainId: message.chainId,
        depth: message.depth,
      });
    }
    this.store.afterCommit(() => this.options.messages!.wake());
    const wake = inline || awaited ? "always" : "warm";
    return {
      message,
      replyReturns: awaited,
      recipientRuntime: target.runtime,
      ...expectedArrival(target, wake, this.store.now().getTime()),
    };
  }
}
