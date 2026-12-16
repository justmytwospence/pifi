import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename } from "node:path";
import {
  type ClientToServer,
  liveTerminal,
  type OpenReportRow,
  type OpenStatus,
} from "@pifi/protocol";
import { mirroredSessions, spaceKey, spaceLabel } from "../mirror/state.js";
import type { HerdrCall } from "./client.js";
import {
  claimedSession,
  type HerdrSnapshot,
  type HerdrWorkspace,
  type MirrorMemory,
  type MirrorState,
  PENDING_MS,
  paneArgs,
  tabLabel,
} from "./mirror.js";
import { launcherCommand, runInPane } from "./util.js";

/** How herdr lays out what Open once opens, as advertised to PiFi. */
export const OPEN_LAYOUT = "Repository → worktree → tab";
/** The coordinator API level that routes Open once requests. */
export const OPEN_API_LEVEL = 26;
const REASON_MAX = 240;

/** A request PiFi addressed to this client (`client.open.request`). */
export interface OpenRequest {
  phase: "preview" | "open";
  requestId: string;
  clientId: string;
  sessionIds: string[];
  expiresAt: string;
}

/** Where an openable session's tab goes. Every path is canonical and comes from synced state. */
export type OpenPlace =
  | {
      /** The repository's main checkout: its space, created as a plain shell when absent. */
      kind: "main";
      key: string;
      root: string;
      rootLabel: string;
      space: string | null;
    }
  | {
      /** A linked worktree on this machine: its space, grouped under the repository's. */
      kind: "worktree";
      key: string;
      root: string;
      rootLabel: string;
      path: string;
      branch: string;
      space: string | null;
      /** The repository's existing space; null: created when grouping. */
      parent: string | null;
      /** Another pane is already at the worktree: herdr would group that one, so do not group. */
      competing: boolean;
    }
  | {
      /** Anything else (another host's session, a session outside a workspace): a space per key. */
      kind: "plain";
      key: string;
      label: string;
      cwd: string | null;
      space: string | null;
    };

export interface OpenPlanRow {
  sessionId: string;
  status: "open" | "already" | "unavailable";
  reason?: string;
  place?: OpenPlace;
}

export interface PlanOptions {
  /** Canonical path, or null when it does not exist (default: `realpathSync`). */
  real?: (p: string) => string | null;
  /** Mirror memory: spaces the mirror and Open once created. */
  mem?: Pick<MirrorMemory, "spaces" | "viewSpaces">;
}

const defaultReal = (p: string): string | null => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

/** This client's host in synced state. */
export function localHostOf(st: MirrorState, clientId: string): string | null {
  return st.clients?.find((c) => c.id === clientId)?.hostId ?? null;
}

/** Sessions with a pane command typed (by the mirror or Open once) and not yet claimed. */
export function pendingSessions(
  mem: Pick<MirrorMemory, "pending" | "viewers">,
  h: HerdrSnapshot,
  now: number,
): Set<string> {
  const out = new Set<string>();
  for (const [sid, p] of Object.entries(mem.pending)) if (now - p.at < PENDING_MS) out.add(sid);
  const panes = new Map(h.panes.map((p) => [p.pane_id, p]));
  for (const [pane, v] of Object.entries(mem.viewers)) {
    const p = panes.get(pane);
    if (p && claimedSession(p) === null && now - v.at < PENDING_MS) out.add(v.sessionId);
  }
  return out;
}

/**
 * Which of these sessions this herdr session could open now, and where. Read-only: a preview,
 * and the first step of an open on a fresh snapshot. Nothing in the request but session ids is
 * used; paths come from PiFi's synced workspaces and checkouts, and only on this machine's host.
 */
