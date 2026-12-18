import { randomUUID } from "node:crypto";
import {
  type Client,
  clientOpen,
  issueBranchSet,
  liveTerminal,
  OPEN_MAX_SESSIONS,
  OPEN_PREVIEW_TTL_MS,
  OPEN_TOO_MANY,
  type OpenConfirmInput,
  type OpenDestination,
  type OpenEntry,
  type OpenPreview,
  type OpenReportRow,
  type OpenResult,
  type OpenStatus,
  type OpenTarget,
  PiFiError,
  type ServerToClient,
  type Session,
  sessionInScope,
  type Workspace,
} from "@pifi/protocol";
import type { Logger } from "pino";
import { getBatch } from "./automations/work/batches.js";
import { isTerminal } from "./automations/work/core.js";
import type { CoordinatorContext } from "./context.js";
import type { Store } from "./store.js";

/**
 * Open once (docs/clients.md): core picks a target's live terminal sessions, asks one registered
 * client socket which of them it already shows, and relays a confirmed subset to that socket only.
 * Everything here is transient and in memory: a restarted coordinator or daemon opens nothing.
 */

/** Results are kept this long after a confirmation. */
export const OPEN_RECEIPT_TTL_MS = 5 * 60_000;
export const OPEN_LOST =
  "Couldn't confirm what opened. Refresh preview before trying again." as const;
const REFRESH = "Refresh preview.";
const MAX_PREVIEWS_PER_CLIENT = 10;
const MAX_RECEIPTS_PER_CLIENT = 20;

/** What a target holds: sessions a client can attach to, and counts of the rest. */
export interface ResolvedOpen {
  /** Live terminal sessions on eligible hosts, deduplicated, in display order. */
  sessions: Session[];
  /** Live sessions started by hand in a terminal (never sent to a client). */
  external: Session[];
  /** Sessions left out, counted by reason. */
  excluded: Map<string, number>;
  /** Changes of a run without a session yet. */
  notStarted: number;
}

const LIVE = new Set(["idle", "running", "waiting_input"]);

type HostCheck = Pick<CoordinatorContext["hostHub"], "isConnected">;

/** Why a session cannot be attached now; null when it can. */
function exclusion(ctx: { store: Store; hostHub: HostCheck }, s: Session): string | null {
  if (s.archivedAt !== null) return "Archived";
  if (s.provenance === "subagent") return "Subagent";
  if (s.readOnly) return "Read-only";
  if (s.runtime === "starting") return "Starting";
  if (!LIVE.has(s.runtime)) return "Stopped";
  if (!liveTerminal({ ...s, external: null })) return "Not a terminal session";
  const host = ctx.store.hosts.get(s.hostId);
  if (!host) return "Host not found";
  if (host.revokedAt) return "Host revoked";
  if (host.capabilities?.terminal !== true) return "Host has no terminals";
  if (!ctx.hostHub.isConnected(host.id)) return "Host offline";
  return null;
}

function liveExternal(s: Session): boolean {
  return (
    !!s.external &&
    s.archivedAt === null &&
    !s.readOnly &&
    s.provenance !== "subagent" &&
    LIVE.has(s.runtime)
  );
}

/**
 * The sessions of a target, read-only: a project (by the session's project or its workspace's),
 * a scope (as `sessionInScope`, with its issue branches), a run (its exact sessions and others on
 * their worktrees) or one session. Unknown ids are `not_found`, a discarded run a conflict.
 */
