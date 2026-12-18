import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import {
  type AdapterEffect,
  type AdapterRegistry,
  type AdapterSession,
  type ClaimedInteraction,
  genericClaim,
  genericStatusPanel,
  genericWidgetPanel,
  piAgentDir,
  type PiUiRequest as SdkUiRequest,
} from "@pifi/adapter-sdk";
import {
  type BridgeEvent,
  branchSession,
  type DeliveryEvidence,
  type EnrollMeta,
  entriesToMessages,
  forkSessionTo,
  type HolderSweep,
  type LaunchSpec,
  listImportable,
  loadPiSessionManager,
  ManagedSession,
  type McpState,
  type MediaSink,
  messagesToItems,
  type PiDialogRequest,
  type PiEvent,
  type PiShutdown,
  type PiUiRequest,
  readNativeTranscript,
  readSessionNameSync,
  readSpec,
  redirectPath,
  resolveInstalledPiResources,
  type SettledInfo,
  sessionMarkerPath,
  socketDirs,
  specPath,
  supportsPolicies,
  sweepHolders,
  treeRows,
  type UiResolved,
  wakeArgs,
  writeSpec,
} from "@pifi/pi-runtime";
import {
  type ActionOutcome,
  ADAPTER_CONTRACT_FEATURE,
  type AnswerResult,
  builtinToolView,
  canonicalPolicyJson,
  codemodeToolView,
  contributionSlot,
  type Diagnostic,
  type HostPolicyBoundary,
  HostPolicySampleRequest,
  HostPolicySampleResult,
  HostToolPolicyContext,
  type ImportableSession,
  type Interaction,
  type InteractionResponse,
  isPlaceholderTitle,
  LEDGER_FEATURE,
  localPermissions,
  type McpSignIn,
  mergeToolViewData,
  type NativeHandle,
  newId,
  type Panel,
  PI_POLICY_RANGE,
  PiFiError,
  PolicyEvaluateRequest,
  type Profile,
  type PromptCacheInfo,
  type ProviderSignIn,
  type RuntimeState,
  SAFE_ID,
  type Session,
  type SessionAdaptersResult,
  type SessionEnd,
  type SessionMcpDetail,
  type SessionModel,
  type SessionStats,
  type SnapshotResult,
  type ThinkingLevel,
  type TranscriptItem,
  titleFrom,
  type UINode,
  ui,
} from "@pifi/protocol";
import type { AdapterCatalog } from "./adapters.js";
import type { AgentBroker, AgentBrokerHandle } from "./agent-broker.js";
import { ConnectorUpdate, type ConnectorUpdateState } from "./connector-update.js";
import type { HostDb } from "./db/index.js";
import { launchedHolders } from "./external-sessions.js";
import { formatGenericStatus, genericStatusWords } from "./generic-status.js";
import type { CoordinatorLink } from "./link.js";
import type { Logger } from "./logger.js";
import { McpSignIns } from "./mcp-signin.js";
import {
  mcpDetail as mcpDetailOf,
  mcpSummary,
  normalizeServer,
  parseMcpAttention,
  reconnectNote,
  retiredMcpPanels,
} from "./mcp-status.js";
import type { MessageDeliveryBridge } from "./message-delivery.js";
import { piRefreshOf } from "./pi-refresh.js";
import {
  classifyToolSafety,
  collectToolPolicyContext,
  resolvePolicyBoundary,
  unverifiedBoundary,
} from "./policy-context.js";
import { ProviderSignIns } from "./provider-signin.js";
import { TickThrottle } from "./tick-throttle.js";

export const RESTART_NOTICE = "Host agent restarted while Pi was working; resume to continue";
export const RESTART_DETAIL = "Host agent restarted";
export const RESTART_TERMINAL_LOST_DETAIL =
  "Host agent restarted and the terminal session had ended";
/** The notice for a terminal session whose holder was gone (or unusable) when the agent came back. */
export const terminalLostNotice = (reason: string): string =>
  `Host agent restarted and the terminal session had ended (${reason}); resume to continue`;
export const QUEUED_ANSWER_SUMMARY = "Answered from your earlier form";
export const PI_CLOSED_SUMMARY = "Pi closed this question (timeout or abort)";
export const PI_EXITED_SUMMARY = "Pi exited before this question was answered";
export const UNSUPPORTED_TITLE = "Terminal-only interface requested";
export const UNSUPPORTED_TEXT =
  "An extension opened a terminal-only dialog. In RPC mode Pi gave it no answer, so the extension continued without one.";
export const PROMPT_NOT_SENT = "The launch prompt was not sent to Pi";
export const PROMPT_NOT_SENT_LIVE = "Session was already live; the initial prompt was not sent";
/** What a person can do about a command that needs a live session, by command. */
const NOT_LIVE = {
  prompt: "resume to send",
  abort: "nothing to abort",
  models: "resume to list models",
  commands: "resume to list commands",
  complete: "resume for completions",
  reload: "resume to reload",
  setModel: "resume to change the model",
  setThinking: "resume to change the thinking level",
  compact: "resume to compact",
  navigate: "resume to rewind",
} as const;

/** Placeholder profile of an enrolled Pi: its real model and flags are whatever the user chose. */
const EXTERNAL_PROFILE: Profile = {
  id: "prf_external",
  name: "Your terminal",
  provider: null,
  model: null,
  thinking: null,
  projectTrust: "ask",
  extraArgs: [],
};

export const SESSION_LIVE_CONFLICT = "Session already live on this host";

/**
 * What the session a held Pi left (`/new`, `/resume`, `/fork`) hands to the one it switched to:
 * how it was started, so the next session is started the same way (see `replaceHeld`).
 */
interface HeldSwitch {
  launch: HostSessionRecord["launch"];
  profile: Profile;
  projectId: string | null;
  workspaceId: string | null;
  workspaceRoot: string | undefined;
  controlMode: HostSessionRecord["controlMode"];
  origin: HostSessionRecord["origin"];
  policyRequired: boolean;
  provenance: HostSessionRecord["provenance"];
  /** How a Pi `pifi run` started was launched, kept for the next session (it wakes the same way). */
  spec: LaunchSpec | null;
}

/** Potential A.1 support; actual protection still requires a live configure receipt. */
export function supportsAgentBridge(version: string | null | undefined): boolean {
  return supportsPolicies(version);
}

/** What a session the previous agent lost becomes: mid-turn work is interrupted, idle is stopped. */
export function lostRuntime(
  rec: Pick<HostSessionRecord, "runtime" | "compacting">,
): "interrupted" | "stopped" {
  return rec.runtime === "idle" && !rec.compacting ? "stopped" : "interrupted";
}
export const TERMINAL_PROMPT_TITLE = "Waiting in the terminal";
export const TERMINAL_PROMPT_TEXT =
  "This dialog can only be answered in the terminal where Pi is running.";
export const TERMINAL_ANSWERED = "Answered in the terminal";
export const REATTACH_EXPIRED =
  "Host agent restarted; if Pi is still asking, the question appears again";
/** Panel adapter id for the generic status and widget panels. */
export const GENERIC_ADAPTER_ID = "generic";
/** Slot of the generic Status tracker (a `composer.tracker` contribution). */
export const STATUS_TRACKER_SLOT = contributionSlot("status");

/** What a claim says about its dialog beyond how to draw it: its kind, the room it wants and its tool call. */
function claimFacts(
  outcome: ClaimedInteraction,
): Pick<Interaction, "kind" | "display" | "toolCallId"> {
  return {
    ...(outcome.claim.kind ? { kind: outcome.claim.kind } : {}),
    ...(outcome.claim.display ? { display: outcome.claim.display } : {}),
    ...(outcome.toolCallId ? { toolCallId: outcome.toolCallId } : {}),
  };
}

/** The host's own record of a session (table `sessions`). */
export interface HostSessionRecord {
  id: string;
  title: string;
  subtitle: string | null;
  cwd: string;
  /** Original raw launch boundary, independent of realpath and retained across resumes/restarts. */
  workspaceRoot?: string;
  projectId: string | null;
  workspaceId: string | null;
  runId: string | null;
  taskId: string | null;
  dispatchKey: string | null;
  profile: Profile;
  nativeHandle: NativeHandle | null;
  /** Protection is a launch requirement, latched across resumes. */
  policyRequired?: boolean;
  bridge?: Session["bridge"];
  adapterGeneration?: string;
  requiresAdapterGeneration?: boolean;
  runtime: RuntimeState;
  runtimeDetail: string | null;
  /** How its Pi last ended; null while live or unknown. */
  endedBy?: SessionEnd | null;
  controlRevision: number;
  controlMode: "automation" | "human";
  origin: "human" | "automation";
  readOnly: boolean;
  provenance: Session["provenance"];
  /** Next transcript order number. */
  nextOrder: number;
  queue: Session["queue"];
  stats: SessionStats | null;
  model?: SessionModel | null;
  thinking?: ThinkingLevel | null;
  compacting?: boolean;
  promptCache?: PromptCacheInfo | null;
  lastAssistantText: string | null;
  lastActivityAt: string;
  createdAt: string;
  /** Terminal sessions: the holder's socket while the session is live. */
  terminal?: { socketPath: string } | null;
  /** A Pi the user started and enrolled (its socket is the extension's, not a holder's). */
  external?: { client: string | null } | null;
  /** Started from a terminal with `pifi run`. */
  launch?: "terminal" | null;
  /** Where this Pi last ran by hand: kept after it stops, cleared when PiFi starts it. */
  place?: { terminalId: string; pane: string | null } | null;
  /** A wait in Pi's terminal that PiFi shows no card for (OSC 7501 `blocked`). */
  terminalWait?: Session["terminalWait"];
  /** Why the last run ended with an error, until the next run. */
  runError?: string | null;
  /** Dispatch whose launch prompt this session was sent; a retry dispatch with another key sends its own. */
  promptedDispatchKey?: string | null;
  /** When the session last left a live runtime (pruning age). */
  endedAt?: string | null;
  /**
   * PiFi messages that entered the conversation and no emitted settle has reported yet. Kept
   * with the record, so a settle that is superseded (a new run starts during its usage refresh)
   * or a run the agent reattached to mid-turn still reports them: a reply awaited on one of them
   * is returned only on a settle that names it.
   */
  unreportedDeliveryIds?: string[];
}

/** Pi flags for the Desk: no built-in, extension, skill, prompt or MCP tools; the bridge loads with -e. */
export const OVERSEER_PI_ARGS = [
  "--no-builtin-tools",
  "--no-extensions",
  "--no-skills",
  "--no-prompt-templates",
  "--no-context-files",
  "--exclude-tools",
  "mcp__*",
];

export interface StartParams {
  sessionId: string;
  title: string;
  workspacePath: string;
  projectId: string | null;
  profile: Profile;
  nativeHandle: NativeHandle | null;
  initialPrompt: string | null;
  dispatchKey: string | null;
  controlRevision: number;
  controlMode: "automation" | "human";
  origin: "human" | "automation";
  readOnly?: boolean;
  policyRequired?: boolean;
  runId?: string | null;
  taskId?: string | null;
  /** The Desk: a folder PiFi owns, no file, shell or MCP tools, PiFi's overseer tools only. */
  role?: "overseer";
  /** With the overseer role: Pi's system prompt, given with --system-prompt (not as a message). */
  systemPrompt?: string;
}

export interface StartResult {
  sessionId: string;
  nativeHandle: NativeHandle | null;
  workspacePath: string;
  runtime: RuntimeState;
  reused: boolean;
  /** Set when the launch prompt could not be delivered (the session itself is running). */
  promptError: string | null;
}

export interface SupervisorOptions {
  db: HostDb;
  link: CoordinatorLink;
  hostId: string;
  catalog: AdapterCatalog;
  log: Logger;
  piBin?: string;
  /** Extra environment for Pi (e.g. PI_CODING_AGENT_DIR). */
  env?: Record<string, string | undefined>;
  /** Extra `-e` extensions for every Pi (tests). */
  extraExtensions?: string[];
  /** Directory for bridge sockets. */
  runtimeDir?: string;
  /** Pi compatibility; sessions are refused when not compatible. */
  pi: () => { compatible: boolean; reason: string | null; version?: string | null };
  broker?: AgentBroker;
  /** Wake durable delivery work, outside the session event chain. */
  onDeliveryWake?: (sessionId: string) => void;
  /** A session file Pi reported outside its own sessions directory (a subagent's); the ledger scans its directory. */
  onSessionFile?: (sessionFile: string) => void;
  /** Run new sessions as interactive Pi in a terminal holder. */
  terminalSessions?: boolean;
  /** Where the Desk (overseer) session runs; it has no repository. */
  overseerDir?: string;
  /** Where transcript images are kept. */
  media?: MediaSink;
  /**
   * Where the launch specs of sessions started with `pifi run` are kept (`<state dir>/launch`),
   * so they wake and restart as they were launched. Without it they start as ordinary sessions.
   */
  launchDir?: string;
}

/** A launch spec nothing used (adopted, woken or restarted) for this long is deleted. */
const LAUNCH_SPEC_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

interface Live {
  rec: HostSessionRecord;
  ms: ManagedSession | null;
  broker: AgentBrokerHandle | null;
  binding: Promise<void> | null;
  classifyPolicySample?: (
    request: HostPolicySampleRequest,
    signal?: AbortSignal,
  ) => Promise<HostPolicySampleResult>;
  registry: AdapterRegistry | null;
  adapters: AdapterSession | null;
  claims: Map<string, ClaimedInteraction>;
  /** Pi request id -> interaction id. */
  byPiRequest: Map<string, string>;
  chain: Promise<void>;
  queuedWork: number;
  connectorUpdate: ConnectorUpdate;
  statuses: Map<string, string>;
  /** Latest structured plugin state per key (`pifi.state.v1`), replayed to adapters on every load. */
  pluginState: Map<string, unknown>;
  /** Built-in MCP servers as the bridge last reported them. */
  mcp: McpState | null;
  /** Why each down MCP server is down, from what Pi last said about it. */
  mcpNotes: Map<string, string>;
  /** The retired MCP panels were withdrawn (COMPAT(mcp-panels)). */
  mcpPanelsRetired: boolean;
  /** Generic status and widget panels, rate-limited while they only tick. */
  genericPanels: TickThrottle<Omit<Panel, "sessionId" | "updatedAt">>;
  subagents: Map<string, { id: string; order: number }>;
  awaitingSettled: boolean;
  deferredIdle: { detail: string | null } | null;
  /** A host-generated accounting epoch, unrelated to the bridge extension's runtime UUID. */
  accountingRuntimeId: string;
  bridgeRuntimeId: string | null;
  accountingNativeSessionId: string | null;
  settleSeq: number;
  usageEpoch: number;
  statsRequest: number;
  /** Terminal sessions: the open "waiting in the terminal" interaction. */
  terminalPrompt: string | null;
  adapterMaintenance: boolean;
  adapterActionCount: number;
  adapterRefreshPending: string | null;
  adapterRefreshAttempted: string | null;
  /** The adapters were opened without Pi's resource report; its late hello reopens them. */
  adaptersWithoutResources: boolean;
  nativeDialogOpen: boolean;
  launchPromptPending: boolean;
  /** Who has the terminal open (memory only), as the holder last reported. */
  viewers?: NonNullable<Session["viewers"]>;
  /** `sleep()` is stopping Pi: the stop ends the session as `slept`, not `stopped`. */
  sleeping?: boolean;
  offeredStatusSlots: Set<string>;
  startReady: Promise<void>;
  started: boolean;
  markStartReady(): void;
}

const LIVE_RUNTIMES: RuntimeState[] = ["starting", "idle", "running", "waiting_input"];

interface ControlState {
  controlRevision: number;
  controlMode: "automation" | "human";
}

/**
 * Whether control `next` replaces `cur`: a newer revision always does; at an equal revision only
 * human control does (never back to automation).
 */
export function supersedes(next: ControlState, cur: ControlState): boolean {
  if (next.controlRevision > cur.controlRevision) return true;
  return (
    next.controlRevision === cur.controlRevision &&
    next.controlMode === "human" &&
    cur.controlMode !== "human"
  );
}

function nowIso(): string {
  return new Date().toISOString();
}

/** Plugin state the bridge publishes for background and waiting holds (`bridge/holds.ts`). */
const HOLDS_KEY = "pifi.holds";

/** Background and waiting holds together; 0 when none are reported. */
export function backgroundHolds(value: unknown): number {
  if (!value || typeof value !== "object") return 0;
  const { background, waiting } = value as { background?: unknown; waiting?: unknown };
  const n = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : 0);
  return n(background) + n(waiting);
}

/**
 * What a session started with `pifi run` is started again with: the directory, environment, Pi
 * and configuration flags it was launched with (`wakeArgs`; PiFi selects the session), as a Pi
 * started from a terminal. The environment is the launch's alone, not the host agent's: every
 * other variable is removed. Its extensions are its own, so the host's extra ones are not added.
 */
function launchedStart(
  spec: LaunchSpec,
  workspacePath: string,
): {
  cwd: string;
  env: Record<string, string | undefined>;
  piBin: string;
  extraArgs: string[];
  extensions: string[];
  launch: "terminal";
} {
  const env: Record<string, string | undefined> = {};
  for (const name of Object.keys(process.env)) env[name] = undefined;
  Object.assign(env, spec.env, { PIFI_POLICY_REQUIRED: "0" });
  return {
    // A directory that is gone since: the session's own, so it still starts.
    cwd: existsSync(spec.cwd) ? spec.cwd : workspacePath,
    env,
    piBin: spec.piBin,
    extraArgs: wakeArgs(spec.argv),
    extensions: [],
    launch: "terminal",
  };
}

function refuse(reason: string): { slept: false; reason: string } {
  return { slept: false, reason };
}

function realpathOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

function removeMarker(socketPath: string): void {
  try {
    rmSync(sessionMarkerPath(socketPath), { force: true });
  } catch {
    // best effort: the sweep removes what is left
  }
}

const ACTION_COMMAND_CAP_MS = 20_000;