export function planOpenOnce(
  st: MirrorState,
  h: HerdrSnapshot,
  clientId: string,
  sessionIds: string[],
  pending: Set<string>,
  opts: PlanOptions = {},
): OpenPlanRow[] {
  const real = opts.real ?? defaultReal;
  const mem = opts.mem ?? { spaces: {}, viewSpaces: {} };
  const localHost = localHostOf(st, clientId);
  const eligible = new Map(mirroredSessions(st).map((s) => [s.id, s]));
  const claimed = new Set(h.panes.map(claimedSession).filter(Boolean) as string[]);
  const panes = new Set(h.panes.map((p) => p.pane_id));
  const canon = new Map<string, string | null>();
  const realOf = (p: string) => {
    if (!canon.has(p)) canon.set(p, real(p));
    return canon.get(p) ?? null;
  };
  // A space found at a checkout: ours first, then yours, then the mirror's; several in a tier is
  // ambiguous.
  const spaceAt = (path: string, linked: boolean | null): string | null | "ambiguous" => {
    const at = h.workspaces.filter(
      (w) =>
        w.worktree &&
        (linked === null || w.worktree.is_linked_worktree === linked) &&
        realOf(w.worktree.checkout_path) === path,
    );
    return pick(at, mem);
  };
  const out: OpenPlanRow[] = [];
  const seen = new Set<string>();
  for (const sid of sessionIds) {
    if (seen.has(sid)) continue;
    seen.add(sid);
    const row = (status: OpenPlanRow["status"], reason?: string, place?: OpenPlace) =>
      out.push({
        sessionId: sid,
        status,
        ...(reason ? { reason } : {}),
        ...(place ? { place } : {}),
      });
    const s = st.sessions.find((x) => x.id === sid);
    if (!s) {
      row("unavailable", "Not known to this client");
      continue;
    }
    if (s.place?.terminalId === clientId && s.place.pane && panes.has(s.place.pane)) {
      row("already", "Running in a pane here");
      continue;
    }
    if (claimed.has(sid)) {
      row("already", "Already open here");
      continue;
    }
    if (!eligible.has(sid) || !liveTerminal(s)) {
      row("unavailable", "Not running in a terminal");
      continue;
    }
    if (pending.has(sid)) {
      row("already", "Opening already");
      continue;
    }
    if (!localHost || s.hostId !== localHost) {
      // Another host's paths mean nothing here: a space of its own, never grouped.
      const key = spaceKey(s);
      const space = pick(
        h.workspaces.filter((w) => spaceOwnedFor(w.workspace_id, key, mem)),
        mem,
      );
      if (space === "ambiguous") row("unavailable", "Several spaces show this workspace");
      else
        row("open", undefined, {
          kind: "plain",
          key,
          label: spaceLabel(key, st),
          cwd: null,
          space,
        });
      continue;
    }
    const w = s.workspaceId ? st.workspaces.find((x) => x.id === s.workspaceId) : undefined;
    if (!w) {
      if (s.workspaceId) {
        row("unavailable", "Its workspace is not known here");
        continue;
      }
      const key = spaceKey(s);
      const space = pick(
        h.workspaces.filter((x) => spaceOwnedFor(x.workspace_id, key, mem)),
        mem,
      );
      if (space === "ambiguous") row("unavailable", "Several spaces show this directory");
      else
        row("open", undefined, {
          kind: "plain",
          key,
          label: spaceLabel(key, st),
          cwd: realOf(s.cwd),
          space,
        });
      continue;
    }
    const c = st.checkouts.find((x) => x.id === w.checkoutId);
    if (
      w.hostId !== s.hostId ||
      !c ||
      c.hostId !== localHost ||
      c.projectId !== w.projectId ||
      !c.path
    ) {
      row("unavailable", "Its checkout is not on this machine");
      continue;
    }
    const root = realOf(c.path);
    if (!root) {
      row("unavailable", "Its checkout is missing on this machine");
      continue;
    }
    const rootLabel = st.projects.find((p) => p.id === w.projectId)?.name ?? basename(root);
    const main = spaceAt(root, false);
    if (w.path === c.path) {
      if (main === "ambiguous") row("unavailable", "Several spaces show this repository");
      else row("open", undefined, { kind: "main", key: w.id, root, rootLabel, space: main });
      continue;
    }
    const path = realOf(w.path);
    if (!path || path === root) {
      row("unavailable", "Its worktree is missing on this machine");
      continue;
    }
    if (!w.branch) {
      row("unavailable", "Its worktree has no branch");
      continue;
    }
    const space = spaceAt(path, null);
    if (space === "ambiguous") {
      row("unavailable", "Several spaces show this worktree");
      continue;
    }
    if (space === null && main === "ambiguous") {
      row("unavailable", "Several spaces show this repository");
      continue;
    }
    const competing = space === null && h.panes.some((p) => p.cwd && realOf(p.cwd) === path);
    row("open", undefined, {
      kind: "worktree",
      key: w.id,
      root,
      rootLabel,
      path,
      branch: w.branch,
      space,
      parent: main === "ambiguous" ? null : main,
      competing,
    });
  }
  return out;
}

