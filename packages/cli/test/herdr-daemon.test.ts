// @module-tag slow
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session, Workspace } from "@pifi/protocol";
import { ApiClient } from "@pifi/terminal";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { daemonEnv } from "../src/commands/herdr.js";
import { writeClientConfig } from "../src/config.js";
import { type DaemonDeps, MirrorDaemon } from "../src/herdr/daemon.js";
import type { MirrorState } from "../src/herdr/mirror.js";
import { stubFetch, testCtx } from "./helpers.js";
import { session } from "./herdr-fixtures.js";

/** An in-memory herdr: workspaces, tabs and panes, recording every request. */
class FakeHerdr {
  workspaces: {
    workspace_id: string;
    label: string;
    number: number;
    worktree?: { checkout_path: string; is_linked_worktree: boolean };
  }[] = [];
  tabs: { tab_id: string; workspace_id: string; label: string }[] = [];
  panes: {
    pane_id: string;
    tab_id: string;
    workspace_id: string;
    agent_session?: any;
    tokens?: Record<string, string>;
    agent?: string;
    cwd?: string;
  }[] = [];
  requests: { method: string; params: any }[] = [];
  busy = new Set<string>();
  private n = 0;
  onEvent: ((d: any) => void) | null = null;
  /** Git checkouts: path -> whether it is a linked worktree (herdr reports it for spaces there). */
  git: Record<string, boolean> = {};
  /** worktree space -> the space herdr grouped it under. */
  groups: Record<string, string> = {};
  /** Typed pane commands claim their pane at once. */
  autoClaim = false;
  /** Workspaces where tab.create fails. */
  failTabs = new Set<string>();
  beforeCall: ((method: string, params: any) => void) | null = null;

  call = async (method: string, params: any): Promise<any> => {
    this.requests.push({ method, params });
    this.beforeCall?.(method, params);
    switch (method) {
      case "session.snapshot":
        return {
          snapshot: structuredClone({
            workspaces: this.workspaces,
            tabs: this.tabs,
            panes: this.panes,
          }),
        };
      case "workspace.create": {
        const ws = `w${++this.n}`;
        const linked = this.git[params.cwd];
        this.workspaces.push({
          workspace_id: ws,
          label: params.label,
          number: this.workspaces.length + 1,
          ...(linked === undefined
            ? {}
            : { worktree: { checkout_path: params.cwd, is_linked_worktree: linked } }),
        });
        const { tab, pane } = this.addTab(ws, "1", params.cwd);
        return {
          workspace: { workspace_id: ws },
          tab: { tab_id: tab },
          root_pane: { pane_id: pane },
        };
      }
      case "worktree.open": {
        const open = this.workspaces.find((w) => w.worktree?.checkout_path === params.path);
        if (open) {
          this.groups[open.workspace_id] = params.workspace_id;
          return { already_open: true, workspace: { workspace_id: open.workspace_id } };
        }
        const ws = `w${++this.n}`;
        this.workspaces.push({
          workspace_id: ws,
          label: params.label,
          number: this.workspaces.length + 1,
          worktree: { checkout_path: params.path, is_linked_worktree: true },
        });
        const { tab, pane } = this.addTab(ws, "1");
        return {
          already_open: false,
          workspace: { workspace_id: ws },
          tab: { tab_id: tab },
          root_pane: { pane_id: pane },
        };
      }
      case "tab.create": {
        if (this.failTabs.has(params.workspace_id)) throw new Error("tab.create failed");
        const { tab, pane } = this.addTab(params.workspace_id, params.label, params.cwd);
        return { tab: { tab_id: tab }, root_pane: { pane_id: pane } };
      }
      case "tab.rename": {
        const t = this.tabs.find((x) => x.tab_id === params.tab_id);
        if (t) t.label = params.label;
        return {};
      }
      case "tab.close":
        this.tabs = this.tabs.filter((t) => t.tab_id !== params.tab_id);
        this.panes = this.panes.filter((p) => p.tab_id !== params.tab_id);
        return {};
      case "pane.report_agent": {
        const p = this.panes.find((x) => x.pane_id === params.pane_id);
        if (p)
          p.agent_session = {
            source: params.source,
            agent: params.agent,
            kind: "id",
            value: params.agent_session_id,
          };
        return {};
      }
      case "pane.report_metadata": {
        const p = this.panes.find((x) => x.pane_id === params.pane_id);
        if (p && params.tokens) p.tokens = { ...(p.tokens ?? {}), ...params.tokens };
        return {};
      }
      case "pane.send_text":
        if (this.autoClaim) this.claimTyped();
        return {};
      case "pane.process_info":
        return {
          process_info: {
            shell_pid: 1,
            foreground_processes: this.busy.has(params.pane_id) ? [{ pid: 2 }] : [],
          },
        };
      default:
        return {};
    }
  };

  private addTab(ws: string, label: string, cwd?: string) {
    const tab = `${ws}:t${++this.n}`;
    const pane = `${ws}:p${this.n}`;
    this.tabs.push({ tab_id: tab, workspace_id: ws, label });
    this.panes.push({ pane_id: pane, tab_id: tab, workspace_id: ws, ...(cwd ? { cwd } : {}) });
    return { tab, pane };
  }

