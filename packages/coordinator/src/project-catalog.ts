import { randomBytes } from "node:crypto";
import {
  type CatalogAvailableInventory,
  type CatalogConnectionKind,
  type CatalogConnectionStatus,
  CatalogRepository,
  type CatalogSelection,
  DEFAULT_WORKTREE_DIR,
  type GitHubLogs,
  type GitHubMergeResult,
  type GitHubViewResult,
  type IssueDescriptionRequest,
  type IssueDescriptionResult,
  type IssueHostSetStatusRequest,
  type IssueHostSyncRequest,
  type IssueSetStatusResult,
  type IssueSyncResult,
  isListedProject,
  newId,
  type Project,
  type RepoIssueRequest,
  type RepoIssueResult,
  type RepoIssuesPageRequest,
  type RepoIssuesPageResult,
  SwitchyardError,
} from "@switchyard/protocol";
import type { CoordinatorContext } from "./context.js";
import type { Store } from "./store.js";

export interface DeviceAuthStart {
  userCode: string;
  verificationUri: string;
  expiresAt: string;
  interval: number;
}

export type AuthStart =
  | { mode: "oauth"; authorizeUrl: string }
  | ({ mode: "device" } & DeviceAuthStart);

export type DeviceAuthPoll =
  | { status: "pending"; interval?: number }
  | { status: "complete"; account: string; installUrl: string };

export interface DirectPrViewInput {
  repository: string;
  branch: string;
  headRepository?: string | null;
}

export interface DirectPrLogsInput {
  repository: string;
  number: number;
  expectedHeadOid: string;
}

export interface DirectPrMergeInput extends DirectPrLogsInput {
  expectedPullRequestNodeId: string;
}

export interface DirectCreateLinkedBranchInput {
  repository: string;
  number: number;
  branch: string;
  base: string;
}

export interface RepositoryProvider {
  authority: string;
  beginAuth?(input: { connectionId: string; returnUrl: string; state: string }): Promise<AuthStart>;
  completeWebAuth?(input: {
    connectionId: string;
    code: string;
    returnUrl: string;
  }): Promise<{ account: string; installUrl: string }>;
  beginDeviceAuth(connectionId: string): Promise<DeviceAuthStart>;
  pollDeviceAuth(connectionId: string): Promise<DeviceAuthPoll>;
  connectPat?(connectionId: string, token: string): Promise<{ account: string }>;
  listAvailable?(connectionId: string): Promise<CatalogAvailableInventory>;
  listRepositories(
    connectionId: string,
    selection?: CatalogSelection | null,
  ): Promise<
    | { state: "ready"; repositories: CatalogRepository[]; manageUrl: string }
    | { state: "pending" | "suspended" | "removed"; manageUrl?: string }
  >;
  resolveRemote(connectionId: string, repoIdentity: string): Promise<string | null>;
  issueCloneGrant(
    connectionId: string,
    repository: CatalogRepository,
  ): Promise<{ token: string; expiresAt: string }>;
  releaseGrant(token: string): Promise<void>;
  disconnect(connectionId: string): Promise<void>;
  prView?(connectionId: string, input: DirectPrViewInput): Promise<GitHubViewResult>;
  prFailedLogs?(connectionId: string, input: DirectPrLogsInput): Promise<GitHubLogs>;
  prMerge?(connectionId: string, input: DirectPrMergeInput): Promise<GitHubMergeResult>;
  repoIssuesPage?(
    connectionId: string,
    input: RepoIssuesPageRequest,
  ): Promise<RepoIssuesPageResult>;
  repoIssue?(connectionId: string, input: RepoIssueRequest): Promise<RepoIssueResult>;
  describeIssue?(
    connectionId: string,
    input: IssueDescriptionRequest,
  ): Promise<IssueDescriptionResult>;
  syncIssues?(connectionId: string, input: IssueHostSyncRequest): Promise<IssueSyncResult>;
  setIssueStatus?(
    connectionId: string,
    input: IssueHostSetStatusRequest,
  ): Promise<IssueSetStatusResult>;
  createLinkedBranch?(
    connectionId: string,
    input: DirectCreateLinkedBranchInput,
  ): Promise<{ branch: string }>;
}