function spaceOwnedFor(
  wsId: string,
  key: string,
  mem: Pick<MirrorMemory, "spaces" | "viewSpaces">,
): boolean {
  return mem.viewSpaces[wsId]?.key === key || mem.spaces[wsId]?.key === key;
}

/** The one space among candidates: Open once's own, else yours, else the mirror's. */
function pick(
  at: HerdrWorkspace[],
  mem: Pick<MirrorMemory, "spaces" | "viewSpaces">,
): string | null | "ambiguous" {
  const tiers = [
    at.filter((w) => mem.viewSpaces[w.workspace_id]),
    at.filter((w) => !mem.viewSpaces[w.workspace_id] && !mem.spaces[w.workspace_id]),
    at.filter((w) => mem.spaces[w.workspace_id]),
  ];
  for (const tier of tiers) {
    if (tier.length === 1) return tier[0]!.workspace_id;
    if (tier.length > 1) return "ambiguous";
  }
  return null;
}

/** One entry of `git worktree list --porcelain`. */
export interface GitWorktree {
  path: string;
  /** `refs/heads/<branch>`, null when detached. */
  branch: string | null;
}

/** `git -C <root> worktree list --porcelain`, read-only; null when it fails. */
export function gitWorktrees(root: string): Promise<GitWorktree[] | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", root, "worktree", "list", "--porcelain"],
      { timeout: 5_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } },
      (err, stdout) => {
        if (err) return resolve(null);
        const out: GitWorktree[] = [];
        for (const block of String(stdout).split(/\n\n+/)) {
          const lines = block.split("\n");
          const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
          if (!path) continue;
          const branch = lines.find((l) => l.startsWith("branch "))?.slice(7) ?? null;
          out.push({ path, branch });
        }
        resolve(out);
      },
    );
  });
}

export interface VerifyDeps {
  real?: (p: string) => string | null;
  gitWorktrees?: (root: string) => Promise<GitWorktree[] | null>;
}

/**
 * Check each local checkout against Git, read-only: the root is the repository's main checkout,
 * and a worktree is one of its worktrees on the expected branch. A mismatch is unavailable.
 */
export async function verifyPlan(
  rows: OpenPlanRow[],
  deps: VerifyDeps = {},
): Promise<OpenPlanRow[]> {
  const real = deps.real ?? defaultReal;
  const list = deps.gitWorktrees ?? gitWorktrees;
  const cache = new Map<string, Promise<GitWorktree[] | null>>();
  const worktreesOf = (root: string) => {
    if (!cache.has(root)) cache.set(root, list(root));
    return cache.get(root)!;
  };
  const out: OpenPlanRow[] = [];
  for (const r of rows) {
    const place = r.place;
    if (r.status !== "open" || !place || place.kind === "plain") {
      out.push(r);
      continue;
    }
    const wts = await worktreesOf(place.root);
    const ok =
      !!wts &&
      wts.length > 0 &&
      real(wts[0]!.path) === place.root &&
      (place.kind === "main" ||
        wts
          .slice(1)
          .some((w) => real(w.path) === place.path && w.branch === `refs/heads/${place.branch}`));
    out.push(
      ok
        ? r
        : {
            sessionId: r.sessionId,
            status: "unavailable",
            reason: "Its checkout does not match PiFi",
          },
    );
  }
  return out;
}

export interface OpenOnceDeps extends VerifyDeps {
  call: HerdrCall;
  state: () => MirrorState | null;
  snapshot: () => Promise<HerdrSnapshot>;
  mem: MirrorMemory;
  clientId: string;
  launcherPath: string;
  /** A directory for a space with no local checkout. */
  fallbackCwd: () => string;
  now: () => number;
  log: (line: string) => void;
}

/** What `launchOnce` started, for `confirmOnce`. */
export interface Launched {
  rows: Map<string, OpenReportRow>;
  panes: { sessionId: string; paneId: string; note?: string }[];
}