export function resolveOpenTarget(ctx: CoordinatorContext, target: OpenTarget): ResolvedOpen {
  const { store } = ctx;
  const workspaces = new Map<string, Workspace>(store.workspaces.list().map((w) => [w.id, w]));
  const projectOf = (s: Session) =>
    s.projectId ?? (s.workspaceId ? workspaces.get(s.workspaceId)?.projectId : null) ?? null;
  let candidates: Session[];
  let notStarted = 0;
  switch (target.kind) {
    case "session": {
      const s = store.sessions.get(target.id);
      if (!s) throw new PiFiError("not_found", "Session not found");
      candidates = [s];
      break;
    }
    case "project": {
      if (!store.projects.get(target.id)) throw new PiFiError("not_found", "Project not found");
      candidates = store.sessions
        .list("archived_at IS NULL")
        .filter((s) => projectOf(s) === target.id);
      break;
    }
    case "scope": {
      const scope = store.scopes.get(target.id);
      if (!scope) throw new PiFiError("not_found", "Scope not found");
      const issues = issueBranchSet(scope, store.issues.list());
      candidates = store.sessions
        .list("archived_at IS NULL")
        .filter((s) => sessionInScope(scope, s, workspaces, issues));
      break;
    }
    case "run": {
      const batch = getBatch(ctx, target.id);
      if (batch.phase === "discarded") {
        throw new PiFiError("conflict", "This run was discarded");
      }
      const own = batch.sessionIds.flatMap((id) => {
        const s = store.sessions.get(id);
        return s ? [s] : [];
      });
      const worktrees = new Set(own.flatMap((s) => (s.workspaceId ? [s.workspaceId] : [])));
      const extras = [...worktrees].flatMap((w) =>
        store.sessions.list("workspace_id = ? AND archived_at IS NULL", [w]),
      );
      candidates = [...own, ...extras];
      notStarted = batch.groups.filter(
        (g) => g.item && !g.item.sessionId && !isTerminal(g.item.state),
      ).length;
      break;
    }
  }
  const seen = new Set<string>();
  const sessions: Session[] = [];
  const external: Session[] = [];
  const excluded = new Map<string, number>();
  for (const s of candidates) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    if (s.external) {
      if (liveExternal(s)) external.push(s);
      else {
        const why = s.archivedAt !== null ? "Archived" : "Stopped";
        excluded.set(why, (excluded.get(why) ?? 0) + 1);
      }
      continue;
    }
    const why = exclusion(ctx, s);
    if (why) excluded.set(why, (excluded.get(why) ?? 0) + 1);
    else sessions.push(s);
  }
  const names = new Map(store.projects.list().map((p) => [p.id, p.name]));
  const key = (s: Session) => {
    const p = projectOf(s);
    const w = s.workspaceId ? workspaces.get(s.workspaceId) : undefined;
    return `${(p && names.get(p)) ?? "\uffff"}\n${w?.branch ?? ""}`;
  };
  sessions.sort((a, b) => key(a).localeCompare(key(b)) || a.createdAt.localeCompare(b.createdAt));
  return { sessions, external, excluded, notStarted };
}

/** A row with server-owned names: title, project and branch come from the store, never a client. */
function entryOf(store: Store, s: Session, status: OpenStatus, reason?: string): OpenEntry {
  const ws = s.workspaceId ? store.workspaces.get(s.workspaceId) : undefined;
  const projectId = s.projectId ?? ws?.projectId ?? null;
  const project = projectId ? (store.projects.get(projectId)?.name ?? null) : null;
  return {
    sessionId: s.id,
    project: project ? project.slice(0, 200) : null,
    branch: ws?.branch ? ws.branch.slice(0, 200) : null,
    title: (s.title || s.id).slice(0, 500),
    status,
    ...(reason ? { reason: reason.slice(0, 240) } : {}),
  };
}

/** The socket side of a registration, as `ClientHub` keeps it. */
export interface OpenSocket {
  readonly deviceId: string;
  readonly synced: boolean;
}

interface Registration {
  layout: string;
}

interface PendingPreview<S> {
  requestId: string;
  conn: S;
  clientId: string;
  sessionIds: Set<string>;
  timer: NodeJS.Timeout;
  done: (rows: Map<string, OpenReportRow> | Error) => void;
}

interface Preview<S> {
  previewId: string;
  clientId: string;
  deviceId: string;
  conn: S;
  target: OpenTarget;
  expiresAt: number;
  entries: OpenEntry[];
  openIds: Set<string>;
  /** Set once confirmed: a repeat by the same sender returns this request. */
  requestId: string | null;
}

interface Receipt<S> {
  requestId: string;
  clientId: string;
  deviceId: string;
  previewId: string;
  conn: S;
  state: OpenResult["state"];
  entries: OpenEntry[];
  /** Sessions sent to the client and not answered yet. */
  waiting: Set<string>;
  expiresAt: number;
  timer: NodeJS.Timeout | null;
}

