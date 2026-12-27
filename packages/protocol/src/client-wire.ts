import { z } from "zod";
import { OpenReportRow } from "./client-open.js";
import {
  AdapterInfo,
  AttentionItem,
  Automation,
  Checkout,
  Client,
  Device,
  FormFactor,
  Host,
  Interaction,
  Panel,
  Profile,
  Project,
  Run,
  Scope,
  Session,
  Task,
  Workspace,
} from "./entities.js";
import { EventEnvelope, StreamDelta } from "./events.js";
import { TrackedIssue } from "./issues.js";

export const SyncState = z.object({
  hosts: z.array(Host),
  projects: z.array(Project),
  checkouts: z.array(Checkout),
  workspaces: z.array(Workspace),
  profiles: z.array(Profile),
  /** Scopes; absent from coordinators before 0.21. */
  scopes: z.array(Scope).default([]),
  sessions: z.array(Session),
  tasks: z.array(Task),
  runs: z.array(Run),
  automations: z.array(Automation),
  attention: z.array(AttentionItem),
  interactions: z.array(Interaction),
  panels: z.array(Panel),
  devices: z.array(Device),
  /** Tracked issues; absent from older coordinators. */
  issues: z.array(TrackedIssue).default([]),
  /** Clients (herdr and tmux sessions); absent from coordinators before 0.21. */
  clients: z.array(Client).default([]),
  adapters: z.record(z.string(), z.array(AdapterInfo)),
  dispatchPaused: z.boolean(),
});
export type SyncState = z.infer<typeof SyncState>;

export const Presence = z.object({
  foreground: z.boolean(),
  interactedAt: z.string().nullable(),
  viewing: z.object({ sessionId: z.string() }).nullable(),
  /** What kind of device reports; absent from older clients (the device kind decides then). */
  formFactor: FormFactor.optional(),
  /**
   * The window has the keyboard focus as well as being visible: you are in the app. Absent from
   * older clients.
   */
  focused: z.boolean().optional(),
  /**
   * A herdr or tmux daemon reporting the session focused in its client (kept apart from the
   * device's own presence).
   */
  clientId: z.string().min(1).max(200).optional(),
  /** COMPAT(scopes-rename): remove after 2027-03-01. The old name of clientId. */
  terminalId: z.string().min(1).max(200).optional(),
});
export type Presence = z.infer<typeof Presence>;

/**
 * `scopes.v1`: the client reads `scopes` and `clients` and the `scope.*` and `client.*` events.
 * Without it the coordinator sends 0.20's `views` and `terminals` (COMPAT(scopes-rename)).
 */
export const CLIENT_CAPABILITIES = [
  "adapter.slots.v1",
  "timeline.cards.v1",
  "scopes.v1",
  /** The client reads `ToolItemData.view`. */
  "tool.views.v1",
  /** The client draws checklist, facts, rows and badge nodes, `section.open` and URL refs. */
  "ui.nodes.v2",
  /** The client draws `composer.tracker` and `session.badge` contributions. */
  "adapter.trackers.v1",
  /** The client draws `composer.suggestion` contributions in the composer. */
  "composer.suggestions.v1",
  /** The client can send a suggestion's `accept` and `submit` signals to Pi's terminal. */
  "composer.suggestions.v2",
  /** The client coordinates footer roles (`activity | control | metric`), quick actions, and per-row actions. */
  "composer.footer.v1",
  /** The client reads log nodes, action effects, composer actions and tracker.detail. */
  "adapter.ui.v3",
  /** The client shows action outcomes as toasts and binds `keyboard.shortcut` contributions. */
  "adapter.ui.v4",
  /** The client draws tracker.tone and tracker.icon. */
  "adapter.ui.v5",
  /** The client follows composer.editor contributions. */
  "adapter.ui.v6",
  /**
   * The client closes the device's notifications when told (`notifications.close`) and shows a
   * wait in the app instead of a notification while it is focused.
   */
  "notifications.inapp.v1",
] as const;
export type ClientCapability = (typeof CLIENT_CAPABILITIES)[number];

export const ClientToServer = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    cursor: z.number().int().nullable(),
    capabilities: z.array(z.string().min(1).max(80)).max(32).optional(),
    projectionId: z.string().max(256).nullable().optional(),
  }),
  z.object({ type: z.literal("presence"), presence: Presence }),
  z.object({ type: z.literal("ping") }),
  /**
   * A herdr or tmux daemon offers Open once on this socket (after its report succeeded). Transient:
   * cleared when the socket closes.
   */
  z
    .object({
      type: z.literal("client.open.register"),
      clientId: z.string().min(1).max(200),
      version: z.literal(1),
      layout: z.string().max(200),
    })
    .strict(),
  /** The daemon's answer to a `client.open.request`. */
  z
    .object({
      type: z.literal("client.open.result"),
      requestId: z.string().min(1).max(200),
      clientId: z.string().min(1).max(200),
      phase: z.enum(["preview", "open"]),
      rows: z.array(OpenReportRow).max(100),
    })
    .strict(),
]);
export type ClientToServer = z.infer<typeof ClientToServer>;

export const ServerToClient = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("replay"),
    seq: z.number().int(),
    events: z.array(EventEnvelope),
    capabilities: z.array(z.enum(CLIENT_CAPABILITIES)).optional(),
    projectionId: z.string().optional(),
    /** The coordinator's `WEB_API_LEVEL`; absent from coordinators that predate it. */
    apiLevel: z.number().int().optional(),
    /** The coordinator's `MIN_WEB_API_LEVEL`. */
    minWebApiLevel: z.number().int().optional(),
  }),
  z.object({
    type: z.literal("snapshot"),
    seq: z.number().int(),
    state: SyncState,
    capabilities: z.array(z.enum(CLIENT_CAPABILITIES)).optional(),
    projectionId: z.string().optional(),
    /** The coordinator's `WEB_API_LEVEL`; absent from coordinators that predate it. */
    apiLevel: z.number().int().optional(),
    /** The coordinator's `MIN_WEB_API_LEVEL`. */
    minWebApiLevel: z.number().int().optional(),
  }),
  z.object({ type: z.literal("event"), event: EventEnvelope }),
  z.object({ type: z.literal("stream"), delta: StreamDelta }),
  z.object({ type: z.literal("pong") }),
  z.object({ type: z.literal("force_logout"), reason: z.string() }),
  /** Close these notifications on this device: the wait ended or was seen (`notifications.inapp.v1`). */
  z.object({ type: z.literal("notifications.close"), tags: z.array(z.string()).max(200) }),
  /** To a registered daemon only: preview (read-only) or open these sessions once. */
  z
    .object({
      type: z.literal("client.open.request"),
      phase: z.enum(["preview", "open"]),
      requestId: z.string().min(1).max(200),
      clientId: z.string().min(1).max(200),
      sessionIds: z.array(z.string().min(1).max(200)).max(100),
      expiresAt: z.string(),
    })
    .strict(),
]);
export type ServerToClient = z.infer<typeof ServerToClient>;