/** An error from the commands wins; otherwise the adapter's own outcome, then the commands'. */
function mergeOutcomes(
  own: ActionOutcome | undefined,
  ran: ActionOutcome | undefined,
): ActionOutcome | undefined {
  if (ran?.tone === "error") return ran;
  return own ?? ran;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Human-readable summary of an answer. */
export function summarizeResponse(resp: InteractionResponse, presentation?: UINode): string {
  switch (resp.kind) {
    case "form": {
      const parts = Object.values(resp.values).map((v) =>
        typeof v === "string" ? v : Array.isArray(v) ? v.join(", ") : v.other,
      );
      const text = parts.filter((p) => p !== "").join("; ");
      return text ? `Answered: ${text}`.slice(0, 500) : "Answered";
    }
    case "confirm":
      return resp.confirmed ? "Confirmed" : "Declined";
    case "action": {
      const label = presentation ? findActionLabel(presentation, resp.actionId) : undefined;
      return label ?? resp.actionId;
    }
    case "cancel":
      return "Canceled";
  }
}

function findActionLabel(node: UINode, actionId: string): string | undefined {
  if (node.t === "actions") return node.actions.find((a) => a.id === actionId)?.label;
  if (node.t === "section") {
    for (const c of node.children) {
      const l = findActionLabel(c, actionId);
      if (l) return l;
    }
  }
  if (node.t === "tabs") {
    for (const tab of node.tabs) {
      for (const c of tab.children) {
        const l = findActionLabel(c, actionId);
        if (l) return l;
      }
    }
  }
  return undefined;
}

function toSdkRequest(req: PiDialogRequest): SdkUiRequest {
  const { type: _t, ...rest } = req;
  return rest as SdkUiRequest;
}

const UNSUPPORTED_ACTIONS = [
  { id: "abort", label: "Stop the run", tone: "danger" as const },
  { id: "message", label: "Send a message to Pi", tone: "primary" as const },
];

/** Presentation of an unsupported terminal-only `ctx.ui.custom()` call. */
export function unsupportedPresentation(): UINode {
  return ui.section(UNSUPPORTED_TITLE, [
    ui.text(UNSUPPORTED_TEXT),
    ui.actions(UNSUPPORTED_ACTIONS),
  ]);
}

/** Presentation of a dialog that can only be answered in a terminal session's terminal. */
export function terminalPromptPresentation(): UINode {
  return ui.section(TERMINAL_PROMPT_TITLE, [
    ui.text(TERMINAL_PROMPT_TEXT),
    ui.actions(UNSUPPORTED_ACTIONS),
  ]);
}

/**
 * Owns every live Pi session on this host: one `ManagedSession` per session (and at most one per
 * native session file), adapter dispatch, interactions, panels, and the mapping of runtime events
 * to durable host events.
 */
export class SessionSupervisor {
  private readonly opts: SupervisorOptions;
  private readonly db: HostDb;
  private readonly link: CoordinatorLink;
  private readonly live = new Map<string, Live>();
  private readonly cardGenerations = new WeakMap<ManagedSession, number>();
  private readonly records = new Map<string, HostSessionRecord>();
  /** Holders whose Pi switched sessions, by socket, until the next session is adopted. */
  private readonly switched = new Map<string, HeldSwitch>();
  private readonly adapterDiagnostics = new Map<string, Diagnostic[]>();
  private spawned = 0;
  private closing = false;
  /** Control changes for sessions this host has not created yet. */
  private readonly pendingControl = new Map<string, ControlState>();

  private readonly signIns: McpSignIns;
  private readonly providerSignIns: ProviderSignIns;

  constructor(opts: SupervisorOptions) {
    this.opts = opts;
    this.db = opts.db;
    this.link = opts.link;
    this.providerSignIns = new ProviderSignIns({
      piBin: opts.piBin,
      env: opts.env,
      log: opts.log,
    });
    this.signIns = new McpSignIns({
      piBin: opts.piBin,
      env: opts.env,
      runtimeDir: opts.runtimeDir,
      log: opts.log,
      onSignedIn: (id, server) => void this.reconnectAfterSignIn(id, server),
    });
    // Only live sessions load now (recovery needs them); the rest load on first use.
    for (const rec of this.db.allJson<HostSessionRecord>(
      "SELECT json FROM sessions WHERE json_extract(json, '$.runtime') IN (?, ?, ?, ?)",
      LIVE_RUNTIMES,
    )) {
      this.initializeWorkspaceRoot(rec);
      this.records.set(rec.id, rec);
    }
  }

  /** Legacy records started in their original cwd; never infer a broader repository root. */
  private initializeWorkspaceRoot(rec: HostSessionRecord): void {
    if (rec.workspaceRoot !== undefined) return;
    rec.workspaceRoot = rec.cwd;
    this.db.tx(() => this.saveRecord(rec));
  }

  /** A session's record; startup loads only live ones, the rest load on first use. */
  private getRecord(id: string): HostSessionRecord | undefined {
    let rec = this.records.get(id);
    if (!rec) {
      rec = this.db.getJson<HostSessionRecord>("SELECT json FROM sessions WHERE id = ?", [id]);
      if (rec) {
        this.initializeWorkspaceRoot(rec);
        this.records.set(id, rec);
      }
    }
    return rec;
  }

  /** Pi processes spawned since this supervisor started. */
  get spawnedProcesses(): number {
    return this.spawned;
  }

  /**
   * Host-agent restart: sessions recorded as live lost their Pi process with the previous agent.
   * Never auto-resume; expire their pending interactions. Sessions that were working become
   * interrupted with a notice; idle ones quietly become stopped (they resume when sent to).
   */
  recoverAfterRestart(): { interrupted: string[]; stopped: string[] } {
    const interrupted: string[] = [];
    const stopped: string[] = [];
    this.db.tx(() => {
      for (const rec of this.records.values()) {
        if (!LIVE_RUNTIMES.includes(rec.runtime)) continue;
        if (rec.terminal) {
          // Its Pi lives in a terminal holder that outlived the agent: reattach later.
          this.expirePending(rec.id, REATTACH_EXPIRED);
          this.reattachCandidates.push(rec.id);
          continue;
        }
        const next = this.markLost(rec, {
          detail: RESTART_DETAIL,
          notice: RESTART_NOTICE,
          expireSummary: "Host agent restarted before this question was answered",
        });
        (next === "interrupted" ? interrupted : stopped).push(rec.id);
      }
    });
    return { interrupted, stopped };
  }

  /** Sessions whose terminal holders may still run after a host-agent restart. */
  private readonly reattachCandidates: string[] = [];

  /**
   * Lost with the previous agent: never auto-resume; expire questions. Working sessions become
   * interrupted with `lost.detail` and the notice `lost.notice`; idle ones quietly become
   * stopped. `was` is the state
   * the previous agent recorded (default: the record as it is now). Call in a tx.
   */
  private markLost(
    rec: HostSessionRecord,
    lost: { detail: string; notice: string; expireSummary: string },
    was: Pick<HostSessionRecord, "runtime" | "compacting"> = rec,
  ): "interrupted" | "stopped" {
    const next = lostRuntime(was);
    rec.runtime = next;
    rec.runtimeDetail = next === "interrupted" ? lost.detail : null;
    rec.endedBy = "lost";
    rec.terminalWait = null;
    if (rec.bridge)
      rec.bridge = {
        ...rec.bridge,
        policyState: "lost",
        agentTools: false,
        messageDelivery: false,
        policyPhases: [],
      };
    rec.compacting = false;
    rec.queue = { steering: [], followUp: [] };
    this.setHolder(rec, null);
    rec.external = null;
    this.expirePending(rec.id, lost.expireSummary, true);
    if (next === "interrupted") {
      const item: TranscriptItem = {
        id: newId("itm"),
        sessionId: rec.id,
        order: rec.nextOrder++,
        at: nowIso(),
        kind: "notice",
        data: { level: "warning", text: lost.notice },
      };
      this.link.emit({ type: "transcript.item", sessionId: rec.id, data: item });
    }
    this.saveAndEmit(rec);
    return next;
  }

  /**
   * Stop terminal holders no session record refers to (a record lost in a crash, a start that
   * never finished). Killed, not adopted: with no record there is no session, run or control state
   * to attach them to, and Pi's conversation is safe in its native session file. Only this agent's
   * own socket directories are scanned (see `socketDirs`), so other agents' holders are untouched.
   */
  async sweepOrphanHolders(): Promise<HolderSweep> {
    const keep = new Set<string>();
    for (const rec of this.records.values()) if (rec.terminal) keep.add(rec.terminal.socketPath);
    // Records not loaded yet (startup loads only live ones) may still name a holder.
    for (const rec of this.db.allJson<HostSessionRecord>(
      "SELECT json FROM sessions WHERE json_extract(json, '$.terminal.socketPath') IS NOT NULL",
    )) {
      if (!this.records.has(rec.id) && rec.terminal) keep.add(rec.terminal.socketPath);
    }
    const dirs = socketDirs(this.opts.runtimeDir ?? join(tmpdir(), "pifi"));
    // Holders `pifi run` started have no record until they are adopted: keep each whose Pi is up.
    for (const path of launchedHolders(dirs)) keep.add(path);
    const swept = await sweepHolders({ dirs, keep });
    swept.filesDeleted += this.sweepLaunchSpecs();
    return swept;
  }

  // ---- launch specs of sessions started with `pifi run` ----

  /** Where a session's launch spec is kept, or null without a launch directory (or a safe id). */
  private launchFile(sessionId: string): string | null {
    const dir = this.opts.launchDir;
    return dir && SAFE_ID.test(sessionId) ? join(dir, `${sessionId}.json`) : null;
  }

  /**
   * Keep how the holder at `socketPath` was launched (the spec `pifi run` wrote beside it) for
   * this session, so it wakes and restarts the same way. A holder without one (an older `pifi
   * run`) leaves no stale spec behind: the session then starts again as an ordinary one.
   */
  private keepLaunch(
    sessionId: string,
    socketPath: string,
    fallback: LaunchSpec | null = null,
  ): void {
    const file = this.launchFile(sessionId);
    if (!file) return;
    try {
      const spec = readSpec(specPath(socketPath)) ?? fallback;
      if (!spec) {
        rmSync(file, { force: true });
        return;
      }
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeSpec(file, spec);
    } catch (err) {
      this.opts.log.warn(
        { sessionId, err: errorMessage(err) },
        "could not keep how a terminal session was launched",
      );
    }
  }

  /** The launch spec kept for this session, marked as used; null when there is none. */
  private useLaunch(sessionId: string): LaunchSpec | null {
    const file = this.launchFile(sessionId);
    if (!file) return null;
    const spec = readSpec(file);
    if (!spec) return null;
    try {
      const now = new Date();
      utimesSync(file, now, now);
    } catch {
      // the sweep may delete it a little early
    }
    return spec;
  }

  /** Delete a session's launch spec: it ended for good (quit, replaced) or was archived. */
  private forgetLaunch(sessionId: string): void {
    const file = this.launchFile(sessionId);
    if (!file) return;
    try {
      rmSync(file, { force: true });
    } catch (err) {
      this.opts.log.debug({ sessionId, err: errorMessage(err) }, "could not delete a launch spec");
    }
  }

  /** Delete launch specs unused for 30 days (a live session's is in use). Returns how many. */
  private sweepLaunchSpecs(now = Date.now()): number {
    const dir = this.opts.launchDir;
    if (!dir) return 0;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return 0;
    }
    let deleted = 0;
    for (const name of names) {
      const id = name.endsWith(".json") ? name.slice(0, -5) : null;
      if (!id || this.live.has(id)) continue;
      const file = join(dir, name);
      try {
        if (now - statSync(file).mtimeMs <= LAUNCH_SPEC_MAX_AGE_MS) continue;
        rmSync(file, { force: true });
        deleted++;
      } catch {
        // best effort
      }
    }
    return deleted;
  }

  /**
   * After `recoverAfterRestart()`: reattach to the terminal holders of sessions that were live.
   * A holder that is gone loses its session like an RPC one: `lost` (interrupted) if it was
   * working, `stopped` if it was idle.
   */
  async reattachTerminals(): Promise<{
    reattached: string[];
    lost: string[];
    stopped: string[];
    starting: string[];
  }> {
    const reattached: string[] = [];
    const lost: string[] = [];
    const stopped: string[] = [];
    const starting: string[] = [];
    for (const id of this.reattachCandidates.splice(0)) {
      const rec = this.getRecord(id);
      if (!rec?.terminal) continue;
      const was = { runtime: rec.runtime, compacting: rec.compacting };
      if (was.runtime === "starting") {
        // Pi may wait on a trust prompt for a long time: finish starting in the background.
        starting.push(rec.id);
        void this.reattachOne(rec, was)
          .then((result) =>
            this.opts.log.info(
              { sessionId: rec.id, result },
              "starting terminal session reattached",
            ),
          )
          .catch((err: unknown) =>
            this.opts.log.warn(
              { sessionId: rec.id, err: errorMessage(err) },
              "starting terminal session could not be reattached",
            ),
          );
        continue;
      }
      const result = await this.reattachOne(rec, was);
      if (result === "reattached") reattached.push(rec.id);
      else if (result === "interrupted") lost.push(rec.id);
      else if (result === "stopped") stopped.push(rec.id);
    }
    return { reattached, lost, stopped, starting };
  }

  private async reattachOne(
    rec: HostSessionRecord,
    was: Pick<HostSessionRecord, "runtime" | "compacting">,
  ): Promise<"reattached" | "interrupted" | "stopped" | "detached"> {
    const socketPath = rec.terminal?.socketPath;
    if (!socketPath) return "stopped";
    // A holder an older agent started has no marker yet.
    this.setHolder(rec, socketPath);
    const l = this.newLive(rec);
    this.live.set(rec.id, l);
    const ms = new ManagedSession({
      sessionId: rec.id,
      cwd: rec.cwd,
      title: rec.title,
      profile: rec.profile,
      nativeHandle: rec.nativeHandle,
      piBin: this.opts.piBin,
      env: this.opts.env,
      runtimeDir: this.opts.runtimeDir,
      nextOrder: rec.nextOrder,
      transport: "terminal",
      media: this.opts.media,
      terminalSocket: socketPath,
      reattachStarting: was.runtime === "starting",
      initialOutcome: {
        terminalWait: rec.terminalWait ?? null,
        runError: rec.runError ?? null,
      },
    });
    l.ms = ms;
    this.wire(l, ms);
    this.enqueue(l, async () => {
      await this.openAdapters(l, rec.cwd);
    });
    try {
      await ms.start();
      l.markStartReady();
      l.connectorUpdate.reconcile();
      await l.chain;
      // Stopped while it was still starting: nothing to mark lost.
      if (ms.runtime === "stopped") return "stopped";
      return "reattached";
    } catch (err) {
      if (this.closing) {
        // The agent is stopping again: keep the record so the next agent reattaches.
        this.teardown(l);
        return "detached";
      }
      const reason = errorMessage(err);
      this.opts.log.warn(
        { sessionId: rec.id, err: reason },
        "terminal session could not be reattached",
      );
      this.teardown(l);
      return this.db.tx(() =>
        this.markLost(
          rec,
          {
            detail: `${RESTART_TERMINAL_LOST_DETAIL} (${reason})`,
            notice: terminalLostNotice(reason),
            expireSummary: "Host agent restarted before this question was answered",
          },
          was,
        ),
      );
    }
  }

  private newLive(rec: HostSessionRecord): Live {
    let markStartReady!: () => void;
    const startReady = new Promise<void>((resolve) => {
      markStartReady = resolve;
    });
    // A new attachment has its own accounting epoch, even when Pi's bridge survived reattach.
    // Drop prior evidence before the starting/reattached record can be published.
    if (rec.stats?.watermark) {
      const { watermark: _, ...stats } = rec.stats;
      rec.stats = stats;
    }
    const l: Live = {
      rec,
      ms: null,
      broker: null,
      binding: null,
      registry: null,
      adapters: null,
      claims: new Map(),
      byPiRequest: new Map(),
      chain: Promise.resolve(),
      queuedWork: 0,
      connectorUpdate: new ConnectorUpdate({
        state: () => this.connectorUpdateState(l),
        attempt: (target, isCurrent) => this.tryConnectorUpdate(l, target, isCurrent),
        onPendingChange: () => {
          if (!this.closing && this.live.get(rec.id) === l) this.db.tx(() => this.saveAndEmit(rec));
        },
        onFailure: (err) => {
          this.opts.log.warn(
            { sessionId: rec.id, err: errorMessage(err) },
            "Automatic Pi connector reload failed; leaving manual reload available",
          );
        },
      }),
      statuses: new Map(),
      pluginState: new Map(),
      mcp: null,
      mcpNotes: new Map(),
      mcpPanelsRetired: false,
      genericPanels: new TickThrottle((_slot, panel) => this.setPanel(rec.id, panel)),
      subagents: new Map(),
      awaitingSettled: false,
      deferredIdle: null,
      accountingRuntimeId: randomUUID(),
      bridgeRuntimeId: null,
      accountingNativeSessionId: rec.nativeHandle?.sessionId ?? null,
      settleSeq: 0,
      usageEpoch: 0,
      statsRequest: 0,
      terminalPrompt: null,
      adapterMaintenance: false,
      adapterActionCount: 0,
      adapterRefreshPending: null,
      adapterRefreshAttempted: null,
      adaptersWithoutResources: false,
      nativeDialogOpen: false,
      launchPromptPending: false,
      offeredStatusSlots: new Set(),
      startReady,
      started: false,
      markStartReady: () => {
        l.started = true;
        markStartReady();
      },
    };
    return l;
  }

  private async adapterResources(l: Live) {
    // Pi may spend its startup budget compiling extensions or asking for project trust.
    // The short inspection deadline starts only once get_state has confirmed readiness.
    await l.startReady;
    const ms = l.ms;
    let projectTrusted: boolean | null = null;
    let reportedExtensionPaths: string[] = [];
    const unavailable = {
      status: "unavailable" as const,
      extensions: [],
      diagnostics: [] as string[],
    };
    const extensionsDisabled =
      l.rec.profile.resources === "vanilla" || l.rec.profile.extraArgs.includes("--no-extensions");
    if (extensionsDisabled)
      return {
        resources: { ...unavailable, status: "available" as const },
        projectTrusted,
        reportedExtensionPaths,
        extensionsDisabled,
      };
    try {
      if (!ms?.isAlive) throw new Error("Pi stopped before resource inspection");
      // Resource inspection has its own authenticated read-only binding. It must not
      // inherit the Pi-version gate for optional orchestration/policy enforcement.
      if (!ms.bridgeFeatures) {
        await new Promise<void>((resolve, reject) => {
          const ready = () => {
            clearTimeout(timer);
            ms.off("exit", exited);
            resolve();
          };
          const exited = () => {
            clearTimeout(timer);
            ms.off("bridge_features", ready);
            reject(new Error("Pi stopped before reporting resources"));
          };
          const timer = setTimeout(() => {
            ms.off("bridge_features", ready);
            ms.off("exit", exited);
            reject(new Error("Pi resource snapshot is unavailable"));
          }, 5000);
          ms.once("bridge_features", ready);
          ms.once("exit", exited);
        });
      }
      if (!ms.bridgeFeatures?.capabilities.resourceSnapshot)
        throw new Error("The live Pi bridge does not report resources");
      // A holder may announce the same runtime twice while attaching, replacing the first
      // configure. Retry only this read when an observed binding actually changed, never a
      // mutation or an unexplained timeout. Rapidly changing runtimes remain unavailable.
      for (let attempt = 0; attempt < 3; attempt++) {
        const binding = l.binding;
        try {
          await binding;
          if (binding !== l.binding) throw new Error("Pi resource binding changed");
          const runtimeId: string | undefined = ms.bridgeFeatures?.runtimeId;
          const snapshot = await ms.resources();
          if (ms.bridgeFeatures?.runtimeId !== runtimeId || l.ms !== ms || binding !== l.binding)
            throw new Error("Pi changed while reading resources");
          if (realpathOr(snapshot.cwd) !== realpathOr(l.rec.cwd))
            throw new Error("Pi resource snapshot belongs to another workspace");
          projectTrusted = snapshot.projectTrusted;
          reportedExtensionPaths = snapshot.reportedExtensionPaths;
          const resources = await resolveInstalledPiResources({
            piBin: this.opts.piBin ?? "pi",
            cwd: l.rec.cwd,
            env: { ...process.env, ...this.opts.env },
            projectTrusted: projectTrusted === true,
            extensionsDisabled,
          });
          if (ms.bridgeFeatures?.runtimeId !== runtimeId || l.ms !== ms || binding !== l.binding)
            throw new Error("Pi changed while resolving resources");
          return { resources, projectTrusted, reportedExtensionPaths, extensionsDisabled };
        } catch (err) {
          if (attempt < 2 && l.ms === ms && binding !== l.binding) continue;
          throw err;
        }
      }
      throw new Error("Pi resource binding did not settle");
    } catch (err) {
      unavailable.diagnostics.push(errorMessage(err));
      return { resources: unavailable, projectTrusted, reportedExtensionPaths, extensionsDisabled };
    }
  }

  private async openAdapters(
    l: Live,
    _workspacePath: string,
    replacing = false,
    firstLoad = false,
  ): Promise<string | null> {
    const discovery = await this.adapterResources(l);
    if (!replacing && !l.ms?.isAlive) return null;
    const managed = l.ms;
    const resourceRuntime = managed?.bridgeFeatures?.runtimeId ?? null;
    if (
      replacing &&
      discovery.resources.status === "unavailable" &&
      l.ms?.bridgeFeatures?.capabilities.resourceSnapshot
    ) {
      throw new PiFiError(
        "conflict",
        "Could not refresh Pi resources; the current adapters are unchanged",
        discovery.resources.diagnostics,
      );
    }
    const candidate = await this.opts.catalog.prepareSession({
      sessionId: l.rec.id,
      cwd: l.rec.cwd,
      ...discovery,
    });
    const effects: AdapterEffect[] = [];
    let committed = false;
    const next = candidate.registry.openSession({
      sessionId: l.rec.id,
      initialPanels: this.panels(l.rec.id),
      initialState: this.loadAdapterState(l.rec.id),
      emit: (effect) => {
        if (committed) {
          if (l.adapters === next && this.live.get(l.rec.id) === l) this.onAdapterEffect(l, effect);
        } else effects.push(effect);
      },
    });
    try {
      await next.restore();
      if (replacing && managed?.bridgeFeatures?.capabilities.resourceSnapshot) {
        const readiness = await managed.resources();
        if (readiness.pendingDialogs > 0)
          throw new PiFiError(
            "conflict",
            "Wait for Pi to finish and answer pending questions before reloading adapters.",
          );
      }
      if (l.ms !== managed || (managed?.bridgeFeatures?.runtimeId ?? null) !== resourceRuntime)
        throw new PiFiError(
          "conflict",
          "Pi changed while loading adapters; its current views are unchanged.",
        );
      if (this.live.get(l.rec.id) !== l || (replacing && !l.ms?.isAlive))
        throw new PiFiError("conflict", "Pi stopped while loading adapters");
      if (replacing && this.adapterReloadBlock(l, true, firstLoad))
        throw new PiFiError(
          "conflict",
          "Wait for Pi to finish and answer pending questions before reloading adapters.",
        );
      const old = l.adapters;
      const oldRegistry = l.registry;
      l.adapters = next;
      l.registry = candidate.registry;
      const previousGeneration = l.rec.adapterGeneration;
      l.rec.adapterGeneration = randomUUID();
      if (previousGeneration) l.rec.requiresAdapterGeneration = true;
      if (l.ms) this.cardGenerations.set(l.ms, (this.cardGenerations.get(l.ms) ?? 0) + 1);
      candidate.commit();
      old?.close();
      oldRegistry?.closeSession(l.rec.id);
      const loaded = new Set(
        next
          .statuses()
          .filter((s) => s.status === "active")
          .map((s) => s.adapterId),
      );
      this.db.tx(() => {
        this.saveAndEmit(l.rec);
        for (const panel of this.panels(l.rec.id)) {
          if (panel.adapterId !== GENERIC_ADAPTER_ID && !loaded.has(panel.adapterId))
            this.setPanel(l.rec.id, { ...panel, node: null });
          // Retained historical panels keep their old generation. Only effects published by
          // the replacement adapter may authorize actions against the new implementation.
        }
        committed = true;
        for (const effect of effects) this.onAdapterEffect(l, effect);
      });
      l.adaptersWithoutResources = discovery.resources.status === "unavailable";
      this.emitAdapters();
      await this.reconcileLegacyStatus(l);
      await this.replayStatuses(l);
      // The bridge reported after the inspection deadline but before this commit.
      const late = managed?.bridgeFeatures;
      if (l.adaptersWithoutResources && late?.capabilities.resourceSnapshot && l.ms === managed)
        this.refreshAdaptersFor(l, late.runtimeId);
      return resourceRuntime;
    } catch (err) {
      next.close();
      candidate.dispose();
      throw err;
    }
  }

  private adapterReloadBlock(
    l: Live | undefined,
    ignoreMaintenance = false,
    firstLoad = false,
  ): string | null {
    if (!l?.ms?.isAlive) return "Resume the session before reloading adapters.";
    if (l.rec.readOnly) return "This session is read-only.";
    if (
      (!ignoreMaintenance && l.adapterMaintenance) ||
      l.adapterActionCount > 0 ||
      l.nativeDialogOpen ||
      l.launchPromptPending ||
      (!firstLoad && l.ms.runtime !== "idle") ||
      l.ms.compacting ||
      this.pendingInteractions(l.rec.id).length > 0 ||
      this.db.get(
        "SELECT id FROM interactions WHERE session_id = ? AND state = 'unsupported' AND json_extract(json, '$.resolution') IS NULL LIMIT 1",
        [l.rec.id],
      ) ||
      (!firstLoad && (l.adapters?.activeToolCalls().length ?? 0) > 0) ||
      Object.keys(l.adapters?.queuedAnswers() ?? {}).length > 0
    ) {
      return "Wait for Pi to finish and answer pending questions before reloading adapters.";
    }
    return null;
  }

  private isAttached(l: Live, ms: ManagedSession): boolean {
    return !this.closing && this.live.get(l.rec.id) === l && l.ms === ms && ms.isAlive;
  }

  private piRefresh(rec: HostSessionRecord, ms: ManagedSession | null | undefined) {
    const capabilities = ms?.bridgeFeatures?.capabilities;
    return piRefreshOf({
      live: ms?.isAlive === true,
      external: !!rec.external,
      terminal: ms?.terminalSocket != null,
      canReload: capabilities?.resourceSnapshot === true && capabilities.freshReload === true,
    });
  }

  private connectorUpdateBinding(l: Live, ms: ManagedSession) {
    const hello = ms.bridgeFeatures;
    const binding = l.broker?.snapshot().configuration;
    return hello &&
      binding &&
      binding.runtimeId === hello.runtimeId &&
      binding.nativeSessionId === hello.nativeSessionId &&
      ms.nativeHandle?.sessionId === binding.nativeSessionId
      ? binding
      : null;
  }

  private connectorUpdateState(l: Live): ConnectorUpdateState {
    const ms = l.ms;
    if (!ms || !this.isAttached(l, ms)) return { targetFingerprint: null, readiness: "detached" };
    const update = ms.connectorUpdate;
    const targetFingerprint = update?.targetFingerprint ?? null;
    if (targetFingerprint !== null && update?.reportedFingerprint === targetFingerprint)
      return { targetFingerprint, readiness: "current" };
    if (
      !targetFingerprint ||
      !update?.reportedFingerprint ||
      !update.safeReload ||
      l.rec.readOnly ||
      ms.transport !== "terminal" ||
      ms.terminalSocket == null ||
      // The raw hello can precede the resource hello. Keep waiting in that case, but do not
      // send unless the resource hello actually establishes that the bridge is reloadable.
      (ms.bridgeFeatures && this.piRefresh(l.rec, ms) !== "reload")
    ) {
      return { targetFingerprint, readiness: "ineligible" };
    }
    const queue = ms.queue;
    if (
      !l.started ||
      l.rec.runtime !== "idle" ||
      this.starts.has(l.rec.id) ||
      l.awaitingSettled ||
      l.deferredIdle ||
      l.queuedWork > 0 ||
      queue.steering.length > 0 ||
      queue.followUp.length > 0 ||
      l.rec.terminalWait != null ||
      this.adapterReloadBlock(l)
    ) {
      return { targetFingerprint, readiness: "held" };
    }
    return {
      targetFingerprint,
      readiness: this.connectorUpdateBinding(l, ms) ? "ready" : "unbound",
    };
  }

  private async tryConnectorUpdate(
    l: Live,
    targetFingerprint: string,
    isCurrent: () => boolean,
  ): Promise<"deferred" | "updated"> {
    const ms = l.ms;
    if (!ms) return "deferred";
    const helloBinding = l.binding;
    const expected = this.connectorUpdateBinding(l, ms);
    const ready = () => {
      if (!isCurrent() || !this.isAttached(l, ms) || l.binding !== helloBinding) return false;
      const state = this.connectorUpdateState(l);
      return (
        state.readiness === "ready" &&
        state.targetFingerprint === targetFingerprint &&
        this.connectorUpdateBinding(l, ms)?.bindingId === expected?.bindingId
      );
    };
    if (!expected || !ready()) return "deferred";
    let snapshot: Awaited<ReturnType<ManagedSession["resources"]>>;
    try {
      snapshot = await ms.resources();
    } catch (error) {
      if (!ready()) return "deferred";
      throw error;
    }
    if (!ready()) return "deferred";
    if (
      snapshot.runtimeId !== expected.runtimeId ||
      snapshot.nativeSessionId !== expected.nativeSessionId ||
      snapshot.bindingId !== expected.bindingId
    ) {
      throw new PiFiError("conflict", "Pi resource snapshot does not match its live binding");
    }
    if (snapshot.hasEditorDraft || snapshot.pendingDialogs > 0) return "deferred";
    // Not on l.chain: the replacement hello and adapter events must be free to settle.
    l.adapterMaintenance = true;
    try {
      return await ms.reloadIfSafe({
        runtimeId: expected.runtimeId,
        nativeSessionId: expected.nativeSessionId,
        bindingId: expected.bindingId,
        targetFingerprint,
      });
    } finally {
      l.adapterMaintenance = false;
      if (this.isAttached(l, ms)) this.scheduleAdapterRefresh(l);
    }
  }

  sessionAdapters(sessionId: string): SessionAdaptersResult {
    const rec = this.requireRecord(sessionId);
    const l = this.live.get(sessionId);
    const statuses = new Map(l?.adapters?.statuses().map((s) => [s.adapterId, s]) ?? []);
    const blockedReason = this.adapterReloadBlock(l);
    return {
      generation: rec.adapterGeneration ?? null,
      runtimeId: l?.ms?.bridgeFeatures?.runtimeId ?? null,
      reloadable: blockedReason === null,
      blockedReason,
      adapters: this.opts.catalog
        .sessionInfo(sessionId)
        .slice(0, 256)
        .map((info) => ({
          ...info,
          runtimeStatus:
            info.status === "active"
              ? (statuses.get(info.id)?.status ?? "unavailable")
              : info.status === "disabled"
                ? "disabled"
                : "unavailable",
          runtimeDetail:
            (info.status === "active" ? statuses.get(info.id)?.detail : info.detail)?.slice(
              0,
              4000,
            ) ?? null,
        })),
      diagnostics: [
        ...this.opts.catalog
          .sessionDiagnostics(sessionId)
          .map((d) => ({ ...d, message: d.message.slice(0, 4000), at: nowIso() })),
        ...(this.adapterDiagnostics.get(sessionId) ?? []),
      ].slice(-100),
    };
  }

  /**
   * The tail of a log an active adapter's current panel shows (`adapter.ui.v3` log node). Only
   * a path named by such a node is served: the adapter cannot widen what the client may read.
   */
  async adapterLog(
    sessionId: string,
    adapterId: string,
    path: string,
  ): Promise<{ text: string; size: number; truncated: boolean; missing: boolean }> {
    this.requireRecord(sessionId);
    const refuse = () => new PiFiError("not_found", "No such adapter log");
    const active = this.live
      .get(sessionId)
      ?.adapters?.statuses()
      .some((a) => a.adapterId === adapterId && a.status === "active");
    if (!active) throw refuse();
    const shown = (node: UINode | null): boolean => {
      if (!node) return false;
      switch (node.t) {
        case "log":
          return node.path === path;
        case "section":
          return node.children.some(shown);
        case "list":
          return node.items.some(shown);
        case "tabs":
          return node.tabs.some((tab) => tab.children.some(shown));
        default:
          return false;
      }
    };
    if (!this.panels(sessionId).some((p) => p.adapterId === adapterId && shown(p.node)))
      throw refuse();
    const MAX = 65536;
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) return { text: "", size: 0, truncated: false, missing: true };
    const length = Math.min(info.size, MAX);
    const file = await open(path, "r");
    let text = "";
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, info.size - length);
      text = buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await file.close();
    }
    const truncated = info.size > MAX;
    if (truncated) text = text.slice(text.indexOf("\n") + 1);
    return { text, size: info.size, truncated, missing: false };
  }

  async reloadAdapters(sessionId: string, opts: { firstLoad?: boolean } = {}) {
    const firstLoad = opts.firstLoad === true;
    const l = this.live.get(sessionId);
    const blocked = this.adapterReloadBlock(l, false, firstLoad);
    if (blocked || !l) throw new PiFiError("conflict", blocked ?? "Session is unavailable");
    l.adapterMaintenance = true;
    const nativeAtStart = l.ms?.bridgeFeatures?.runtimeId ?? null;
    try {
      const task = l.chain.then(async () => {
        if (this.adapterReloadBlock(l, true, firstLoad))
          throw new PiFiError(
            "conflict",
            "Wait for Pi to finish and answer pending questions before reloading adapters.",
          );
        const refreshedRuntime = await this.openAdapters(l, l.rec.cwd, true, firstLoad);
        if (l.adapterRefreshPending === refreshedRuntime) l.adapterRefreshPending = null;
        this.diagnostic(sessionId, null, "info", "Adapters reloaded.");
      });
      l.chain = task.catch(() => {});
      await task;
      return { ok: true, generation: l.rec.adapterGeneration! };
    } finally {
      l.adapterMaintenance = false;
      // Do not retry failures in a loop. Only a newer native runtime warrants another refresh.
      if (l.adapterRefreshPending && l.adapterRefreshPending !== nativeAtStart)
        this.scheduleAdapterRefresh(l);
    }
  }

  /** Reopen the adapters for this native runtime once Pi is idle and no question is open. */
  private refreshAdaptersFor(l: Live, runtimeId: string): void {
    if (l.adapterRefreshPending !== runtimeId) {
      l.adapterRefreshPending = runtimeId;
      l.adapterRefreshAttempted = null;
    }
    const binding = l.binding;
    void Promise.resolve(binding).then(
      () => {
        if (l.binding === binding && l.adapterRefreshPending === runtimeId)
          this.scheduleAdapterRefresh(l);
      },
      () => {},
    );
  }

  private scheduleAdapterRefresh(l: Live): void {
    // A first load that missed Pi's resources may run mid-turn: until it does, every adapter is
    // disabled and each chip is generic. Dialogs, queued answers and compaction still block it.
    const firstLoad = l.adaptersWithoutResources;
    if (
      this.closing ||
      this.live.get(l.rec.id) !== l ||
      !l.adapterRefreshPending ||
      l.adapterRefreshAttempted === l.adapterRefreshPending ||
      !l.adapters ||
      this.adapterReloadBlock(l, false, firstLoad)
    )
      return;
    l.adapterRefreshAttempted = l.adapterRefreshPending;
    void this.reloadAdapters(l.rec.id, { firstLoad }).catch((err) => {
      this.diagnostic(
        l.rec.id,
        null,
        "warning",
        `Adapters could not refresh after Pi reload: ${errorMessage(err)}`,
      );
    });
  }

  record(sessionId: string): HostSessionRecord | undefined {
    return this.getRecord(sessionId);
  }

  /** Tester samples use the independent read lane; never start/revive or prompt Pi. */
  async classifyPolicySample(
    input: HostPolicySampleRequest,
    signal?: AbortSignal,
  ): Promise<HostPolicySampleResult> {
    signal?.throwIfAborted();
    const request = HostPolicySampleRequest.parse(input);
    const l = this.live.get(request.sessionId);
    if (!l?.ms?.isAlive || !l.broker || !l.classifyPolicySample)
      throw new PiFiError(
        "unsupported_capability",
        "Select a session with policy support to test this rule.",
      );
    return l.classifyPolicySample(request, signal);
  }

  isLive(sessionId: string): boolean {
    return this.live.get(sessionId)?.ms?.isAlive === true;
  }

  liveSessionIds(): string[] {
    return [...this.live.keys()];
  }

  managedSession(sessionId: string): ManagedSession | null {
    return this.live.get(sessionId)?.ms ?? null;
  }

  /** Delivery is a direct, binding-fenced lane, never a native Pi prompt/RPC. */
  deliveryBridge(sessionId: string): MessageDeliveryBridge | null {
    const l = this.live.get(sessionId);
    const ms = l?.ms;
    const snapshot = l?.broker?.snapshot();
    const configuration = snapshot?.configuration;
    if (!l || !ms?.isAlive || !configuration || !snapshot?.bridge?.messageDelivery) return null;
    const { runtimeId, nativeSessionId, bindingId } = configuration;
    const assertCurrent = (accept: boolean) => {
      const current = l.broker?.snapshot();
      const c = current?.configuration;
      const hello = ms.bridgeFeatures;
      if (
        this.closing ||
        this.live.get(sessionId) !== l ||
        l.ms !== ms ||
        !ms.isAlive ||
        !current?.bridge?.messageDelivery ||
        !c ||
        c.runtimeId !== runtimeId ||
        c.nativeSessionId !== nativeSessionId ||
        c.bindingId !== bindingId ||
        hello?.runtimeId !== runtimeId ||
        hello.nativeSessionId !== nativeSessionId ||
        (accept && (!this.link.connected || !c.coordinatorConnected))
      )
        throw new PiFiError(
          "host_unreachable",
          "Message delivery binding is unavailable or obsolete",
        );
    };
    return {
      runtimeId,
      nativeSessionId,
      bindingId,
      accept: (args, options) => {
        assertCurrent(true);
        return ms.bridgeRequest<DeliveryEvidence>("delivery.accept", args, options);
      },
      status: (args, options) => {
        assertCurrent(false);
        return ms.bridgeRequest<DeliveryEvidence>("delivery.status", args, options);
      },
    };
  }

  /** Required launches refuse unsupported installations/coordinators before spawning Pi. */
  private assertPolicySupport(): void {
    const pi = this.opts.pi();
    if (
      !pi.compatible ||
      !supportsAgentBridge(pi.version) ||
      !this.opts.broker ||
      !this.link.connected ||
      !this.link.negotiatedFeatures.has("agentRequests.v1") ||
      !this.link.negotiatedFeatures.has("policies.v1")
    )
      throw new PiFiError(
        "unsupported_capability",
        `Required policies need Pi ${PI_POLICY_RANGE} and a negotiated policy broker`,
      );
  }

  private async recordHumanInput(l: Live): Promise<void> {
    // Legacy live holders/coordinators stay usable, but cannot claim agent causality/protection.
    if (!l.broker || !l.ms?.bridgeFeatures) {
      if (l.rec.policyRequired)
        throw new PiFiError(
          "unsupported_capability",
          "Required human-input recording is unavailable",
        );
      return;
    }
    // Disabled local configurations still support native input history on old coordinators.
    await l.binding;
    await l.broker.humanInput();
  }

  /**
   * Set or clear the holder a record runs in, keeping the session marker beside the holder's
   * socket in step (`sessionMarkerPath`: the session id, for a terminal on this machine to attach
   * directly). An enrolled Pi's socket is its own, not a holder's: it gets no marker.
   */
  private setHolder(rec: HostSessionRecord, socketPath: string | null): void {
    const old = rec.terminal?.socketPath;
    if (old && old !== socketPath) removeMarker(old);
    rec.terminal = socketPath ? { socketPath } : null;
    if (!socketPath || rec.external) return;
    try {
      writeFileSync(sessionMarkerPath(socketPath), rec.id, { mode: 0o600 });
    } catch (err) {
      this.opts.log.debug(
        { sessionId: rec.id, err: errorMessage(err) },
        "could not write the session marker",
      );
    }
  }

  /**
   * Whether the holder at `path` runs a Pi PiFi held that switched sessions and whose next session
   * is not adopted yet (it has no launch marker, unlike one `pifi run` started).
   */
  switchedHolder(path: string): boolean {
    return this.switched.has(path);
  }

  /** Whether a live session is attached through this socket. */
  usesSocket(path: string): boolean {
    for (const l of this.live.values()) if (l.rec.terminal?.socketPath === path) return true;
    return false;
  }

  /**
   * Adopt a Pi the user started that enrolled through `socketPath` (see `ExternalSessionWatcher`):
   * a record (reused for the same session file) attached like a holder that outlived the agent.
   */
  adoptExternal(socketPath: string, meta: EnrollMeta): Promise<"adopted" | "skipped"> {
    return this.adopt(socketPath, meta, { external: true });
  }

  /**
   * Adopt a holder `pifi run` started (`term-*.sock` with the meta its Pi wrote): a held session
   * with `launch: "terminal"` (a record reused for the same session file), attached like a holder
   * that outlived the agent. It keeps local tool permissions, like an enrolled Pi.
   */
  adoptLaunched(socketPath: string, meta: EnrollMeta): Promise<"adopted" | "skipped"> {
    return this.adopt(socketPath, meta, { external: false });
  }

  private async adopt(
    socketPath: string,
    meta: EnrollMeta,
    kind: { external: boolean },
  ): Promise<"adopted" | "skipped"> {
    // A held Pi that switched sessions: the next session is started as the one it left was.
    const inherit = kind.external ? undefined : this.switched.get(socketPath);
    // Only `pifi run` reads a redirect; a Pi PiFi started is offered again later instead.
    const redirectable = !kind.external && (!inherit || inherit.launch === "terminal");
    const file = realpathOr(meta.sessionFile);
    for (const l of this.live.values()) {
      const other = l.rec.nativeHandle?.sessionFile;
      if (other && realpathOr(other) === file) {
        this.opts.log.info(
          { sessionId: l.rec.id, socketPath },
          `${kind.external ? "external Pi" : "launched holder"} skipped: its session is already live`,
        );
        // A second Pi would write the same session file: `pifi run` attaches to this one instead.
        if (redirectable) this.redirect(socketPath, l.rec.id, "live");
        return "skipped";
      }
    }
    const known =
      [...this.records.values()].find((r) => r.nativeHandle?.sessionFile === meta.sessionFile) ??
      this.db.allJson<HostSessionRecord>(
        "SELECT json FROM sessions WHERE json_extract(json, '$.nativeHandle.sessionFile') = ?",
        [meta.sessionFile],
      )[0];
    const read = known ? structuredClone(this.records.get(known.id) ?? known) : null;
    if (
      redirectable &&
      read &&
      (read.taskId || read.runId || read.policyRequired === true || read.controlMode !== "human")
    ) {
      // A task's, a run's, a policy's or an automation's session stays PiFi's: adopting it as
      // started in a terminal would drop its policy and control.
      this.opts.log.info(
        { sessionId: read.id, socketPath },
        "launched holder skipped: PiFi manages its session",
      );
      this.redirect(socketPath, read.id, "managed");
      return "skipped";
    }
    const now = nowIso();
    const rec: HostSessionRecord = known
      ? { ...(this.records.get(known.id) ?? known) }
      : {
          id: newId("ses"),
          title: readSessionNameSync(meta.sessionFile) ?? (basename(meta.cwd) || "Terminal"),
          subtitle: null,
          cwd: meta.cwd,
          workspaceRoot: inherit ? (inherit.workspaceRoot ?? meta.cwd) : meta.cwd,
          projectId: inherit?.projectId ?? null,
          workspaceId: inherit?.workspaceId ?? null,
          runId: null,
          taskId: null,
          dispatchKey: null,
          profile: inherit?.profile ?? EXTERNAL_PROFILE,
          nativeHandle: { sessionId: meta.sessionId, sessionFile: meta.sessionFile },
          policyRequired: inherit?.policyRequired ?? false,
          runtime: "starting",
          runtimeDetail: null,
          controlRevision: 1,
          controlMode: inherit?.controlMode ?? "human",
          origin: inherit?.origin ?? "human",
          readOnly: false,
          // Started in PiFi stays so (the coordinator then keeps its project and workspace);
          // anything else is a conversation the coordinator places by its folder.
          provenance: inherit?.provenance === "created" ? "created" : "imported",
          nextOrder: 0,
          queue: { steering: [], followUp: [] },
          stats: null,
          lastAssistantText: null,
          lastActivityAt: now,
          createdAt: now,
        };
    // The same Pi keeps its policy hooks: a required policy stays required in what it switched to.
    if (inherit?.policyRequired) rec.policyRequired = true;
    rec.runtime = "starting";
    if (kind.external) {
      rec.runtimeDetail = "Attaching to your terminal…";
      rec.external = { client: meta.client };
      rec.place = meta.client ? { terminalId: meta.client, pane: meta.pane ?? null } : null;
      rec.launch = null;
    } else {
      rec.runtimeDetail = "Attaching…";
      rec.external = null;
      rec.place = null;
    }
    this.setHolder(rec, socketPath);
    rec.endedAt = null;
    rec.lastActivityAt = now;
    this.records.set(rec.id, rec);
    this.db.tx(() => this.saveAndEmit(rec));
    const result = await this.reattachOne(rec, { runtime: "idle", compacting: false });
    if (kind.external) return result === "reattached" ? "adopted" : "skipped";
    if (result === "reattached") {
      if (inherit) this.switched.delete(socketPath);
      // Only a Pi that is attached is known to be the one the terminal started.
      rec.launch = inherit ? inherit.launch : "terminal";
      if (rec.launch === "terminal") this.keepLaunch(rec.id, socketPath, inherit?.spec ?? null);
      this.db.tx(() => this.saveAndEmit(rec));
      return "adopted";
    }
    if (read) {
      // Nothing was adopted: the session is as it was before this holder came along (in place, so
      // anything still holding the record sees it too).
      for (const key of Object.keys(rec)) delete (rec as unknown as Record<string, unknown>)[key];
      Object.assign(rec, read);
      this.db.tx(() => this.saveAndEmit(rec));
    }
    return "skipped";
  }

  /** Tell `pifi run` (through a file beside its holder's socket) to attach to `sessionId`. */
  private redirect(socketPath: string, sessionId: string, reason: "live" | "managed"): void {
    try {
      writeFileSync(redirectPath(socketPath), JSON.stringify({ sessionId, reason }), {
        mode: 0o600,
      });
    } catch (err) {
      this.opts.log.warn(
        { sessionId, socketPath, err: errorMessage(err) },
        "could not write the redirect file",
      );
    }
  }

  /** Whether a live session runs in `path` (or below it). */
  hasActiveSession(path: string): boolean {
    const target = realpathOr(path);
    for (const l of this.live.values()) {
      const cwd = realpathOr(l.rec.cwd);
      if (cwd === target || cwd.startsWith(target + sep)) return true;
    }
    return false;
  }

  /** Pi's pid for every live session whose directory is `path` or below it. */
  sessionPids(path: string): number[] {
    const target = realpathOr(path);
    const pids: number[] = [];
    for (const l of this.live.values()) {
      const cwd = realpathOr(l.rec.cwd);
      const pid = l.ms?.pid;
      if (pid !== undefined && (cwd === target || cwd.startsWith(target + sep))) pids.push(pid);
    }
    return pids;
  }

  /** The Session entity as the host knows it (coordinator-owned fields are placeholders). */
  toSession(rec: HostSessionRecord): Session {
    const l = this.live.get(rec.id);
    const ms = l?.ms;
    return {
      id: rec.id,
      title: rec.title,
      subtitle: rec.subtitle,
      hostId: this.opts.hostId,
      workspaceId: rec.workspaceId,
      projectId: rec.projectId,
      cwd: rec.cwd,
      nativeHandle: rec.nativeHandle,
      profileSnapshot: rec.profile,
      runtime: rec.runtime,
      runtimeDetail: rec.runtimeDetail,
      endedBy: rec.endedBy ?? null,
      connectivity: "connected",
      runId: rec.runId,
      taskId: rec.taskId,
      provenance: rec.provenance,
      readOnly: rec.readOnly,
      lastActivityAt: rec.lastActivityAt,
      archivedAt: null,
      queue: rec.queue,
      stats: rec.stats,
      model: rec.model ?? null,
      thinking: rec.thinking ?? null,
      compacting: rec.compacting ?? false,
      promptCache: rec.promptCache ?? null,
      mcp: this.mcpOf(rec.id),
      connectorStale: ms?.connectorStale === true,
      connectorUpdatePending: l?.connectorUpdate.pending === true,
      piRefresh: this.piRefresh(rec, ms),
      lastAssistantText: rec.lastAssistantText,
      createdAt: rec.createdAt,
      terminal: rec.terminal != null && !rec.external,
      external: rec.external ?? null,
      treeNavigation: !!rec.external && ms?.isAlive === true && ms.treeNavigation,
      place: rec.place ?? null,
      viewers: l?.viewers ?? [],
      background: backgroundHolds(l?.pluginState.get(HOLDS_KEY)),
      launch: rec.launch ?? null,
      terminalWait: rec.terminalWait ?? null,
      runError: rec.runError ?? null,
      ...(rec.bridge ? { bridge: rec.bridge } : {}),
      ...(rec.adapterGeneration ? { adapterGeneration: rec.adapterGeneration } : {}),
    };
  }

  // ---- control ----

  controlOf(
    sessionId: string,
  ): { controlRevision: number; controlMode: "automation" | "human" } | null {
    const rec = this.getRecord(sessionId);
    return rec ? { controlRevision: rec.controlRevision, controlMode: rec.controlMode } : null;
  }

  /**
   * Apply a control change. Human control wins at an equal revision; automation needs a strictly
   * newer one, so a launch replaying its own revision can never undo a takeover. A session this
   * host does not know yet (a launch still preparing its worktree) keeps the change until
   * `start()` creates it.
   */
  setControl(sessionId: string, controlRevision: number, mode: "automation" | "human") {
    const next: ControlState = { controlRevision, controlMode: mode };
    const rec = this.getRecord(sessionId);
    if (!rec) {
      const pending = this.pendingControl.get(sessionId);
      if (!pending || supersedes(next, pending)) this.pendingControl.set(sessionId, next);
      return { ...this.pendingControl.get(sessionId)! };
    }
    if (supersedes(next, rec)) {
      rec.controlRevision = controlRevision;
      rec.controlMode = mode;
      this.db.tx(() => this.saveRecord(rec));
    }
    return { controlRevision: rec.controlRevision, controlMode: rec.controlMode };
  }

  /**
   * An automation command with a strictly newer revision was accepted: the coordinator only
   * sends those after returning the run to automation, so record automation control too (a
   * missed `setControl` must not stall later continuations).
   */
  noteRevision(sessionId: string, controlRevision: number): void {
    const rec = this.getRecord(sessionId);
    if (rec && controlRevision > rec.controlRevision) {
      rec.controlRevision = controlRevision;
      rec.controlMode = "automation";
      this.db.tx(() => this.saveRecord(rec));
    }
  }

  // ---- lifecycle ----

  /** Start or resume a session. Never starts a second process for a live session or file. */
  async start(p: StartParams): Promise<StartResult> {
    if (this.closing) throw new PiFiError("host_unreachable", "Host agent is shutting down");
    // A start for this session is already in flight: let it finish, then decide.
    await this.starts.get(p.sessionId)?.done.catch(() => {});
    if (this.closing) throw new PiFiError("host_unreachable", "Host agent is shutting down");
    const existing = this.live.get(p.sessionId);
    const policyRequired =
      p.policyRequired === true || this.getRecord(p.sessionId)?.policyRequired === true;
    if (policyRequired) {
      this.assertPolicySupport();
      // An optional/legacy live process cannot acquire the required startup latch retroactively.
      if (existing && !existing.rec.policyRequired) {
        throw new PiFiError(
          "unsupported_capability",
          "Live session was not launched with required protection; explicitly stop and resume it",
        );
      }
      if (existing?.ms?.isAlive) {
        if (!existing.broker)
          throw new PiFiError("unsupported_capability", "Live session has no agent broker");
        await existing.broker.ready({ require: "policies" });
      }
    }
    if (existing) {
      if (existing.ms?.isAlive || existing.rec.runtime === "starting") {
        const promptError = await this.promptOnReuse(existing, p);
        return {
          sessionId: p.sessionId,
          nativeHandle: existing.rec.nativeHandle,
          workspacePath: existing.rec.cwd,
          runtime: existing.rec.runtime,
          reused: true,
          promptError,
        };
      }
      this.live.delete(p.sessionId);
      existing.connectorUpdate.dispose();
    }
    const abort = new AbortController();
    const done = this.startNew(p, abort.signal);
    this.starts.set(p.sessionId, { abort, done });
    try {
      return await done;
    } finally {
      if (this.starts.get(p.sessionId)?.done === done) this.starts.delete(p.sessionId);
    }
  }

  /** Starts in flight, so `stop()` can interrupt one that is still waiting for Pi. */
  private readonly starts = new Map<string, { abort: AbortController; done: Promise<unknown> }>();

  private async startNew(p: StartParams, signal: AbortSignal): Promise<StartResult> {
    if (p.readOnly) {
      throw new PiFiError("forbidden", "Read-only subagent view: live control is not supported");
    }
    const pi = this.opts.pi();
    if (!pi.compatible) {
      throw new PiFiError("pi_incompatible", pi.reason ?? "Pi is not available on this host");
    }
    if (p.role === "overseer") {
      if (!this.opts.overseerDir)
        throw new PiFiError("unsupported_capability", "This host cannot run Ask PiFi");
      mkdirSync(this.opts.overseerDir, { recursive: true, mode: 0o700 });
      // Its tools come only from PiFi: no profile flags or extra extensions that could add some.
      p = { ...p, workspacePath: this.opts.overseerDir, profile: { ...p.profile, extraArgs: [] } };
    }
    if (!existsSync(p.workspacePath) || !statSync(p.workspacePath).isDirectory()) {
      throw new PiFiError("not_found", `Workspace ${p.workspacePath} does not exist`);
    }
    const prev = this.getRecord(p.sessionId);
    const policyRequired = p.policyRequired === true || prev?.policyRequired === true;
    if (policyRequired) this.assertPolicySupport();
    // Started with `pifi run`: it wakes and restarts as it was launched (its arguments, directory,
    // environment and Pi), still from a terminal. Not when it must run with policies, which a Pi
    // started from a terminal does not install: then it starts as an ordinary session.
    const launch =
      prev?.launch === "terminal" &&
      !policyRequired &&
      p.role !== "overseer" &&
      this.opts.terminalSessions === true
        ? this.useLaunch(p.sessionId)
        : null;
    const nativeHandle = p.nativeHandle ?? prev?.nativeHandle ?? null;
    if (nativeHandle) {
      const file = realpathOr(nativeHandle.sessionFile);
      for (const l of this.live.values()) {
        const other = l.rec.nativeHandle?.sessionFile;
        if (other && realpathOr(other) === file) {
          throw new PiFiError("conflict", SESSION_LIVE_CONFLICT, { sessionId: l.rec.id });
        }
      }
    }

    let nextOrder = prev?.nextOrder ?? 0;
    if (!prev && nativeHandle && existsSync(nativeHandle.sessionFile)) {
      // A session imported by the coordinator: its cached items use orders 0..n-1.
      try {
        const native = await readNativeTranscript(nativeHandle.sessionFile, {
          piBin: this.opts.piBin,
        });
        nextOrder = native.items.length;
      } catch {
        nextOrder = 0;
      }
    }
    const t0 = Date.now();
    let adaptersMs = 0;
    const now = nowIso();
    // The newest control wins: the launch's own, the record's, or a takeover that arrived while
    // the launch was still preparing its workspace.
    let control: ControlState = { controlRevision: p.controlRevision, controlMode: p.controlMode };
    for (const c of [prev, this.pendingControl.get(p.sessionId)]) {
      if (c && supersedes(c, control)) {
        control = { controlRevision: c.controlRevision, controlMode: c.controlMode };
      }
    }
    this.pendingControl.delete(p.sessionId);
    const rec: HostSessionRecord = {
      id: p.sessionId,
      title: p.title,
      subtitle: prev?.subtitle ?? null,
      adapterGeneration: prev?.adapterGeneration,
      requiresAdapterGeneration: prev?.requiresAdapterGeneration,
      cwd: p.workspacePath,
      workspaceRoot: prev ? prev.workspaceRoot : p.workspacePath,
      projectId: p.projectId ?? prev?.projectId ?? null,
      workspaceId: prev?.workspaceId ?? null,
      runId: p.runId ?? prev?.runId ?? null,
      taskId: p.taskId ?? prev?.taskId ?? null,
      dispatchKey: p.dispatchKey ?? prev?.dispatchKey ?? null,
      profile: p.profile,
      nativeHandle,
      policyRequired,
      runtime: "starting",
      runtimeDetail: "Starting Pi…",
      controlRevision: control.controlRevision,
      controlMode: control.controlMode,
      origin: p.origin,
      readOnly: false,
      provenance: prev?.provenance ?? (nativeHandle ? "imported" : "created"),
      nextOrder,
      queue: { steering: [], followUp: [] },
      stats: prev?.stats ?? null,
      model: prev?.model ?? null,
      thinking: prev?.thinking ?? null,
      compacting: false,
      terminalWait: null,
      runError: null,
      lastAssistantText: prev?.lastAssistantText ?? null,
      lastActivityAt: now,
      createdAt: prev?.createdAt ?? now,
      ...(launch ? { launch: "terminal" as const } : {}),
    };
    this.records.set(rec.id, rec);
    const l = this.newLive(rec);
    l.launchPromptPending = p.initialPrompt !== null;
    this.live.set(rec.id, l);
    this.db.tx(() => this.saveAndEmit(rec));
    if (signal.aborted) return this.canceledStart(l);

    // Adapters load while Pi starts; Pi events queue behind them on the session chain.
    const adaptersStart = Date.now();
    this.enqueue(l, async () => {
      await this.openAdapters(l, p.workspacePath);
      adaptersMs = Date.now() - adaptersStart;
    });

    const ms = new ManagedSession({
      sessionId: rec.id,
      cwd: p.workspacePath,
      title: p.title,
      profile: p.profile,
      nativeHandle,
      piBin: this.opts.piBin,
      env: {
        ...this.opts.env,
        PIFI_POLICY_REQUIRED: policyRequired ? "1" : "0",
        ...(p.role === "overseer" ? { PIFI_BRIDGE_TOOLSET: "overseer" } : {}),
      },
      extensions: p.role === "overseer" ? [] : this.opts.extraExtensions,
      ...(p.role === "overseer"
        ? {
            extraArgs: [
              ...OVERSEER_PI_ARGS,
              ...(p.systemPrompt ? ["--system-prompt", p.systemPrompt] : []),
            ],
          }
        : {}),
      ...(launch ? launchedStart(launch, p.workspacePath) : {}),
      runtimeDir: this.opts.runtimeDir,
      nextOrder,
      // The Desk has no terminal to show: it always runs headless.
      transport: this.opts.terminalSessions && p.role !== "overseer" ? "terminal" : "rpc",
      media: this.opts.media,
    });
    l.ms = ms;
    this.wire(l, ms);
    const piStart = Date.now();
    try {
      await ms.start(signal);
      l.markStartReady();
      l.connectorUpdate.reconcile();
      await l.chain;
      if (policyRequired) {
        if (!l.broker) throw new PiFiError("unsupported_capability", "Agent broker is unavailable");
        await l.broker.ready({ require: "policies", signal, timeoutMs: 30_000 });
      }
      if (signal.aborted || ms.runtime === "stopped") {
        if (ms.process) this.spawned++;
        return this.canceledStart(l);
      }
      this.opts.log.info(
        {
          sessionId: rec.id,
          piStartMs: Date.now() - piStart,
          adaptersMs,
          totalMs: Date.now() - t0,
          transport: ms.transport,
        },
        "session started",
      );
      this.setHolder(rec, ms.terminalSocket ?? null);
      // As beside a holder `pifi run` started: a `/new` in it makes a session that wakes the same way.
      if (launch && ms.terminalSocket) {
        try {
          writeSpec(specPath(ms.terminalSocket), launch);
        } catch {
          // that next session starts again as an ordinary one
        }
      }
      rec.place = null;
      this.db.tx(() => this.saveAndEmit(rec));
    } catch (err) {
      if (ms.process) this.spawned++;
      // A protected startup must not leave an unprotected live Pi behind.
      if (policyRequired && !this.closing && ms.isAlive) await ms.stop();
      this.teardown(l);
      if (signal.aborted) return this.canceledStart(l);
      if (this.closing && rec.terminal) {
        // Detached at shutdown while Pi was still starting: keep the record for the next agent.
        throw err instanceof PiFiError
          ? err
          : new PiFiError("host_unreachable", "Host agent is shutting down");
      }
      this.setHolder(rec, null);
      rec.external = null;
      if (rec.runtime === "starting") {
        rec.runtime = "failed";
        rec.runtimeDetail = errorMessage(err);
      }
      this.db.tx(() => this.saveAndEmit(rec));
      throw err instanceof PiFiError
        ? err
        : new PiFiError("internal", `Pi failed to start: ${errorMessage(err)}`);
    }
    this.spawned++;
    let promptError: string | null;
    try {
      promptError = await this.sendInitialPrompt(l, ms, p);
    } finally {
      l.launchPromptPending = false;
      if (
        !this.closing &&
        this.live.get(rec.id) === l &&
        rec.runtime === "starting" &&
        ms.isAlive
      ) {
        rec.runtime = ms.runtime;
        this.db.tx(() => this.saveAndEmit(rec));
      }
    }
    return {
      sessionId: rec.id,
      nativeHandle: rec.nativeHandle,
      workspacePath: rec.cwd,
      runtime: rec.runtime,
      reused: false,
      promptError,
    };
  }

  /** A stop arrived while Pi was still starting: the session ends `stopped`, resolved, not thrown. */
  private canceledStart(l: Live): StartResult {
    const { rec } = l;
    this.setHolder(rec, null);
    rec.external = null;
    if (rec.runtime === "starting") {
      rec.runtime = "stopped";
      rec.runtimeDetail = null;
    }
    this.teardown(l);
    this.db.tx(() => this.saveAndEmit(rec));
    this.opts.log.info({ sessionId: rec.id }, "start canceled by stop");
    return {
      sessionId: rec.id,
      nativeHandle: rec.nativeHandle,
      workspacePath: rec.cwd,
      runtime: "stopped",
      reused: false,
      promptError: null,
    };
  }

  /**
   * Send a launch's prompt. The dispatch is marked before the prompt goes out, so a duplicate or
   * concurrent call never sends it twice. Returns why it was not delivered, or null.
   */
  private async sendInitialPrompt(
    l: Live,
    ms: ManagedSession,
    p: StartParams,
  ): Promise<string | null> {
    if (!p.initialPrompt) return null;
    // An automated launch taken over meanwhile starts Pi but never sends its prompt.
    if (p.origin === "automation" && l.rec.controlMode === "human") {
      this.opts.log.info(
        { sessionId: l.rec.id, controlRevision: l.rec.controlRevision },
        "launch prompt withheld: a person took over before it was sent",
      );
      return null;
    }
    if (p.dispatchKey) {
      l.rec.promptedDispatchKey = p.dispatchKey;
      this.db.tx(() => this.saveRecord(l.rec));
    }
    try {
      if (l.rec.policyRequired) await l.broker!.ready({ require: "policies" });
      if (p.origin === "human") await this.recordHumanInput(l);
      await ms.prompt(p.initialPrompt, [], "prompt");
      return null;
    } catch (err) {
      const msg = errorMessage(err);
      this.opts.log.warn({ sessionId: l.rec.id, err: msg }, "launch prompt failed");
      this.hostItem(l, "notice", { level: "error", text: `${PROMPT_NOT_SENT}: ${msg}` });
      return msg;
    }
  }

  /** A start that found the session already live: deliver a retry's own prompt, or say why not. */
  private async promptOnReuse(existing: Live, p: StartParams): Promise<string | null> {
    if (!p.initialPrompt) return null;
    let reason: string | null = null;
    if (p.dispatchKey) {
      if (existing.rec.promptedDispatchKey === p.dispatchKey) return null;
      if (existing.ms?.isAlive && existing.rec.runtime !== "starting") {
        return this.sendInitialPrompt(existing, existing.ms, p);
      }
      reason =
        existing.rec.runtime === "starting"
          ? "Session is still starting; the prompt was not sent"
          : "Session is not running; the prompt was not sent";
    } else {
      reason = PROMPT_NOT_SENT_LIVE;
    }
    this.hostItem(existing, "notice", {
      level: "error",
      text: reason === PROMPT_NOT_SENT_LIVE ? reason : `${PROMPT_NOT_SENT}: ${reason}`,
    });
    return reason;
  }

  async prompt(
    sessionId: string,
    text: string,
    images: { mimeType: string; data: string }[],
    mode: "prompt" | "steer" | "followUp",
    origin: "human" | "automation" = "human",
  ) {
    const ms = this.requireLive(sessionId, "prompt");
    const l = this.live.get(sessionId)!;
    if (l.adapterMaintenance)
      throw new PiFiError("conflict", "Adapters are reloading; wait before sending a message.");
    if (l.rec.policyRequired) await l.broker!.ready({ require: "policies" });
    if (origin === "human") await this.recordHumanInput(l);
    const { disposition, view } = await ms.prompt(text, images, mode);
    if (mode === "prompt" && disposition === "started") await this.autoTitle(sessionId, text);
    return { disposition, view };
  }

  /** A session still named by its placeholder takes its name from the first prompt that starts a turn. */
  private async autoTitle(sessionId: string, text: string): Promise<void> {
    const rec = this.getRecord(sessionId);
    if (!rec || !isPlaceholderTitle(rec.title)) return;
    const first = text.trim().split("\n")[0]?.trim() ?? "";
    // Commands and bash lines do not describe the session: wait for a real prompt.
    if (!first || first.startsWith("/") || first.startsWith("!")) return;
    try {
      await this.rename(sessionId, titleFrom(text));
    } catch (err) {
      this.opts.log.warn({ sessionId, err: errorMessage(err) }, "auto-title failed");
    }
  }

  /** Empty Pi's queue without touching the run; returns what was queued. */
  async clearQueue(sessionId: string) {
    const ms = this.requireLive(sessionId, "abort");
    return { cleared: await ms.clearQueue() };
  }

  async abort(sessionId: string, clearQueue: boolean) {
    const ms = this.requireLive(sessionId, "abort");
    const { cleared } = await ms.abort(clearQueue);
    return { cleared };
  }

  /**
   * Graceful stop; the runtime becomes `stopped`. A session that is not live is a no-op.
   * `forgetLaunch` (archive) also deletes how a terminal-started session was launched.
   */
  async stop(
    sessionId: string,
    opts: { forgetLaunch?: boolean } = {},
  ): Promise<{ runtime: RuntimeState }> {
    if (opts.forgetLaunch) this.forgetLaunch(sessionId);
    // A start still waiting for Pi is interrupted, not waited for.
    const pending = this.starts.get(sessionId);
    if (pending) {
      pending.abort.abort();
      await pending.done.catch(() => {});
    }
    const l = this.live.get(sessionId);
    if (l?.ms && l.rec.external) {
      // A Pi the user started is never quit from here: stop its turn and leave it running.
      if (l.rec.runtime === "running" || l.rec.runtime === "waiting_input") await l.ms.abort(false);
      return { runtime: l.rec.runtime };
    }
    if (!l?.ms) {
      // A session the coordinator is still creating (worktree, fork) has never reached this
      // host: there is nothing to stop, and stopping it must not fail its close.
      const rec = this.getRecord(sessionId);
      if (!rec) return { runtime: "stopped" as const };
      if (rec.runtime === "starting") {
        rec.runtime = "stopped";
        this.db.tx(() => this.saveAndEmit(rec));
      }
      return { runtime: rec.runtime };
    }
    await l.ms.stop();
    return { runtime: l.rec.runtime };
  }

  /**
   * Put an idle session to sleep: stop its Pi, ending it as `slept` (not archived; a prompt, a
   * message or a view wakes it), but only when nothing would be lost or interrupted. Refuses,
   * with the reason, unless it is a live PiFi-held session with a session file to resume from,
   * that is idle, waits on nothing in its terminal, has no queued work and no background work a
   * plugin holds, is open in no terminal a person opened (a mirror's own views do not count), runs
   * a current connector, and has an empty draft and no dialog. The coordinator decides when to
   * ask; this decides whether it is safe.
   */
  async sleep(sessionId: string): Promise<{ slept: boolean; reason?: string }> {
    const l = this.live.get(sessionId);
    const ms = l?.ms;
    if (!l || !ms || this.starts.has(sessionId) || !ms.isAlive) return refuse("not running");
    const blocked = (): string | null => {
      if (this.live.get(sessionId) !== l || l.ms !== ms || !ms.isAlive) return "not running";
      const { rec } = l;
      if (!LIVE_RUNTIMES.includes(rec.runtime)) return "not running";
      if (rec.external) return "not held by PiFi";
      // Pi writes its session file with the first reply: without one there is nothing to wake.
      if (!rec.nativeHandle || !existsSync(rec.nativeHandle.sessionFile))
        return "nothing to resume";
      if (rec.runtime !== "idle") return "busy";
      if (l.nativeDialogOpen || l.terminalPrompt !== null || rec.terminalWait)
        return "waiting in the terminal";
      if (rec.queue.steering.length > 0 || rec.queue.followUp.length > 0) return "queued work";
      if (backgroundHolds(l.pluginState.get(HOLDS_KEY)) > 0) return "background work";
      if ((l.viewers ?? []).some((v) => v.auto !== true)) return "open in a terminal";
      if (ms.connectorStale) return "connector out of date";
      return null;
    };
    const before = blocked();
    if (before) return refuse(before);
    // Only the bridge sees the editor: a draft typed in the terminal and not sent stays awake.
    let snapshot: { hasEditorDraft: boolean; pendingDialogs: number };
    try {
      snapshot = await ms.resources();
    } catch {
      return refuse("unsent draft");
    }
    if (snapshot.hasEditorDraft || snapshot.pendingDialogs > 0) return refuse("unsent draft");
    // Anything may have changed while the bridge answered.
    const after = blocked();
    if (after) return refuse(after);
    l.sleeping = true;
    try {
      await ms.stop();
    } catch (err) {
      l.sleeping = false;
      throw err;
    }
    if (this.live.get(sessionId) === l && ms.isAlive) {
      // Pi did not stop: whatever ends it later is not this sleep.
      l.sleeping = false;
      return refuse("not stopped");
    }
    this.opts.log.info({ sessionId }, "session slept");
    return { slept: true };
  }

  async rename(sessionId: string, title: string) {
    const rec = this.requireRecord(sessionId);
    const ms = this.live.get(sessionId)?.ms;
    if (ms?.isAlive) await ms.rename(title);
    rec.title = title;
    this.db.tx(() => this.saveAndEmit(rec));
    return { title };
  }

  async models(sessionId: string) {
    return { models: await this.requireLive(sessionId, "models").models() };
  }

  async commands(sessionId: string) {
    return { commands: await this.requireLive(sessionId, "commands").commands() };
  }

  async complete(sessionId: string, text: string) {
    return this.requireLive(sessionId, "complete").complete(text);
  }

  async reload(sessionId: string) {
    const ms = this.requireLive(sessionId, "reload");
    const l = this.live.get(sessionId)!;
    const blocked = this.adapterReloadBlock(l);
    if (blocked) throw new PiFiError("conflict", blocked);
    const snapshot = await ms.resources();
    if (!this.isAttached(l, ms)) throw new PiFiError("conflict", "Pi changed before reload.");
    // A terminal draft is carried across the reload by the bridge; an open dialog is not.
    if (snapshot.pendingDialogs > 0)
      throw new PiFiError("conflict", "Answer Pi's open question before reloading it.");
    const changed = this.adapterReloadBlock(l);
    if (changed) throw new PiFiError("conflict", changed);
    l.adapterMaintenance = true;
    try {
      await ms.reload();
    } finally {
      l.adapterMaintenance = false;
      if (this.isAttached(l, ms)) l.connectorUpdate.reconcile();
    }
    if (!this.isAttached(l, ms)) throw new PiFiError("conflict", "Pi changed during reload.");
    try {
      await this.reloadAdapters(sessionId);
    } catch (err) {
      throw new PiFiError(
        "conflict",
        `Pi reloaded, but its adapters could not refresh: ${errorMessage(err)}`,
      );
    }
    return { ok: true };
  }

  private piFile(sessionId: string): string {
    const file = this.requireRecord(sessionId).nativeHandle?.sessionFile;
    if (!file) throw new PiFiError("invalid_request", "This session has no Pi session file");
    return file;
  }

  async tree(sessionId: string) {
    const file = this.piFile(sessionId);
    const SM = await loadPiSessionManager(this.opts.piBin);
    if (!SM) {
      throw new PiFiError(
        "invalid_request",
        "Pi's SessionManager could not be loaded on this host",
      );
    }
    return {
      rows: treeRows(SM.open(file, dirname(file)), this.live.get(sessionId)?.ms?.leafId ?? null),
    };
  }

  /** Copy a session's conversation into a new Pi session for `cwd` (another worktree). */
  async forkTo(sessionId: string, cwd: string, toolCallId?: string) {
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
      throw new PiFiError("not_found", `Workspace ${cwd} does not exist`);
    }
    return forkSessionTo(this.piFile(sessionId), cwd, this.opts.piBin, undefined, toolCallId);
  }

  async branch(sessionId: string, entryId: string | null, fork: boolean) {
    return branchSession(
      this.piFile(sessionId),
      entryId,
      fork,
      this.opts.piBin,
      undefined,
      true,
      this.live.get(sessionId)?.ms?.leafId ?? null,
    );
  }

  /** Move the running Pi's leaf to an earlier message and rebuild the transcript from its branch. */
  async navigate(
    sessionId: string,
    entryId: string,
    summarize: boolean,
    instructions: string | null,
  ): Promise<{ items: TranscriptItem[]; prefill: string | null }> {
    const ms = this.requireLive(sessionId, "navigate");
    const l = this.live.get(sessionId)!;
    if (l.rec.external && !ms.treeNavigation) {
      throw new PiFiError("invalid_request", "Rewind isn’t available in this Pi.");
    }
    this.cardGenerations.set(ms, (this.cardGenerations.get(ms) ?? 0) + 1);
    const r = await ms.navigate(entryId, summarize, instructions);
    const start = ms.snapshot().nextOrder;
    const items = messagesToItems(entriesToMessages(r.entries as any[]), {
      sessionId,
      startOrder: start,
      fallbackAt: nowIso(),
      media: this.opts.media,
    });
    ms.reserveOrders(items.length);
    l.rec.nextOrder = ms.snapshot().nextOrder;
    this.db.tx(() => this.saveAndEmit(l.rec));
    void this.refreshStats(l);
    return { items, prefill: r.editorText };
  }

  async exportSession(sessionId: string) {
    const file = this.piFile(sessionId);
    const info = await stat(file).catch(() => null);
    if (!info) {
      throw new PiFiError("native_session_missing", `Native session file not found: ${file}`);
    }
    if (info.size > 50 * 1024 * 1024) {
      throw new PiFiError("invalid_request", "Session file is too large to export (over 50 MB)");
    }
    return { fileName: basename(file), content: await readFile(file, "utf8") };
  }

  async setModel(sessionId: string, provider: string, modelId: string) {
    return this.requireLive(sessionId, "setModel").setModel(provider, modelId);
  }

  async setThinking(sessionId: string, level: ThinkingLevel) {
    return this.requireLive(sessionId, "setThinking").setThinking(level);
  }

  async compact(sessionId: string, instructions: string | null) {
    const ms = this.requireLive(sessionId, "compact");
    if (ms.compacting) throw new PiFiError("conflict", "Compaction is already running");
    if (ms.runtime !== "idle") {
      throw new PiFiError("conflict", "Wait for the run to finish before compacting");
    }
    await ms.compact(instructions);
    return { ok: true };
  }

  async adapterAction(
    sessionId: string,
    adapterId: string,
    actionId: string,
    payload: unknown,
    generation?: string,
  ) {
    const rec = this.requireRecord(sessionId);
    const l = this.live.get(sessionId);
    if (rec.readOnly) throw new PiFiError("forbidden", "This session is read-only.");
    if (l?.adapterRefreshPending)
      throw new PiFiError(
        "conflict",
        "Pi reloaded; refresh its extension views before using their actions.",
      );
    if (l?.adapterMaintenance)
      throw new PiFiError("conflict", "Adapters are reloading; reopen this view when they finish.");
    if (generation !== undefined && generation !== rec.adapterGeneration)
      throw new PiFiError(
        "conflict",
        "This extension view changed. Reopen it before trying again.",
      );
    if (generation === undefined && rec.requiresAdapterGeneration)
      throw new PiFiError("conflict", "Reload this client to use extension actions.");
    if (!l?.adapters) {
      throw new PiFiError(
        "invalid_request",
        "Session is not running; adapter actions need a live session",
      );
    }
    l.adapterActionCount++;
    try {
      const r = await l.adapters.onAction(adapterId, actionId, payload);
      if (!r.ok) throw new PiFiError("invalid_request", r.reason);
      const ran = r.commands?.length ? await this.runActionCommands(l, r.commands) : undefined;
      const outcome = mergeOutcomes(r.outcome, ran);
      return outcome ? { ok: true, outcome } : { ok: true };
    } finally {
      l.adapterActionCount--;
    }
  }

  /** Pi's built-in MCP as the Session reports it (null when it has none or Pi is not live). */
  private mcpOf(sessionId: string) {
    const l = this.live.get(sessionId);
    return mcpSummary(l?.mcp ?? null, {
      transport: l?.ms?.transport ?? "rpc",
      notes: l?.mcpNotes,
      signInFlow: true,
    });
  }

  /** What each built-in MCP server offers. */
  mcpDetail(sessionId: string): SessionMcpDetail {
    this.requireRecord(sessionId);
    return mcpDetailOf(this.live.get(sessionId)?.mcp ?? null);
  }

  /** `/mcp reconnect|login <server>` (Pi's own subcommands). */
  async mcpAction(sessionId: string, name: string, verb: "reconnect" | "login") {
    const rec = this.requireRecord(sessionId);
    if (rec.readOnly) throw new PiFiError("forbidden", "This session is read-only.");
    const l = this.live.get(sessionId);
    if (!l?.ms) throw new PiFiError("invalid_request", "Session is not running");
    if (verb === "login" && l.ms.transport === "terminal")
      throw new PiFiError("invalid_request", `Sign in from the terminal: /mcp login ${name}`);
    l.adapterActionCount++;
    try {
      if (verb === "reconnect")
        return { ok: true as const, outcome: await this.mcpReconnect(l, name) };
      const ran = await this.runActionCommands(l, [`/mcp ${verb} ${name}`]);
      return {
        ok: true as const,
        outcome: ran ?? { tone: "info" as const, message: `Signing in to ${name}` },
      };
    } finally {
      l.adapterActionCount--;
    }
  }

  /**
   * `/mcp reconnect <server>`, answered with what Pi said. An RPC session resolves the prompt
   * after the handler, a terminal session at once and notifies afterwards, so wait for the
   * notify itself. A failure is kept as the server's note.
   */
  private async mcpReconnect(l: Live, name: string): Promise<ActionOutcome> {
    const ms = l.ms;
    if (!ms) return { tone: "error", message: "Session is not running" };
    let answer: { ok: boolean; message: string } | undefined;
    let wake: (() => void) | undefined;
    const onUi = (req: PiUiRequest) => {
      if (answer || req.method !== "notify" || typeof req.message !== "string") return;
      const ok =
        req.message.startsWith("Reconnected to MCP server") && req.message.includes(`"${name}"`);
      if (ok || req.notifyType === "error") {
        answer = { ok, message: req.message };
        wake?.();
      }
    };
    ms.on("ui_request", onUi);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await ms.prompt(`/mcp reconnect ${name}`, [], "prompt");
      if (!answer) {
        await new Promise<void>((resolve) => {
          wake = resolve;
          timer = setTimeout(resolve, ACTION_COMMAND_CAP_MS);
        });
      }
    } catch (err) {
      return { tone: "error", message: errorMessage(err).slice(0, 300) };
    } finally {
      if (timer) clearTimeout(timer);
      ms.off("ui_request", onUi);
    }
    const got = answer as { ok: boolean; message: string } | undefined;
    if (!got) return { tone: "info", message: `Pi has not answered for ${name} yet.` };
    const key = normalizeServer(name);
    for (const k of [...l.mcpNotes.keys()]) if (normalizeServer(k) === key) l.mcpNotes.delete(k);
    if (got.ok) {
      this.db.tx(() => this.saveAndEmit(l.rec));
      return { tone: "success", message: got.message.slice(0, 300) };
    }
    l.mcpNotes.set(name, reconnectNote(got.message));
    this.db.tx(() => this.saveAndEmit(l.rec));
    return { tone: "error", message: got.message.slice(0, 300) };
  }

  /** Sign in to a built-in MCP server through Pi's own `/mcp login`, in a helper Pi. */
  async mcpSignIn(c: {
    sessionId: string;
    server: string;
    op: "start" | "status" | "complete" | "cancel";
    flowId?: string;
    redirectUrl?: string;
  }): Promise<McpSignIn> {
    const rec = this.requireRecord(c.sessionId);
    if (rec.readOnly) throw new PiFiError("forbidden", "This session is read-only.");
    if (c.op === "start") {
      if (!this.live.get(c.sessionId)?.ms)
        throw new PiFiError("invalid_request", "Session is not running");
      return this.signIns.start({ sessionId: c.sessionId, cwd: rec.cwd, server: c.server });
    }
    if (!c.flowId) throw new PiFiError("invalid_request", "flowId is required");
    if (c.op === "status") return this.signIns.status(c.sessionId, c.flowId);
    if (c.op === "cancel") return this.signIns.cancel(c.sessionId, c.flowId);
    if (!c.redirectUrl) throw new PiFiError("invalid_request", "redirectUrl is required");
    return this.signIns.complete(c.sessionId, c.flowId, c.redirectUrl);
  }

  /** Pi's model providers on this host, and whether each has a sign-in. */
  providers() {
    return this.providerSignIns.providers();
  }

  /** Sign in to a model provider through Pi's own login, in a helper process. */
  async providerSignIn(c: {
    op: "start" | "status" | "answer" | "cancel";
    providerId?: string;
    method?: "oauth" | "api_key";
    flowId?: string;
    promptId?: string;
    value?: string;
  }): Promise<ProviderSignIn> {
    if (c.op === "start") {
      if (!c.providerId || !c.method)
        throw new PiFiError("invalid_request", "providerId and method are required");
      return this.providerSignIns.start({ providerId: c.providerId, method: c.method });
    }
    if (!c.flowId) throw new PiFiError("invalid_request", "flowId is required");
    if (c.op === "status") return this.providerSignIns.status(c.flowId);
    if (c.op === "cancel") return this.providerSignIns.cancel(c.flowId);
    if (!c.promptId || c.value === undefined)
      throw new PiFiError("invalid_request", "promptId and value are required");
    return this.providerSignIns.answer(c.flowId, c.promptId, c.value);
  }

  /** The helper saved the tokens: have the session's Pi reconnect the server. */
  private async reconnectAfterSignIn(sessionId: string, server: string): Promise<void> {
    try {
      const l = this.live.get(sessionId);
      if (!l?.ms) return;
      l.adapterActionCount++;
      try {
        await this.mcpReconnect(l, server);
      } finally {
        l.adapterActionCount--;
      }
    } catch (err) {
      this.opts.log.warn(
        { sessionId, server, err: errorMessage(err) },
        "MCP reconnect after sign-in failed",
      );
    }
  }

  /**
   * Run the slash commands an adapter action collected, one at a time. In an RPC session a
   * command resolves after its handler, so what it notified becomes the action's outcome; a
   * terminal session resolves at once and reports nothing. Capped under the coordinator's
   * request timeout.
   */
  private async runActionCommands(l: Live, commands: string[]): Promise<ActionOutcome | undefined> {
    const ms = l.ms;
    if (!ms || l.rec.readOnly) return undefined;
    let last: ActionOutcome | undefined;
    for (const cmd of commands) {
      let error: string | undefined;
      let info: string | undefined;
      const onUi = (req: PiUiRequest) => {
        if (req.method !== "notify" || typeof req.message !== "string") return;
        if (req.notifyType === "error") error ??= req.message;
        else info = req.message;
      };
      const onDiag = (d: { level: string; message: string }) => {
        if (d.level === "error") error ??= d.message;
      };
      ms.on("ui_request", onUi);
      ms.on("diagnostic", onDiag);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          ms.prompt(cmd, [], "prompt"),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, ACTION_COMMAND_CAP_MS);
          }),
        ]);
      } catch (err) {
        error ??= errorMessage(err);
      } finally {
        if (timer) clearTimeout(timer);
        ms.off("ui_request", onUi);
        ms.off("diagnostic", onDiag);
      }
      if (error) return { tone: "error", message: error.slice(0, 300) };
      if (info) last = { tone: "info", message: info.slice(0, 300) };
    }
    return last;
  }

  snapshot(sessionId: string): SnapshotResult & { runtime: RuntimeState | null } {
    const rec = this.requireRecord(sessionId);
    const ms = this.live.get(sessionId)?.ms;
    const partial: TranscriptItem[] = [];
    if (ms) {
      const at = nowIso();
      for (const b of ms.snapshot().partial) {
        if (b.kind === "text") {
          partial.push({
            id: b.itemId,
            sessionId,
            order: b.order,
            at,
            kind: "assistant",
            data: { text: b.text, streaming: true },
          });
        } else if (b.kind === "thinking") {
          partial.push({
            id: b.itemId,
            sessionId,
            order: b.order,
            at,
            kind: "thinking",
            data: { text: b.text },
          });
        }
      }
    }
    return {
      partial,
      pendingInteractions: this.pendingInteractions(sessionId),
      runtime: rec.runtime,
    };
  }

  pendingInteractions(sessionId: string): Interaction[] {
    return this.db.allJson<Interaction>(
      "SELECT json FROM interactions WHERE session_id = ? AND state = 'pending' ORDER BY rowid",
      [sessionId],
    );
  }

  interaction(id: string): Interaction | undefined {
    return this.db.getJson<Interaction>("SELECT json FROM interactions WHERE id = ?", [id]);
  }

  async importable(): Promise<{ sessions: ImportableSession[] }> {
    const env = { ...process.env, ...(this.opts.env ?? {}) } as NodeJS.ProcessEnv;
    const root = join(piAgentDir(env), "sessions");
    const list = await listImportable(root);
    const liveFiles = new Set(
      [...this.live.values()].flatMap((l) =>
        l.rec.nativeHandle ? [realpathOr(l.rec.nativeHandle.sessionFile)] : [],
      ),
    );
    return {
      sessions: list.map((s) => ({
        ...s,
        inactive: s.inactive && !liveFiles.has(realpathOr(s.sessionFile)),
      })),
    };
  }

  async readNative(sessionFile: string) {
    if (!existsSync(sessionFile)) {
      throw new PiFiError(
        "native_session_missing",
        `Native session file not found: ${sessionFile}`,
      );
    }
    return readNativeTranscript(sessionFile, { piBin: this.opts.piBin, media: this.opts.media });
  }

  /** Stop every live session gracefully (SIGTERM path); each becomes `stopped`. */
  /**
   * Agent shutdown. RPC sessions stop gracefully (runtime `stopped`). Terminal sessions are
   * detached by default: their Pi keeps running in its holder and the next agent reattaches.
   */
  async stopAll(opts: { terminals?: "detach" | "stop" } = {}): Promise<void> {
    this.closing = true;
    for (const l of this.live.values()) l.connectorUpdate.dispose();
    await this.signIns.closeAll();
    this.providerSignIns.shutdown();
    await Promise.allSettled(
      [...this.live.values()].map(async (l) => {
        const ms = l.ms;
        // A Pi the user started is only ever let go of, never stopped.
        if (
          ms?.transport === "terminal" &&
          ms.isAlive &&
          (opts.terminals !== "stop" || l.rec.external)
        ) {
          ms.detach();
          await l.chain.catch(() => {});
          this.teardown(l);
          return;
        }
        await ms?.stop({ graceMs: 5000, termMs: 3000 });
        await l.chain.catch(() => {});
      }),
    );
  }

  // ---- interactions ----

  /**
   * Answer an interaction. The check of id + revision + pending state is atomic with marking
   * it answered (callers serialize per session); a stale or second answer returns
   * `already_answered` with the current interaction and nothing reaches Pi.
   */
  async answer(
    sessionId: string,
    interactionId: string,
    revision: number,
    response: InteractionResponse,
    deviceId: string,
  ): Promise<AnswerResult> {
    // One answer at a time per interaction, even for callers that do not serialize.
    const before = this.answering.get(interactionId) ?? Promise.resolve();
    const run = before
      .catch(() => {})
      .then(() => this.answerNow(sessionId, interactionId, revision, response, deviceId));
    this.answering.set(interactionId, run);
    try {
      return await run;
    } finally {
      if (this.answering.get(interactionId) === run) this.answering.delete(interactionId);
    }
  }

  private readonly answering = new Map<string, Promise<unknown>>();

  private async answerNow(
    sessionId: string,
    interactionId: string,
    revision: number,
    response: InteractionResponse,
    deviceId: string,
  ): Promise<AnswerResult> {
    const current = this.interaction(interactionId);
    if (!current || current.sessionId !== sessionId) {
      throw new PiFiError("not_found", `Interaction ${interactionId} not found`);
    }
    if (current.state === "unsupported") {
      return this.answerUnsupported(current, revision, response, deviceId);
    }
    if (current.state !== "pending" || current.revision !== revision) {
      return { status: "already_answered", interaction: current };
    }
    const l = this.live.get(sessionId);
    const claimed = l?.claims.get(interactionId);
    const piRequestId =
      current.source.kind === "extension_ui" ? current.source.piRequestIds.at(-1) : undefined;
    if (!l?.ms?.isAlive || !claimed || !l.adapters || !piRequestId) {
      const expired = this.updateInteraction(current, {
        state: "expired",
        resolution: { by: "pi", summary: "Pi is no longer waiting for this answer", at: nowIso() },
      });
      return { status: "already_answered", interaction: expired };
    }

    const out = await l.adapters.respond(claimed, response).catch((err: unknown) => {
      if (err instanceof Error && err.name === "InteractionResponseError") {
        throw new PiFiError("invalid_request", err.message);
      }
      throw err;
    });
    // Re-check after the async mapping: Pi may have closed the dialog meanwhile.
    const latest = this.interaction(interactionId);
    if (latest?.state !== "pending" || latest.revision !== revision) {
      return { status: "already_answered", interaction: latest ?? current };
    }
    if (out.kind === "reclaim") {
      l.claims.set(interactionId, {
        kind: "claim",
        claim: out.claim,
        adapterId: null,
        request: out.request,
      });
      const reshown = this.updateInteraction(latest, {
        adapterId: null,
        title: out.claim.title,
        presentation: out.claim.presentation,
      });
      throw new PiFiError(
        "conflict",
        "The adapter for this question failed; it is shown again as a generic form",
        { interaction: reshown, reason: out.reason },
      );
    }
    let resolved: Interaction;
    try {
      resolved = this.updateInteraction(latest, {
        state: response.kind === "cancel" ? "canceled" : "resolved",
        resolution: {
          by: deviceId,
          summary: summarizeResponse(response, latest.presentation),
          at: nowIso(),
        },
      });
    } catch (err) {
      if (err instanceof PiFiError && err.code === "already_answered") {
        return {
          status: "already_answered",
          interaction: this.interaction(interactionId) ?? latest,
        };
      }
      throw err;
    }
    l.claims.delete(interactionId);
    if (!l.ms?.isAlive) return { status: "answered", interaction: resolved };
    await l.ms.respondUi(piRequestId, out.response);
    return { status: "answered", interaction: resolved };
  }

  private async answerUnsupported(
    current: Interaction,
    revision: number,
    response: InteractionResponse,
    deviceId: string,
  ): Promise<AnswerResult> {
    if (current.revision !== revision || current.resolution) {
      return { status: "already_answered", interaction: current };
    }
    if (response.kind !== "action" || !["abort", "message"].includes(response.actionId)) {
      throw new PiFiError(
        "invalid_request",
        "This interaction only offers: Stop the run, Send a message to Pi",
      );
    }
    const resolved = this.updateInteraction(current, {
      resolution: {
        by: deviceId,
        summary: summarizeResponse(response, current.presentation),
        at: nowIso(),
      },
    });
    if (response.actionId === "abort") {
      const ms = this.live.get(current.sessionId)?.ms;
      if (ms?.isAlive) await ms.abort(true);
    }
    return { status: "answered", interaction: resolved };
  }

  // ---- internals: wiring ----

  private wire(l: Live, ms: ManagedSession): void {
    const rec = l.rec;
    this.invalidateUsage(l);
    // Persisted protection is not evidence of this controller's current binding. Preserve
    // its stable source (including controllerEpoch) until the broker publishes a real replacement.
    if (rec.bridge)
      rec.bridge = {
        ...rec.bridge,
        policyState: "lost",
        agentTools: false,
        messageDelivery: false,
        policyPhases: [],
      };
    let policyGeneration = 0;
    let policyIdentity: { runtimeId: string; nativeSessionId: string } | null = null;
    // Repeated hellos/reconnects may not repin the same native/runtime identity.
    const policyBoundaries = new Map<string, HostPolicyBoundary>();
    const policyFence = (signal?: AbortSignal) => {
      const generation = policyGeneration;
      const identity = policyIdentity;
      const cwd = rec.cwd;
      const workspaceRoot = rec.workspaceRoot;
      const check = () => {
        signal?.throwIfAborted();
        if (
          this.closing ||
          this.live.get(rec.id) !== l ||
          l.ms !== ms ||
          !ms.isAlive ||
          !identity ||
          policyIdentity !== identity ||
          policyGeneration !== generation ||
          rec.cwd !== cwd ||
          rec.workspaceRoot !== workspaceRoot
        )
          throw new PiFiError("stale_control", "Bridge identity or local binding is obsolete");
      };
      check();
      if (workspaceRoot === undefined) throw unverifiedBoundary();
      return {
        check,
        cwd,
        workspaceRoot,
        key: JSON.stringify([identity!.runtimeId, identity!.nativeSessionId]),
      };
    };
    const verifiedBoundary = async (fence: ReturnType<typeof policyFence>) => {
      fence.check();
      const boundary = await resolvePolicyBoundary(fence.cwd, fence.workspaceRoot);
      fence.check();
      const pinned = policyBoundaries.get(fence.key);
      if (pinned && canonicalPolicyJson(pinned) !== canonicalPolicyJson(boundary))
        throw unverifiedBoundary();
      return boundary;
    };
    const handle = this.opts.broker?.attach({
      sessionId: rec.id,
      mode: ms.transport,
      policyRequired: rec.policyRequired === true,
      external: localPermissions(rec),
      getPolicyBoundary: async () => {
        const fence = policyFence();
        const boundary = await verifiedBoundary(fence);
        fence.check();
        policyBoundaries.set(fence.key, boundary);
        return { ...boundary };
      },
      getToolPolicyContext: async (input, signal) => {
        const fence = policyFence(signal);
        const request = PolicyEvaluateRequest.parse(input);
        // A tool action can only verify a previously bound boundary, never establish one.
        if (!policyBoundaries.has(fence.key)) throw unverifiedBoundary();
        const context = await collectToolPolicyContext(request.tool, {
          verifyBoundary: () => verifiedBoundary(fence),
          check: fence.check,
          signal,
          classify: classifyToolSafety,
        });
        fence.check();
        return HostToolPolicyContext.parse({
          version: 1,
          toolCallId: request.toolCallId,
          ...context,
        });
      },
      configureAgent: (configuration, options) => ms.configureAgent(configuration, options),
      bridgeRequest: (method, args, options) => ms.bridgeRequest(method, args, options),
      replyAgent: (frame) => ms.replyAgent(frame),
      setPolicyWaiting: (decisionId, waiting) => ms.setPolicyWaiting(decisionId, waiting),
      onState: (state) => {
        if (l.ms !== ms || this.live.get(rec.id) !== l) return;
        // Broker publishes the new controllerEpoch while initializing, before configure/active.
        // Persist that exact host proof; ManagedSession/Pi must never synthesize or overwrite it.
        rec.bridge = state;
        l.connectorUpdate.reconcile();
        this.db.tx(() => this.saveAndEmit(rec));
        if (state.messageDelivery) this.opts.onDeliveryWake?.(rec.id);
      },
    });
    l.broker = handle ?? null;
    l.classifyPolicySample = async (request, signal) => {
      const snapshot = handle?.snapshot();
      const configuration = snapshot?.configuration;
      if (
        !configuration ||
        snapshot?.bridge?.policyState !== "active" ||
        !snapshot.bridge.policyPhases.includes("tool_call") ||
        !configuration.features.includes("policies.v1") ||
        !configuration.coordinatorConnected
      )
        throw new PiFiError(
          "unsupported_capability",
          "Select a session with policy support to test this rule.",
        );
      const fence = policyFence(signal);
      const check = () => {
        fence.check();
        const current = handle?.snapshot();
        const c = current?.configuration;
        if (
          request.sessionId !== rec.id ||
          request.nativeSessionId !== configuration.nativeSessionId ||
          request.runtimeId !== configuration.runtimeId ||
          policyIdentity?.nativeSessionId !== request.nativeSessionId ||
          policyIdentity?.runtimeId !== request.runtimeId ||
          l.broker !== handle ||
          c?.bindingId !== configuration.bindingId ||
          c?.nativeSessionId !== configuration.nativeSessionId ||
          c?.runtimeId !== configuration.runtimeId ||
          !c?.coordinatorConnected ||
          current?.bridge?.policyState !== "active" ||
          !current.bridge.policyPhases.includes("tool_call")
        )
          throw new PiFiError("stale_control", "Bridge identity or local binding is obsolete");
      };
      check();
      if (!policyBoundaries.has(fence.key)) throw unverifiedBoundary();
      const context = await collectToolPolicyContext(request.tool, {
        verifyBoundary: () => verifiedBoundary(fence),
        check,
        signal,
        classify: classifyToolSafety,
      });
      check();
      return HostPolicySampleResult.parse({
        sessionId: request.sessionId,
        nativeSessionId: request.nativeSessionId,
        runtimeId: request.runtimeId,
        sampleId: request.sampleId,
        ...context,
      });
    };
    // These lanes must never wait behind a prompt, slash command or adapter callback.
    ms.on("bridge_features", (hello) => {
      if (!this.isAttached(l, ms)) return;
      const previousRuntime = l.bridgeRuntimeId;
      policyGeneration++;
      policyIdentity = { runtimeId: hello.runtimeId, nativeSessionId: hello.nativeSessionId };
      if (
        l.bridgeRuntimeId !== hello.runtimeId ||
        l.accountingNativeSessionId !== hello.nativeSessionId
      ) {
        this.invalidateUsage(l);
        l.bridgeRuntimeId = hello.runtimeId;
        l.accountingNativeSessionId = hello.nativeSessionId;
      }
      const binding = handle?.hello(hello) ?? null;
      l.binding = binding;
      // A new native runtime (Pi reloaded), or the first report from a bridge that missed the
      // inspection deadline (a slow start, or an enrolled Pi announcing late): the adapters
      // opened without it would otherwise stay disabled for the life of this attachment.
      if (
        l.adapters &&
        ((previousRuntime !== null && previousRuntime !== hello.runtimeId) ||
          (l.adaptersWithoutResources && hello.capabilities.resourceSnapshot))
      )
        this.refreshAdaptersFor(l, hello.runtimeId);
      l.connectorUpdate.reconcile();
      void binding?.then(
        () => {
          if (!this.isAttached(l, ms) || l.binding !== binding) return;
          l.connectorUpdate.reconcile();
          this.scheduleAdapterRefresh(l);
        },
        (err: unknown) => {
          if (!this.isAttached(l, ms) || l.binding !== binding) return;
          this.opts.log.warn(
            { sessionId: rec.id, err: errorMessage(err) },
            "agent bridge bind failed",
          );
          l.connectorUpdate.reconcile();
        },
      );
    });
    ms.on("agent_request", (frame) => {
      void handle?.request(frame);
    });
    ms.on("bridge_lost", () => {
      if (l.ms !== ms || this.live.get(rec.id) !== l) return;
      policyGeneration++;
      policyIdentity = null;
      this.invalidateUsage(l);
      l.binding = null;
      handle?.lost();
      l.connectorUpdate.reconcile();
    });
    ms.on("custom_message", ({ itemId, message }) => {
      void this.applyCustomMessageCard(l, ms, itemId, message);
    });
    ms.on("item", (item) => {
      rec.nextOrder = Math.max(rec.nextOrder, ms.nextOrder, item.order + 1);
      rec.lastActivityAt = nowIso();
      this.db.tx(() => {
        this.saveRecord(rec);
        this.link.emit({ type: "transcript.item", sessionId: rec.id, data: item });
      });
    });
    ms.on("terminal", ({ socketPath }) => {
      // Recorded as soon as the holder is up, so an agent that stops while Pi is still starting
      // can reattach, and the terminal can be opened to answer a trust prompt.
      this.setHolder(rec, socketPath);
      this.db.tx(() => this.saveAndEmit(rec));
    });
    ms.on("stream", (delta) => this.link.sendStream(delta));
    ms.on("runtime", ({ runtime, detail, endedBy }) => {
      if (l.ms !== ms || this.live.get(rec.id) !== l) return;
      const prevRuntime = rec.runtime;
      // Resource discovery can take time after Pi becomes ready. Do not advertise idle
      // before the requested launch prompt has been accepted (clients may send/archive).
      if (runtime === "idle" && l.launchPromptPending && prevRuntime === "starting") return;
      if (runtime === "idle" && (prevRuntime === "running" || prevRuntime === "waiting_input")) {
        // Keep the record busy too: queue/model/native events must not leak an early idle.
        l.deferredIdle = { detail };
        l.awaitingSettled = true;
        queueMicrotask(() => {
          if (!l.awaitingSettled || l.ms !== ms || this.live.get(rec.id) !== l) return;
          // Some idle transitions (e.g. closing a dialog) have no settled event.
          this.invalidateUsage(l);
          this.db.tx(() => this.saveAndEmit(rec));
        });
        return;
      }
      l.deferredIdle = null;
      this.invalidateUsage(l);
      rec.runtime = runtime;
      rec.runtimeDetail = detail;
      const ended = LIVE_RUNTIMES.includes(runtime) ? null : (endedBy ?? null);
      // The stop `sleep()` asked for: the session sleeps, it did not end.
      rec.endedBy = ended === "stopped" && l.sleeping === true ? "slept" : ended;
      // Let go for good: nothing wakes or restarts it as it was launched any more.
      if (ended === "quit" || ended === "replaced") this.forgetLaunch(rec.id);
      if (runtime !== "running" && runtime !== "waiting_input") {
        rec.queue = runtime === "idle" ? rec.queue : { steering: [], followUp: [] };
      }
      l.connectorUpdate.reconcile();
      this.db.tx(() => this.saveAndEmit(rec));
      if (runtime === "idle") this.opts.onDeliveryWake?.(rec.id);
    });
    ms.on("delivery", (id) => {
      const ids = rec.unreportedDeliveryIds ?? [];
      if (ids.includes(id)) return;
      rec.unreportedDeliveryIds = [...ids, id].slice(-100);
      this.db.tx(() => this.saveRecord(rec));
    });
    ms.on("settled", (info: SettledInfo) => {
      if (l.ms !== ms || this.live.get(rec.id) !== l) return;
      l.awaitingSettled = false;
      l.settleSeq++;
      void this.settleUsage(l, ms, info);
    });
    ms.on("queue", (q) => {
      rec.queue = q;
      this.db.tx(() => this.saveAndEmit(rec));
      this.opts.onDeliveryWake?.(rec.id);
    });
    // A held Pi's `/new`, `/resume` or `/fork` moves this record to the new conversation only for
    // a task's session (and a Pi whose extension predates `switchMeta`): any other held session is
    // detached at the shutdown first and its successor adopted as a new session (`replaceHeld`).
    ms.on("native", (handle) => {
      if (policyIdentity && policyIdentity.nativeSessionId !== handle.sessionId) {
        policyGeneration++;
        policyIdentity = null;
      }
      if (l.accountingNativeSessionId !== handle.sessionId) this.invalidateUsage(l);
      l.accountingNativeSessionId = handle.sessionId;
      rec.nativeHandle = handle;
      this.db.tx(() => this.saveAndEmit(rec));
    });
    ms.on("title", (name) => {
      if (name && name !== rec.title) {
        rec.title = name;
        this.db.tx(() => this.saveAndEmit(rec));
      }
    });
    ms.on("model", (m) => {
      rec.model = m.model;
      rec.thinking = m.thinking;
      this.db.tx(() => this.saveAndEmit(rec));
      void this.refreshStats(l);
    });
    ms.on("viewers", (v) => {
      if (l.ms !== ms || this.live.get(rec.id) !== l) return;
      l.viewers = v;
      this.db.tx(() => this.saveAndEmit(rec));
    });
    ms.on("shutdown", (s: PiShutdown) => {
      if (s.reason !== "new" && s.reason !== "resume" && s.reason !== "fork") return;
      // A task's session keeps its id (the task and its run follow it by that id): its record
      // follows the conversation through the `native` swap above. An enrolled Pi ends on its own.
      if (rec.taskId || rec.external || !rec.terminal || !this.isAttached(l, ms)) return;
      // An older extension writes no meta for the next session: nothing could adopt it, so the
      // record follows the conversation until that Pi reloads (`pifi run` always wrote one).
      if (rec.launch !== "terminal" && !ms.switchMeta) return;
      this.replaceHeld(l, ms);
    });
    ms.on("prompt_cache", (p) => {
      rec.promptCache = p;
      this.db.tx(() => this.saveAndEmit(rec));
    });
    ms.on("outcome", (o) => {
      if (l.ms !== ms || this.live.get(rec.id) !== l) return;
      rec.terminalWait = o.terminalWait;
      rec.runError = o.runError;
      this.db.tx(() => this.saveAndEmit(rec));
    });
    ms.on("compacting", (c) => {
      rec.compacting = c;
      this.db.tx(() => this.saveAndEmit(rec));
      if (!c) void this.refreshStats(l);
    });
    ms.on("diagnostic", (d) => this.diagnostic(rec.id, null, d.level, d.message));
    ms.on("stderr", (text) =>
      this.opts.log.debug({ sessionId: rec.id, stderr: text.slice(0, 2000) }, "pi stderr"),
    );
    ms.on("connector", () => {
      if (this.closing || l.ms !== ms || this.live.get(rec.id) !== l) return;
      l.connectorUpdate.reconcile();
      this.db.tx(() => this.saveAndEmit(rec));
    });
    ms.on("mcp_state", (state) => {
      l.mcp = state;
      for (const server of state.servers) {
        if (server.tools > 0 || !server.enabled) {
          const key = normalizeServer(server.name);
          for (const k of [...l.mcpNotes.keys()])
            if (normalizeServer(k) === key) l.mcpNotes.delete(k);
        }
      }
      this.retireMcpPanels(l);
      this.db.tx(() => this.saveAndEmit(rec));
    });
    ms.on("plugin_state", ({ key, value }) => {
      if (value === undefined) l.pluginState.delete(key);
      else l.pluginState.set(key, value);
      // Holds keep an idle session awake (the coordinator's sleep rule reads `background`).
      if (key === HOLDS_KEY) this.db.tx(() => this.saveAndEmit(rec));
      this.enqueue(l, () => l.adapters?.onPluginState(key, value));
    });
    ms.on("evidence", (events) => {
      if (!this.link.negotiatedFeatures.has(LEDGER_FEATURE)) return;
      this.db.tx(() =>
        this.link.emit({
          type: "ledger.evidence",
          sessionId: rec.id,
          data: { v: 1, source: "terminal", events },
        }),
      );
    });
    ms.on("ui_request", (req) => this.enqueue(l, () => this.onUiRequest(l, req)));
    ms.on("ui_resolved", (r) => {
      this.enqueue(l, () => this.onUiResolved(l, r));
      this.opts.onDeliveryWake?.(rec.id);
    });
    ms.on("bridge", (b) => {
      // Readiness must update outside maintenance's serialized event lane.
      if (b.type === "ui_prompt_start") l.nativeDialogOpen = true;
      else if (b.type === "ui_prompt_end") l.nativeDialogOpen = false;
      this.enqueue(l, () => this.onBridge(l, b));
    });
    ms.on("pi_event", (ev) => this.enqueue(l, () => this.onPiEvent(l, ev)));
    ms.on("exit", () => {
      l.connectorUpdate.dispose();
      policyGeneration++;
      policyIdentity = null;
      handle?.close();
      l.viewers = undefined;
      // Runtime (stopped/interrupted) was already recorded by the runtime handler.
      if (rec.terminal) {
        this.setHolder(rec, null);
        rec.external = null;
        this.db.tx(() => this.saveAndEmit(rec));
      }
      void l.chain.finally(() => {
        // After queued dialog events: what Pi left open can no longer be answered.
        if (!this.closing && this.live.get(rec.id) === l) {
          l.terminalPrompt = null;
          try {
            this.db.tx(() => this.expirePending(rec.id, PI_EXITED_SUMMARY, true));
          } catch (err) {
            this.opts.log.warn(
              { sessionId: rec.id, err: errorMessage(err) },
              "could not expire questions after Pi exited",
            );
          }
        }
        this.teardown(l);
      });
    });
  }

  /**
   * `/new`, `/resume` or `/fork` in a held Pi (one PiFi started, or `pifi run`), except a task's:
   * the session it leaves ends (`replaced`), and the one it switches to is adopted from the meta
   * Pi writes next, as a new session started the same way (launch mode, profile, project,
   * workspace, control and policy requirement; see `HeldSwitch`) or the record its session file
   * already has. Detached at the old session's shutdown, before the new one's hello, so no
   * binding of the old record ever names the new conversation; the holder keeps Pi running
   * meanwhile.
   */
  private replaceHeld(l: Live, ms: ManagedSession): void {
    const { rec } = l;
    const socketPath = rec.terminal?.socketPath;
    if (socketPath) {
      for (const path of this.switched.keys()) if (!existsSync(path)) this.switched.delete(path);
      const spec = rec.launch === "terminal" ? this.useLaunch(rec.id) : null;
      this.switched.set(socketPath, {
        launch: rec.launch ?? null,
        profile: rec.profile,
        projectId: rec.projectId,
        workspaceId: rec.workspaceId,
        workspaceRoot: rec.workspaceRoot,
        controlMode: rec.controlMode,
        origin: rec.origin,
        policyRequired: rec.policyRequired === true,
        provenance: rec.provenance,
        spec,
      });
    }
    ms.detach();
    l.connectorUpdate.dispose();
    l.viewers = undefined;
    l.terminalPrompt = null;
    this.db.tx(() => {
      rec.runtime = "stopped";
      rec.runtimeDetail = null;
      rec.endedBy = "replaced";
      rec.terminalWait = null;
      rec.compacting = false;
      rec.queue = { steering: [], followUp: [] };
      if (rec.bridge)
        rec.bridge = {
          ...rec.bridge,
          policyState: "lost",
          agentTools: false,
          messageDelivery: false,
          policyPhases: [],
        };
      this.setHolder(rec, null);
      this.expirePending(rec.id, PI_EXITED_SUMMARY, true);
      this.saveAndEmit(rec);
    });
    this.forgetLaunch(rec.id);
    this.opts.log.info({ sessionId: rec.id }, "held Pi switched sessions");
    void l.chain.finally(() => this.teardown(l));
  }

  private teardown(l: Live): void {
    l.connectorUpdate.dispose();
    l.markStartReady();
    l.broker?.close();
    l.broker = null;
    l.binding = null;
    if (this.live.get(l.rec.id) === l) this.live.delete(l.rec.id);
    l.adapters?.close();
    l.registry?.closeSession(l.rec.id);
    this.opts.catalog.releaseSession(l.rec.id);
    l.claims.clear();
    l.genericPanels.clear();
    l.ms = null;
  }

  private enqueue(l: Live, fn: () => Promise<void> | void): void {
    l.queuedWork++;
    l.chain = l.chain
      .then(async () => {
        try {
          await fn();
        } finally {
          l.queuedWork--;
        }
      })
      .then(() => this.scheduleAdapterRefresh(l))
      .catch((err: unknown) => {
        // Queued startup/resource work may settle after Stop or host shutdown closed the DB.
        if (this.closing || this.live.get(l.rec.id) !== l) return;
        this.opts.log.error(
          { sessionId: l.rec.id, err: errorMessage(err) },
          "session event handling failed",
        );
        this.diagnostic(
          l.rec.id,
          null,
          "error",
          `Host failed to handle a Pi event: ${errorMessage(err)}`,
        );
      });
  }

  /** Invalidate in-flight reads and never carry completed-usage evidence across work/bindings. */
  private invalidateUsage(l: Live): void {
    l.usageEpoch++;
    l.awaitingSettled = false;
    if (l.rec.stats?.watermark) {
      const { watermark: _, ...stats } = l.rec.stats;
      l.rec.stats = stats;
    }
    if (l.deferredIdle) {
      l.rec.runtime = "idle";
      l.rec.runtimeDetail = l.deferredIdle.detail;
      l.deferredIdle = null;
    }
  }

  private async settleUsage(l: Live, ms: ManagedSession, info: SettledInfo): Promise<void> {
    const idle = l.deferredIdle;
    if (!idle || l.ms !== ms || this.live.get(l.rec.id) !== l) return;
    const epoch = ++l.usageEpoch;
    const watermark = { runtimeId: l.accountingRuntimeId, settleSeq: l.settleSeq };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stats: SessionStats | null = null;
    try {
      const s = await Promise.race([
        ms.stats(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Completed usage refresh timed out")), 2000);
        }),
      ]);
      stats = { tokens: s.tokens, costUsd: s.costUsd, context: s.context, watermark };
    } catch {
      // Retain display totals if available, but never label them fresh.
    } finally {
      clearTimeout(timer);
    }
    if (
      l.ms !== ms ||
      this.live.get(l.rec.id) !== l ||
      l.usageEpoch !== epoch ||
      l.accountingRuntimeId !== watermark.runtimeId ||
      l.settleSeq !== watermark.settleSeq ||
      l.deferredIdle !== idle
    )
      return;
    const rec = l.rec;
    l.deferredIdle = null;
    rec.runtime = "idle";
    rec.runtimeDetail = idle.detail;
    if (stats) rec.stats = stats;
    else if (rec.stats) {
      const { watermark: _, ...previous } = rec.stats;
      rec.stats = previous;
    }
    if (info.lastAssistantText !== null) rec.lastAssistantText = info.lastAssistantText;
    rec.lastActivityAt = nowIso();
    // With what earlier settles could not report (superseded, or before a reattach).
    const deliveryIds = [
      ...new Set([...(rec.unreportedDeliveryIds ?? []), ...(info.deliveryIds ?? [])]),
    ].slice(-100);
    rec.unreportedDeliveryIds = [];
    this.db.tx(() =>
      this.saveAndEmit(rec, {
        settled: {
          aborted: info.aborted,
          lastAssistantText: info.lastAssistantText,
          deliveryIds,
          ...(info.endReason ? { endReason: info.endReason } : {}),
          ...(stats ? { watermark } : {}),
        },
      }),
    );
    this.opts.onDeliveryWake?.(rec.id);
  }

  private async refreshStats(l: Live): Promise<void> {
    const ms = l.ms;
    // Settlement exclusively owns its completed snapshot while its refresh is pending.
    if (!ms?.isAlive || l.deferredIdle) return;
    const epoch = l.usageEpoch;
    const request = ++l.statsRequest;
    try {
      const s = await ms.stats();
      if (
        l.ms !== ms ||
        this.live.get(l.rec.id) !== l ||
        l.usageEpoch !== epoch ||
        l.statsRequest !== request ||
        l.deferredIdle
      )
        return;
      // Context can change while idle (e.g. selecting a model). Keep completed-usage evidence
      // only if the completed totals themselves are unchanged.
      const watermark =
        l.rec.stats?.tokens === s.tokens && l.rec.stats?.costUsd === s.costUsd
          ? l.rec.stats.watermark
          : undefined;
      const stats = {
        tokens: s.tokens,
        costUsd: s.costUsd,
        context: s.context,
        ...(watermark ? { watermark } : {}),
      };
      if (JSON.stringify(stats) === JSON.stringify(l.rec.stats)) return;
      l.rec.stats = stats;
      this.db.tx(() => this.saveAndEmit(l.rec));
    } catch {
      // stats are best effort
    }
  }

  // ---- internals: Pi events ----

  private async onPiEvent(l: Live, ev: PiEvent): Promise<void> {
    const adapters = l.adapters;
    const ms = l.ms;
    switch (ev.type) {
      case "tool_execution_start": {
        if (ev.parentToolCallId || !adapters) return;
        const e = { toolCallId: String(ev.toolCallId), name: String(ev.toolName), args: ev.args };
        await adapters.onToolStart(e);
        await this.applyToolCard(l, e);
        return;
      }
      case "tool_execution_update": {
        const id = String(ev.toolCallId);
        const pr = ev.partialResult;
        const details =
          pr && typeof pr === "object" && "details" in pr
            ? (pr as { details?: unknown }).details
            : undefined;
        if (!ev.parentToolCallId && String(ev.toolName) === "codemode")
          this.patchCodemodeView(l, id, details);
        if (ev.parentToolCallId || !adapters) return;
        await adapters.onToolUpdate({
          toolCallId: id,
          name: String(ev.toolName),
          args: ms?.toolItem(id)?.data.args ?? {},
          partialResult: pr,
          details,
        });
        await this.refreshGenericClaims(l);
        return;
      }
      case "tool_execution_end": {
        if (ev.parentToolCallId) return;
        const result = ev.result;
        const details =
          result && typeof result === "object" && "details" in result
            ? (result as { details?: unknown }).details
            : undefined;
        const args = ms?.toolItem(String(ev.toolCallId))?.data.args ?? {};
        const e = {
          toolCallId: String(ev.toolCallId),
          name: String(ev.toolName),
          args,
          result,
          isError: ev.isError === true,
          details,
        };
        await adapters?.onToolEnd(e);
        await this.applyToolCard(l, e);
        return;
      }
      case "entry_appended":
        if (adapters && ev.entry && typeof ev.entry === "object") await adapters.onEntry(ev.entry);
        return;
      case "message_end": {
        const m = ev.message;
        if (m?.role === "assistant") void this.refreshStats(l);
        if (adapters && m?.role === "custom" && typeof m.customType === "string") {
          await adapters.onCustomMessage({
            customType: m.customType,
            content: m.content,
            display: m.display,
            details: m.details,
          });
        }
        return;
      }
      default:
        return;
    }
  }

  private async applyCustomMessageCard(
    l: Live,
    ms: ManagedSession,
    itemId: string,
    message: { customType: string; content: unknown; display?: boolean; details?: unknown },
  ): Promise<void> {
    // Rendering is asynchronous. An old runtime or a rewound item must never be resurrected.
    if (l.ms !== ms || !l.adapters) return;
    const generation = this.cardGenerations.get(ms) ?? 0;
    try {
      const card = await l.adapters.customMessageCard(message);
      if (!card || l.ms !== ms || generation !== (this.cardGenerations.get(ms) ?? 0)) return;
      ms.patchItem(itemId, {
        card: card.node,
        adapterId: card.adapterId,
        adapterGeneration: l.rec.adapterGeneration,
      });
    } catch (err) {
      this.opts.log.warn({ err: errorMessage(err) }, "custom card failed");
    }
  }

  /** The calls a running codemode script has made so far, as the tool row's view. */
  private patchCodemodeView(l: Live, toolCallId: string, details: unknown): void {
    const item = l.ms?.toolItem(toolCallId);
    if (!item) return;
    const view = codemodeToolView({ args: item.data.args, details });
    if (view) l.ms?.patchItem(item.id, { view: mergeToolViewData(item.data.view, view) });
  }

  /** The adapter's card and the tool view (the host's, then an adapter's on top) for a call. */
  private async applyToolCard(
    l: Live,
    tool: {
      toolCallId: string;
      name: string;
      args: unknown;
      result?: unknown;
      isError?: boolean;
      details?: unknown;
    },
  ): Promise<void> {
    if (!l.ms) return;
    const generation = l.rec.adapterGeneration;
    const adapterSession = l.adapters;
    const card = await adapterSession?.toolCard(tool);
    const adapterView = await adapterSession?.toolView(tool);
    if (l.adapters !== adapterSession || generation !== l.rec.adapterGeneration) return;
    const view = mergeToolViewData(builtinToolView(tool, l.rec.cwd), adapterView?.view);
    if (!card && !view) return;
    const item = l.ms?.toolItem(tool.toolCallId);
    if (item)
      l.ms?.patchItem(item.id, {
        ...(card
          ? { card: card.node, adapterId: card.adapterId, adapterGeneration: generation }
          : {}),
        ...(view ? { view } : {}),
      });
  }

  private async onUiRequest(l: Live, req: PiUiRequest): Promise<void> {
    const rec = l.rec;
    switch (req.method) {
      case "notify": {
        const attention = parseMcpAttention(req.message);
        if (attention) {
          l.mcpNotes = attention;
          this.db.tx(() => this.saveAndEmit(rec));
        }
        this.hostItem(l, "notice", {
          level:
            req.notifyType === "error"
              ? "error"
              : req.notifyType === "warning"
                ? "warning"
                : "info",
          text: req.message,
        });
        return;
      }
      case "setStatus": {
        const presented = (await l.adapters?.onStatus(req.statusKey, req.statusText)) === true;
        // An adapter that presented this key owns it: leave it out of the generic Status panel.
        if (presented || req.statusText === undefined || req.statusText === "") {
          l.statuses.delete(req.statusKey);
        } else l.statuses.set(req.statusKey, req.statusText);
        this.offerStatus(l);
        return;
      }
      case "setWidget": {
        const presented = (await l.adapters?.onWidget(req.widgetKey, req.widgetLines)) === true;
        l.genericPanels.offer(`widget:${req.widgetKey}`, {
          adapterId: GENERIC_ADAPTER_ID,
          slot: `widget:${req.widgetKey}`,
          title: req.widgetKey,
          node: presented ? null : genericWidgetPanel(req.widgetLines),
          webRenderer: false,
          mobileFallback: presented ? null : (req.widgetLines?.join("\n") ?? null),
        });
        return;
      }
      case "setTitle":
        rec.subtitle = req.title || null;
        this.db.tx(() => this.saveAndEmit(rec));
        return;
      case "set_editor_text":
        this.hostItem(l, "system", { text: req.text, suggestion: true });
        return;
      default:
        return this.onDialog(l, req);
    }
  }

  /** RPC can flush a semantic tool update after the dialog it describes. Upgrade only an
   * unanswered generic presentation; never replay an answer or replace a plugin-owned claim. */
  private async refreshGenericClaims(l: Live): Promise<void> {
    const adapters = l.adapters;
    if (!adapters) return;
    for (const current of this.pendingInteractions(l.rec.id)) {
      const previous = l.claims.get(current.id);
      if (!previous || previous.adapterId !== null || this.answering.has(current.id)) continue;
      const outcome = await adapters.onUiRequest(previous.request, { consumeQueuedAnswers: false });
      const latest = this.interaction(current.id);
      if (
        l.adapters !== adapters ||
        outcome.kind !== "claim" ||
        outcome.adapterId === null ||
        latest?.state !== "pending" ||
        latest.revision !== current.revision ||
        this.answering.has(current.id)
      )
        continue;
      l.claims.set(current.id, outcome);
      this.updateInteraction(latest, {
        adapterId: outcome.adapterId,
        ...claimFacts(outcome),
        title: outcome.claim.title,
        presentation: outcome.claim.presentation,
      });
    }
  }

  private async onDialog(l: Live, req: PiDialogRequest): Promise<void> {
    const rec = l.rec;
    const sdkReq = toSdkRequest(req);
    const at = nowIso();
    const outcome = l.adapters
      ? await l.adapters.onUiRequest(sdkReq)
      : ({
          kind: "claim",
          claim: genericClaim(sdkReq),
          adapterId: null,
          request: sdkReq,
        } as ClaimedInteraction);
    if (outcome.kind === "queued") {
      const interaction: Interaction = {
        id: newId("int"),
        sessionId: rec.id,
        revision: 1,
        source: { kind: "extension_ui", method: req.method, piRequestIds: [req.id] },
        adapterId: outcome.adapterId,
        title: req.title.split("\n")[0] ?? req.title,
        presentation: ui.text(QUEUED_ANSWER_SUMMARY, "muted"),
        state: "resolved",
        resolution: { by: "host", summary: QUEUED_ANSWER_SUMMARY, at },
        createdAt: at,
      };
      this.db.tx(() => this.insertInteraction(l, interaction));
      if (l.ms?.isAlive) await l.ms.respondUi(req.id, outcome.response);
      return;
    }
    const interaction: Interaction = {
      id: newId("int"),
      sessionId: rec.id,
      revision: 1,
      source: { kind: "extension_ui", method: req.method, piRequestIds: [req.id] },
      adapterId: outcome.adapterId,
      ...claimFacts(outcome),
      title: outcome.claim.title,
      presentation: outcome.claim.presentation,
      state: "pending",
      resolution: null,
      createdAt: at,
    };
    l.claims.set(interaction.id, outcome);
    l.byPiRequest.set(req.id, interaction.id);
    // Pi may already have closed it (fast timeout) while adapters were consulted.
    const stillPending = l.ms?.pendingUi.some((p) => p.id === req.id) ?? false;
    if (!stillPending) {
      interaction.state = "expired";
      interaction.resolution = { by: "pi", summary: PI_CLOSED_SUMMARY, at };
      l.claims.delete(interaction.id);
    }
    this.db.tx(() => this.insertInteraction(l, interaction));
  }

  private onUiResolved(l: Live, r: UiResolved): void {
    if (r.by === "host") return;
    const interactionId = l.byPiRequest.get(r.id);
    if (!interactionId) return;
    const current = this.interaction(interactionId);
    if (current?.state !== "pending") return;
    l.claims.delete(interactionId);
    if (r.by === "terminal") {
      this.updateInteraction(current, {
        state: "resolved",
        resolution: { by: "terminal", summary: TERMINAL_ANSWERED, at: nowIso() },
      });
      return;
    }
    this.updateInteraction(current, {
      state: "expired",
      resolution: {
        by: "pi",
        summary: r.by === "pi" ? PI_CLOSED_SUMMARY : PI_EXITED_SUMMARY,
        at: nowIso(),
      },
    });
  }

  private onBridge(l: Live, b: BridgeEvent): void {
    if (l.ms?.transport === "terminal") {
      this.onTerminalPrompt(l, b);
      return;
    }
    if (b.type !== "ui_prompt_start" || b.kind !== "custom") return;
    const at = nowIso();
    const interaction: Interaction = {
      id: newId("int"),
      sessionId: l.rec.id,
      revision: 1,
      source: { kind: "unsupported_custom", title: b.title ?? null },
      adapterId: null,
      title: UNSUPPORTED_TITLE,
      presentation: unsupportedPresentation(),
      state: "unsupported",
      resolution: null,
      createdAt: at,
    };
    this.db.tx(() => this.insertInteraction(l, interaction));
  }

  /** Unanswered "Waiting in the terminal" items, which outlive a host-agent restart in the database. */
  private openTerminalPrompts(sessionId: string): Interaction[] {
    return this.db
      .allJson<Interaction>(
        "SELECT json FROM interactions WHERE session_id = ? AND state = 'unsupported' AND json_extract(json, '$.resolution') IS NULL ORDER BY rowid",
        [sessionId],
      )
      .filter((i) => i.source.kind === "unsupported_custom" && i.title === TERMINAL_PROMPT_TITLE);
  }

  /**
   * Terminal sessions: a `custom()` interface (or any dialog, when remote answers are unavailable)
   * can only be answered in the terminal. Show that, and mark it answered when the prompt ends.
   * The open item's id is kept in memory, but a restarted host agent reattaches with none, so the
   * database is consulted too: a prompt that started before the restart and ends after it must
   * still be marked answered, and must not be shown twice.
   */
  private onTerminalPrompt(l: Live, b: BridgeEvent): void {
    if (b.type === "ui_prompt_start") {
      if (b.kind === "custom" && b.remoteBacked) return;
      if (b.kind !== "custom" && l.ms?.remoteDialogs) return;
      if (l.terminalPrompt) return;
      const existing = this.openTerminalPrompts(l.rec.id)[0];
      if (existing) {
        l.terminalPrompt = existing.id;
        return;
      }
      const interaction: Interaction = {
        id: newId("int"),
        sessionId: l.rec.id,
        revision: 1,
        source: { kind: "unsupported_custom", title: b.title ?? null },
        adapterId: null,
        title: TERMINAL_PROMPT_TITLE,
        presentation: terminalPromptPresentation(),
        state: "unsupported",
        resolution: null,
        createdAt: nowIso(),
      };
      l.terminalPrompt = interaction.id;
      this.db.tx(() => this.insertInteraction(l, interaction));
      return;
    }
    if (b.type === "ui_prompt_end") {
      const tracked = l.terminalPrompt ? this.interaction(l.terminalPrompt) : undefined;
      l.terminalPrompt = null;
      const open = tracked ? [tracked] : this.openTerminalPrompts(l.rec.id);
      for (const current of open) {
        if (current.resolution !== null) continue;
        this.updateInteraction(current, {
          resolution: { by: "terminal", summary: TERMINAL_ANSWERED, at: nowIso() },
        });
      }
    }
  }

  /**
   * Retire any persisted single-bucket `generic | @slot/status` panel from an earlier host build,
   * replay its items through the active adapters, and emit individual `metric` chips for whatever
   * remains unclaimed.
   */
  /** Hand statuses Pi sent before this load to the adapters that now claim them. */
  private async replayStatuses(l: Live): Promise<void> {
    for (const [key, value] of [...l.pluginState]) await l.adapters?.onPluginState(key, value);
    if (!l.statuses?.size) return;
    for (const [key, text] of [...l.statuses]) {
      if ((await l.adapters?.onStatus(key, text)) === true) l.statuses.delete(key);
    }
    this.offerStatus(l);
  }

  private async reconcileLegacyStatus(l: Live): Promise<void> {
    const panels = this.panels(l.rec.id);
    for (const p of panels) {
      if (p.adapterId === GENERIC_ADAPTER_ID && p.slot.startsWith("@slot/status-") && p.node) {
        l.offeredStatusSlots.add(p.slot);
      }
    }
    const legacy = panels.find(
      (p) =>
        p.adapterId === GENERIC_ADAPTER_ID && p.slot === STATUS_TRACKER_SLOT && p.node !== null,
    );
    if (!legacy) return;
    if (legacy.node?.t === "facts") {
      for (const item of legacy.node.items) {
        if (!item.label || !item.value) continue;
        const presented = (await l.adapters?.onStatus(item.label, item.value)) === true;
        if (!presented && !l.statuses.has(item.label)) {
          l.statuses.set(item.label, item.value);
        }
      }
    }
    this.offerStatus(l);
  }

  /**
   * Statuses no adapter presented. On contract v2 each status gets its own quiet metric chip in
   * the Status Footer instead of being hidden inside one bucket; an older coordinator keeps the
   * legacy Status panel.
   */
  /** COMPAT(mcp-panels): withdraw the generic MCP panels earlier hosts offered. */
  private retireMcpPanels(l: Live): void {
    if (l.mcpPanelsRetired || !this.link.negotiatedFeatures.has(ADAPTER_CONTRACT_FEATURE)) return;
    l.mcpPanelsRetired = true;
    for (const p of retiredMcpPanels()) l.genericPanels.offer(p.slot, p);
  }

  private offerStatus(l: Live): void {
    const tracker = this.link.negotiatedFeatures.has(ADAPTER_CONTRACT_FEATURE);
    const entries = [...l.statuses.entries()].sort(([a], [b]) => a.localeCompare(b));
    const base = { adapterId: GENERIC_ADAPTER_ID, webRenderer: false };
    l.genericPanels.offer("status", {
      ...base,
      slot: "status",
      title: "Status",
      node: tracker ? null : genericStatusPanel(l.statuses),
      mobileFallback: null,
    });
    // Retire the old single-bucket Status tracker if it was ever present.
    l.genericPanels.offer(STATUS_TRACKER_SLOT, {
      ...base,
      slot: STATUS_TRACKER_SLOT,
      title: "Status",
      node: null,
      mobileFallback: null,
      contribution: { id: "status", placement: "composer.tracker" },
    });
    const nextSlots = new Set<string>();
    if (tracker) {
      const firstWords = new Map<string, number>();
      for (const [key] of entries) {
        const word = genericStatusWords(key)[0]!.toLowerCase();
        firstWords.set(word, (firstWords.get(word) ?? 0) + 1);
      }
      for (const [key, raw] of entries) {
        const formatted = formatGenericStatus(
          key,
          raw,
          (firstWords.get(genericStatusWords(key)[0]!.toLowerCase()) ?? 0) > 1,
        );
        if (!formatted.step) continue;
        const safe = key.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 60) || "item";
        const id = `status-${safe}`;
        const slot = `@slot/${id}`;
        nextSlots.add(slot);
        l.genericPanels.offer(slot, {
          ...base,
          slot,
          title: formatted.title,
          node: { t: "text", text: formatted.step },
          mobileFallback: `${formatted.title}: ${formatted.step}`.slice(0, 2000),
          contribution: {
            id,
            placement: "composer.tracker",
            order: 50,
            tracker: { role: "metric", step: formatted.step.slice(0, 160), detail: false },
          },
        });
      }
    }
    for (const prev of l.offeredStatusSlots) {
      if (nextSlots.has(prev)) continue;
      const id = prev.slice("@slot/".length);
      l.genericPanels.offer(prev, {
        ...base,
        slot: prev,
        title: id,
        node: null,
        mobileFallback: null,
        contribution: { id, placement: "composer.tracker" },
      });
    }
    l.offeredStatusSlots = nextSlots;
  }

  // ---- internals: adapters ----

  private onAdapterEffect(l: Live, effect: AdapterEffect): void {
    const sessionId = l.rec.id;
    switch (effect.type) {
      case "panel":
        this.setPanel(sessionId, {
          adapterId: effect.adapterId,
          slot: effect.slot,
          title: effect.title,
          node: effect.node,
          webRenderer: effect.webRenderer,
          mobileFallback: effect.mobileFallback,
          ...("state" in effect ? { state: effect.state } : {}),
          ...(effect.contribution ? { contribution: effect.contribution } : {}),
          ...(l.rec.adapterGeneration ? { adapterGeneration: l.rec.adapterGeneration } : {}),
        });
        return;
      case "state":
        this.db.tx(() => {
          if (effect.value === undefined) {
            this.db.run(
              "DELETE FROM adapter_state WHERE session_id = ? AND adapter_id = ? AND key = ?",
              [sessionId, effect.adapterId, effect.key],
            );
          } else {
            this.db.run(
              `INSERT INTO adapter_state (session_id, adapter_id, key, json) VALUES (?, ?, ?, ?)
               ON CONFLICT(session_id, adapter_id, key) DO UPDATE SET json = excluded.json`,
              [sessionId, effect.adapterId, effect.key, JSON.stringify(effect.value)],
            );
          }
        });
        return;
      case "subagent": {
        const link = effect.link;
        const known = l.subagents.get(link.runId);
        const order = known?.order ?? this.allocOrder(l);
        const id = known?.id ?? newId("itm");
        l.subagents.set(link.runId, { id, order });
        const item: TranscriptItem = {
          id,
          sessionId,
          order,
          at: nowIso(),
          kind: "subagent",
          data: {
            runId: link.runId,
            label: link.label,
            status: link.status,
            sessionFile: link.sessionFile,
            linkedSessionId: null,
          },
        };
        if (link.sessionFile) this.opts.onSessionFile?.(link.sessionFile);
        this.db.tx(() => {
          this.saveRecord(l.rec);
          this.link.emit({ type: "transcript.item", sessionId, data: item });
        });
        return;
      }
      case "attention":
        // Hosts cannot emit attention events; the coordinator owns attention. Report it as a
        // diagnostic carrying the semantic reason so the coordinator can raise the item.
        this.diagnostic(
          sessionId,
          effect.adapterId,
          "info",
          `Attention (${effect.reason}): ${effect.summary}`,
          {
            attention: { reason: effect.reason, summary: effect.summary },
          },
        );
        return;
      case "log":
        this.opts.log[effect.level === "warning" ? "warn" : effect.level](
          { sessionId, adapterId: effect.adapterId },
          effect.message,
        );
        return;
      case "command": {
        const live = this.live.get(sessionId);
        if (!live?.ms || live.rec.readOnly) return;
        const cmd = effect.command.trim();
        if (!cmd.startsWith("/") || /[\r\n\0]/.test(cmd)) return;
        void live.ms.prompt(cmd, [], "prompt").catch((err) => {
          this.opts.log.warn(
            { sessionId, adapterId: effect.adapterId, command: cmd, err: errorMessage(err) },
            "adapter command failed",
          );
          this.diagnostic(
            sessionId,
            effect.adapterId,
            "warning",
            `Command ${cmd.split(/\s+/)[0]} failed: ${errorMessage(err)}`,
          );
        });
        return;
      }
      case "diagnostic":
        if (
          effect.adapterId &&
          l.adapters
            ?.statuses()
            .some((status) => status.adapterId === effect.adapterId && status.status === "disabled")
        ) {
          for (const panel of this.panels(sessionId)) {
            if (panel.adapterId === effect.adapterId && panel.contribution) {
              this.setPanel(sessionId, { ...panel, node: null });
            }
          }
        }
        this.diagnostic(
          effect.sessionId ?? sessionId,
          effect.adapterId,
          effect.level,
          effect.message,
        );
        return;
    }
  }

  private loadAdapterState(sessionId: string): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const r of this.db.all<{ adapter_id: string; key: string; json: string }>(
      "SELECT adapter_id, key, json FROM adapter_state WHERE session_id = ?",
      [sessionId],
    )) {
      out[r.adapter_id] ??= {};
      out[r.adapter_id]![r.key] = JSON.parse(r.json);
    }
    return out;
  }

  private lastAdapters = "";

  /** Emit `adapters.updated` when the host's adapter list changed. */
  emitAdapters(): void {
    const adapters = this.opts.catalog.info();
    const renderers = this.opts.catalog.renderers();
    const json = JSON.stringify({ adapters, renderers });
    if (json === this.lastAdapters) return;
    this.lastAdapters = json;
    this.db.tx(() =>
      this.link.emit({
        type: "adapters.updated",
        data: { hostId: this.opts.hostId, adapters, renderers },
      }),
    );
  }

  // ---- internals: persistence + events ----

  private setPanel(sessionId: string, p: Omit<Panel, "sessionId" | "updatedAt">): void {
    const prev = this.db.get<{ json: string }>(
      "SELECT json FROM panels WHERE session_id = ? AND adapter_id = ? AND slot = ?",
      [sessionId, p.adapterId, p.slot],
    );
    // A new null-node legacy frame is live; a null-node update to an existing row is a
    // tombstone, regardless of the renderer flag inherited from the previous panel.
    const deleting = p.node === null && (Boolean(prev) || !p.webRenderer);
    const panel = {
      ...p,
      webRenderer: deleting ? false : p.webRenderer,
      sessionId,
      updatedAt: nowIso(),
    };
    if (!prev && deleting) return;
    if (prev) {
      const old = JSON.parse(prev.json) as Panel;
      if (JSON.stringify({ ...old, updatedAt: "" }) === JSON.stringify({ ...panel, updatedAt: "" }))
        return;
    }
    this.db.tx(() => {
      if (deleting) {
        this.db.run("DELETE FROM panels WHERE session_id = ? AND adapter_id = ? AND slot = ?", [
          sessionId,
          p.adapterId,
          p.slot,
        ]);
      } else {
        this.db.run(
          `INSERT INTO panels (session_id, adapter_id, slot, json) VALUES (?, ?, ?, ?)
           ON CONFLICT(session_id, adapter_id, slot) DO UPDATE SET json = excluded.json`,
          [sessionId, p.adapterId, p.slot, JSON.stringify(panel)],
        );
      }
      // Only the latest state of a panel matters: an unsent older one is dropped.
      this.link.emit(
        { type: "panel.updated", sessionId, data: panel },
        { coalesce: `panel:${sessionId}:${p.adapterId}:${p.slot}` },
      );
    });
  }

  panels(sessionId: string): Panel[] {
    return this.db.allJson<Panel>("SELECT json FROM panels WHERE session_id = ?", [sessionId]);
  }

  /** Allocate a transcript order for a host-created item (through the live ManagedSession when there is one). */
  private allocOrder(l: Live): number {
    const order = l.ms ? l.ms.allocOrder(l.rec.nextOrder) : l.rec.nextOrder;
    l.rec.nextOrder = order + 1;
    return order;
  }

  private hostItem<K extends "notice" | "system" | "interaction">(
    l: Live,
    kind: K,
    data: Extract<TranscriptItem, { kind: K }>["data"],
  ): TranscriptItem {
    const item = {
      id: newId("itm"),
      sessionId: l.rec.id,
      order: this.allocOrder(l),
      at: nowIso(),
      kind,
      data,
    } as TranscriptItem;
    l.rec.lastActivityAt = item.at;
    this.db.tx(() => {
      this.saveRecord(l.rec);
      this.link.emit({ type: "transcript.item", sessionId: l.rec.id, data: item });
    });
    return item;
  }

  private insertInteraction(l: Live, i: Interaction): void {
    this.db.run(
      "INSERT INTO interactions (id, session_id, revision, state, json) VALUES (?, ?, ?, ?, ?)",
      [i.id, i.sessionId, i.revision, i.state, JSON.stringify(i)],
    );
    this.link.emit({ type: "interaction.updated", sessionId: i.sessionId, data: i });
    this.hostItem(l, "interaction", { interactionId: i.id });
  }

  private updateInteraction(current: Interaction, patch: Partial<Interaction>): Interaction {
    const next: Interaction = { ...current, ...patch, revision: current.revision + 1 };
    this.db.tx(() => {
      const r = this.db.run(
        "UPDATE interactions SET revision = ?, state = ?, json = ? WHERE id = ? AND revision = ?",
        [next.revision, next.state, JSON.stringify(next), next.id, current.revision],
      );
      if (r.changes !== 1) {
        throw new PiFiError("already_answered", "This question was already answered", {
          interaction: this.interaction(current.id),
        });
      }
      this.link.emit({ type: "interaction.updated", sessionId: next.sessionId, data: next });
    });
    return next;
  }

  /**
   * Expire a session's pending questions. With `pi_gone`, also its unanswered terminal-only
   * dialogs: nothing can answer them once Pi has exited.
   */
  private expirePending(sessionId: string, summary: string, piGone = false): void {
    const open = piGone
      ? this.db
          .allJson<Interaction>(
            "SELECT json FROM interactions WHERE session_id = ? AND state IN ('pending', 'unsupported') ORDER BY rowid",
            [sessionId],
          )
          .filter((i) => i.state === "pending" || i.resolution === null)
      : this.pendingInteractions(sessionId);
    for (const i of open) {
      this.updateInteraction(i, {
        state: "expired",
        resolution: { by: "host", summary, at: nowIso() },
      });
    }
  }

  private diagnostic(
    sessionId: string | null,
    adapterId: string | null,
    level: "info" | "warning" | "error",
    message: string,
    extra: Record<string, unknown> = {},
  ): void {
    if (this.closing) return;
    if (sessionId) {
      const messages = this.adapterDiagnostics.get(sessionId) ?? [];
      messages.push({ sessionId, adapterId, level, message: message.slice(0, 4000), at: nowIso() });
      this.adapterDiagnostics.set(sessionId, messages.slice(-100));
    }
    this.db.tx(() =>
      this.link.emit({
        type: "diagnostic",
        ...(sessionId ? { sessionId } : {}),
        data: { sessionId, adapterId, level, message, at: nowIso(), ...extra },
      }),
    );
  }

  private saveRecord(rec: HostSessionRecord): void {
    if (LIVE_RUNTIMES.includes(rec.runtime)) {
      rec.endedAt = null;
      rec.endedBy = null;
    } else rec.endedAt ??= nowIso();
    this.db.run(
      "INSERT INTO sessions (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
      [rec.id, JSON.stringify(rec)],
    );
  }

  /** Persist the record and emit `session.updated` (plus optional extra keys such as `settled`). */
  private saveAndEmit(rec: HostSessionRecord, extra: Record<string, unknown> = {}): void {
    this.saveRecord(rec);
    this.link.emit({
      type: "session.updated",
      sessionId: rec.id,
      ...(rec.projectId ? { projectId: rec.projectId } : {}),
      ...(rec.taskId ? { taskId: rec.taskId } : {}),
      data: { ...this.toSession(rec), ...extra },
    });
  }

  private requireRecord(sessionId: string): HostSessionRecord {
    const rec = this.getRecord(sessionId);
    if (!rec) throw new PiFiError("not_found", `Session ${sessionId} is not known on this host`);
    return rec;
  }

  private requireLive(sessionId: string, action: keyof typeof NOT_LIVE): ManagedSession {
    const ms = this.live.get(sessionId)?.ms;
    if (!ms?.isAlive) {
      const rec = this.getRecord(sessionId);
      throw new PiFiError(
        rec ? "invalid_request" : "not_found",
        rec
          ? `Session stopped (${rec.runtime}): ${NOT_LIVE[action]}`
          : `Session ${sessionId} is not known on this host`,
      );
    }
    return ms;
  }
}