export interface OpenTiming {
  /** How long a preview waits for the client's answer. */
  previewWaitMs: number;
  /** How long an open waits before its rows become unconfirmed. */
  openWaitMs: number;
}

type Lookup = { ok: true; layout: string } | { ok: false; reason: string };

/**
 * Per-socket Open once registrations, previews and receipts. A registration is tied to one synced
 * socket of the client's own (terminal or CLI) device, made after its report; two sockets
 * registered for one client are ambiguous and neither is used.
 */
export class ClientOpenBroker<S extends OpenSocket> {
  readonly timing: OpenTiming = { previewWaitMs: 10_000, openWaitMs: 120_000 };
  private readonly regs = new Map<string, Map<S, Registration>>();
  private readonly pending = new Map<string, PendingPreview<S>>();
  private readonly previews = new Map<string, Preview<S>>();
  private readonly receipts = new Map<string, Receipt<S>>();

  constructor(
    private readonly store: Store,
    private readonly send: (conn: S, msg: ServerToClient) => boolean,
    /** Some synced socket of this device is connected (registered or not). */
    private readonly deviceConnected: (deviceId: string) => boolean,
    private readonly log: Logger,
  ) {}

  private now(): number {
    return this.store.now().getTime();
  }

  /** The socket may act for this client now: its device owns the client and is not revoked. */
  private allowed(conn: S, clientId: string): boolean {
    if (!conn.synced) return false;
    const client = this.store.clients.get(clientId);
    if (!client || client.deviceId !== conn.deviceId) return false;
    const device = this.store.devices.get(conn.deviceId);
    return !!device && !device.revokedAt && (device.kind === "terminal" || device.kind === "cli");
  }

  register(conn: S, clientId: string, layout: string): boolean {
    const client = this.store.clients.get(clientId);
    if (!client || !clientOpen(client, this.now()) || !this.allowed(conn, clientId)) {
      this.log.debug({ clientId }, "open registration refused");
      return false;
    }
    let byConn = this.regs.get(clientId);
    if (!byConn) {
      byConn = new Map();
      this.regs.set(clientId, byConn);
    }
    byConn.set(conn, { layout });
    // A second socket makes the client ambiguous: what the first one previewed is stale.
    if (byConn.size > 1) this.invalidateClient(clientId);
    return true;
  }

  /** The registered socket of a client, when exactly one may act for it. */
  private registered(clientId: string): S | null {
    const byConn = this.regs.get(clientId);
    if (!byConn) return null;
    for (const conn of [...byConn.keys()]) {
      if (!this.allowed(conn, clientId)) byConn.delete(conn);
    }
    if (byConn.size === 0) this.regs.delete(clientId);
    return byConn.size === 1 ? [...byConn.keys()][0]! : null;
  }

  private lookup(clientId: string, client?: Client): Lookup {
    const conn = this.registered(clientId);
    if (conn) return { ok: true, layout: this.regs.get(clientId)!.get(conn)!.layout };
    if ((this.regs.get(clientId)?.size ?? 0) > 1) {
      return { ok: false, reason: "Connected twice. Restart the client." };
    }
    const c = client ?? this.store.clients.get(clientId);
    if (c && clientOpen(c, this.now()) && this.deviceConnected(c.deviceId)) {
      return { ok: false, reason: "Client update required" };
    }
    return { ok: false, reason: "Not connected" };
  }

  destinations(): OpenDestination[] {
    return this.store.clients.list(undefined, [], "created_at, rowid").map((c) => {
      const r = this.lookup(c.id, c);
      return {
        clientId: c.id,
        kind: c.kind.slice(0, 40),
        name: c.name.slice(0, 200),
        machine: c.machine.slice(0, 200),
        available: r.ok,
        reason: r.ok ? null : r.reason,
        layout: r.ok ? r.layout : null,
      };
    });
  }

