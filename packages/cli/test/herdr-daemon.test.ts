// @module-tag slow
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "@pifi/protocol";
import { ApiClient } from "@pifi/terminal";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { daemonEnv } from "../src/commands/herdr.js";
import { writeClientConfig } from "../src/config.js";
import { MirrorDaemon } from "../src/herdr/daemon.js";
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
  }[] = [];
  requests: { method: string; params: any }[] = [];
  busy = new Set<string>();
  private n = 0;
  onEvent: ((d: any) => void) | null = null;

  call = async (method: string, params: any): Promise<any> => {
    this.requests.push({ method, params });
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
        this.workspaces.push({
          workspace_id: ws,
          label: params.label,
          number: this.workspaces.length + 1,
        });
        const { tab, pane } = this.addTab(ws, "1");
        return {
          workspace: { workspace_id: ws },
          tab: { tab_id: tab },
          root_pane: { pane_id: pane },
        };
      }
      case "worktree.open": {
        const open = this.workspaces.find((w) => w.worktree?.checkout_path === params.path);
        if (open) return { already_open: true, workspace: { workspace_id: open.workspace_id } };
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
        const { tab, pane } = this.addTab(params.workspace_id, params.label);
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

  private addTab(ws: string, label: string) {
    const tab = `${ws}:t${++this.n}`;
    const pane = `${ws}:p${this.n}`;
    this.tabs.push({ tab_id: tab, workspace_id: ws, label });
    this.panes.push({ pane_id: pane, tab_id: tab, workspace_id: ws });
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

function setup(sessions: Session[]) {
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
  });
  return { herdr, st, api, responses, daemon, logs, bound };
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
