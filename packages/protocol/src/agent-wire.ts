import { z } from "zod";
import { CheckResult, RuntimeState, ThinkingLevel } from "./entities.js";
import { ErrorBody } from "./errors.js";
import { PolicyEvaluation } from "./policies.js";

const Id = z.string().min(1).max(200);
const Instant = z.string().refine((value) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}, "Expected canonical UTC timestamp");
export const AGENT_FRAME_MAX_BYTES = 128 * 1024;
export const AgentMethod = z.enum([
  "session.bind",
  "task.create",
  "session.spawn",
  "session.stop",
  "message.send",
  "inbox.read",
  "peers.read",
  "session.read",
  "overview.read",
  "time.read",
  "overseer.act",
  "receipt.peek",
  "policy.evaluate",
  "policy.status",
  "policy.cancel",
]);
export type AgentMethod = z.infer<typeof AgentMethod>;

const AgentToolMethod = z.enum([
  "task.create",
  "session.spawn",
  "session.stop",
  "message.send",
  "inbox.read",
  "peers.read",
  "session.read",
  "overview.read",
  "time.read",
  "overseer.act",
]);
const RequestHash = z.string().regex(/^[a-f0-9]{64}$/);
export const AgentReceiptPeekRequest = z
  .object({ method: AgentToolMethod, args: z.record(z.string(), z.json()) })
  .strict();
export type AgentReceiptPeekRequest = z.infer<typeof AgentReceiptPeekRequest>;
export const AgentReceiptPeekResult = z.discriminatedUnion("found", [
  z.object({ found: z.literal(false) }).strict(),
  z.object({ found: z.literal(true), requestHash: RequestHash }).strict(),
]);
export type AgentReceiptPeekResult = z.infer<typeof AgentReceiptPeekResult>;
export const AgentReceiptReplay = z.object({ requestHash: RequestHash }).strict();
export type AgentReceiptReplay = z.infer<typeof AgentReceiptReplay>;

export const CreateAgentTask = z.object({
  objective: z.string().min(1).max(16000),
  acceptance: z.array(z.string().min(1).max(2000)).max(100).default([]),
  dependencies: z.array(Id).max(100).default([]),
  parentTaskId: Id.nullable().optional(),
  hostId: Id.optional(),
  profileId: Id.optional(),
  notifyOnFinish: z.boolean().default(true),
});
export type CreateAgentTask = z.infer<typeof CreateAgentTask>;
/** `pifi_start_session`: start a session of the caller's project on a branch, in its worktree. */
export const SpawnAgentSession = z
  .object({
    /** A local branch name: `pr-1`, not `origin/pr-1` (the remote's branch is used when it exists). */
    branch: z
      .string()
      .min(1)
      .max(200)
      .refine((b) => !b.startsWith("origin/"), {
        message: "Name the branch without its remote: pr-1, not origin/pr-1",
      }),
    prompt: z.string().min(1).max(16000),
    context: z.enum(["fresh", "fork"]).default("fresh"),
    base: z.string().min(1).max(200).optional(),
    title: z.string().min(1).max(200).optional(),
    gate: z.enum(["none", "checks"]).default("none"),
    /** `provider/model` or a model id. Default: a fork keeps the caller's model; a fresh one gets the profile's. */
    model: z.string().min(1).max(200).optional(),
    thinking: ThinkingLevel.optional(),
  })
  .strict();
export type SpawnAgentSession = z.infer<typeof SpawnAgentSession>;
/** `pifi_stop_session`: interrupt the turn of a session the caller started, or close it. */
export const StopAgentSession = z
  .object({
    sessionId: Id,
    /** interrupt: end its current turn (it stays, and can be messaged). close: also archive it. */
    action: z.enum(["interrupt", "close"]).default("interrupt"),
  })
  .strict();
export type StopAgentSession = z.infer<typeof StopAgentSession>;
export const SendAgentMessage = z.object({
  sessionId: Id,
  body: z.string().min(1).max(16000),
  mode: z.enum(["steer", "queue"]),
  replyTo: Id.optional(),
  /** Return the recipient's final reply to this message (default: on for sessions you started). */
  awaitReply: z.boolean().optional(),
  /** One standalone line, shown to the recipient before it reads the body. */
  subject: z.string().min(1).max(300).optional(),
});
export type SendAgentMessage = z.infer<typeof SendAgentMessage>;
export const ReadAgentInbox = z.object({
  /** Page through everything after this seq. Omitted (the agent tool): only what is unread. */
  after: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(100).default(20),
});
export type ReadAgentInbox = z.infer<typeof ReadAgentInbox>;

