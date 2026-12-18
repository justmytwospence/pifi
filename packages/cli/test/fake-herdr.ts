/** An in-memory herdr: workspaces, tabs and panes, recording every request. */
export class FakeHerdr {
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
  private n = 0;
  focusedPane: string | null = null;
  focusedWorkspace: string | null = null;
  /** Git checkouts: path -> whether it is a linked worktree (herdr reports it for spaces there). */
  git: Record<string, boolean> = {};
  /** worktree space -> the space herdr grouped it under. */
  groups: Record<string, string> = {};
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
            focused_pane_id: this.focusedPane,
            focused_workspace_id: this.focusedWorkspace,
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
      default:
        return {};
    }
  };

  addTab(ws: string, label: string, cwd?: string) {
    const tab = `${ws}:t${++this.n}`;
    const pane = `${ws}:p${this.n}`;
    this.tabs.push({ tab_id: tab, workspace_id: ws, label });
    this.panes.push({ pane_id: pane, tab_id: tab, workspace_id: ws, ...(cwd ? { cwd } : {}) });
    return { tab, pane };
  }

  of(method: string) {
    return this.requests.filter((r) => r.method === method).map((r) => r.params);
  }
}