  /** Ask the client which of the target's live sessions it shows; nothing opens. */
  async preview(
    ctx: CoordinatorContext,
    deviceId: string,
    clientId: string,
    target: OpenTarget,
  ): Promise<OpenPreview> {
    this.prune();
    if (!this.store.clients.get(clientId)) throw new PiFiError("not_found", "Client not found");
    const reg = this.lookup(clientId);
    const conn = this.registered(clientId);
    if (!reg.ok || !conn) {
      throw new PiFiError("conflict", `${reg.ok ? "Not connected" : reg.reason}. ${REFRESH}`);
    }
    const resolved = resolveOpenTarget(ctx, target);
    if (resolved.sessions.length > OPEN_MAX_SESSIONS) {
      throw new PiFiError("conflict", OPEN_TOO_MANY);
    }
    const rows =
      resolved.sessions.length > 0
        ? await this.ask(
            conn,
            clientId,
            resolved.sessions.map((s) => s.id),
          )
        : new Map<string, OpenReportRow>();
    // The socket may have gone while we waited.
    if (this.registered(clientId) !== conn) {
      throw new PiFiError("conflict", `The client disconnected. ${REFRESH}`);
    }
    const entries: OpenEntry[] = resolved.sessions.map((s) => {
      const row = rows.get(s.id);
      if (!row) return entryOf(this.store, s, "unavailable", "The client did not report it");
      const status: OpenStatus =
        row.status === "open" || row.status === "already" ? row.status : "unavailable";
      return entryOf(this.store, s, status, row.reason);
    });
    for (const s of resolved.external) {
      entries.push(
        s.external?.client === clientId
          ? entryOf(this.store, s, "already", "Started by hand in this client")
          : entryOf(this.store, s, "unavailable", "Started by hand in another terminal"),
      );
    }
    const now = this.now();
    const preview: Preview<S> = {
      previewId: randomUUID(),
      clientId,
      deviceId,
      conn,
      target,
      expiresAt: now + OPEN_PREVIEW_TTL_MS,
      entries,
      openIds: new Set(entries.filter((e) => e.status === "open").map((e) => e.sessionId)),
      requestId: null,
    };
    this.bound(this.previews, clientId, MAX_PREVIEWS_PER_CLIENT, (p) => p.requestId === null);
    this.previews.set(preview.previewId, preview);
    return {
      previewId: preview.previewId,
      clientId,
      expiresAt: new Date(preview.expiresAt).toISOString(),
      entries,
      notStarted: resolved.notStarted,
      layout: reg.layout,
      excluded: [...resolved.excluded].map(([reason, count]) => ({ reason, count })),
    };
  }

  private ask(
    conn: S,
    clientId: string,
    sessionIds: string[],
  ): Promise<Map<string, OpenReportRow>> {
    const requestId = randomUUID();
    const wait = this.timing.previewWaitMs;
    return new Promise((resolve, reject) => {
      const done = (r: Map<string, OpenReportRow> | Error) => {
        const p = this.pending.get(requestId);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(requestId);
        if (r instanceof Error) reject(r);
        else resolve(r);
      };
      const timer = setTimeout(
        () => done(new PiFiError("timeout", "The client did not answer. Try again in a moment.")),
        wait,
      );
      timer.unref?.();
      this.pending.set(requestId, {
        requestId,
        conn,
        clientId,
        sessionIds: new Set(sessionIds),
        timer,
        done,
      });
      const sent = this.send(conn, {
        type: "client.open.request",
        phase: "preview",
        requestId,
        clientId,
        sessionIds,
        expiresAt: new Date(this.now() + wait).toISOString(),
      });
      if (!sent) done(new PiFiError("conflict", `The client disconnected. ${REFRESH}`));
    });
  }