/** `pifi_peers`: the other sessions in the caller's project. */
export const ReadAgentPeers = z.object({ all: z.boolean().optional() }).strict();
export type ReadAgentPeers = z.infer<typeof ReadAgentPeers>;
export const AgentPeer = z.object({
  sessionId: Id,
  title: z.string(),
  branch: z.string().nullable(),
  worktreePath: z.string().nullable(),
  runtime: RuntimeState,
  needsInput: z.boolean(),
  taskId: Id.nullable(),
  taskObjective: z.string().nullable(),
  lastActivityAt: z.string(),
  /** Files changed against the branch's base, as of `changedFilesAt`; null until first measured. */
  changedFiles: z.array(z.string()).nullable(),
  changedFilesAt: z.string().nullable(),
  /** child: the caller started it; parent: it started the caller. */
  relation: z.enum(["parent", "child"]).nullable(),
});
export type AgentPeer = z.infer<typeof AgentPeer>;
export const AgentPeers = z.object({
  projectId: Id,
  peers: z.array(AgentPeer),
  /** Sessions left out as old or beyond the cap; `all` lists them. */
  hidden: z.number().int().nonnegative().default(0),
});
export type AgentPeers = z.infer<typeof AgentPeers>;

/** `pifi_read_session`: a bounded, read-only look at another session's transcript. */
export const ReadAgentSession = z
  .object({
    sessionId: Id,
    limit: z.number().int().min(1).max(40).default(12),
    query: z.string().max(200).optional(),
  })
  .strict();
export type ReadAgentSession = z.infer<typeof ReadAgentSession>;
export const AgentSessionExcerpt = z.object({
  sessionId: Id,
  title: z.string(),
  runtime: RuntimeState,
  items: z.array(
    z.object({ kind: z.enum(["user", "assistant", "tool"]), text: z.string(), at: z.string() }),
  ),
  truncated: z.boolean(),
});
export type AgentSessionExcerpt = z.infer<typeof AgentSessionExcerpt>;

/** `pifi_overview` (the Desk only): PiFi's state across every project. */
export const ReadOverview = z.object({ projectId: Id.optional() }).strict();
export type ReadOverview = z.infer<typeof ReadOverview>;
export const Overview = z.object({
  projects: z.array(z.object({ id: Id, name: z.string() })),
  hosts: z.array(z.object({ id: Id, name: z.string(), online: z.boolean() })),
  sessions: z.array(
    z.object({
      id: Id,
      title: z.string(),
      projectId: Id.nullable(),
      branch: z.string().nullable(),
      runtime: RuntimeState,
      needsInput: z.boolean(),
      lastActivityAt: z.string(),
      taskId: Id.nullable(),
    }),
  ),
  tasks: z.array(
    z.object({
      id: Id,
      projectId: Id,
      title: z.string(),
      state: z.string(),
      priority: z.number(),
      blocked: z.boolean(),
    }),
  ),
  attention: z.array(
    z.object({
      id: Id,
      reason: z.string(),
      sessionId: Id.nullable(),
      taskId: Id.nullable(),
      summary: z.string(),
      createdAt: z.string(),
    }),
  ),
  dispatchPaused: z.boolean(),
  automations: z.array(z.object({ id: Id, name: z.string(), enabled: z.boolean() })),
  overlaps: z.array(
    z.object({
      projectId: Id,
      branches: z.tuple([z.string().nullable(), z.string().nullable()]),
      files: z.array(z.string()),
      /** Files a merge would conflict in; [] merges cleanly; null or absent: not predicted. */
      conflicts: z.array(z.string()).nullable().optional(),
    }),
  ),
  /** What automations did in the last day (absent for one project, or from older coordinators). */
  activity: z
    .object({
      since: z.string(),
      counts: z.record(z.string(), z.number()),
      items: z
        .array(
          z.object({
            state: z.string(),
            automation: z.string(),
            project: z.string(),
            title: z.string(),
            link: z.string().nullable(),
          }),
        )
        .max(30),
    })
    .optional(),
  /** Open decision requests (absent for one project, or from older coordinators). */
  decisions: z
    .array(z.object({ id: z.string(), title: z.string(), link: z.string().nullable() }))
    .max(30)
    .optional(),
  generatedAt: z.string(),
});
export type Overview = z.infer<typeof Overview>;