  /** A tab you opened yourself showing `sid` (an extra opened from the picker). */
  openByHand(ws: string, sid: string): string {
    const { tab, pane } = this.addTab(ws, `Title ${sid}`);
    const p = this.panes.find((x) => x.pane_id === pane)!;
    p.tokens = { pifi_session: sid };
    p.agent = "pifi";
    this.busy.add(pane);
    return tab;
  }

  /** Simulate the typed pane command starting: it claims its pane. */
  claimTyped(): void {
    for (const r of this.requests) {
      if (r.method !== "pane.send_text") continue;
      const m = /'pane' '([^']+)'/.exec(r.params.text);
      const p = this.panes.find((x) => x.pane_id === r.params.pane_id);
      if (m && p && !p.tokens?.pifi_session) {
        p.tokens = { pifi_session: m[1]! };
        p.agent = "pifi";
        this.busy.add(p.pane_id);
      }
    }
  }

  of(method: string) {
    return this.requests.filter((r) => r.method === method).map((r) => r.params);
  }
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sy-mirror-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(sessions: Session[], extra: Partial<DaemonDeps> = {}) {
  const herdr = new FakeHerdr();
  const st: MirrorState = {
    sessions,
    workspaces: [
      {
        id: "wsp_main",
        checkoutId: "chk",
        projectId: "prj_sy",
        hostId: "hst_mac",
        path: "/repo",
        branch: "main",
        baseBranch: null,
        provenance: "main",
        git: {} as any,
        setup: { state: "none", log: "" },
        archivedAt: null,
        updatedAt: "2026-11-02T00:00:00Z",
      },
    ],
    projects: [{ id: "prj_sy", name: "pifi" }] as any,
    hosts: [{ id: "hst_mac", name: "mac", capabilities: { terminal: true } }] as any,
    checkouts: [],
    scopes: [],
  };
  const api: { path: string; body: unknown }[] = [];
  const responses = new Map<string, { status: number; body: unknown }>();
  const client = new ApiClient({
    coordinatorUrl: "http://coord",
    credential: "tok",
    fetch: async (url, init) => {
      const path = String(url).replace("http://coord", "");
      api.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null });
      const r = responses.get(path) ?? { status: 200, body: {} };
      return new Response(JSON.stringify(r.body), { status: r.status });
    },
  });
  const logs: string[] = [];
  const bound: { value: any } = { value: null };
  const daemon = new MirrorDaemon({
    call: herdr.call,
    subscribe: (_types, onEvent) => {
      herdr.onEvent = onEvent;
      return { close() {} };
    },
    api: client,
    state: () => st,
    onStateChange: () => () => {},
    stateDir: dir,
    launcherPath: "/state/pifi-herdr",
    log: (l) => logs.push(l),
    scope: () => bound.value,
    clientId: "herdr:default@mac",
    exists: () => true,
    debounceMs: 0,
    intervalMs: 0,
    ...extra,
  });
  return { herdr, st, api, responses, daemon, logs, bound, client };
}