/** Report rows for a preview: what would open, what is there and what cannot. */
export async function previewOnce(
  deps: OpenOnceDeps,
  sessionIds: string[],
): Promise<OpenReportRow[]> {
  const st = deps.state();
  if (!st) return unavailable(sessionIds, "PiFi is not in sync here");
  const h = await deps.snapshot();
  const plan = await verifyPlan(
    planOpenOnce(st, h, deps.clientId, sessionIds, pendingSessions(deps.mem, h, deps.now()), {
      real: deps.real,
      mem: deps.mem,
    }),
    deps,
  );
  return plan.map((r) => row(r.sessionId, r.status, r.reason));
}

/**
 * Open the missing sessions once, on a fresh snapshot: a tab each, in its worktree's space,
 * grouped under its repository's. Creates spaces and tabs without focus and types the pane
 * command only into panes it just created. Stops starting more when `signal` aborts. Records each
 * tab as a one-time view at once, so the mirror leaves it alone.
 */
export async function launchOnce(
  deps: OpenOnceDeps,
  sessionIds: string[],
  signal: AbortSignal,
): Promise<Launched> {
  const rows = new Map<string, OpenReportRow>();
  const launched: Launched = { rows, panes: [] };
  const st = deps.state();
  if (!st) {
    for (const r of unavailable(sessionIds, "PiFi is not in sync here")) rows.set(r.sessionId, r);
    return launched;
  }
  const { call, mem } = deps;
  const h = await deps.snapshot();
  const plan = await verifyPlan(
    planOpenOnce(st, h, deps.clientId, sessionIds, pendingSessions(mem, h, deps.now()), {
      real: deps.real,
      mem,
    }),
    deps,
  );
  for (const r of plan)
    if (r.status !== "open") rows.set(r.sessionId, row(r.sessionId, r.status, r.reason));

  const roots = new Map<string, string | null>(); // canonical root -> its space
  const spaces = new Map<
    string,
    { id: string; root: { tab: string; pane: string } | null; note?: string }
  >();
  const record = (ws: string, key: string, parent: string | null) => {
    mem.viewSpaces[ws] = { key, parent };
  };
  const create = async (cwd: string, label: string) => {
    const r = await call("workspace.create", { cwd, label, focus: false });
    const ws: string | undefined = r?.workspace?.workspace_id;
    const tab: string | undefined = r?.tab?.tab_id;
    const pane: string | undefined = r?.root_pane?.pane_id;
    if (!ws || !tab || !pane) throw new Error("herdr gave no ids for a new space");
    return { ws, tab, pane };
  };
  // The repository's space: yours or one already open; else a new plain shell, never a Pi.
  const rootSpace = async (place: Extract<OpenPlace, { kind: "main" | "worktree" }>) => {
    const existing = place.kind === "main" ? place.space : place.parent;
    if (existing) return existing;
    if (roots.has(place.root)) return roots.get(place.root)!;
    const c = await create(place.root, place.rootLabel);
    record(c.ws, place.kind === "main" ? place.key : `checkout:${place.root}`, null);
    roots.set(place.root, c.ws);
    return c.ws;
  };
  const spaceFor = async (place: OpenPlace) => {
    const known = spaces.get(place.key);
    if (known) return known;
    let out: { id: string; root: { tab: string; pane: string } | null; note?: string };
    if (place.kind === "main") {
      out = { id: await rootSpace(place), root: null };
    } else if (place.space) {
      out = { id: place.space, root: null };
    } else if (place.kind === "plain") {
      const c = await create(place.cwd ?? deps.fallbackCwd(), place.label);
      record(c.ws, place.key, null);
      out = { id: c.ws, root: { tab: c.tab, pane: c.pane } };
    } else {
      const parent = place.competing ? null : await rootSpace(place);
      const c = await create(place.path, place.branch);
      record(c.ws, place.key, null);
      out = { id: c.ws, root: { tab: c.tab, pane: c.pane } };
      if (!parent) {
        out.note = "Opened without grouping: another pane is at this worktree";
      } else {
        try {
          const r = await call("worktree.open", {
            workspace_id: parent,
            path: place.path,
            focus: false,
          });
          if (r?.workspace?.workspace_id === c.ws) record(c.ws, place.key, parent);
          else out.note = "Opened without grouping: herdr grouped another space";
        } catch {
          out.note = "Opened without grouping: herdr refused it";
        }
      }
    }
    spaces.set(place.key, out);
    return out;
  };

  for (const r of plan) {
    if (r.status !== "open" || !r.place) continue;
    const sid = r.sessionId;
    if (signal.aborted) {
      rows.set(sid, row(sid, "failed", abortReason(signal)));
      continue;
    }
    // The session may have stopped while earlier tabs opened.
    const s = deps.state()?.sessions.find((x) => x.id === sid);
    if (!s || !liveTerminal(s)) {
      rows.set(sid, row(sid, "unavailable", "It stopped before it opened"));
      continue;
    }
    try {
      const space = await spaceFor(r.place);
      const label = tabLabel(s, mem.titleOverrides);
      let tab: string;
      let pane: string;
      if (space.root) {
        // A space just created for this key: its first pane is new, use it.
        ({ tab, pane } = space.root);
        space.root = null;
        await call("tab.rename", { tab_id: tab, label });
      } else {
        const created = await call("tab.create", {
          workspace_id: space.id,
          label,
          cwd: cwdOf(r.place, deps),
          focus: false,
        });
        tab = created?.tab?.tab_id;
        pane = created?.root_pane?.pane_id;
        if (!tab || !pane) throw new Error("herdr gave no ids for a new tab");
      }
      mem.viewers[pane] = {
        sessionId: sid,
        tabId: tab,
        workspaceId: space.id,
        clientId: deps.clientId,
        at: deps.now(),
      };
      await runInPane(call, pane, launcherCommand(deps.launcherPath, paneArgs(sid, true)));
      launched.panes.push({
        sessionId: sid,
        paneId: pane,
        ...(space.note ? { note: space.note } : {}),
      });
      deps.log(`opened a view of ${sid} in ${space.id}`);
    } catch (err) {
      deps.log(`could not open ${sid}: ${(err as Error).message}`);
      rows.set(sid, row(sid, "failed", "herdr could not open its tab"));
    }
  }
  return launched;
}