/** `pifi_time` (the Desk only): the Time ledger over a range of days, as a compact report. */
export const ReadTime = z
  .object({
    days: z.number().int().min(1).max(90).default(7),
    /** The last day of the range (`YYYY-MM-DD`); today in UTC when absent. */
    end: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((v) => new Date(`${v}T00:00:00.000Z`).toISOString().startsWith(v), "Not a date")
      .optional(),
    view: z.enum(["summary", "sessions", "waiting"]).default("summary"),
    /** A project id; required for the `sessions` view. */
    project: Id.optional(),
  })
  .strict();
export type ReadTime = z.infer<typeof ReadTime>;
const Min = z.number();
const TimeTotals = z.object({
  attentionMin: Min,
  estimatedAttentionMin: Min,
  agentMin: Min,
  agentWallMin: Min,
  unattendedAgentMin: Min,
  contendedWaitMin: Min,
  awayWaitMin: Min,
  leverage: z.number().nullable(),
  apiCostUsd: z.number(),
  subscriptionCostUsd: z.number(),
  runs: z.number().int(),
  sessions: z.number().int(),
});
export type TimeTotals = z.infer<typeof TimeTotals>;
const TimeRange = z.object({ from: z.string(), to: z.string(), days: z.number().int() });
export const TimeReport = z.discriminatedUnion("view", [
  z.object({
    view: z.literal("summary"),
    range: TimeRange,
    coverage: z.object({
      reportingHosts: z.number().int(),
      measuredVisits: z.number().int(),
      estimatedVisits: z.number().int(),
    }),
    totals: TimeTotals,
    previous: TimeTotals,
    perProject: z.array(TimeTotals.extend({ project: Id.nullable(), name: z.string() })),
    perDay: z.array(
      z.object({
        date: z.string(),
        attentionMin: Min,
        agentMin: Min,
        contendedWaitMin: Min,
        apiCostUsd: z.number(),
      }),
    ),
    models: z.array(z.object({ provider: z.string(), model: z.string(), apiCostUsd: z.number() })),
    workStyle: z.object({
      composingMin: Min,
      reviewingMin: Min,
      decidingMin: Min,
      watchingMin: Min,
      sittings: z.object({ count: z.number().int(), medianMin: Min }),
      visits: z.object({ count: z.number().int(), medianMin: Min }),
      switchesPerHour: z.number(),
    }),
    notes: z.array(z.string()),
  }),
  z.object({
    view: z.literal("sessions"),
    range: TimeRange,
    project: Id,
    projectName: z.string(),
    total: z.number().int(),
    sessions: z.array(
      z.object({
        title: z.string(),
        host: z.string(),
        subagent: z.boolean(),
        attentionMin: Min,
        estimatedAttentionMin: Min,
        agentMin: Min,
        contendedWaitMin: Min,
        apiCostUsd: z.number(),
        visits: z.number().int(),
      }),
    ),
    notes: z.array(z.string()),
  }),
  z.object({
    view: z.literal("waiting"),
    range: TimeRange,
    totals: z.object({
      contendedWaitMin: Min,
      awayWaitMin: Min,
      medianReturnMin: Min,
      p90ReturnMin: Min,
      utilization: z.number(),
      cacheCostUsd: z.number(),
      cacheReturns: z.number().int(),
      open: z.number().int(),
      abandoned: z.number().int(),
    }),
    perProject: z.array(
      z.object({ project: Id.nullable(), name: z.string(), contendedWaitMin: Min }),
    ),
    notes: z.array(z.string()),
  }),
]);
export type TimeReport = z.infer<typeof TimeReport>;