  /**
   * Consume a preview and send its chosen `open` rows to the socket that previewed them, after
   * checking again that each is still in the target and live. A repeat by the same sender returns
   * the original receipt; nothing is sent twice.
   */
  confirm(
    ctx: CoordinatorContext,
    deviceId: string,
    clientId: string,
    input: OpenConfirmInput,
  ): OpenResult {
    this.prune();
    const p = this.previews.get(input.previewId);
    const stale = (why = "This preview is no longer valid.") =>
      new PiFiError("conflict", `${why} ${REFRESH}`);
    if (!p || p.clientId !== clientId || p.deviceId !== deviceId) throw stale();
    if (p.requestId) {
      const r = this.receipts.get(p.requestId);
      if (r) return this.view(r);
      throw stale();
    }
    if (p.expiresAt <= this.now()) {
      this.previews.delete(p.previewId);
      throw stale("This preview expired.");
    }
    const conn = this.registered(clientId);
    if (conn !== p.conn) {
      this.previews.delete(p.previewId);
      const r = this.lookup(clientId);
      throw stale(r.ok ? "The client reconnected." : `${r.reason}.`);
    }
    for (const id of input.sessionIds) {
      if (!p.openIds.has(id)) {
        throw new PiFiError("invalid_request", "Only sessions the preview can open may be chosen");
      }
    }
    const requestId = randomUUID();
    p.requestId = requestId;
    let now: Set<string>;
    try {
      now = new Set(resolveOpenTarget(ctx, p.target).sessions.map((s) => s.id));
    } catch {
      now = new Set();
    }
    const chosen = new Set(input.sessionIds);
    const entries: OpenEntry[] = [];
    const send: string[] = [];
    for (const e of p.entries) {
      if (!chosen.has(e.sessionId)) continue;
      const s = this.store.sessions.get(e.sessionId);
      if (!s || !now.has(s.id)) {
        const why = s ? (exclusion(ctx, s) ?? "No longer in this collection") : "Session removed";
        entries.push(
          s
            ? entryOf(this.store, s, "unavailable", why)
            : { ...e, status: "unavailable", reason: why },
        );
        continue;
      }
      entries.push(entryOf(this.store, s, "open"));
      send.push(s.id);
    }
    const receipt: Receipt<S> = {
      requestId,
      clientId,
      deviceId,
      previewId: p.previewId,
      conn,
      state: send.length > 0 ? "opening" : "complete",
      entries,
      waiting: new Set(send),
      expiresAt: this.now() + OPEN_RECEIPT_TTL_MS,
      timer: null,
    };
    this.bound(this.receipts, clientId, MAX_RECEIPTS_PER_CLIENT, (r) => r.state !== "opening");
    this.receipts.set(requestId, receipt);
    p.expiresAt = receipt.expiresAt;
    if (send.length > 0) {
      const wait = this.timing.openWaitMs;
      receipt.timer = setTimeout(() => this.lose(receipt), wait);
      receipt.timer.unref?.();
      const sent = this.send(conn, {
        type: "client.open.request",
        phase: "open",
        requestId,
        clientId,
        sessionIds: send,
        expiresAt: new Date(this.now() + wait).toISOString(),
      });
      if (!sent) this.lose(receipt);
    }
    return this.view(receipt);
  }

  result(deviceId: string, clientId: string, requestId: string): OpenResult {
    this.prune();
    const r = this.receipts.get(requestId);
    if (!r || r.clientId !== clientId || r.deviceId !== deviceId) {
      throw new PiFiError("not_found", "Open request not found");
    }
    return this.view(r);
  }

  /** A client's `client.open.result`: only the exact socket, phase and members of its request. */
  onResult(
    conn: S,
    msg: { requestId: string; clientId: string; phase: "preview" | "open"; rows: OpenReportRow[] },
  ): void {
    if (!this.allowed(conn, msg.clientId)) return;
    const rows = new Map<string, OpenReportRow>();
    if (msg.phase === "preview") {
      const p = this.pending.get(msg.requestId);
      if (!p || p.conn !== conn || p.clientId !== msg.clientId) return;
      for (const row of msg.rows) {
        if (p.sessionIds.has(row.sessionId) && !rows.has(row.sessionId))
          rows.set(row.sessionId, row);
      }
      p.done(rows);
      return;
    }
    const r = this.receipts.get(msg.requestId);
    if (!r || r.conn !== conn || r.clientId !== msg.clientId || r.state !== "opening") return;
    for (const row of msg.rows) {
      if (r.waiting.has(row.sessionId) && !rows.has(row.sessionId)) rows.set(row.sessionId, row);
    }
    r.entries = r.entries.map((e) => {
      if (!r.waiting.has(e.sessionId)) return e;
      const row = rows.get(e.sessionId);
      if (!row) return { ...e, status: "unconfirmed", reason: "The client did not report it" };
      const status: OpenStatus =
        row.status === "opened" ||
        row.status === "already" ||
        row.status === "failed" ||
        row.status === "unavailable"
          ? row.status
          : "unconfirmed";
      const { reason: _r, ...rest } = e;
      return { ...rest, status, ...(row.reason ? { reason: row.reason } : {}) };
    });
    r.waiting.clear();
    r.state = "complete";
    if (r.timer) clearTimeout(r.timer);
    r.timer = null;
  }