describe("MirrorDaemon", () => {
  it("is idle while it mirrors nothing", async () => {
    const { herdr, daemon, logs, bound } = setup([session("ses_1")]);
    bound.value = "off";
    await daemon.reconcile();
    await daemon.reconcile();
    expect(herdr.requests).toEqual([]);
    expect(logs.filter((l) => l.includes("; idle"))).toHaveLength(1);
  });

  it("opens a tab for a session started from its own pane, though it mirrors nothing", async () => {
    const { herdr, daemon, bound, logs } = setup([
      session("ses_hand", {
        runtime: "idle",
        external: { client: "herdr:default@mac" },
        place: { terminalId: "herdr:default@mac", pane: "w9:p1" },
      }),
      session("ses_kid", { startedBy: { kind: "session", sessionId: "ses_hand" } }),
    ]);
    bound.value = "off";
    herdr.workspaces.push({ workspace_id: "w9", label: "x", number: 9 });
    herdr.tabs.push({ tab_id: "w9:t1", workspace_id: "w9", label: "1" });
    herdr.panes.push({ pane_id: "w9:p1", tab_id: "w9:t1", workspace_id: "w9" });
    await daemon.reconcile();
    expect(herdr.of("workspace.create")).toEqual([{ cwd: "/repo", label: "pifi", focus: false }]);
    expect(herdr.of("tab.rename")[0]).toMatchObject({ label: "↳ Title ses_kid" });
    expect(logs.filter((l) => l.includes("; idle"))).toEqual([]);
  });

  const worktreeSetup = () => {
    const x = setup([
      session("ses_wt", {
        workspaceId: "wsp_wt",
        cwd: "/repo/.worktrees/feat",
        startedBy: { kind: "session", sessionId: "ses_x" },
      }),
    ]);
    const st = x.daemon["deps"].state()!;
    st.workspaces.push({
      ...st.workspaces[0]!,
      id: "wsp_wt",
      path: "/repo/.worktrees/feat",
      branch: "feat",
      provenance: "managed",
      checkoutId: "chk",
    });
    st.checkouts.push({ id: "chk", projectId: "prj_sy", hostId: "hst_mac", path: "/repo" } as any);
    st.clients = [{ id: "herdr:default@mac", hostId: "hst_mac" } as any];
    return x;
  };

  it("groups a local worktree's space under your own space for the repository", async () => {
    const x = worktreeSetup();
    x.herdr.workspaces.push({
      workspace_id: "w7",
      label: "repo",
      number: 7,
      worktree: { checkout_path: "/repo", is_linked_worktree: false },
    });
    x.herdr.tabs.push({ tab_id: "w7:t1", workspace_id: "w7", label: "1" });
    x.herdr.panes.push({ pane_id: "w7:p1", tab_id: "w7:t1", workspace_id: "w7" });
    await x.daemon.reconcile();
    // Its own space, named by the branch like herdr's worktree spaces, then joined to the group.
    expect(x.herdr.of("workspace.create")).toEqual([
      { cwd: "/repo/.worktrees/feat", label: "feat", focus: false },
    ]);
    expect(x.herdr.of("worktree.open")).toEqual([
      { workspace_id: "w7", path: "/repo/.worktrees/feat", focus: false },
    ]);
    expect(x.herdr.of("workspace.move")).toEqual([]);
  });

  it("never groups under a space the mirror opened, nor when no repository space is open", async () => {
    const none = worktreeSetup();
    await none.daemon.reconcile();
    expect(none.herdr.of("worktree.open")).toEqual([]);
    const own = worktreeSetup();
    own.herdr.workspaces.push({
      workspace_id: "w7",
      label: "pifi",
      number: 7,
      worktree: { checkout_path: "/repo", is_linked_worktree: false },
    });
    own.daemon["mem"].spaces.w7 = { key: "wsp_main", label: "pifi" };
    await own.daemon.reconcile();
    expect(own.herdr.of("worktree.open")).toEqual([]);
  });

  it("does not let go of a session when its own last-tab close closes the space", async () => {
    const { herdr, daemon, api, st } = setup([session("ses_1")]);
    await daemon.start();
    await daemon.reconcile();
    herdr.claimTyped();
    await daemon.reconcile();
    // ses_1 goes inactive: the mirror closes its tab, and herdr closes the space with it.
    st.sessions[0] = {
      ...st.sessions[0]!,
      runtime: "stopped",
      lastActivityAt: "2026-10-01T00:00:00Z",
    };
    const ws = herdr.workspaces[0]!.workspace_id;
    await daemon.reconcile();
    expect(herdr.of("tab.close")).toHaveLength(1);
    herdr.onEvent?.({ type: "workspace_closed", workspace_id: ws });
    await new Promise((r) => setTimeout(r, 20));
    expect(api.map((a) => a.path).filter((p) => p.endsWith("/release"))).toEqual([]);
  });

  it("mirroring nothing, leaves tabs it opened earlier for other sessions alone", async () => {
    const { herdr, daemon, bound } = setup([session("ses_1")]);
    await daemon.reconcile();
    herdr.claimTyped();
    await daemon.reconcile();
    bound.value = "off";
    const before = herdr.requests.length;
    await daemon.reconcile();
    expect(herdr.requests.slice(before).map((r) => r.method)).not.toContain("tab.close");
  });

  it("opens a space and tabs, types pane commands, and reports claimed panes", async () => {
    const { herdr, daemon } = setup([session("ses_1"), session("ses_2")]);
    await daemon.reconcile();
    expect(herdr.of("workspace.create")).toEqual([{ cwd: "/repo", label: "pifi", focus: false }]);
    expect(herdr.of("tab.rename")[0]).toMatchObject({ label: "Title ses_1" });
    expect(herdr.of("pane.send_text").map((p) => p.text)).toEqual([
      "sh '/state/pifi-herdr' 'pane' 'ses_1'",
    ]);
    // ses_2 is an extra on ses_1's branch: no tab until you open one; then it is kept.
    await daemon.reconcile();
    expect(herdr.of("tab.create")).toEqual([]);
    herdr.openByHand("w1", "ses_2");
    herdr.claimTyped();
    await daemon.reconcile();
    const reports = herdr.of("pane.report_agent");
    expect(reports.map((r) => [r.agent_session_id, r.state, r.resume_argv])).toEqual(
      expect.arrayContaining([
        ["ses_1", "idle", ["sh", "/state/pifi-herdr", "pane", "ses_1"]],
        ["ses_2", "idle", ["sh", "/state/pifi-herdr", "pane", "ses_2"]],
      ]),
    );
    // Nothing new to do: no duplicate tabs or reports.
    const before = herdr.requests.length;
    await daemon.reconcile();
    expect(herdr.requests.slice(before).map((r) => r.method)).toEqual(["session.snapshot"]);
  });

  it("closing a primary's tab archives it (a running one is kept); an extra's only hides it", async () => {
    const { herdr, st, api, responses, daemon } = setup([
      session("ses_1"),
      session("ses_2", { runtime: "running", primary: true }),
    ]);
    await daemon.start();
    await daemon.reconcile();
    herdr.openByHand("w1", "ses_1");
    herdr.claimTyped();
    await daemon.reconcile();
    const tabOf = (sid: string) => herdr.panes.find((p) => p.tokens?.pifi_session === sid)!.tab_id;

    responses.set("/api/sessions/ses_2/release", {
      status: 409,
      body: { error: { code: "conflict", message: "Stop the session before archiving it" } },
    });
    const t1 = tabOf("ses_1");
    const t2 = tabOf("ses_2");
    const opened = herdr.of("tab.create").length;
    await herdr.call("tab.close", { tab_id: t1 });
    herdr.onEvent!({ type: "tab_closed", tab_id: t1, workspace_id: "w1" });
    await herdr.call("tab.close", { tab_id: t2 });
    herdr.onEvent!({ type: "tab_closed", tab_id: t2, workspace_id: "w1" });
    await new Promise((r) => setTimeout(r, 20));
    await daemon.idle();
    expect(api.map((a) => a.path)).toEqual(["/api/sessions/ses_2/release"]);
    expect(herdr.of("notification.show")[0].body).toBe(
      "Title ses_2 is still running: stop it before closing its tab",
    );
    // The running primary gets its tab back; the extra stays closed (extras open on demand).
    await daemon.reconcile();
    expect(
      herdr
        .of("tab.create")
        .slice(opened)
        .map((t) => t.label),
    ).toEqual(["Title ses_2"]);
    st.sessions = st.sessions.map((s) =>
      s.id === "ses_1" ? { ...s, lastActivityAt: "2026-11-02T03:00:00Z" } : s,
    );
    await daemon.reconcile();
    expect(herdr.of("tab.create").at(-1)).toMatchObject({ label: "Title ses_2" });
    daemon.stop();
  });

  describe("a Pi started by hand", () => {
    const hand = (over: Partial<Session> = {}) =>
      session("ses_hand", {
        runtime: "idle",
        external: { client: "herdr:default@mac" },
        place: { terminalId: "herdr:default@mac", pane: "w9:p1" },
        ...over,
      });
    const setupHand = async () => {
      const x = setup([
        hand(),
        hand({ id: "ses_other", place: { terminalId: "herdr:default@mac", pane: "w9:p2" } }),
      ]);
      x.bound.value = "off";
      x.herdr.workspaces.push({ workspace_id: "w9", label: "x", number: 9 });
      x.herdr.tabs.push({ tab_id: "w9:t1", workspace_id: "w9", label: "1" });
      x.herdr.panes.push(
        { pane_id: "w9:p1", tab_id: "w9:t1", workspace_id: "w9" },
        { pane_id: "w9:p2", tab_id: "w9:t2", workspace_id: "w9" },
      );
      await x.daemon.start();
      await x.daemon.reconcile();
      return x;
    };
    const released = (api: { path: string }[]) =>
      api.map((a) => a.path).filter((p) => p.endsWith("/release"));

    it("is let go when its pane closes, even when nothing is mirrored", async () => {
      const { herdr, api, daemon } = await setupHand();
      herdr.onEvent!({ type: "pane_closed", pane_id: "w9:p1", workspace_id: "w9" });
      await new Promise((r) => setTimeout(r, 20));
      await daemon.idle();
      expect(released(api)).toEqual(["/api/sessions/ses_hand/release"]);
      daemon.stop();
    });

    it("is let go when its tab or space closes", async () => {
      const a = await setupHand();
      a.herdr.onEvent!({ type: "tab_closed", tab_id: "w9:t1", workspace_id: "w9" });
      await new Promise((r) => setTimeout(r, 20));
      expect(released(a.api)).toEqual(["/api/sessions/ses_hand/release"]);
      a.daemon.stop();

      const b = await setupHand();
      b.herdr.onEvent!({ type: "workspace_closed", workspace_id: "w9" });
      await new Promise((r) => setTimeout(r, 20));
      expect(released(b.api).sort()).toEqual([
        "/api/sessions/ses_hand/release",
        "/api/sessions/ses_other/release",
      ]);
      b.daemon.stop();
    });

    it("is not touched when another pane closes", async () => {
      const { herdr, api, daemon } = await setupHand();
      herdr.onEvent!({ type: "pane_closed", pane_id: "w9:p7", workspace_id: "w9" });
      await new Promise((r) => setTimeout(r, 20));
      expect(released(api)).toEqual([]);
      daemon.stop();
    });
  });

  it("keeps a released primary hidden when its branch keeps it", async () => {
    const { herdr, api, responses, daemon } = setup([session("ses_1", { primary: true })]);
    await daemon.start();
    await daemon.reconcile();
    herdr.claimTyped();
    await daemon.reconcile();
    const tab = herdr.panes.find((p) => p.tokens?.pifi_session === "ses_1")!.tab_id;
    responses.set("/api/sessions/ses_1/release", { status: 200, body: { archivedAt: null } });
    await herdr.call("tab.close", { tab_id: tab });
    herdr.onEvent!({ type: "tab_closed", tab_id: tab, workspace_id: "w1" });
    await new Promise((r) => setTimeout(r, 20));
    const opened = herdr.of("tab.create").length;
    await daemon.reconcile();
    expect(api.map((a) => a.path)).toEqual(["/api/sessions/ses_1/release"]);
    expect(herdr.of("tab.create").length).toBe(opened);
    daemon.stop();
  });

  it("renames the session when its tab is renamed, once", async () => {
    const { herdr, api, daemon } = setup([session("ses_1")]);
    await daemon.start();
    await daemon.reconcile();
    herdr.claimTyped();
    await daemon.reconcile();
    const tab = herdr.tabs[0]!;
    tab.label = "Better name";
    herdr.onEvent!({
      type: "tab_renamed",
      tab_id: tab.tab_id,
      workspace_id: "w1",
      label: "Better name",
    });
    await new Promise((r) => setTimeout(r, 20));
    await daemon.idle();
    expect(api).toEqual([{ path: "/api/sessions/ses_1/rename", body: { title: "Better name" } }]);
    // Until the store shows the new title, the tab is not renamed back.
    expect(herdr.of("tab.rename").filter((r) => r.label === "Title ses_1")).toHaveLength(1);
    daemon.stop();
  });

  it("offers the picker once in a tab someone opened", async () => {
    const { herdr, daemon } = setup([session("ses_1")]);
    await daemon.reconcile();
    herdr.claimTyped();
    await daemon.reconcile();
    await herdr.call("tab.create", { workspace_id: "w1", label: "2" });
    await daemon.reconcile();
    await daemon.reconcile();
    const offers = herdr.of("pane.send_text").filter((p) => p.text.includes("'new'"));
    expect(offers.map((o) => o.text)).toEqual([
      "sh '/state/pifi-herdr' 'new' '--workspace' 'wsp_main'",
    ]);
  });
});