/** `pifi_act` (the Desk only): one PiFi action. */
export const OverseerAction = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("task.create"),
      projectId: Id,
      objective: z.string().min(1).max(16000),
      acceptance: z.array(z.string().min(1).max(2000)).max(20).default([]),
      title: z.string().min(1).max(200).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("task.move"),
      taskId: Id,
      to: z.enum(["backlog", "ready", "canceled"]),
    })
    .strict(),
  z
    .object({
      action: z.literal("task.priority"),
      taskId: Id,
      priority: z.number().int().min(0).max(3),
    })
    .strict(),
  z.object({ action: z.literal("dispatch.pause"), paused: z.boolean() }).strict(),
  z.object({ action: z.literal("automation.run"), automationId: Id }).strict(),
  z.object({ action: z.literal("scope.sync"), scopeId: Id }).strict(),
  z.object({ action: z.literal("issue.open"), issueId: Id }).strict(),
  z.object({ action: z.literal("session.stop"), sessionId: Id }).strict(),
  z.object({ action: z.literal("session.archive"), sessionId: Id }).strict(),
]);
export type OverseerAction = z.infer<typeof OverseerAction>;
export const OverseerActResult = z.object({
  ok: z.literal(true),
  action: z.string(),
  entity: z.object({
    kind: z.enum(["task", "session", "scope", "automation", "dispatch"]),
    id: Id.nullable(),
  }),
});
export type OverseerActResult = z.infer<typeof OverseerActResult>;

export const DeliveryState = z.enum([
  "pending",
  "held",
  "deferred",
  "accepted",
  "queued",
  "appended",
  "uncertain",
  "failed",
]);
export type DeliveryState = z.infer<typeof DeliveryState>;
/** When a sent message reaches its recipient. */
export const MessageArrival = z.enum(["turn", "current_run", "next_activity", "when_resumed"]);
export type MessageArrival = z.infer<typeof MessageArrival>;
const AgentMessageFields = {
  seq: z.number().int().positive(),
  id: Id,
  recipientSessionId: Id,
  replyTo: Id.nullable(),
  chainId: Id,
  depth: z.number().int().min(0).max(4),
  body: z.unknown(),
  subject: z.string().nullable().optional(),
  requestedMode: z.enum(["steer", "queue"]),
  deliveryState: DeliveryState,
  holdUntil: z.string(),
  readAt: z.string().nullable(),
  createdAt: z.string(),
};
export const AgentMessage = z.discriminatedUnion("kind", [
  z.object({ ...AgentMessageFields, kind: z.literal("message"), senderSessionId: Id }),
  z.object({
    ...AgentMessageFields,
    kind: z.literal("completion"),
    senderSessionId: Id.nullable(),
  }),
]);
export type AgentMessage = z.infer<typeof AgentMessage>;
export const SendAgentMessageResult = z.object({
  message: AgentMessage,
  replyReturns: z.boolean(),
  recipientRuntime: RuntimeState,
  arrival: MessageArrival,
  note: z.string().nullable(),
});
export type SendAgentMessageResult = z.infer<typeof SendAgentMessageResult>;
export const AgentInbox = z.object({
  messages: z.array(AgentMessage),
  nextAfter: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});
export type AgentInbox = z.infer<typeof AgentInbox>;

/** Who waits on a session's replies. Add kinds here; a consumer ignores kinds it does not handle. */
export const SessionSubscriber = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session"), sessionId: Id }),
]);
export type SessionSubscriber = z.infer<typeof SessionSubscriber>;
/** How a wait on a session ended: it replied, its turn was interrupted, it failed, or it ended. */
export const SessionOutcomeKind = z.enum(["replied", "aborted", "failed", "ended"]);
export type SessionOutcomeKind = z.infer<typeof SessionOutcomeKind>;
/** What PiFi observed about the session's branch when it replied, not what the session said. */
export const SessionOutcomeEvidence = z.object({
  branch: z.string().nullable(),
  dirty: z.boolean().nullable(),
  changedFiles: z.number().int().nullable(),
  /** It has commits not in its base. */
  unmerged: z.boolean().nullable(),
  /** Against its upstream. */
  ahead: z.number().int().nullable(),
  behind: z.number().int().nullable(),
  pullRequest: z
    .object({
      number: z.number().int(),
      url: z.string(),
      state: z.string(),
      isDraft: z.boolean(),
      checks: z.object({
        pass: z.number().int(),
        fail: z.number().int(),
        pending: z.number().int(),
      }),
    })
    .nullable(),
  needsInput: z.boolean(),
  openPermissionRequestIds: z.array(Id),
  /** The completion gate's last results; null when no gate ran. */
  checks: z.array(CheckResult).nullable(),
  gateRounds: z.number().int(),
  /** Its worktree no longer exists (removed while it ran): the git fields are its last known state. */
  worktreeMissing: z.boolean().optional(),
});
export type SessionOutcomeEvidence = z.infer<typeof SessionOutcomeEvidence>;
/** Frozen once per subscription; every subscriber kind consumes the same snapshot. */
export const SessionOutcomeSnapshot = z.object({
  version: z.literal(1),
  outcomeId: Id,
  subscriptionId: Id,
  sessionId: Id,
  projectId: Id.nullable(),
  title: z.string(),
  /** launch: the task it was started with; message: a message sent to it. */
  trigger: z.enum(["launch", "message"]),
  messageId: Id.nullable(),
  outcome: SessionOutcomeKind,
  detail: z.string().nullable(),
  occurredAt: z.string(),
  lastReply: z.string(),
  lastReplyTruncated: z.boolean(),
  evidence: SessionOutcomeEvidence,
});
export type SessionOutcomeSnapshot = z.infer<typeof SessionOutcomeSnapshot>;

