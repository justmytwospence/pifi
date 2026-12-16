import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OpenReportRow } from "@pifi/protocol";
import type { ApiClient } from "@pifi/terminal";
import { releaseSession, renameSession } from "../mirror/actions.js";
import type { Bound } from "../mirror/binding.js";
import {
  closedPaneSession,
  followedSessions,
  LIVE_RUNTIMES,
  mirroredSessions,
  primaryIds,
  scopedSessions,
  withoutStartedMark,
} from "../mirror/state.js";
import { type HerdrCall, type HerdrSubscription, type herdrSubscribe, nextSeq } from "./client.js";
import {
  claimedSession,
  emptyMemory,
  type HerdrSnapshot,
  isViewerPane,
  type MirrorMemory,
  type MirrorState,
  PENDING_MS,
  paneArgs,
  planMirror,
  SOURCE,
  tabLabel,
  type WorktreeTarget,
} from "./mirror.js";
import {
  confirmOnce,
  type GitWorktree,
  launchOnce,
  type OpenOnceDeps,
  previewOnce,
} from "./open-once.js";
import { isAtShell, launcherCommand, runInPane } from "./util.js";

export const EVENT_TYPES = [
  "workspace.created",
  "workspace.closed",
  "tab.created",
  "tab.closed",
  "tab.renamed",
  "pane.closed",
];

export interface DaemonDeps {
  call: HerdrCall;
  subscribe: typeof herdrSubscribe;
  api: ApiClient;
  /** PiFi's state, null until the first sync. */
  state: () => MirrorState | null;
  onStateChange: (fn: () => void) => () => void;
  /** What it mirrors: a scope, null for everything, "off" for nothing (idle). */
  scope?: () => Bound;
  /** This client's id: sessions whose Pi runs by hand in it get no tab. */
  clientId?: string;
  /** Called after each reconcile with the sessions its tabs show. */
  onShows?: (sessionIds: string[]) => void;
  /** `<state>/<herdr session>`: spaces.json and the fallback space directory. */
  stateDir: string;
  /** Stable launcher for typed commands and resume commands. */
  launcherPath: string;
  log: (line: string) => void;
  now?: () => number;
  exists?: (p: string) => boolean;
  /** Debounce for reconciles after events (default 250 ms; tests use 0). */
  debounceMs?: number;
  /** Safety-net reconcile interval (default 30 s; 0 disables). */
  intervalMs?: number;
  /** Open once: canonical paths (tests), `git worktree list` (tests) and confirmation timing. */
  real?: (p: string) => string | null;
  gitWorktrees?: (root: string) => Promise<GitWorktree[] | null>;
  confirmMs?: number;
  pollMs?: number;
}

const TRANSIENT_MS = 10_000;

/**
 * Keeps a paired herdr session a mirror of PiFi: a space per workspace, a tab per session.
 * Reconciles on PiFi changes, herdr events and a timer, one at a time.
 */
export class MirrorDaemon {
  private readonly mem: MirrorMemory = emptyMemory();
  private sub: HerdrSubscription | null = null;
  private unsubscribeState: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private interval: NodeJS.Timeout | null = null;
  private running: Promise<string[]> | null = null;
  /** Reconciles and Open once take turns: one herdr change set at a time. */
  private turn: Promise<unknown> = Promise.resolve();
  private opening = 0;
  private again = false;
  private stopped = false;
  /** Last snapshot: tab -> claimed sessions, workspace -> claimed sessions. */
  private sessionsOfTab = new Map<string, string[]>();
  private sessionsOfSpace = new Map<string, string[]>();
  /** Last snapshot: tab -> sessions its one-time views show. */
  private viewersOfTab = new Map<string, string[]>();
  /** Panes running a Pi started by hand in this client -> their tab. */
  private handPanes = new Map<string, string>();
  private readonly closingByUs = new Map<string, number>();
  /** tab id -> the label we set and when. */
  private readonly renamingByUs = new Map<string, { label: string; at: number }>();
  private readonly overrideAt = new Map<string, number>();
  private readonly lastReport = new Map<string, string>();
  private readonly metadataSent = new Set<string>();
  private scopeMissingLogged = false;