describe("Open once", () => {
  const CLIENT = "herdr:default@mac";
  const BRANCHES = ["b1", "b2", "b3", "b4", "b5", "b6"];
  const wtPath = (b: string) => `/u/.worktrees/${b}`;
  const ws = (id: string, over: Partial<Workspace>): Workspace => ({
    id,
    checkoutId: "chk_up",
    projectId: "prj_up",
    hostId: "hst_mac",
    path: "/u",
    branch: "main",
    baseBranch: null,
    provenance: "main",
    git: {} as Workspace["git"],
    setup: { state: "none", log: "" },
    archivedAt: null,
    updatedAt: "2026-11-02T00:00:00Z",
    ...over,
  });
  const on = (id: string, workspaceId: string, over: Partial<Session> = {}) =>
    session(id, { workspaceId, projectId: "prj_up", cwd: "/u", ...over });

  /** uplft on this Mac: its main checkout and six worktrees; one on the NUC. */
  function openSetup(sessions: Session[], over: Partial<DaemonDeps> = {}) {
    const realCalls: string[] = [];
    const existing = new Set(["/u", ...BRANCHES.map(wtPath)]);
    const git = vi.fn(async (root: string) =>
      root === "/u"
        ? [
            { path: "/u", branch: "refs/heads/main" },
            ...BRANCHES.map((b) => ({ path: wtPath(b), branch: `refs/heads/${b}` })),
          ]
        : null,
    );
    const x = setup(sessions, {
      real: (p) => {
        realCalls.push(p);
        return existing.has(p) ? p : null;
      },
      gitWorktrees: git,
      confirmMs: 100,
      pollMs: 1,
      ...over,
    });
    x.st.projects.push({ id: "prj_up", name: "uplft" } as any);
    x.st.hosts.push({ id: "hst_nuc", name: "nuc", capabilities: { terminal: true } } as any);
    x.st.checkouts.push(
      { id: "chk_up", projectId: "prj_up", hostId: "hst_mac", path: "/u" } as any,
      { id: "chk_nuc", projectId: "prj_up", hostId: "hst_nuc", path: "/home/nuc/u" } as any,
    );
    x.st.workspaces.push(
      ws("wsp_up", {}),
      ...BRANCHES.map((b) => ws(`wsp_${b}`, { path: wtPath(b), branch: b, provenance: "managed" })),
      ws("wsp_nuc", { hostId: "hst_nuc", checkoutId: "chk_nuc", path: "/home/nuc/u" }),
      ws("wsp_bad", { checkoutId: "chk_nuc", path: "/u/.worktrees/bad", branch: "bad" }),
    );
    x.st.clients = [{ id: CLIENT, hostId: "hst_mac" } as any];
    x.herdr.git = { "/u": false, ...Object.fromEntries(BRANCHES.map((b) => [wtPath(b), true])) };
    x.herdr.autoClaim = true;
    const run = (phase: "preview" | "open", ids: string[], signal = new AbortController().signal) =>
      x.daemon.openOnce(phase, ids, signal, Date.now() + 60_000);
    return { ...x, realCalls, git, run };
  }
  const six = () => BRANCHES.map((b) => on(`ses_${b}`, `wsp_${b}`, { cwd: wtPath(b) }));
  const saved = () => JSON.parse(readFileSync(join(dir, "spaces.json"), "utf8"));

  it("opens six worktrees in an unbound client: the repository's space, a grouped space each, no focus", async () => {
    const x = openSetup(six());
    x.bound.value = "off";
    const rows = await x.run(
      "open",
      BRANCHES.map((b) => `ses_${b}`),
    );
    await x.daemon.idle();
    expect(rows).toEqual(BRANCHES.map((b) => ({ sessionId: `ses_${b}`, status: "opened" })));
    const creates = x.herdr.of("workspace.create");
    expect(creates).toEqual([
      { cwd: "/u", label: "uplft", focus: false },
      ...BRANCHES.map((b) => ({ cwd: wtPath(b), label: b, focus: false })),
    ]);
    const root = x.herdr.workspaces.find((w) => w.worktree?.checkout_path === "/u")!.workspace_id;
    expect(x.herdr.of("worktree.open")).toEqual(
      BRANCHES.map((b) => ({ workspace_id: root, path: wtPath(b), focus: false })),
    );
    expect(Object.values(x.herdr.groups)).toEqual(BRANCHES.map(() => root));
    // The repository's space stays a plain shell: nothing typed there.
    const typed = x.herdr.of("pane.send_text");
    expect(typed.map((t) => t.text)).toEqual(
      BRANCHES.map((b) => `sh '/state/pifi-herdr' 'pane' 'ses_${b}' '--view-only-lifecycle'`),
    );
    expect(typed.some((t) => t.pane_id.startsWith(`${root}:`))).toBe(false);
    // Focus never moves.
    expect(x.herdr.requests.filter((r) => r.method.includes("focus"))).toEqual([]);
    expect(x.herdr.requests.filter((r) => r.params?.focus === true)).toEqual([]);
    // One-time views are kept apart from the mirror's own tabs and spaces.
    const file = saved();
    expect(file.spaces).toEqual({});
    expect(file.ownTabs).toEqual({});
    expect(Object.values(file.viewers).map((v: any) => v.sessionId)).toEqual(
      BRANCHES.map((b) => `ses_${b}`),
    );
    expect(file.viewSpaces[root]).toEqual({ key: "checkout:/u", parent: null });
    expect(Object.values(file.viewSpaces).filter((v: any) => v.parent === root)).toHaveLength(6);
    // Reports keep the view-only lifecycle for herdr's resume.
    expect(x.herdr.of("pane.report_agent").map((r) => r.resume_argv.at(-1))).toEqual(
      BRANCHES.map(() => "--view-only-lifecycle"),
    );
  });

  it("reuses your repository and worktree spaces in place; two sessions on a branch get two tabs", async () => {
    const x = openSetup([
      on("ses_b1", "wsp_b1", { cwd: wtPath("b1") }),
      on("ses_c1", "wsp_b1", { cwd: wtPath("b1") }),
      on("ses_m1", "wsp_up"),
    ]);
    x.bound.value = "off";
    x.herdr.workspaces.push(
      {
        workspace_id: "w50",
        label: "my uplft",
        number: 1,
        worktree: { checkout_path: "/u", is_linked_worktree: false },
      },
      {
        workspace_id: "w51",
        label: "b1",
        number: 2,
        worktree: { checkout_path: wtPath("b1"), is_linked_worktree: true },
      },
    );
    x.herdr.tabs.push(
      { tab_id: "w50:yours", workspace_id: "w50", label: "1" },
      { tab_id: "w51:yours", workspace_id: "w51", label: "1" },
    );
    x.herdr.panes.push(
      { pane_id: "w50:shell", tab_id: "w50:yours", workspace_id: "w50" },
      { pane_id: "w51:shell", tab_id: "w51:yours", workspace_id: "w51" },
    );
    const rows = await x.run("open", ["ses_b1", "ses_c1", "ses_m1"]);
    expect(rows.map((r) => r.status)).toEqual(["opened", "opened", "opened"]);
    expect(x.herdr.of("workspace.create")).toEqual([]);
    expect(x.herdr.of("worktree.open")).toEqual([]);
    expect(x.herdr.of("tab.create")).toEqual([
      { workspace_id: "w51", label: "Title ses_b1", cwd: wtPath("b1"), focus: false },
      { workspace_id: "w51", label: "Title ses_c1", cwd: wtPath("b1"), focus: false },
      { workspace_id: "w50", label: "Title ses_m1", cwd: "/u", focus: false },
    ]);
    // Never typed into your shells.
    expect(x.herdr.of("pane.send_text").filter((t) => t.pane_id.endsWith(":shell"))).toEqual([]);
  });

  it("previews read-only: already open, running here, opening, not live, unknown, another host", async () => {
    const x = openSetup([
      on("ses_b1", "wsp_b1"),
      on("ses_b2", "wsp_b2"),
      on("ses_b3", "wsp_b3"),
      on("ses_h1", "wsp_up", { place: { terminalId: CLIENT, pane: "w50:p2" } }),
      on("ses_s1", "wsp_up", { runtime: "stopped" }),
      on("ses_r1", "wsp_nuc", { hostId: "hst_nuc", cwd: "/home/nuc/u" }),
      on("ses_x1", "wsp_bad"),
    ]);
    x.herdr.workspaces.push({ workspace_id: "w50", label: "u", number: 1 });
    x.herdr.tabs.push({ tab_id: "w50:t1", workspace_id: "w50", label: "1" });
    x.herdr.panes.push(
      {
        pane_id: "w50:p1",
        tab_id: "w50:t1",
        workspace_id: "w50",
        agent_session: { source: "pifi", agent: "pifi", kind: "id", value: "ses_b1" },
      },
      { pane_id: "w50:p2", tab_id: "w50:t1", workspace_id: "w50" },
      { pane_id: "w50:p3", tab_id: "w50:t1", workspace_id: "w50" },
    );
    x.daemon["mem"].viewers["w50:p3"] = {
      sessionId: "ses_b2",
      tabId: "w50:t1",
      workspaceId: "w50",
      clientId: CLIENT,
      at: Date.now(),
    };
    const rows = await x.run("preview", [
      "ses_b1",
      "ses_h1",
      "ses_b2",
      "ses_s1",
      "ses_zz",
      "ses_r1",
      "ses_x1",
      "ses_b3",
      "ses_b3",
    ]);
    expect(rows).toEqual([
      { sessionId: "ses_b1", status: "already", reason: "Already open here" },
      { sessionId: "ses_h1", status: "already", reason: "Running in a pane here" },
      { sessionId: "ses_b2", status: "already", reason: "Opening already" },
      { sessionId: "ses_s1", status: "unavailable", reason: "Not running in a terminal" },
      { sessionId: "ses_zz", status: "unavailable", reason: "Not known to this client" },
      { sessionId: "ses_r1", status: "open" },
      { sessionId: "ses_x1", status: "unavailable", reason: "Its checkout is not on this machine" },
      { sessionId: "ses_b3", status: "open" },
    ]);
    expect(x.herdr.requests.map((r) => r.method)).toEqual(["session.snapshot"]);
    // Another host's paths are never looked at here.
    expect(x.realCalls.filter((p) => p.startsWith("/home/nuc"))).toEqual([]);
  });

  it("opens another host's session in a space of its own, without its paths or grouping", async () => {
    const x = openSetup([on("ses_r1", "wsp_nuc", { hostId: "hst_nuc", cwd: "/home/nuc/u" })]);
    x.bound.value = "off";
    const rows = await x.run("open", ["ses_r1"]);
    expect(rows).toEqual([{ sessionId: "ses_r1", status: "opened" }]);
    expect(x.herdr.of("workspace.create")).toEqual([
      { cwd: join(dir, "spaces"), label: "uplft · nuc", focus: false },
    ]);
    expect(x.herdr.of("worktree.open")).toEqual([]);
    expect(x.realCalls.filter((p) => p.startsWith("/home/nuc"))).toEqual([]);
  });

  it("does not open twice: a second open finds the first", async () => {
    const x = openSetup(six());
    x.bound.value = "off";
    await x.run("open", ["ses_b1"]);
    const again = await x.run("open", ["ses_b1"]);
    expect(again).toEqual([
      { sessionId: "ses_b1", status: "already", reason: "Already open here" },
    ]);
    expect(x.herdr.of("pane.send_text")).toHaveLength(1);
  });

  it("keeps what opened when a tab fails, and never closes shared spaces", async () => {
    const x = openSetup([on("ses_b1", "wsp_b1"), on("ses_m1", "wsp_up")]);
    x.bound.value = "off";
    x.herdr.workspaces.push(
      {
        workspace_id: "w50",
        label: "u",
        number: 1,
        worktree: { checkout_path: "/u", is_linked_worktree: false },
      },
      {
        workspace_id: "w51",
        label: "b1",
        number: 2,
        worktree: { checkout_path: wtPath("b1"), is_linked_worktree: true },
      },
    );
    x.herdr.failTabs.add("w51");
    const rows = await x.run("open", ["ses_b1", "ses_m1"]);
    expect(rows).toEqual([
      { sessionId: "ses_b1", status: "failed", reason: "herdr could not open its tab" },
      { sessionId: "ses_m1", status: "opened" },
    ]);
    expect(
      x.herdr.requests.filter((r) => ["tab.close", "workspace.close"].includes(r.method)),
    ).toEqual([]);
  });

  it("skips a session that stops mid-open", async () => {
    const x = openSetup(six());
    x.bound.value = "off";
    x.herdr.beforeCall = (method) => {
      if (method !== "pane.send_text") return;
      x.st.sessions = x.st.sessions.map((s) =>
        s.id === "ses_b2" ? { ...s, runtime: "stopped" } : s,
      );
    };
    const rows = await x.run("open", ["ses_b1", "ses_b2"]);
    expect(rows).toEqual([
      { sessionId: "ses_b1", status: "opened" },
      { sessionId: "ses_b2", status: "unavailable", reason: "It stopped before it opened" },
    ]);
    expect(x.herdr.of("workspace.create").map((c) => c.cwd)).toEqual(["/u", wtPath("b1")]);
  });

  it("opens nothing once the request expired", async () => {
    const x = openSetup(six());
    const ctl = new AbortController();
    ctl.abort("expired");
    const rows = await x.run("open", ["ses_b1"], ctl.signal);
    expect(rows).toEqual([
      { sessionId: "ses_b1", status: "failed", reason: "The request expired before it opened" },
    ]);
    expect(x.herdr.of("workspace.create")).toEqual([]);
  });

  it("refuses a checkout Git does not confirm", async () => {
    const x = openSetup(six(), {
      gitWorktrees: async () => [
        { path: "/u", branch: "refs/heads/main" },
        { path: wtPath("b1"), branch: "refs/heads/other" },
      ],
    });
    const rows = await x.run("open", ["ses_b1"]);
    expect(rows).toEqual([
      { sessionId: "ses_b1", status: "unavailable", reason: "Its checkout does not match PiFi" },
    ]);
    expect(x.herdr.of("workspace.create")).toEqual([]);
  });

  it("reports a tab whose session never showed as unconfirmed", async () => {
    const x = openSetup(six());
    x.herdr.autoClaim = false;
    const rows = await x.run("open", ["ses_b1"]);
    expect(rows).toEqual([
      {
        sessionId: "ses_b1",
        status: "unconfirmed",
        reason: "Its tab opened, but it has not shown the session yet",
      },
    ]);
  });

  it("is left alone by the mirror: on or off, any scope, after a restart; closing it lets nothing go", async () => {
    const x = openSetup([on("ses_b1", "wsp_b1", { primary: true })]);
    await x.daemon.start();
    x.bound.value = null;
    await x.run("open", ["ses_b1"]);
    await x.daemon.idle();
    const pane = x.herdr.panes.find((p) => p.tokens?.pifi_session === "ses_b1")!;
    const changes = (from: number) =>
      x.herdr.requests
        .slice(from)
        .map((r) => r.method)
        .filter(
          (m) => !["session.snapshot", "pane.report_agent", "pane.report_metadata"].includes(m),
        );
    let before = x.herdr.requests.length;
    await x.daemon.reconcile();
    expect(changes(before)).toEqual([]);
    // A scope without it, then nothing at all.
    x.bound.value = { id: "viw_1", sessionIds: [], mode: "pinned", source: null } as any;
    before = x.herdr.requests.length;
    await x.daemon.reconcile();
    x.bound.value = "off";
    await x.daemon.reconcile();
    expect(changes(before)).toEqual([]);
    // A restarted daemon still knows it.
    const restarted = new MirrorDaemon({ ...x.daemon["deps"], scope: () => null });
    restarted["load"]();
    before = x.herdr.requests.length;
    await restarted.reconcile();
    expect(changes(before)).toEqual([]);
    // Closing it never lets the session go, and the mirror does not reopen it until it is active.
    x.bound.value = null;
    await x.herdr.call("tab.close", { tab_id: pane.tab_id });
    x.herdr.onEvent!({ type: "tab_closed", tab_id: pane.tab_id, workspace_id: pane.workspace_id });
    await new Promise((r) => setTimeout(r, 20));
    await x.daemon.idle();
    expect(x.api.map((a) => a.path)).toEqual([]);
    before = x.herdr.requests.length;
    await x.daemon.reconcile();
    expect(changes(before)).toEqual([]);
    expect(x.daemon["mem"].viewers).toEqual({});
    x.daemon.stop();
  });

  it("closing a mixed space lets go of the mirror's sessions only", async () => {
    const x = openSetup([
      on("ses_m1", "wsp_up", { primary: true }),
      on("ses_b1", "wsp_b1", { primary: true }),
    ]);
    x.herdr.autoClaim = true;
    await x.daemon.start();
    x.bound.value = { id: "viw_1", sessionIds: ["ses_m1"], mode: "pinned", source: null } as any;
    await x.daemon.reconcile();
    const space = x.herdr.workspaces[0]!.workspace_id;
    // A view of ses_b1 (marked in herdr only, as after a restart) in the mirror's space.
    x.herdr.tabs.push({ tab_id: `${space}:t9`, workspace_id: space, label: "b1" });
    x.herdr.panes.push({
      pane_id: `${space}:p9`,
      tab_id: `${space}:t9`,
      workspace_id: space,
      tokens: { pifi_session: "ses_b1", pifi_view: "ses_b1" },
      agent: "pifi",
    });
    x.bound.value = null;
    await x.daemon.reconcile();
    expect(x.herdr.of("pane.move")).toEqual([]);
    x.herdr.onEvent!({ type: "workspace_closed", workspace_id: space });
    await new Promise((r) => setTimeout(r, 20));
    expect(x.api.map((a) => a.path)).toEqual(["/api/sessions/ses_m1/release"]);
    x.daemon.stop();
  });
});

describe("daemonEnv", () => {
  it("adds the resolved connection and launcher to the caller's environment", () => {
    const ctx = testCtx(stubFetch({}).fetch, { PATH: "/bin" });
    expect(daemonEnv(ctx, { coordinator: "https://sy", credential: "cred" }, "/s/l")).toMatchObject(
      {
        PATH: "/bin",
        PIFI_URL: "https://sy",
        PIFI_TOKEN: "cred",
        PIFI_HERDR_LAUNCHER: "/s/l",
      },
    );
  });

  it("falls back to client.json and never reads process.env", () => {
    const ctx = testCtx(stubFetch({}).fetch, {});
    writeClientConfig(ctx.paths!.clientConfig!, {
      coordinatorUrl: "https://c",
      credential: "devcred",
    });
    const env = daemonEnv(ctx, {}, "/s/l");
    expect(env).toMatchObject({ PIFI_URL: "https://c", PIFI_TOKEN: "devcred" });
    expect(env).not.toHaveProperty("HOME");
  });

  it("throws when not signed in", () => {
    const ctx = testCtx(stubFetch({}).fetch, {});
    expect(() => daemonEnv(ctx, {}, "/s/l")).toThrow(/Not signed in/);
  });
});