/** One session waiting on another session's reply (`GET /api/session-families`). */
export const SessionWait = z.object({
  id: Id,
  /** The session whose reply is awaited. */
  sessionId: Id,
  /** The session that waits. */
  subscriberSessionId: Id,
  trigger: z.enum(["launch", "message"]),
  messageId: Id.nullable(),
  gate: z.enum(["none", "checks"]),
  /** Fix rounds the completion gate has asked for so far. */
  gateRounds: z.number().int(),
  createdAt: z.string(),
});
export type SessionWait = z.infer<typeof SessionWait>;
/** A reply that came back: who waited for it, and the frozen snapshot they were sent. */
export const ReturnedReply = z.object({
  subscriberSessionId: Id,
  snapshot: SessionOutcomeSnapshot,
  /**
   * The list (`GET /api/session-families`) shortened the snapshot: a long reply to its beginning
   * (`snapshot.lastReply`) or a check's output to its end. `GET /api/session-outcomes/:id`
   * returns the whole snapshot.
   */
  replyPreview: z.boolean().optional(),
});
export type ReturnedReply = z.infer<typeof ReturnedReply>;
/** Who waits on whom, and the newest replies that came back (newest first). */
export const SessionFamilies = z.object({
  waits: z.array(SessionWait),
  outcomes: z.array(ReturnedReply),
});
export type SessionFamilies = z.infer<typeof SessionFamilies>;

/** Nonfinal request-policy ASK: the caller must wait, then explicitly retry the same tool call. */
export const AgentToolPolicyWait = PolicyEvaluation.options[2]
  .omit({ verdict: true })
  .extend({ type: z.literal("policy.required") })
  .strict();
export type AgentToolPolicyWait = z.infer<typeof AgentToolPolicyWait>;

export const AgentRequestFrame = z
  .object({
    type: z.literal("agent.request"),
    requestId: Id,
    sessionId: Id,
    nativeSessionId: Id,
    runtimeId: Id,
    context: z.object({ humanInputId: Id.nullable(), causalMessageId: Id.nullable() }).strict(),
    toolCallId: Id.optional(),
    receiptReplay: AgentReceiptReplay.optional(),
    // Tool-method ingress requires this separately; legacy/non-tool frames remain compatible.
    deadlineAt: Instant.optional(),
    method: AgentMethod,
    args: z.unknown(),
  })
  .strict()
  .superRefine((frame, ctx) => {
    if (frame.method === "receipt.peek") {
      if (!frame.toolCallId) {
        ctx.addIssue({
          code: "custom",
          path: ["toolCallId"],
          message: "Receipt lookup requires a tool call ID.",
        });
      }
    }
    if (Object.hasOwn(frame, "receiptReplay") && !AgentToolMethod.safeParse(frame.method).success) {
      ctx.addIssue({
        code: "custom",
        path: ["receiptReplay"],
        message: "Receipt replay is only valid for tool methods.",
      });
    }
  });
export type AgentRequestFrame = z.infer<typeof AgentRequestFrame>;
export const AgentResultFrame = z.discriminatedUnion("ok", [
  z.object({
    type: z.literal("agent.result"),
    requestId: Id,
    runtimeId: Id,
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.object({
    type: z.literal("agent.result"),
    requestId: Id,
    runtimeId: Id,
    ok: z.literal(false),
    error: ErrorBody,
  }),
]);
export type AgentResultFrame = z.infer<typeof AgentResultFrame>;
