import {
  type AgentRequestFrame,
  HostPolicySampleResult,
  LOCAL_SHELL_GATE_FEATURE,
  PiFiError,
  PolicyCancelRequest,
  PolicyStatusRequest,
} from "@pifi/protocol";
import type { FastifyInstance } from "fastify";
import { createMessageDeliveryTransport, MessageService } from "./agents/messages.js";
import { AgentService } from "./agents/service.js";
import { SessionOutcomeService, subscribeToSession } from "./agents/session-outcomes.js";
import { spawnSession, stopStartedSession } from "./agents/spawn.js";
import { NotificationReconciler } from "./attention/notifications.js";
import { Scheduler } from "./automations/scheduler.js";
import { AutomationService } from "./automations/service.js";
import { AutomationEngine } from "./automations/work/engine.js";
import { CacheAlertService } from "./cache-alerts.js";
import { CheckoutProvisionService } from "./checkout-provision.js";
import { ConfigService } from "./config/service.js";
import type { CoordinatorContext } from "./context.js";
import { DecisionService } from "./decisions/service.js";
import { GitHubService } from "./github.js";
import { parse } from "./http.js";
import { IssueWorkService } from "./issue-work.js";
import { OverlapService } from "./overlaps.js";
import { checkOverseerTarget, overseerAct } from "./overseer/act.js";
import { buildOverview } from "./overseer/overview.js";
import { OverseerService } from "./overseer/service.js";
import { buildTime } from "./overseer/time.js";
import type { PolicyOwner } from "./policies/contracts.js";
import { policyFamily } from "./policies/launch.js";
import { PolicyService, type PolicyServiceOptions } from "./policies/service.js";
import { ProjectCatalog, type RepositoryProvider } from "./project-catalog.js";
import { type PushSender, PushService } from "./push.js";
import { RepositoryIssuesService } from "./repository-issues.js";
import { registerAutomationRoutes } from "./routes/automations.js";
import { registerDecisionRoutes } from "./routes/decisions.js";
import { registerFamilyRoutes } from "./routes/families.js";
import { registerIssueRoutes } from "./routes/issues.js";
import { registerOverlapRoutes } from "./routes/overlaps.js";
import { registerOverseerRoutes } from "./routes/overseer.js";
import { registerPolicyRoutes } from "./routes/policies.js";
import { registerPushRoutes } from "./routes/push.js";
import { registerTaskRoutes } from "./routes/tasks.js";
import { ScopeSourceService } from "./scope-sources.js";
import type { BuiltinServices } from "./services.js";
import { SessionSleepService } from "./session-sleep.js";
import { resumeSession } from "./sessions/control.js";
import { requireConnected } from "./sessions/service.js";
import {
  DEFAULT_DISPATCHER_OPTIONS,
  Dispatcher,
  type DispatcherOptions,
} from "./tasks/dispatcher.js";
import { RunsService } from "./tasks/runs.js";
import { WorkspaceLifecycleService } from "./workspace-lifecycle.js";