  constructor(private readonly deps: DaemonDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private get spacesFile(): string {
    return join(this.deps.stateDir, "spaces.json");
  }

  async start(): Promise<void> {
    this.load();
    this.subscribe();
    this.unsubscribeState = this.deps.onStateChange(() => this.schedule());
    const every = this.deps.intervalMs ?? 30_000;
    if (every > 0) {
      this.interval = setInterval(() => this.schedule(), every);
      this.interval.unref?.();
    }
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    this.sub?.close();
    this.unsubscribeState?.();
    if (this.timer) clearTimeout(this.timer);
    if (this.interval) clearInterval(this.interval);
  }

  /** Wait for any running or scheduled reconcile (tests). */
  async idle(): Promise<void> {
    for (let i = 0; i < 50 && (this.running || this.timer || this.opening > 0); i++) {
      await (this.running ?? new Promise<void>((r) => setTimeout(() => r(), 5)));
    }
  }

  private subscribe(): void {
    if (this.stopped) return;
    this.sub = this.deps.subscribe(
      EVENT_TYPES,
      (data) => {
        void this.onEvent(data)
          .catch((err) => this.deps.log(`event handling failed: ${(err as Error).message}`))
          .finally(() => this.schedule());
      },
      (reason) => {
        if (this.stopped) return;
        this.deps.log(`herdr subscription ended (${reason})`);
        setTimeout(() => {
          this.subscribe();
          this.schedule();
        }, 1000).unref?.();
      },
    );
  }

  schedule(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.reconcile().catch((err) =>
        this.deps.log(`reconcile failed: ${(err as Error).message}`),
      );
    }, this.deps.debounceMs ?? 250);
  }

  /** One serialized comparison and repair. Returns what it did. */
  reconcile(): Promise<string[]> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      const done: string[] = [];
      try {
        do {
          this.again = false;
          done.push(...(await this.exclusive(() => this.reconcileOnce())));
        } while (this.again && !this.stopped);
      } finally {
        this.running = null;
      }
      return done;
    })();
    return this.running;
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.turn.then(fn, fn);
    this.turn = next.catch(() => {});
    return next;
  }

  private openDeps(): OpenOnceDeps {
    return {
      call: this.deps.call,
      state: this.deps.state,
      snapshot: () => this.snapshot(),
      mem: this.mem,
      clientId: this.deps.clientId ?? "",
      launcherPath: this.deps.launcherPath,
      fallbackCwd: () => this.fallbackCwd(),
      now: () => this.now(),
      log: this.deps.log,
      real: this.deps.real,
      gitWorktrees: this.deps.gitWorktrees,
    };
  }

  /**
   * Open once: preview (read-only) or open these sessions in this herdr session, outside what it
   * mirrors. Opening takes its turn with reconciles; confirmation waits outside it.
   */
  async openOnce(
    phase: "preview" | "open",
    sessionIds: string[],
    signal: AbortSignal,
    deadline: number,
  ): Promise<OpenReportRow[]> {
    if (!this.deps.clientId) throw new Error("no client id");
    const deps = this.openDeps();
    if (phase === "preview") return previewOnce(deps, sessionIds);
    this.opening++;
    try {
      const launched = await this.exclusive(async () => {
        try {
          return await launchOnce(deps, sessionIds, signal);
        } finally {
          this.save();
        }
      });
      const until = Math.min(deadline, this.now() + (this.deps.confirmMs ?? 20_000));
      return await confirmOnce(deps, sessionIds, launched, until, this.deps.pollMs);
    } finally {
      this.opening--;
      this.schedule();
    }
  }

  private fallbackCwd(): string {
    const dir = join(this.deps.stateDir, "spaces");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  private async snapshot(): Promise<HerdrSnapshot> {
    const r = await this.deps.call("session.snapshot", {});
    const s = r?.snapshot ?? {};
    return {
      workspaces: s.workspaces ?? [],
      tabs: s.tabs ?? [],
      panes: s.panes ?? [],
      focusedTabId: s.focused_tab_id ?? null,
    };
  }

  private rememberHandPanes(h: HerdrSnapshot, st: MirrorState): void {
    const cid = this.deps.clientId;
    this.handPanes = new Map();
    if (!cid) return;
    for (const p of h.panes) {
      if (
        st.sessions.some(
          (s) => s.archivedAt === null && s.place?.terminalId === cid && s.place.pane === p.pane_id,
        )
      )
        this.handPanes.set(p.pane_id, p.tab_id);
    }
  }

  /** The user closed these panes: let go of the sessions whose Pi ran by hand in them. */
  private async releaseHandPanes(st: MirrorState, panes: string[]): Promise<void> {
    const cid = this.deps.clientId;
    for (const pane of panes) {
      const s = cid ? closedPaneSession(st, cid, pane) : null;
      this.handPanes.delete(pane);
      if (s) await this.release(s.id, s.title, false);
    }
  }

  private remember(h: HerdrSnapshot): void {
    this.sessionsOfTab = new Map();
    this.sessionsOfSpace = new Map();
    this.viewersOfTab = new Map();
    for (const p of h.panes) {
      const sid = claimedSession(p) ?? this.mem.viewers[p.pane_id]?.sessionId;
      if (!sid) continue;
      // A one-time view is never let go of, renamed from or archived with its space.
      if (isViewerPane(p, this.mem)) {
        this.viewersOfTab.set(p.tab_id, [...(this.viewersOfTab.get(p.tab_id) ?? []), sid]);
        continue;
      }
      this.sessionsOfTab.set(p.tab_id, [...(this.sessionsOfTab.get(p.tab_id) ?? []), sid]);
      this.sessionsOfSpace.set(p.workspace_id, [
        ...(this.sessionsOfSpace.get(p.workspace_id) ?? []),
        sid,
      ]);
    }
  }

  private expire(map: Map<string, number>): void {
    const now = this.now();
    for (const [k, at] of map) if (now - at > TRANSIENT_MS) map.delete(k);
  }

  private async reconcileOnce(): Promise<string[]> {
    const st = this.deps.state();
    if (!st) return [];
    const { call, log } = this.deps;
    const bound = this.deps.scope?.() ?? null;
    const followed =
      bound === "off" ? followedSessions(st, this.deps.clientId ?? null) : new Set<string>();
    const quiet =
      bound === "off" &&
      Object.keys(this.mem.viewers).length === 0 &&
      !Object.values(this.mem.ownTabs).some((sid) => followed.has(sid)) &&
      !mirroredSessions(st).some((s) => followed.has(s.id));
    if (quiet) {
      const cid = this.deps.clientId;
      if (
        cid &&
        st.sessions.some(
          (s) =>
            s.archivedAt === null &&
            s.place?.terminalId === cid &&
            LIVE_RUNTIMES.includes(s.runtime),
        )
      )
        this.rememberHandPanes(await this.snapshot(), st);
      if (!this.scopeMissingLogged) log("mirrors nothing; idle");
      this.scopeMissingLogged = true;
      return [];
    }
    this.scopeMissingLogged = false;
    const done: string[] = [];
    const note = (line: string) => {
      done.push(line);
      log(line);
    };
    this.expire(this.closingByUs);
    for (const [k, v] of this.renamingByUs)
      if (this.now() - v.at > TRANSIENT_MS) this.renamingByUs.delete(k);
    for (const [sid, at] of this.overrideAt) {
      const s = st.sessions.find((x) => x.id === sid);
      if (this.now() - at > TRANSIENT_MS || s?.title === this.mem.titleOverrides[sid]) {
        delete this.mem.titleOverrides[sid];
        this.overrideAt.delete(sid);
      }
    }
    const h = await this.snapshot();
    this.remember(h);
    this.rememberHandPanes(h, st);
    const plan = planMirror(st, h, this.mem, this.now(), bound, this.deps.clientId ?? null);
    const titleOf = (sid: string) => st.sessions.find((s) => s.id === sid)?.title ?? sid;
    const launcher = this.deps.launcherPath;
    const paneCmd = (sid: string) => launcherCommand(launcher, paneArgs(sid));
    const exists = this.deps.exists ?? existsSync;
    const createdNow: Record<string, { key: string; label: string }> = {};
    const fallbackCwd = () => this.fallbackCwd();

    for (const c of plan.closeTabs) {
      this.closingByUs.set(c.tabId, this.now());
      // Closing a space's last tab closes the space: that close is ours too, not the user's.
      const space = h.tabs.find((t) => t.tab_id === c.tabId)?.workspace_id;
      if (space) this.closingByUs.set(space, this.now());
      try {
        await call("tab.close", { tab_id: c.tabId });
      } catch (err) {
        // herdr can refuse (the last tab of a worktree group's space): leave it, go on.
        note(`could not close the tab of ${c.sessionId}: ${(err as Error).message}`);
        continue;
      }
      delete this.mem.ownTabs[c.tabId];
      note(`closed the tab of ${c.sessionId}`);
    }
    for (const m of plan.moves) {
      const destination = m.toWorkspaceId
        ? { type: "new_tab", workspace_id: m.toWorkspaceId, label: m.label }
        : { type: "new_workspace", label: m.label, tab_label: titleOf(m.sessionId) };
      const r = await call("pane.move", { pane_id: m.paneId, destination, focus: false });
      if (!m.toWorkspaceId) {
        const ws =
          r?.created_workspace?.workspace_id ??
          r?.move_result?.pane?.workspace_id ??
          r?.pane?.workspace_id;
        const s = st.sessions.find((x) => x.id === m.sessionId);
        if (ws && s) {
          createdNow[ws] = { key: s.workspaceId ?? `cwd:${s.hostId}:${s.cwd}`, label: m.label };
          this.mem.spaces[ws] = createdNow[ws];
        }
      }
      note(`moved ${m.sessionId} to ${m.toWorkspaceId ?? `a new space (${m.label})`}`);
    }
    for (const c of plan.createSpaces) {
      const cwd = c.cwd && exists(c.cwd) ? c.cwd : fallbackCwd();
      const r = await call("workspace.create", { cwd, label: c.label, focus: false });
      const wsId: string | undefined = r?.workspace?.workspace_id;
      const tabId: string | undefined = r?.tab?.tab_id;
      const paneId: string | undefined = r?.root_pane?.pane_id;
      if (!wsId || !tabId || !paneId) {
        note(`workspace.create gave no ids for ${c.label}`);
        continue;
      }
      createdNow[wsId] = { key: c.key, label: c.label };
      this.mem.spaces[wsId] = createdNow[wsId];
      this.mem.ownTabs[tabId] = c.firstSessionId;
      this.mem.offered.add(tabId);
      this.mem.pending[c.firstSessionId] = { tabId, at: this.now() };
      this.renamingByUs.set(tabId, { label: c.firstTabLabel, at: this.now() });
      await call("tab.rename", { tab_id: tabId, label: c.firstTabLabel });
      await runInPane(call, paneId, paneCmd(c.firstSessionId));
      if (c.worktree) await this.joinWorktreeGroup(h, wsId, c.worktree, createdNow, note);
      if (c.insertIndex !== null && !c.worktree) {
        await call("workspace.move", { workspace_id: wsId, insert_index: c.insertIndex });
      }
      note(`opened space ${c.label} with ${c.firstSessionId}`);
    }
    for (const c of plan.createTabs) {
      const cwd = c.cwd && exists(c.cwd) ? c.cwd : fallbackCwd();
      const r = await call("tab.create", {
        workspace_id: c.workspaceId,
        label: c.label,
        cwd,
        focus: false,
      });
      const tabId: string | undefined = r?.tab?.tab_id;
      const paneId: string | undefined = r?.root_pane?.pane_id;
      if (!tabId || !paneId) {
        note(`tab.create gave no ids for ${c.sessionId}`);
        continue;
      }
      this.mem.ownTabs[tabId] = c.sessionId;
      this.mem.offered.add(tabId);
      this.mem.pending[c.sessionId] = { tabId, at: this.now() };
      await runInPane(call, paneId, paneCmd(c.sessionId));
      note(`opened a tab for ${c.sessionId}`);
    }
    for (const r of plan.restarts) {
      if (!(await isAtShell(call, r.paneId))) continue;
      const tabId = h.panes.find((p) => p.pane_id === r.paneId)?.tab_id ?? "";
      this.mem.pending[r.sessionId] = { tabId, at: this.now() };
      await runInPane(call, r.paneId, paneCmd(r.sessionId));
      note(`reattached ${r.sessionId} in ${r.paneId}`);
    }
    for (const r of plan.renameTabs) {
      this.renamingByUs.set(r.tabId, { label: r.label, at: this.now() });
      await call("tab.rename", { tab_id: r.tabId, label: r.label });
      note(`renamed tab ${r.tabId} to ${r.label}`);
    }
    for (const r of plan.renameSpaces) {
      await call("workspace.rename", { workspace_id: r.workspaceId, label: r.label });
      note(`renamed space ${r.workspaceId} to ${r.label}`);
    }
    for (const ws of plan.closeSpaces) {
      this.closingByUs.set(ws, this.now());
      try {
        await call("workspace.close", { workspace_id: ws, close_group: false });
        note(`closed space ${ws}`);
      } catch (err) {
        note(`could not close space ${ws}: ${(err as Error).message}`);
      }
    }
    for (const r of plan.reports) {
      const sig = `${r.sessionId}|${r.state}|${r.message}`;
      if (this.lastReport.get(r.paneId) !== sig) {
        await call("pane.report_agent", {
          pane_id: r.paneId,
          source: SOURCE,
          agent: SOURCE,
          state: r.state,
          message: r.message,
          agent_session_id: r.sessionId,
          resume_argv: ["sh", launcher, ...paneArgs(r.sessionId, r.viewOnly)],
          seq: nextSeq(),
        }).catch((err: Error) => log(`report for ${r.paneId} failed: ${err.message}`));
        this.lastReport.set(r.paneId, sig);
      }
      if (!this.metadataSent.has(r.paneId)) {
        await call("pane.report_metadata", {
          pane_id: r.paneId,
          source: SOURCE,
          display_agent: r.displayAgent,
          seq: nextSeq(),
        }).catch(() => {});
        this.metadataSent.add(r.paneId);
      }
    }
    for (const o of plan.offers) {
      if (!(await isAtShell(call, o.paneId))) continue;
      this.mem.offered.add(o.tabId);
      const args = o.workspaceKey ? ["new", "--workspace", o.workspaceKey] : ["new"];
      await runInPane(call, o.paneId, launcherCommand(launcher, args));
      note(`offered a new session in ${o.tabId}`);
    }

    // Bookkeeping.
    for (const [sid, at] of Object.entries(this.mem.hidden)) {
      if (st.sessions.find((s) => s.id === sid)?.lastActivityAt !== at) delete this.mem.hidden[sid];
    }
    const claimed = new Set(h.panes.map(claimedSession).filter(Boolean) as string[]);
    for (const [sid, p] of Object.entries(this.mem.pending)) {
      if (claimed.has(sid) || this.now() - p.at >= PENDING_MS * 4) delete this.mem.pending[sid];
    }
    const tabs = new Set(h.tabs.map((t) => t.tab_id));
    // One-time views and their spaces are forgotten once herdr no longer has them.
    const panes = new Set(h.panes.map((p) => p.pane_id));
    for (const p of Object.keys(this.mem.viewers)) if (!panes.has(p)) delete this.mem.viewers[p];
    const present = new Set(h.workspaces.map((w) => w.workspace_id));
    for (const w of Object.keys(this.mem.viewSpaces)) {
      if (!present.has(w)) delete this.mem.viewSpaces[w];
    }
    for (const t of Object.keys(this.mem.ownTabs)) {
      // Tabs created in this pass are not in the snapshot yet.
      if (!tabs.has(t) && !Object.values(this.mem.pending).some((p) => p.tabId === t)) {
        delete this.mem.ownTabs[t];
      }
    }
    this.mem.spaces = { ...plan.spaces, ...createdNow };
    this.save();
    this.deps.onShows?.([...claimed].sort());
    return done;
  }

  private load(): void {
    try {
      const raw = JSON.parse(readFileSync(this.spacesFile, "utf8"));
      this.mem.spaces = raw.spaces ?? {};
      this.mem.ownTabs = raw.ownTabs ?? {};
      this.mem.viewers = raw.viewers ?? {};
      this.mem.viewSpaces = raw.viewSpaces ?? {};
    } catch {
      // first start
    }
  }

  private save(): void {
    mkdirSync(this.deps.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      this.spacesFile,
      `${JSON.stringify(
        {
          spaces: this.mem.spaces,
          ownTabs: this.mem.ownTabs,
          viewers: this.mem.viewers,
          viewSpaces: this.mem.viewSpaces,
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  }

  private async onEvent(data: { type: string; [k: string]: unknown }): Promise<void> {
    const st = this.deps.state();
    if (!st) return;
    this.closeViews(st, data);
    // A Pi you started by hand ends with its pane, tab or space, mirroring or not.
    if (data.type === "pane_closed") {
      await this.releaseHandPanes(st, [String(data.pane_id)]);
      return;
    }
    if (data.type === "tab_closed") {
      const tab = String(data.tab_id);
      await this.releaseHandPanes(
        st,
        [...this.handPanes].filter(([, t]) => t === tab).map(([p]) => p),
      );
    } else if (data.type === "workspace_closed") {
      const prefix = `${String(data.workspace_id)}:`;
      await this.releaseHandPanes(
        st,
        [...this.handPanes.keys()].filter((p) => p.startsWith(prefix)),
      );
    }
    const bound = this.deps.scope?.() ?? null;
    const mirrored = new Map(
      scopedSessions(st, bound, this.deps.clientId ?? null).map((s) => [s.id, s]),
    );
    if (mirrored.size === 0) return;
    const primaries = primaryIds(st);
    switch (data.type) {
      case "tab_closed": {
        const tabId = String(data.tab_id);
        if (this.closingByUs.has(tabId)) return;
        for (const sid of this.sessionsOfTab.get(tabId) ?? []) {
          const s = mirrored.get(sid);
          // Another tab still shows it: closing a duplicate does not archive.
          const elsewhere = [...this.sessionsOfTab, ...this.viewersOfTab].some(
            ([other, sids]) => other !== tabId && sids.includes(sid),
          );
          if (!s || elsewhere) continue;
          // Closing a primary's tab archives it; closing an extra's only hides it.
          if (primaries.has(s.id)) await this.release(s.id, s.title);
          else this.mem.hidden[s.id] = s.lastActivityAt;
        }
        return;
      }
      case "workspace_closed": {
        const ws = String(data.workspace_id);
        if (this.closingByUs.has(ws)) return;
        for (const sid of new Set(this.sessionsOfSpace.get(ws) ?? [])) {
          const s = mirrored.get(sid);
          if (s && primaries.has(s.id)) await this.release(s.id, s.title);
        }
        delete this.mem.spaces[ws];
        return;
      }
      case "tab_renamed": {
        const tabId = String(data.tab_id);
        const raw = String(data.label ?? "");
        if (this.renamingByUs.get(tabId)?.label === raw) return;
        // The mark on a started session's tab is ours, not part of the title the user typed.
        const label = withoutStartedMark(raw);
        const owners = this.sessionsOfTab.get(tabId) ?? [];
        if (new Set(owners).size !== 1) return;
        const s = mirrored.get(owners[0]!);
        if (!s || !label || raw === tabLabel(s, this.mem.titleOverrides)) return;
        this.mem.titleOverrides[s.id] = label;
        this.overrideAt.set(s.id, this.now());
        try {
          await renameSession(this.deps.api, s.id, label);
          this.deps.log(`renamed ${s.id} to ${label}`);
        } catch (err) {
          delete this.mem.titleOverrides[s.id];
          this.overrideAt.delete(s.id);
          this.deps.log(`rename of ${s.id} failed: ${(err as Error).message}`);
        }
        return;
      }
      default:
        return;
    }
  }

  /**
   * Put the space just opened for a local linked worktree in herdr's group under its repository's
   * space, as herdr's own worktree spaces are. Only under a space of yours for the repository (never
   * one the mirror opened, which herdr would then refuse to close), and only when no other space is
   * already at that checkout (herdr would take that one instead). Otherwise it stays a plain space.
   */
  private async joinWorktreeGroup(
    h: HerdrSnapshot,
    wsId: string,
    wt: WorktreeTarget,
    createdNow: Record<string, unknown>,
    note: (line: string) => void,
  ): Promise<void> {
    const real = (p: string) => {
      try {
        return realpathSync(p);
      } catch {
        return p;
      }
    };
    const root = real(wt.root);
    const path = real(wt.path);
    const parent = h.workspaces.find(
      (w) =>
        w.worktree &&
        !w.worktree.is_linked_worktree &&
        real(w.worktree.checkout_path) === root &&
        !this.mem.spaces[w.workspace_id] &&
        !(w.workspace_id in createdNow),
    );
    if (!parent) return;
    const elsewhere =
      h.workspaces.some((w) => w.worktree && real(w.worktree.checkout_path) === path) ||
      h.panes.some((p) => p.cwd && real(p.cwd) === path);
    if (elsewhere) return;
    try {
      const r = await this.deps.call("worktree.open", {
        workspace_id: parent.workspace_id,
        path: wt.path,
        focus: false,
      });
      if (r?.workspace?.workspace_id !== wsId) {
        note(`worktree.open grouped ${r?.workspace?.workspace_id ?? "nothing"}, not ${wsId}`);
      }
    } catch (err) {
      note(`could not group ${wt.branch} under its repository: ${(err as Error).message}`);
    }
  }

  /**
   * One-time views closed by the user: forget them, and keep a session the mirror would show from
   * reopening until it is active again. Never lets go of the session.
   */
  private closeViews(st: MirrorState, data: { type: string; [k: string]: unknown }): void {
    const closed = Object.entries(this.mem.viewers).filter(([pane, v]) =>
      data.type === "pane_closed"
        ? pane === String(data.pane_id)
        : data.type === "tab_closed"
          ? v.tabId === String(data.tab_id)
          : data.type === "workspace_closed" && v.workspaceId === String(data.workspace_id),
    );
    const sids = new Set(closed.map(([, v]) => v.sessionId));
    if (data.type === "tab_closed") {
      for (const sid of this.viewersOfTab.get(String(data.tab_id)) ?? []) sids.add(sid);
    }
    if (sids.size === 0 && data.type !== "workspace_closed") return;
    const bound = this.deps.scope?.() ?? null;
    const mirrored = new Map(
      scopedSessions(st, bound, this.deps.clientId ?? null).map((s) => [s.id, s]),
    );
    for (const sid of sids) {
      const s = mirrored.get(sid);
      if (s) this.mem.hidden[sid] = s.lastActivityAt;
    }
    for (const [pane] of closed) delete this.mem.viewers[pane];
    if (data.type === "workspace_closed") delete this.mem.viewSpaces[String(data.workspace_id)];
    if (closed.length > 0 || data.type === "workspace_closed") this.save();
  }

  private async release(sessionId: string, title: string, hideIfKept = true): Promise<void> {
    try {
      const r = await releaseSession(this.deps.api, sessionId, title);
      if (r.ok) {
        if (r.archived) {
          this.deps.log(`released ${sessionId} (archived)`);
          return;
        }
        if (hideIfKept) {
          const at =
            this.deps.state()?.sessions.find((s) => s.id === sessionId)?.lastActivityAt ??
            new Date(this.now()).toISOString();
          this.mem.hidden[sessionId] = at;
        }
        this.deps.log(`released ${sessionId} (kept: its branch keeps it)`);
        return;
      }
      if (r.notice) {
        await this.deps
          .call("notification.show", { title: "PiFi", body: r.notice, sound: "none" })
          .catch(() => {});
        this.deps.log(`kept ${sessionId}: ${r.notice}`);
      }
    } catch (err) {
      this.deps.log(`release of ${sessionId} failed: ${(err as Error).message}`);
    }
  }
}