/**
 * Confirm each launched tab by seeing its session claimed in a fresh snapshot (not merely by the
 * command typed), until `deadline`. Returns one row per requested session, in request order.
 */
export async function confirmOnce(
  deps: Pick<OpenOnceDeps, "snapshot" | "now">,
  sessionIds: string[],
  launched: Launched,
  deadline: number,
  pollMs = 250,
): Promise<OpenReportRow[]> {
  const waiting = new Map(launched.panes.map((p) => [p.paneId, p]));
  for (;;) {
    if (waiting.size > 0) {
      try {
        const h = await deps.snapshot();
        for (const p of h.panes) {
          const l = waiting.get(p.pane_id);
          if (l && claimedSession(p) === l.sessionId) {
            launched.rows.set(l.sessionId, row(l.sessionId, "opened", l.note));
            waiting.delete(p.pane_id);
          }
        }
      } catch {
        // herdr busy: try again
      }
    }
    if (waiting.size === 0 || deps.now() + pollMs > deadline) break;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  for (const l of waiting.values()) {
    launched.rows.set(
      l.sessionId,
      row(l.sessionId, "unconfirmed", "Its tab opened, but it has not shown the session yet"),
    );
  }
  return [...new Set(sessionIds)].map(
    (sid) => launched.rows.get(sid) ?? row(sid, "failed", "Not opened"),
  );
}

function cwdOf(place: OpenPlace, deps: Pick<OpenOnceDeps, "fallbackCwd">): string {
  if (place.kind === "main") return place.root;
  if (place.kind === "worktree") return place.path;
  return place.cwd ?? deps.fallbackCwd();
}

function abortReason(signal: AbortSignal): string {
  return signal.reason === "disconnected"
    ? "Disconnected before it opened"
    : "The request expired before it opened";
}

function row(sessionId: string, status: OpenStatus, reason?: string): OpenReportRow {
  return { sessionId, status, ...(reason ? { reason: reason.slice(0, REASON_MAX) } : {}) };
}

function unavailable(sessionIds: string[], reason: string): OpenReportRow[] {
  return [...new Set(sessionIds)].map((sid) => row(sid, "unavailable", reason));
}

/** The connection Open once is offered over (the daemon's `/ws/client`). */
export interface OpenChannel {
  /** The coordinator's acknowledged API level on the live connection; null before it is known. */
  apiLevel(): number | null;
  send(frame: ClientToServer): boolean;
  /** Validated `client.open.request` frames; returns an unsubscribe. */
  onOpenRequest(fn: (req: OpenRequest) => void): () => void;
  /** Each time the connection becomes live (first sync and every reconnect). */
  onLive(fn: () => void): () => void;
  /** Each time the live connection drops. */
  onDisconnect(fn: () => void): () => void;
}

export interface OpenService {
  /** The client report succeeded: register on this connection if not yet. */
  reported(): void;
  stop(): void;
}

/**
 * Offer Open once on the daemon's connection: register after the client report succeeded and on
 * every later live connection (when the coordinator routes it), then answer addressed requests.
 * Drops misdirected, expired and unregistered requests; answers a repeated request id from its
 * result, never by opening again; aborts work in hand on disconnect or expiry.
 */
export function startOpenService(opts: {
  channel: OpenChannel;
  clientId: string;
  layout?: string;
  handle: (
    phase: "preview" | "open",
    sessionIds: string[],
    signal: AbortSignal,
    deadline: number,
  ) => Promise<OpenReportRow[]>;
  log: (line: string) => void;
  now?: () => number;
}): OpenService {
  const { channel, clientId, log } = opts;
  const now = opts.now ?? Date.now;
  let reported = false;
  let registered = false;
  let stopped = false;
  let oldLogged = false;
  const results = new Map<string, { rows: OpenReportRow[] | null; expires: number }>();
  const inflight = new Set<AbortController>();

  const register = () => {
    if (stopped || !reported || registered) return;
    const level = channel.apiLevel();
    if (level === null) return;
    if (level < OPEN_API_LEVEL) {
      if (!oldLogged) log("this coordinator does not offer Open once yet");
      oldLogged = true;
      return;
    }
    const sent = channel.send({
      type: "client.open.register",
      clientId,
      version: 1,
      layout: opts.layout ?? OPEN_LAYOUT,
    });
    if (sent !== false) {
      registered = true;
      log(`offered Open once as ${clientId}`);
    }
  };

  const send = (req: OpenRequest, rows: OpenReportRow[]) => {
    if (stopped || !registered) return;
    channel.send({
      type: "client.open.result",
      requestId: req.requestId,
      clientId,
      phase: req.phase,
      rows,
    });
  };

  const onRequest = (req: OpenRequest) => {
    if (stopped || !registered || req.clientId !== clientId) return;
    const expires = Date.parse(req.expiresAt);
    const t = now();
    for (const [k, v] of results) if (v.expires <= t) results.delete(k);
    if (!Number.isFinite(expires) || expires <= t) return;
    const key = `${req.phase}:${req.requestId}`;
    const known = results.get(key);
    if (known) {
      // The same request again: answer from its result, never open twice.
      if (known.rows) send(req, known.rows);
      return;
    }
    results.set(key, { rows: null, expires });
    const ids = [...new Set(req.sessionIds)].slice(0, 100);
    const ctl = new AbortController();
    inflight.add(ctl);
    const timer = setTimeout(() => ctl.abort("expired"), Math.max(0, expires - t));
    timer.unref?.();
    void opts
      .handle(req.phase, ids, ctl.signal, expires)
      .then((rows) => {
        results.set(key, { rows, expires });
        if (!ctl.signal.aborted || ctl.signal.reason === "expired") send(req, rows);
      })
      .catch((err) => {
        log(`open request failed: ${(err as Error).message}`);
        const rows = ids.map((sessionId) => ({
          sessionId,
          status: (req.phase === "open" ? "failed" : "unavailable") as OpenStatus,
          reason: "This client could not answer",
        }));
        results.set(key, { rows, expires });
        send(req, rows);
      })
      .finally(() => {
        clearTimeout(timer);
        inflight.delete(ctl);
      });
  };

  const offs = [
    channel.onOpenRequest(onRequest),
    channel.onLive(() => {
      registered = false;
      register();
    }),
    channel.onDisconnect(() => {
      registered = false;
      for (const c of inflight) c.abort("disconnected");
    }),
  ];
  register();
  return {
    reported() {
      reported = true;
      register();
    },
    stop() {
      stopped = true;
      for (const off of offs) off();
      for (const c of inflight) c.abort("disconnected");
    },
  };
}