export interface BuiltinOptions {
  /** Push delivery (default: web-push with the stored VAPID keys). */
  pushSender?: PushSender;
  dispatcher?: Partial<DispatcherOptions>;
  /** Scheduler tick (default 15 s; 0 disables the timer). */
  schedulerTickMs?: number;
  /** Automation items engine tick (default 1 min; 0 disables the timer). */
  automationEngineTickMs?: number;
  /** `checks.run` timeout (default 2 h). */
  checksTimeoutMs?: number;
  /** @deprecated Old test callers may still pass this; project folders are not scanned. */
  projectScanIntervalMs?: number;
  repositoryProvider?: RepositoryProvider;
  /** Prompt-cache alert tick (default 15 s; 0 disables the timer). */
  cacheAlertTickMs?: number;
  /** Worktree session and landed-removal tick (default 5 min; 0 disables the timer). */
  workspaceLifecycleTickMs?: number;
  /** Idle held session sleep tick (default 60 s; 0 disables the timer). */
  sessionSleepTickMs?: number;
  /** Scope source sync tick (default 2 min; 0 disables the timer). */
  scopeSyncTickMs?: number;
  /** Ask PiFi wake tick (default 60 s; 0 disables the timer). */
  overseerTickMs?: number;
  /** Wake Ask PiFi on events and the digest (default true; test stacks with real hosts turn it off). */
  overseerWakes?: boolean;
  /** Policy rule evaluator (default: a new two-worker pool owned by this coordinator). Tests share one. */
  policyEvaluator?: PolicyServiceOptions["evaluator"];
  /** `pifi.yaml` (docs/configuration.md): its path, and a fingerprint of its server settings at start. */
  configFile?: {
    path: string | null;
    serverHash: string | null;
    env?: Record<string, string | undefined>;
    /** How often the file is looked at (default 5 s; 0: only when told to). */
    pollMs?: number;
    /** How often what waits for a project, host or connection to appear is tried again (default 60 s). */
    retryMs?: number;
  };
}

/**
 * Tasks, dispatch, runs, automations, push and notification routing. Services and routes are
 * created with the coordinator; `start()` subscribes them and starts their timers.
 */