  /** The answer never came (timeout or disconnect): unanswered rows are unconfirmed. */
  private lose(r: Receipt<S>): void {
    if (r.state !== "opening") return;
    if (r.timer) clearTimeout(r.timer);
    r.timer = null;
    r.entries = r.entries.map((e) =>
      r.waiting.has(e.sessionId) ? { ...e, status: "unconfirmed", reason: OPEN_LOST } : e,
    );
    r.waiting.clear();
    r.state = "unknown";
  }

  private view(r: Receipt<S>): OpenResult {
    return { requestId: r.requestId, state: r.state, entries: r.entries.map((e) => ({ ...e })) };
  }

  /** The socket closed or said hello again: its registrations, previews and requests end. */
  dropConn(conn: S): void {
    for (const [clientId, byConn] of this.regs) {
      if (byConn.delete(conn) && byConn.size === 0) this.regs.delete(clientId);
    }
    for (const p of [...this.pending.values()]) {
      if (p.conn === conn) p.done(new PiFiError("conflict", `The client disconnected. ${REFRESH}`));
    }
    for (const [id, p] of this.previews) {
      if (p.conn === conn && p.requestId === null) this.previews.delete(id);
    }
    for (const r of this.receipts.values()) if (r.conn === conn) this.lose(r);
  }

  /**
   * The client was forgotten or reported from another device: drop registrations that may no
   * longer act for it and everything they previewed or are opening.
   */
  clientChanged(clientId: string): void {
    const byConn = this.regs.get(clientId);
    const before = byConn ? [...byConn.keys()] : [];
    this.registered(clientId);
    const gone = before.filter((c) => !this.regs.get(clientId)?.has(c));
    if (gone.length === 0) return;
    for (const p of [...this.pending.values()]) {
      if (p.clientId === clientId && gone.includes(p.conn)) {
        p.done(new PiFiError("conflict", `The client changed. ${REFRESH}`));
      }
    }
    for (const [id, p] of this.previews) {
      if (p.clientId === clientId && p.requestId === null && gone.includes(p.conn)) {
        this.previews.delete(id);
      }
    }
    for (const r of this.receipts.values()) {
      if (r.clientId === clientId && gone.includes(r.conn)) this.lose(r);
    }
  }

  /** Unconfirmed previews of a client stop being valid (it became ambiguous or changed layout). */
  private invalidateClient(clientId: string): void {
    for (const [id, p] of this.previews) {
      if (p.clientId === clientId && p.requestId === null) this.previews.delete(id);
    }
  }

  stop(): void {
    for (const p of [...this.pending.values()]) {
      p.done(new PiFiError("conflict", `The coordinator is stopping. ${REFRESH}`));
    }
    for (const r of this.receipts.values()) this.lose(r);
    this.regs.clear();
    this.previews.clear();
  }

  private prune(): void {
    const now = this.now();
    for (const [id, p] of this.previews) {
      if (p.expiresAt <= now && (!p.requestId || !this.receipts.has(p.requestId))) {
        this.previews.delete(id);
      }
    }
    for (const [id, r] of this.receipts) {
      if (r.expiresAt > now || r.state === "opening") continue;
      this.receipts.delete(id);
      this.previews.delete(r.previewId);
    }
  }

  /** Keep at most `max - 1` droppable records of a client before adding one. */
  private bound<T extends { clientId: string }>(
    map: Map<string, T>,
    clientId: string,
    max: number,
    droppable: (x: T) => boolean,
  ): void {
    const mine = [...map].filter(([, x]) => x.clientId === clientId && droppable(x));
    for (const [id] of mine.slice(0, Math.max(0, mine.length - max + 1))) map.delete(id);
  }
}