type Connection = CatalogConnectionStatus & { authority: string };
type HistoryConflict = {
  connectionId: string;
  externalId: string;
  fullName: string;
  projectIds: string[];
};
const json = <T>(row: { json: unknown }): T => JSON.parse(String(row.json)) as T;
const sameRemote = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const displayName = (r: CatalogRepository) => `${r.owner}/${r.name}`;

/** Local membership gate shared by HTTP and agent-side task creation. No network access. */
export function requireListedRepository(store: Store, project: Project): Project {
  if (!isListedProject(project)) {
    throw new SwitchyardError(
      "conflict",
      "This repository is not in the connected Git provider catalog",
    );
  }
  const { authority, externalId } = project.catalog!;
  const rows = store.db
    .prepare(`SELECT json_extract(c.json, '$.state') AS state
    FROM catalog_connections c JOIN catalog_memberships m ON m.connection_id=c.id
    WHERE m.authority=? AND m.external_id=?`)
    .all(authority ?? "", externalId ?? "");
  if (rows.length && rows.every((r) => r.state === "suspended")) {
    throw new SwitchyardError("conflict", "The Git provider installation is suspended");
  }
  return project;
}

export class ProjectCatalog {
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly flows = new Map<
    string,
    {
      mode: "oauth" | "device";
      connectionId: string;
      device: string;
      returnUrl?: string;
      expires: number;
    }
  >();
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly ctx: CoordinatorContext,
    readonly provider?: RepositoryProvider,
  ) {}

  private get store() {
    return this.ctx.store;
  }
  private get db() {
    return this.store.db;
  }

  start() {
    if (!this.provider) return;
    const tick = () => {
      for (const connection of this.connections()) {
        if (connection.state !== "disconnected") void this.refresh(connection.id).catch(() => {});
      }
    };
    this.timer = setInterval(tick, 5 * 60_000);
    this.timer.unref();
    tick();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.flows.clear();
  }

  private requireProvider() {
    if (!this.provider)
      throw new SwitchyardError("unsupported_capability", "Repository provider is unavailable");
    return this.provider;
  }

  private normalizeConnection(raw: Connection): Connection {
    return {
      ...raw,
      kind: (raw.kind ?? "github_app") as CatalogConnectionKind,
      selection: raw.selection ?? null,
    };
  }

  private connection(id: string): Connection {
    const row = this.db.prepare("SELECT json FROM catalog_connections WHERE id = ?").get(id);
    if (!row) throw new SwitchyardError("not_found", "Provider connection not found");
    return this.normalizeConnection(json<Connection>(row as { json: unknown }));
  }

  private connections(): Connection[] {
    return this.db
      .prepare("SELECT json FROM catalog_connections ORDER BY account, id")
      .all()
      .map((row) => this.normalizeConnection(json<Connection>(row as { json: unknown })));
  }

  private putConnection(c: Connection) {
    this.db
      .prepare(`INSERT INTO catalog_connections(id,authority,account,json) VALUES (?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET json = excluded.json`)
      .run(c.id, c.authority, c.account, JSON.stringify(c));
  }

  status() {
    return {
      available: !!this.provider,
      connections: this.connections()
        .filter((c) => c.state !== "disconnected")
        .map(({ authority: _, ...c }) => c),
      conflicts: this.db
        .prepare("SELECT json FROM catalog_conflicts ORDER BY connection_id, external_id")
        .all()
        .map((r) => json<HistoryConflict>(r as { json: unknown })),
    };
  }

  async begin(device: string) {
    const provider = this.requireProvider();
    const now = this.store.now().getTime();
    for (const [id, flow] of this.flows) if (flow.expires <= now) this.flows.delete(id);
    if (this.flows.size >= 64)
      throw new SwitchyardError("rate_limited", "Too many pending Git provider connections");
    const flowId = randomBytes(32).toString("base64url");
    const connectionId = `cat_${randomBytes(16).toString("hex")}`;
    const returnUrl = new URL("/settings/projects/connect/callback", this.ctx.config.publicUrl)
      .href;
    let started: AuthStart;
    try {
      started = provider.beginAuth
        ? await provider.beginAuth({ connectionId, returnUrl, state: flowId })
        : { mode: "device", ...(await provider.beginDeviceAuth(connectionId)) };
    } catch (err) {
      const msg =
        err instanceof Error && err.message.includes("SWITCHYARD_GITHUB_APP_CLIENT_ID")
          ? err.message
          : "Could not start GitHub sign-in";
      throw new SwitchyardError("conflict", msg);
    }
    if (started.mode === "oauth") {
      this.flows.set(flowId, {
        mode: "oauth",
        connectionId,
        device,
        returnUrl,
        expires: now + 600_000,
      });
      return started;
    }
    const parsedExpiry = Date.parse(started.expiresAt);
    const expires = Math.min(
      now + 900_000,
      Number.isFinite(parsedExpiry) ? parsedExpiry : now + 900_000,
    );
    this.flows.set(flowId, { mode: "device", connectionId, device, expires });
    return { flowId, ...started };
  }

  private async finishConnection(
    connectionId: string,
    authority: string,
    account: string,
    installUrl: string,
  ): Promise<CatalogConnectionStatus> {
    this.putConnection({
      id: connectionId,
      kind: "github_app",
      authority,
      account,
      accountType: "personal",
      state: "pending",
      lastSyncedAt: null,
      lastError: null,
      installUrl,
      manageUrl: null,
      selection: null,
    });
    await this.refresh(connectionId).catch(() => {});
    const { authority: _, ...connection } = this.connection(connectionId);
    return connection;
  }

  async completeWeb(device: string, state: string, code: string): Promise<CatalogConnectionStatus> {
    const pending = this.flows.get(state);
    if (
      pending?.mode !== "oauth" ||
      pending.device !== device ||
      pending.expires <= this.store.now().getTime()
    ) {
      this.flows.delete(state);
      throw new SwitchyardError("forbidden", "GitHub sign-in expired; start again");
    }
    this.flows.delete(state);
    const provider = this.requireProvider();
    if (!provider.completeWebAuth || !pending.returnUrl) {
      throw new SwitchyardError("unsupported_capability", "Web OAuth is not configured");
    }
    let result: { account: string; installUrl: string };
    try {
      result = await provider.completeWebAuth({
        connectionId: pending.connectionId,
        code,
        returnUrl: pending.returnUrl,
      });
    } catch {
      throw new SwitchyardError("conflict", "Could not complete GitHub sign-in; start again");
    }
    if (this.stopped) throw new SwitchyardError("conflict", "Coordinator is stopping");
    return this.finishConnection(
      pending.connectionId,
      provider.authority,
      result.account,
      result.installUrl,
    );
  }

  async poll(
    device: string,
    flowId: string,
  ): Promise<
    | { status: "pending"; interval?: number }
    | { status: "complete"; connection: CatalogConnectionStatus }
  > {
    const pending = this.flows.get(flowId);
    if (
      pending?.mode !== "device" ||
      pending.device !== device ||
      pending.expires <= this.store.now().getTime()
    ) {
      this.flows.delete(flowId);
      throw new SwitchyardError("forbidden", "GitHub sign-in expired; start again");
    }
    const provider = this.requireProvider();
    let result: DeviceAuthPoll;
    try {
      result = await provider.pollDeviceAuth(pending.connectionId);
    } catch (err) {
      this.flows.delete(flowId);
      const msg =
        err instanceof Error && err.message.includes("cancelled")
          ? "GitHub sign-in was cancelled"
          : "GitHub sign-in expired; start again";
      throw new SwitchyardError("conflict", msg);
    }
    if (result.status === "pending") return result;
    this.flows.delete(flowId);
    if (this.stopped) throw new SwitchyardError("conflict", "Coordinator is stopping");
    const connection = await this.finishConnection(
      pending.connectionId,
      provider.authority,
      result.account,
      result.installUrl,
    );
    return { status: "complete", connection };
  }

  refresh(id: string): Promise<void> {
    const current = this.inflight.get(id);
    if (current) return current;
    const work = this.doRefresh(id).finally(() => this.inflight.delete(id));
    this.inflight.set(id, work);
    return work;
  }

  private async doRefresh(id: string) {
    const c = this.connection(id);
    if (c.state === "disconnected")
      throw new SwitchyardError("conflict", "Git provider is disconnected");
    try {
      const provider = this.requireProvider();
      if (c.authority !== provider.authority) throw new Error("Provider unavailable");
      const result = await provider.listRepositories(id, c.selection ?? null);
      if (this.stopped || this.connection(id).state === "disconnected") return;
      if (result.state === "ready") {
        const repos = CatalogRepository.array().max(100_000).parse(result.repositories);
        const ids = new Set<string>();
        const names = new Set<string>();
        for (const r of repos) {
          const web = new URL(r.webUrl);
          const clone = new URL(r.cloneUrl);
          const name = displayName(r).toLowerCase();
          if (
            r.authority !== c.authority ||
            web.host !== c.authority ||
            clone.host !== c.authority ||
            web.username ||
            web.password ||
            web.search ||
            web.hash ||
            clone.username ||
            clone.password ||
            clone.search ||
            clone.hash ||
            ids.has(r.externalId) ||
            names.has(name)
          )
            throw new Error("Invalid repository inventory");
          ids.add(r.externalId);
          names.add(name);
        }
        this.reconcileComplete(c, repos, result.manageUrl);
      } else if (result.state === "removed") {
        this.reconcileComplete(c, [], result.manageUrl ?? c.manageUrl, "removed");
      } else {
        this.putConnection({
          ...c,
          state: result.state === "pending" && c.lastSyncedAt ? "stale" : result.state,
          manageUrl: result.manageUrl ?? c.manageUrl,
          lastError:
            result.state === "suspended"
              ? "Installation suspended on Git provider"
              : c.lastSyncedAt
                ? "Could not verify the Git provider installation"
                : null,
        });
      }
    } catch (error) {
      if (this.stopped || this.connection(id).state === "disconnected") return;
      const reconnect =
        error instanceof Error && "code" in error && error.code === "provider_reconnect_required";
      this.putConnection({
        ...c,
        state: c.state === "suspended" ? "suspended" : "stale",
        lastError: reconnect
          ? "Reconnect provider. Last known repositories are unchanged."
          : "Could not refresh the Git provider. Last known repositories are unchanged.",
      });
    }
  }

  private reconcileComplete(
    c: Connection,
    repos: CatalogRepository[],
    manageUrl: string | null,
    state: "ready" | "removed" = "ready",
  ) {
    this.store.tx(() => {
      this.putConnection({
        ...c,
        state,
        manageUrl,
        lastError: null,
        lastSyncedAt: this.store.nowIso(),
      });
      const before = this.db
        .prepare("SELECT external_id FROM catalog_memberships WHERE connection_id = ?")
        .all(c.id)
        .map((r) => String(r.external_id));
      this.db
        .prepare("UPDATE catalog_memberships SET missing = missing + 1 WHERE connection_id = ?")
        .run(c.id);
      const put =
        this.db.prepare(`INSERT INTO catalog_memberships(connection_id,authority,external_id,json,missing) VALUES (?,?,?,?,0)
        ON CONFLICT(connection_id,authority,external_id) DO UPDATE SET json=excluded.json,missing=0`);
      for (const r of repos) put.run(c.id, c.authority, r.externalId, JSON.stringify(r));
      this.db
        .prepare("DELETE FROM catalog_memberships WHERE connection_id = ? AND missing >= 2")
        .run(c.id);
      this.db.prepare("DELETE FROM catalog_conflicts WHERE connection_id = ?").run(c.id);
      for (const r of repos) this.bind(c.id, r);
      for (const externalId of before) this.delistIfAbsent(c.authority, externalId);
    });
  }

  private byBinding(authority: string, externalId: string) {
    const row = this.db
      .prepare("SELECT project_id FROM catalog_bindings WHERE authority = ? AND external_id = ?")
      .get(authority, externalId);
    return row ? this.store.projects.require(String(row.project_id)) : undefined;
  }

  private bind(connectionId: string, r: CatalogRepository, chosen?: string) {
    let project = this.byBinding(r.authority, r.externalId);
    if (!project) {
      const candidates = this.store.projects
        .list("lower(repo_identity) = lower(?)", [r.webUrl])
        .filter((p) => !p.catalog || p.catalog.state === "legacy");
      if (chosen) {
        project = candidates.find((p) => p.id === chosen);
        if (!project)
          throw new SwitchyardError("conflict", "That Project does not match this repository");
      } else if (candidates.length > 1) {
        const conflict = {
          connectionId,
          externalId: r.externalId,
          fullName: displayName(r),
          projectIds: candidates.map((p) => p.id).sort(),
        };
        this.db
          .prepare("INSERT OR REPLACE INTO catalog_conflicts VALUES (?,?,?)")
          .run(connectionId, r.externalId, JSON.stringify(conflict));
        return;
      } else project = candidates[0];
      const now = this.store.nowIso();
      project ??= {
        id: newId("prj"),
        name: displayName(r),
        repoIdentity: r.webUrl,
        defaultProfileId: null,
        defaultHostId: null,
        maxConcurrentRuns: 1,
        automationEnabled: true,
        setupCommand: null,
        checks: [],
        workspaceSharing: "single_writer",
        worktreeDir: DEFAULT_WORKTREE_DIR,
        ensureSessions: false,
        removeLanded: false,
        createdAt: now,
        updatedAt: now,
      };
    }
    const name = project.name === project.catalog?.fullName ? displayName(r) : project.name;
    const next: Project = {
      ...project,
      name,
      repoIdentity: r.webUrl,
      catalog: {
        state: "listed",
        authority: r.authority,
        externalId: r.externalId,
        fullName: displayName(r),
      },
    };
    if (JSON.stringify(next) !== JSON.stringify(project))
      this.store.putProject({ ...next, updatedAt: this.store.nowIso() });
    this.db
      .prepare("INSERT OR IGNORE INTO catalog_bindings VALUES (?,?,?)")
      .run(r.authority, r.externalId, project.id);
    this.db
      .prepare(
        "DELETE FROM catalog_conflicts WHERE external_id=? AND connection_id IN (SELECT id FROM catalog_connections WHERE authority=?)",
      )
      .run(r.externalId, r.authority);
  }

  private delistIfAbsent(authority: string, id: string) {
    if (
      this.db
        .prepare("SELECT 1 FROM catalog_memberships WHERE authority=? AND external_id=? LIMIT 1")
        .get(authority, id)
    )
      return;
    const p = this.byBinding(authority, id);
    if (p?.catalog?.state === "listed")
      this.store.putProject({
        ...p,
        catalog: { ...p.catalog, state: "delisted" },
        updatedAt: this.store.nowIso(),
      });
  }

  resolveHistory(id: string, externalId: string, projectId: string) {
    this.store.tx(() => {
      const conflict = this.db
        .prepare("SELECT 1 FROM catalog_conflicts WHERE connection_id=? AND external_id=?")
        .get(id, externalId);
      const row = this.db
        .prepare(
          "SELECT json FROM catalog_memberships WHERE connection_id=? AND external_id=? AND missing=0",
        )
        .get(id, externalId);
      if (!conflict || !row)
        throw new SwitchyardError("conflict", "Refresh before choosing existing history");
      this.bind(id, json<CatalogRepository>(row as { json: unknown }), projectId);
    });
  }

  async connectPat(token: string, selection?: CatalogSelection): Promise<CatalogConnectionStatus> {
    const provider = this.requireProvider();
    if (!provider.connectPat) {
      throw new SwitchyardError("unsupported_capability", "Personal access tokens are unavailable");
    }
    const connectionId = `cat_${randomBytes(16).toString("hex")}`;
    let account: string;
    try {
      ({ account } = await provider.connectPat(connectionId, token));
    } catch {
      throw new SwitchyardError("conflict", "Could not verify the GitHub token");
    }
    const cleanSelection: CatalogSelection = selection ?? { owners: [], repositories: [] };
    this.putConnection({
      id: connectionId,
      kind: "pat",
      authority: provider.authority,
      account,
      accountType: "personal",
      state: "ready",
      lastSyncedAt: null,
      lastError: null,
      installUrl: null,
      manageUrl: "https://github.com/settings/tokens",
      selection: cleanSelection,
    });
    if (cleanSelection.owners.length || cleanSelection.repositories.length) {
      await this.refresh(connectionId).catch(() => {});
    }
    const { authority: _, ...connection } = this.connection(connectionId);
    return connection;
  }

  async listAvailable(id: string): Promise<CatalogAvailableInventory> {
    const c = this.connection(id);
    if (c.state === "disconnected") {
      throw new SwitchyardError("conflict", "Git provider is disconnected");
    }
    const provider = this.requireProvider();
    if (!provider.listAvailable) {
      throw new SwitchyardError("unsupported_capability", "Repository selection is unavailable");
    }
    try {
      return await provider.listAvailable(id);
    } catch {
      throw new SwitchyardError("conflict", "Could not list accessible GitHub repositories");
    }
  }

  async updateSelection(id: string, selection: CatalogSelection) {
    const c = this.connection(id);
    if (c.state === "disconnected") {
      throw new SwitchyardError("conflict", "Git provider is disconnected");
    }
    if (c.kind !== "pat") {
      throw new SwitchyardError(
        "invalid_request",
        "GitHub App repositories are selected on GitHub",
      );
    }
    this.putConnection({ ...c, selection });
    await this.refresh(id);
    const { authority: _, ...connection } = this.connection(id);
    return { connection, status: this.status() };
  }

  resolveConnection(id: string): CatalogConnectionStatus {
    const { authority: _, ...connection } = this.connection(id);
    if (connection.state === "disconnected") {
      throw new SwitchyardError("conflict", "GitHub connection is disconnected");
    }
    if (connection.state === "suspended") {
      throw new SwitchyardError("conflict", "GitHub connection is suspended");
    }
    return connection;
  }

  resolveProjectConnection(project: Project): { connectionId: string; repository: string } | null {
    const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)$/i.exec(project.repoIdentity);
    if (!match) return null;
    if (project.catalog?.authority && project.catalog.externalId) {
      const rows = this.db
        .prepare(`SELECT m.connection_id, c.json AS connection FROM catalog_memberships m
          JOIN catalog_connections c ON c.id = m.connection_id
          WHERE m.authority = ? AND m.external_id = ?
          ORDER BY
            CASE COALESCE(json_extract(c.json, '$.kind'), 'github_app') WHEN 'github_app' THEN 0 ELSE 1 END,
            m.missing,
            json_extract(c.json, '$.state') <> 'ready',
            m.connection_id`)
        .all(project.catalog.authority, project.catalog.externalId);
      const active = rows.find((r) => {
        const state = json<Connection>({ json: r.connection }).state;
        return state !== "disconnected" && state !== "suspended" && state !== "removed";
      });
      if (active) {
        return { connectionId: String(active.connection_id), repository: match[1]! };
      }
    }
    return null;
  }

  async disconnect(id: string) {
    const c = this.connection(id);
    this.store.tx(() => {
      this.putConnection({ ...c, state: "disconnected", installUrl: null, manageUrl: null });
      const ids = this.db
        .prepare("SELECT external_id FROM catalog_memberships WHERE connection_id=?")
        .all(id);
      this.db.prepare("DELETE FROM catalog_memberships WHERE connection_id=?").run(id);
      this.db.prepare("DELETE FROM catalog_conflicts WHERE connection_id=?").run(id);
      for (const row of ids) this.delistIfAbsent(c.authority, String(row.external_id));
    });
    await this.provider?.disconnect(id).catch(() => {});
  }

  requireListedProject(id: string) {
    return requireListedRepository(this.store, this.store.projects.require(id));
  }

  repository(project: Project, requireCurrent = false) {
    const rows = this.db
      .prepare(`SELECT m.connection_id, m.json, m.missing, c.json AS connection FROM catalog_memberships m
      JOIN catalog_connections c ON c.id=m.connection_id WHERE m.authority=? AND m.external_id=?
      ORDER BY lower(json_extract(m.json,'$.webUrl')) <> lower(?), m.missing,
        json_extract(c.json,'$.state') <> 'ready', m.connection_id`)
      .all(
        project.catalog?.authority ?? "",
        project.catalog?.externalId ?? "",
        project.repoIdentity,
      );
    const row = rows.find((r) => {
      const { state } = json<Connection>({ json: r.connection });
      return (
        state !== "suspended" &&
        state !== "disconnected" &&
        (!requireCurrent || (r.missing === 0 && state !== "removed"))
      );
    });
    if (!row)
      throw new SwitchyardError(
        "conflict",
        "Repository access cannot be verified; refresh the Git provider",
      );
    return {
      connectionId: String(row.connection_id),
      repo: json<CatalogRepository>(row as { json: unknown }),
    };
  }

  async matchesRemote(project: Project, remote: string) {
    const { connectionId, repo } = this.repository(project);
    if (sameRemote(repo.webUrl, remote) && sameRemote(project.repoIdentity, remote)) return true;
    return (
      (await this.provider?.resolveRemote(connectionId, remote).catch(() => null)) ===
      repo.externalId
    );
  }

  async grant(project: Project) {
    const { connectionId, repo } = this.repository(project, true);
    if (!repo.defaultBranch)
      throw new SwitchyardError("conflict", "No default branch to start work on");
    try {
      return await this.requireProvider().issueCloneGrant(connectionId, repo);
    } catch {
      throw new SwitchyardError(
        "conflict",
        "Could not authorize this checkout; refresh the Git provider",
      );
    }
  }
}