export function installBuiltins(
  app: FastifyInstance,
  ctx: CoordinatorContext,
  opts: BuiltinOptions = {},
): { services: BuiltinServices; start(): Promise<void>; stop(): Promise<void> } {
  const dispatcher = new Dispatcher(ctx, { ...DEFAULT_DISPATCHER_OPTIONS, ...opts.dispatcher });
  const messages = new MessageService(ctx.store, createMessageDeliveryTransport(ctx.hostHub), {
    // A message wakes a slept recipient; outside any request, so failures are only logged.
    wakeSession: async (sessionId) => {
      try {
        await resumeSession(ctx, ctx.store.sessions.require(sessionId));
        ctx.log.info({ sessionId }, "woke a slept session for a message");
      } catch (err) {
        ctx.log.warn({ err, sessionId }, "could not wake a slept session for a message");
        throw err;
      }
    },
  });
  const lifetime = new AbortController();
  const policies = new PolicyService({
    hasEnrolledRequestBinding: (session) => agents.hasEnrolledRequestBinding(session),
    store: ctx.store,
    evaluator: opts.policyEvaluator,
    get publicUrl() {
      return ctx.config.publicUrl;
    },
    reconcileInputAttention: (interaction) => ctx.hostHub.reconcileInputAttention(interaction),
    hostPolicyConnection: (hostId) => ({
      connected: ctx.hostHub.isConnected(hostId),
      features: ctx.hostHub.negotiatedFeatures(hostId),
    }),
    classifySample: async (request, { signal }) => {
      signal?.throwIfAborted();
      const session = ctx.store.sessions.require(request.sessionId);
      if (!ctx.hostHub.negotiatedFeatures(session.hostId).has("policies.v1")) {
        throw new PiFiError("unsupported_capability", "Host policies were not negotiated");
      }
      if (
        session.bridge?.policyState !== "active" ||
        !session.bridge.policyPhases.includes("tool_call") ||
        session.bridge.runtimeId !== request.runtimeId ||
        session.bridge.nativeSessionId !== request.nativeSessionId ||
        (session.nativeHandle !== null &&
          session.nativeHandle.sessionId !== request.nativeSessionId)
      ) {
        throw new PiFiError("stale_control", "The policy test runtime binding changed.");
      }
      const result = await ctx.hostHub.request(
        session.hostId,
        { type: "session.classifyPolicySample", ...request },
        { timeoutMs: 10_000 },
      );
      signal?.throwIfAborted();
      return parse(HostPolicySampleResult, result);
    },
  });
  const ownerOf = (hostId: string, frame: AgentRequestFrame): PolicyOwner => ({
    authenticatedHostId: hostId,
    sessionId: frame.sessionId,
    nativeSessionId: frame.nativeSessionId,
    runtimeId: frame.runtimeId,
  });
  const overseer = new OverseerService(ctx, {
    tickMs: opts.overseerTickMs ?? 60_000,
    wakes: opts.overseerWakes ?? true,
  });
  const agents = new AgentService({
    store: ctx.store,
    messages,
    overseer: {
      check: (args) => checkOverseerTarget(ctx, args),
      overview: (args) => buildOverview(ctx, args),
      time: (args) => buildTime(ctx, args),
      act: (caller, toolCallId, args) =>
        overseerAct(ctx, caller, toolCallId, args, (text) =>
          overseer.notify(caller.id, text, { type: "overseer.result", action: args.action }),
        ),
    },
    scheduleDispatch: () => dispatcher.schedule(),
    negotiatedFeatures: (hostId) => ctx.hostHub.negotiatedFeatures(hostId),
    publicUrl: () => ctx.config.publicUrl,
    launchRequirement: (caller) =>
      policies.launchRequirement({
        sessionId: caller.id,
        ...policyFamily(caller, (id) => ctx.store.sessions.get(id)),
        profileId: caller.profileSnapshot.id,
        continuation: ctx.store.runForSession(caller)?.limits ?? { enabled: false },
      }),
    bindPolicyBoundary: (owner, boundary) => policies.bindBoundary(owner, boundary),
    spawn: (caller, args, causal, toolCallId) =>
      spawnSession(ctx, caller, args, causal, toolCallId),
    stopStarted: (caller, args) => stopStartedSession(ctx, caller, args),
    replyReturn: {
      supported: (hostId) => ctx.hostHub.supportsSessionSpawn(hostId),
      connected: (hostId) => ctx.hostHub.isConnected(hostId),
      subscribe: (input) => subscribeToSession(ctx.store, input),
    },
    onUnbind: (sessionId, runtimeId) => policies.cancelForSession(sessionId, runtimeId),
    // ASK is a nonfinal tool reply. Only an explicit same-toolCallId retry may mutate;
    // policy.status/approval must never awaken a suspended request closure.
    authorize: ({ caller }, frame) =>
      policies.authorize({
        kind: "agent_request",
        owner: ownerOf(caller.hostId, frame),
        frame,
        signal: lifetime.signal,
      }),
    assertAuthorization: ({ caller }, frame) => {
      lifetime.signal.throwIfAborted();
      requireConnected(ctx, caller.hostId);
      policies.assertAuthorized({
        kind: "agent_request",
        owner: ownerOf(caller.hostId, frame),
        frame,
      });
    },
    policyRequest: async ({ caller }, frame, hostContext) => {
      const owner = ownerOf(caller.hostId, frame);
      switch (frame.method) {
        case "policy.evaluate":
          if (!hostContext) {
            throw new PiFiError("forbidden", "Host policy context is required");
          }
          return policies.authorize({
            kind: "tool",
            owner,
            frame,
            hostContext,
            signal: lifetime.signal,
          });
        case "policy.status":
          return policies.status(owner, parse(PolicyStatusRequest, frame.args), lifetime.signal);
        case "policy.cancel":
          return policies.cancel(owner, parse(PolicyCancelRequest, frame.args));
        default:
          throw new PiFiError("invalid_request", "Invalid policy request method");
      }
    },
  });
  ctx.hostHub.setAgentHandler((hostId, frame, hostContext) =>
    agents.handle(hostId, frame, hostContext),
  );
  const runs = new RunsService(ctx, { checksTimeoutMs: opts.checksTimeoutMs ?? 2 * 3_600_000 });
  const automations = new AutomationService(ctx);
  const scheduler = new Scheduler(ctx, automations, { tickMs: opts.schedulerTickMs ?? 15_000 });
  const automationEngine = new AutomationEngine(ctx, {
    tickMs: opts.automationEngineTickMs ?? 60_000,
  });
  const push = new PushService(ctx, opts.pushSender);
  const notifications = new NotificationReconciler(ctx, push);
  const catalog = new ProjectCatalog(ctx, opts.repositoryProvider);
  const cacheAlerts = new CacheAlertService(ctx, { tickMs: opts.cacheAlertTickMs ?? 15_000 });
  const github = new GitHubService(ctx);
  const workspaceLifecycle = new WorkspaceLifecycleService(ctx, {
    tickMs: opts.workspaceLifecycleTickMs ?? 300_000,
  });
  const sessionSleep = new SessionSleepService(ctx, {
    tickMs: opts.sessionSleepTickMs ?? 60_000,
  });
  const scopeSources = new ScopeSourceService(ctx, {
    tickMs: opts.scopeSyncTickMs ?? 120_000,
  });
  const services: BuiltinServices = {
    config: new ConfigService(ctx, {
      path: opts.configFile?.path ?? null,
      serverHash: opts.configFile?.serverHash ?? null,
      env: opts.configFile?.env ?? process.env,
      pollMs: opts.configFile?.pollMs,
      retryMs: opts.configFile?.retryMs,
    }),
    github,
    policies,
    agents,
    messages,
    overlaps: new OverlapService(ctx, messages),
    sessionOutcomes: new SessionOutcomeService(ctx, messages, {
      checksTimeoutMs: opts.checksTimeoutMs ?? 2 * 3_600_000,
    }),
    overseer,
    cacheAlerts,
    dispatcher,
    runs,
    automations,
    scheduler,
    automationEngine,
    decisions: new DecisionService(ctx),
    push,
    notifications,
    catalog,
    checkoutProvision: new CheckoutProvisionService(ctx),
    workspaceLifecycle,
    sessionSleep,
    scopeSources,
    issueWork: new IssueWorkService(ctx),
    repositoryIssues: new RepositoryIssuesService(ctx),
  };
  for (const [name, svc] of Object.entries(services)) ctx.services.set(name, svc);
  ctx.hostHub.setImportedCheckoutHandler((session) => {
    void services.checkoutProvision.adoptImported(session);
  });
  registerPolicyRoutes(app, ctx);
  registerTaskRoutes(app, ctx);
  registerIssueRoutes(app, ctx);
  registerOverlapRoutes(app, ctx);
  registerFamilyRoutes(app, ctx);
  registerOverseerRoutes(app, ctx);
  registerAutomationRoutes(app, ctx);
  registerDecisionRoutes(app, ctx);
  registerPushRoutes(app, ctx);
  return {
    services,
    async start() {
      await policies.initialize();
      // Before anything schedules work: what the file declares is in force from the first tick.
      await services.config.start();
      services.issueWork.recoverInterrupted();
      ctx.hostHub.setAvailableAgentFeatures(
        new Set(["agentRequests.v1", "policies.v1", LOCAL_SHELL_GATE_FEATURE]),
      );
      push.vapid();
      runs.start();
      automations.start();
      notifications.start();
      dispatcher.start();
      scheduler.start();
      automationEngine.start();
      catalog.start();
      services.checkoutProvision.start();
      cacheAlerts.start();
      messages.start();
      services.overlaps.start();
      services.sessionOutcomes.start();
      overseer.start();
      github.start();
      workspaceLifecycle.start();
      sessionSleep.start();
      scopeSources.start();
    },
    async stop() {
      ctx.hostHub.setAgentHandler(null);
      ctx.hostHub.setImportedCheckoutHandler(null);
      services.checkoutProvision.stop();
      lifetime.abort(new PiFiError("host_unreachable", "The coordinator is stopping."));
      const messagesStopped = messages.stop();
      scopeSources.stop();
      sessionSleep.stop();
      workspaceLifecycle.stop();
      github.stop();
      services.overlaps.stop();
      services.sessionOutcomes.stop();
      overseer.stop();
      cacheAlerts.stop();
      catalog.stop();
      automationEngine.stop();
      scheduler.stop();
      dispatcher.stop();
      notifications.stop();
      automations.stop();
      runs.stop();
      await messagesStopped;
      await policies.stop();
    },
  };
}
