import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AuthStart,
  type BranchHeads,
  type CatalogAvailableInventory,
  type CatalogAvailableOwner,
  type CatalogConnectionKind,
  type CatalogRepository,
  type CatalogSelection,
  type CommitChecks,
  type CreatedPullRequest,
  DEFAULT_GITHUB_AUTHORITY,
  type DeviceAuthPoll,
  type DeviceAuthStart,
  type DirectBranchHeadsInput,
  type DirectCommitChecksInput,
  type DirectCreateLinkedBranchInput,
  type DirectCreatePullRequestInput,
  type DirectPrLogsInput,
  type DirectPrMergeInput,
  type DirectPrViewInput,
  type DirectRetargetPullRequestInput,
  GitAuthority,
  GitHubLogs,
  type GitHubMergeResult,
  GitHubRepository,
  GitHubSha,
  GitHubViewResult,
  type IssueDescriptionRequest,
  type IssueDescriptionResult,
  type IssueHostSetStatusRequest,
  type IssueHostSyncRequest,
  type IssueSetStatusResult,
  type IssueSyncResult,
  type OpenPullRequests,
  parseRepoIdentity,
  type RepoIssueRequest,
  type RepoIssueResult,
  type RepoIssuesPageRequest,
  type RepoIssuesPageResult,
  type RepositoryProvider,
} from "@pifi/protocol";
import {
  GitHubApiClient,
  GitHubApiError,
  nextLink,
  RECONNECT_MESSAGE,
  redactSecrets,
} from "./github-client.js";
import {
  createLinkedBranch,
  describeIssue,
  repoIssue,
  repoIssuesPage,
  setIssueStatus,
  syncIssues,
} from "./github-issues.js";
import {
  branchHeads,
  commitChecks,
  createPullRequest,
  failedPullRequestLogs,
  mergePullRequest,
  myOpenPullRequests,
  retargetPullRequest,
  viewPullRequest,
} from "./github-pr.js";

export { RECONNECT_MESSAGE } from "./github-client.js";

export const DEFAULT_GITHUB_APP_CLIENT_ID = "Iv23lim0IgWf12rjO2B2";
export const DEFAULT_GITHUB_APP_SLUG = "pifi-app";
export const PAT_MANAGE_URL = "https://github.com/settings/tokens";
/** GitHub Apps cannot read Projects boards that belong to a personal account, whatever their permissions. */
export const PERSONAL_BOARD_MESSAGE =
  "GitHub Apps cannot read Projects boards owned by a personal account. Use a personal access token connection (classic, with the project scope) for this source.";

const MAX_AVAILABLE_REPOSITORIES = 10_000;
const MAX_CATALOG_REPOSITORIES = 100_000;

type StoredCredentials = {
  kind: CatalogConnectionKind;
  userId: number;
  login: string;
  accessToken: string;
  accessTokenExpiresAt: string | null;
  refreshToken: string | null;
  refreshTokenExpiresAt: string | null;
  everInstalled?: boolean;
};

type PendingFlow = {
  deviceCode: string;
  expiresAt: number;
  interval: number;
};

type Installation = {
  id: number;
  suspended_at?: string | null;
  html_url?: string;
};

export interface GitHubAppOptions {
  authority?: string;
  clientId?: string;
  clientSecret?: string;
  appSlug?: string;
  request?: typeof fetch;
}

/** GitHub App + PAT credentials and all direct GitHub traffic stay in the catalog worker. */
export class GitHubApp implements RepositoryProvider {
  readonly authority: string;
  private readonly webOrigin: string;
  private readonly apiOrigin: string;
  private readonly restPrefix: string;
  private readonly patManageUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly appSlug: string;
  private readonly request: typeof fetch;
  private readonly flows = new Map<string, PendingFlow>();
  private readonly refreshing = new Map<string, Promise<StoredCredentials>>();

  constructor(
    private readonly dataDir: string,
    opts: GitHubAppOptions | typeof fetch = {},
  ) {
    const resolved = typeof opts === "function" ? { request: opts } : opts;
    this.authority = GitAuthority.parse(
      resolved.authority ?? process.env.PIFI_GITHUB_AUTHORITY?.trim() ?? DEFAULT_GITHUB_AUTHORITY,
    );
    this.webOrigin = `https://${this.authority}`;
    this.apiOrigin =
      this.authority === DEFAULT_GITHUB_AUTHORITY ? "https://api.github.com" : this.webOrigin;
    this.restPrefix = this.authority === DEFAULT_GITHUB_AUTHORITY ? "" : "/api/v3";
    this.patManageUrl = `${this.webOrigin}/settings/tokens`;
    this.clientId = (
      resolved.clientId ??
      process.env.PIFI_GITHUB_APP_CLIENT_ID ??
      DEFAULT_GITHUB_APP_CLIENT_ID
    ).trim();
    this.clientSecret = (
      resolved.clientSecret ??
      process.env.PIFI_GITHUB_APP_CLIENT_SECRET ??
      ""
    ).trim();
    this.appSlug = (
      resolved.appSlug ??
      process.env.PIFI_GITHUB_APP_SLUG ??
      DEFAULT_GITHUB_APP_SLUG
    ).trim();
    this.request = resolved.request ?? fetch;
  }

  private installUrl(): string {
    return `${this.webOrigin}/apps/${encodeURIComponent(this.appSlug || DEFAULT_GITHUB_APP_SLUG)}/installations/new`;
  }

  private requireClientId(): string {
    if (!this.clientId) {
      throw new Error("GitHub App Client ID is not configured (set PIFI_GITHUB_APP_CLIENT_ID)");
    }
    return this.clientId;
  }

  private path(id: string): string {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error("Invalid connection ID");
    return join(this.dataDir, "catalog-secrets", id);
  }

  private clientWithToken(token: string): GitHubApiClient {
    return new GitHubApiClient(token, this.request, { authority: this.authority });
  }

  private async clientFor(
    id: string,
  ): Promise<{ client: GitHubApiClient; creds: StoredCredentials }> {
    const creds = await this.ensureCredentials(id);
    return { client: this.clientWithToken(creds.accessToken), creds };
  }

  private parseCatalogRepo(repo: any): CatalogRepository {
    const externalId = Number.isSafeInteger(repo?.id) ? String(repo.id) : "";
    const owner = typeof repo?.owner?.login === "string" ? repo.owner.login : "";
    const name = typeof repo?.name === "string" ? repo.name : "";
    const fullName = `${owner}/${name}`;
    if (
      !externalId ||
      !owner ||
      !name ||
      repo.full_name?.toLowerCase() !== fullName.toLowerCase() ||
      repo.html_url?.toLowerCase() !== `${this.webOrigin}/${fullName}`.toLowerCase()
    ) {
      throw new Error("Invalid GitHub repository");
    }
    const webUrl = `${this.webOrigin}/${fullName}`;
    return {
      authority: this.authority,
      externalId,
      owner,
      name,
      webUrl,
      cloneUrl: `${webUrl}.git`,
      defaultBranch:
        typeof repo.default_branch === "string" && repo.default_branch ? repo.default_branch : null,
    };
  }

  private async oauthPost(path: string, params: Record<string, string>): Promise<any> {
    const url = new URL(path, this.webOrigin);
    if (url.origin !== this.webOrigin) throw new Error("Invalid GitHub OAuth URL");
    let response: Response;
    try {
      response = await this.request(url, {
        method: "POST",
        redirect: "error",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(params).toString(),
      });
    } catch {
      throw new Error("GitHub is unavailable");
    }
    if (!response.ok) {
      throw new Error(`GitHub authentication failed (${response.status})`);
    }
    try {
      return await response.json();
    } catch {
      throw new Error("Invalid GitHub authentication response");
    }
  }

  private async saveCredentials(dir: string, creds: StoredCredentials): Promise<void> {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    const temp = join(dir, `.token-${randomUUID()}`);
    try {
      await writeFile(temp, JSON.stringify(creds), { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, join(dir, "token.json"));
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }

  private async readCredentials(id: string): Promise<StoredCredentials> {
    try {
      const value = JSON.parse(
        await readFile(join(this.path(id), "token.json"), "utf8"),
      ) as Partial<StoredCredentials>;
      if (
        !Number.isSafeInteger(value.userId) ||
        typeof value.login !== "string" ||
        !value.login ||
        typeof value.accessToken !== "string" ||
        !value.accessToken
      ) {
        throw new Error();
      }
      const kind: CatalogConnectionKind = value.kind === "pat" ? "pat" : "github_app";
      return {
        kind,
        userId: value.userId as number,
        login: value.login,
        accessToken: value.accessToken,
        accessTokenExpiresAt:
          typeof value.accessTokenExpiresAt === "string" ? value.accessTokenExpiresAt : null,
        refreshToken: typeof value.refreshToken === "string" ? value.refreshToken : null,
        refreshTokenExpiresAt:
          typeof value.refreshTokenExpiresAt === "string" ? value.refreshTokenExpiresAt : null,
        ...(value.everInstalled ? { everInstalled: true } : {}),
      };
    } catch {
      throw new Error(RECONNECT_MESSAGE);
    }
  }

  private parseTokenPayload(
    payload: any,
    existing?: Pick<StoredCredentials, "userId" | "login" | "everInstalled">,
  ): Omit<StoredCredentials, "kind" | "userId" | "login"> {
    if (typeof payload?.access_token !== "string" || !payload.access_token) {
      throw new Error("Invalid GitHub token response");
    }
    const now = Date.now();
    const expiresIn =
      typeof payload.expires_in === "number" && payload.expires_in > 0 ? payload.expires_in : null;
    const refreshExpiresIn =
      typeof payload.refresh_token_expires_in === "number" && payload.refresh_token_expires_in > 0
        ? payload.refresh_token_expires_in
        : null;
    return {
      accessToken: payload.access_token,
      accessTokenExpiresAt: expiresIn ? new Date(now + expiresIn * 1000).toISOString() : null,
      refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : null,
      refreshTokenExpiresAt: refreshExpiresIn
        ? new Date(now + refreshExpiresIn * 1000).toISOString()
        : null,
      ...(existing?.everInstalled ? { everInstalled: true } : {}),
    };
  }

  private async ensureCredentials(id: string): Promise<StoredCredentials> {
    const creds = await this.readCredentials(id);
    if (creds.kind === "pat" || !creds.accessTokenExpiresAt) return creds;
    const expiresAt = Date.parse(creds.accessTokenExpiresAt);
    if (Number.isFinite(expiresAt) && expiresAt > Date.now() + 5 * 60_000) return creds;
    const active = this.refreshing.get(id);
    if (active) return active;
    const work = this.refreshCredentials(id, creds).finally(() => this.refreshing.delete(id));
    this.refreshing.set(id, work);
    return work;
  }

  private async refreshCredentials(
    id: string,
    creds: StoredCredentials,
  ): Promise<StoredCredentials> {
    if (
      !creds.refreshToken ||
      (creds.refreshTokenExpiresAt && Date.parse(creds.refreshTokenExpiresAt) <= Date.now())
    ) {
      throw new Error(RECONNECT_MESSAGE);
    }
    const payload = await this.oauthPost("/login/oauth/access_token", {
      client_id: this.requireClientId(),
      ...(this.clientSecret ? { client_secret: this.clientSecret } : {}),
      grant_type: "refresh_token",
      refresh_token: creds.refreshToken,
    });
    if (typeof payload?.error === "string") {
      throw new Error(RECONNECT_MESSAGE);
    }
    const next: StoredCredentials = {
      kind: "github_app",
      userId: creds.userId,
      login: creds.login,
      ...this.parseTokenPayload(payload, creds),
    };
    await this.saveCredentials(this.path(id), next);
    return next;
  }

  async beginAuth(input: {
    connectionId: string;
    returnUrl: string;
    state: string;
  }): Promise<AuthStart> {
    if (this.clientSecret) {
      this.path(input.connectionId);
      const clientId = this.requireClientId();
      const authorize = new URL("/login/oauth/authorize", this.webOrigin);
      authorize.searchParams.set("client_id", clientId);
      authorize.searchParams.set("redirect_uri", input.returnUrl);
      authorize.searchParams.set("state", input.state);
      return { mode: "oauth", authorizeUrl: authorize.href };
    }
    return { mode: "device", ...(await this.beginDeviceAuth(input.connectionId)) };
  }

  async completeWebAuth(input: {
    connectionId: string;
    code: string;
    returnUrl: string;
  }): Promise<{ account: string; installUrl: string }> {
    const dir = this.path(input.connectionId);
    if (!this.clientSecret) throw new Error("GitHub web OAuth is not configured");
    const payload = await this.oauthPost("/login/oauth/access_token", {
      client_id: this.requireClientId(),
      client_secret: this.clientSecret,
      code: input.code,
      redirect_uri: input.returnUrl,
    });
    if (typeof payload?.error === "string") {
      throw new Error("GitHub sign-in failed; start again");
    }
    const tokenFields = this.parseTokenPayload(payload);
    const user = (await this.clientWithToken(tokenFields.accessToken).json("/user")) as {
      id?: unknown;
      login?: unknown;
    };
    if (!Number.isSafeInteger(user.id) || typeof user.login !== "string" || !user.login) {
      throw new Error("Invalid GitHub user profile");
    }
    const creds: StoredCredentials = {
      kind: "github_app",
      userId: user.id as number,
      login: user.login,
      ...tokenFields,
    };
    await this.saveCredentials(dir, creds);
    return { account: creds.login, installUrl: this.installUrl() };
  }

  async beginDeviceAuth(connectionId: string): Promise<DeviceAuthStart> {
    this.path(connectionId);
    const clientId = this.requireClientId();
    const now = Date.now();
    for (const [key, flow] of this.flows) if (flow.expiresAt <= now) this.flows.delete(key);
    if (this.flows.size >= 64) throw new Error("Too many pending GitHub sign-ins");
    const payload = await this.oauthPost("/login/device/code", { client_id: clientId });
    if (
      typeof payload?.device_code !== "string" ||
      !payload.device_code ||
      typeof payload?.user_code !== "string" ||
      !payload.user_code ||
      typeof payload?.verification_uri !== "string" ||
      typeof payload?.expires_in !== "number" ||
      payload.expires_in <= 0
    ) {
      throw new Error("Invalid GitHub device authorization response");
    }
    let verification: URL;
    try {
      verification = new URL(payload.verification_uri);
    } catch {
      throw new Error("Invalid GitHub verification URL");
    }
    if (verification.protocol !== "https:" || verification.host.toLowerCase() !== this.authority) {
      throw new Error("Invalid GitHub verification URL");
    }
    const interval =
      typeof payload.interval === "number" && payload.interval >= 1
        ? Math.min(60, Math.ceil(payload.interval))
        : 5;
    const expiresAt = now + payload.expires_in * 1000;
    this.flows.set(connectionId, {
      deviceCode: payload.device_code,
      expiresAt,
      interval,
    });
    return {
      userCode: payload.user_code,
      verificationUri: verification.href,
      expiresAt: new Date(expiresAt).toISOString(),
      interval,
    };
  }

  async pollDeviceAuth(connectionId: string): Promise<DeviceAuthPoll> {
    const dir = this.path(connectionId);
    const flow = this.flows.get(connectionId);
    if (!flow || flow.expiresAt <= Date.now()) {
      this.flows.delete(connectionId);
      throw new Error("GitHub sign-in expired; start again");
    }
    const payload = await this.oauthPost("/login/oauth/access_token", {
      client_id: this.requireClientId(),
      device_code: flow.deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    if (payload?.error === "authorization_pending") return { status: "pending" };
    if (payload?.error === "slow_down") {
      const nextInterval =
        typeof payload.interval === "number" && payload.interval >= 1
          ? Math.min(60, Math.ceil(payload.interval))
          : Math.min(60, flow.interval + 5);
      flow.interval = nextInterval;
      return { status: "pending", interval: nextInterval };
    }
    if (typeof payload?.error === "string") {
      this.flows.delete(connectionId);
      if (payload.error === "access_denied") throw new Error("GitHub sign-in was cancelled");
      throw new Error("GitHub sign-in expired; start again");
    }
    const tokenFields = this.parseTokenPayload(payload);
    const user = (await this.clientWithToken(tokenFields.accessToken).json("/user")) as {
      id?: unknown;
      login?: unknown;
    };
    if (!Number.isSafeInteger(user.id) || typeof user.login !== "string" || !user.login) {
      throw new Error("Invalid GitHub user profile");
    }
    const creds: StoredCredentials = {
      kind: "github_app",
      userId: user.id as number,
      login: user.login,
      ...tokenFields,
    };
    await this.saveCredentials(dir, creds);
    this.flows.delete(connectionId);
    return {
      status: "complete",
      account: creds.login,
      installUrl: this.installUrl(),
    };
  }

  async connectPat(
    connectionId: string,
    rawToken: string,
  ): Promise<{ account: string; manageUrl?: string }> {
    const dir = this.path(connectionId);
    const token = typeof rawToken === "string" ? rawToken.trim() : "";
    if (
      token.length < 10 ||
      token.length > 512 ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: Reject whitespace and control bytes in credentials.
      /[\s\x00-\x1f\x7f]/.test(token)
    ) {
      throw new Error("Invalid GitHub personal access token");
    }
    let user: { id?: unknown; login?: unknown };
    try {
      user = await this.clientWithToken(token).json("/user");
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 401) {
        throw new Error("Invalid GitHub personal access token");
      }
      const message = redactSecrets(error instanceof Error ? error.message : String(error))
        .split(token)
        .join("[redacted]");
      throw new Error(message || "Could not verify GitHub personal access token");
    }
    if (!Number.isSafeInteger(user?.id) || typeof user.login !== "string" || !user.login) {
      throw new Error("Invalid GitHub user profile");
    }
    const creds: StoredCredentials = {
      kind: "pat",
      userId: user.id as number,
      login: user.login,
      accessToken: token,
      accessTokenExpiresAt: null,
      refreshToken: null,
      refreshTokenExpiresAt: null,
    };
    await this.saveCredentials(dir, creds);
    return { account: creds.login, manageUrl: this.patManageUrl };
  }

  async listAvailable(connectionId: string): Promise<CatalogAvailableInventory> {
    const { client, creds } = await this.clientFor(connectionId);
    const ownersByKey = new Map<string, CatalogAvailableOwner>();
    const addOwner = (login: string, type: CatalogAvailableOwner["type"]) => {
      if (!login) return;
      const key = login.toLowerCase();
      if (!ownersByKey.has(key)) ownersByKey.set(key, { login, type });
    };
    addOwner(creds.login, "personal");

    // 1. User organizations (fine-grained PATs may return 403 on /user/orgs; still continue).
    try {
      const visited = new Set<string>();
      let url: string | null = "/user/orgs?per_page=100";
      while (url) {
        if (visited.has(url) || visited.size >= 101) throw new Error("Invalid GitHub pagination");
        visited.add(url);
        const response = await client.rest(url);
        const body = await response.json();
        if (!Array.isArray(body)) throw new Error("Invalid GitHub organization list");
        for (const org of body as Array<{ login?: unknown }>) {
          if (typeof org?.login === "string" && org.login) {
            addOwner(org.login, "organization");
          }
        }
        url = nextLink(response.headers.get("link"), this.apiOrigin);
      }
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 403) {
        // Fine-grained PAT without org-read permission: derive orgs from accessible repos.
      } else {
        throw error;
      }
    }

    // 2. Accessible repositories up to MAX_AVAILABLE_REPOSITORIES (10,000).
    const repositories: CatalogRepository[] = [];
    const seenIds = new Set<string>();
    const visited = new Set<string>();
    let url: string | null =
      "/user/repos?per_page=100&affiliation=owner,collaborator,organization_member";
    while (url && repositories.length < MAX_AVAILABLE_REPOSITORIES) {
      if (visited.has(url) || visited.size >= 200) throw new Error("Invalid GitHub pagination");
      visited.add(url);
      const response = await client.rest(url);
      const body = await response.json();
      if (!Array.isArray(body)) throw new Error("Invalid GitHub repository list");
      for (const raw of body as any[]) {
        if (repositories.length >= MAX_AVAILABLE_REPOSITORIES) break;
        const parsed = this.parseCatalogRepo(raw);
        if (seenIds.has(parsed.externalId)) continue;
        seenIds.add(parsed.externalId);
        repositories.push(parsed);
        const ownerType =
          raw?.owner?.type === "Organization"
            ? "organization"
            : parsed.owner.toLowerCase() === creds.login.toLowerCase()
              ? "personal"
              : "personal";
        addOwner(parsed.owner, ownerType);
      }
      if (repositories.length >= MAX_AVAILABLE_REPOSITORIES) break;
      url = nextLink(response.headers.get("link"), this.apiOrigin);
    }

    const personalKey = creds.login.toLowerCase();
    const owners = [...ownersByKey.values()].sort((a, b) => {
      if (a.login.toLowerCase() === personalKey) return -1;
      if (b.login.toLowerCase() === personalKey) return 1;
      return a.login.localeCompare(b.login);
    });

    return { account: creds.login, owners, repositories };
  }

  private async listUserInstallations(client: GitHubApiClient): Promise<Installation[]> {
    const all: Installation[] = [];
    const seen = new Set<number>();
    const visited = new Set<string>();
    let total: number | undefined;
    let url: string | null = "/user/installations?per_page=100";
    while (url) {
      if (visited.has(url) || visited.size >= 1001) throw new Error("Invalid GitHub pagination");
      visited.add(url);
      const response = await client.rest(url);
      const body = (await response.json()) as {
        total_count?: unknown;
        installations?: unknown;
      };
      if (
        !Number.isSafeInteger(body.total_count) ||
        (body.total_count as number) < 0 ||
        !Array.isArray(body.installations)
      ) {
        throw new Error("Invalid GitHub installation inventory");
      }
      if (total === undefined) total = body.total_count as number;
      else if (total !== body.total_count) {
        throw new Error("Incomplete GitHub installation inventory");
      }
      for (const item of body.installations as Installation[]) {
        if (!Number.isSafeInteger(item?.id) || seen.has(item.id)) {
          throw new Error("Invalid GitHub installation inventory");
        }
        seen.add(item.id);
        all.push(item);
      }
      if (all.length > 10_000) throw new Error("GitHub installation inventory too large");
      url = nextLink(response.headers.get("link"), this.apiOrigin);
    }
    if (total !== undefined && all.length !== total) {
      throw new Error("Incomplete GitHub installation inventory");
    }
    return all;
  }

  private manageUrlFor(installations: Installation[]): string {
    if (installations.length === 1 && typeof installations[0]?.html_url === "string") {
      try {
        const parsed = new URL(installations[0].html_url);
        if (parsed.protocol === "https:" && parsed.host.toLowerCase() === this.authority)
          return parsed.href;
      } catch {
        // Fall through to app installation URL.
      }
    }
    return this.installUrl();
  }

  private async listPatRepositories(
    client: GitHubApiClient,
    creds: StoredCredentials,
    selection?: CatalogSelection | null,
  ): Promise<{ state: "ready"; repositories: CatalogRepository[]; manageUrl: string }> {
    const owners = selection?.owners ?? [];
    const selectedRepos = selection?.repositories ?? [];
    if (owners.length === 0 && selectedRepos.length === 0) {
      return { state: "ready", repositories: [], manageUrl: PAT_MANAGE_URL };
    }

    const repositories: CatalogRepository[] = [];
    const seenIds = new Set<string>();
    const addRepo = (raw: any) => {
      const parsed = this.parseCatalogRepo(raw);
      if (seenIds.has(parsed.externalId)) return;
      seenIds.add(parsed.externalId);
      repositories.push(parsed);
      if (repositories.length > MAX_CATALOG_REPOSITORIES) {
        throw new Error("Incomplete GitHub repository inventory");
      }
    };

    const paginateArray = async (initialUrl: string, ownerFilter?: string) => {
      const visited = new Set<string>();
      let url: string | null = initialUrl;
      while (url) {
        if (visited.has(url) || visited.size >= 1001) {
          throw new Error("Invalid GitHub pagination");
        }
        visited.add(url);
        const response = await client.rest(url);
        const body = await response.json();
        if (!Array.isArray(body)) throw new Error("Incomplete GitHub repository inventory");
        for (const raw of body as any[]) {
          if (
            ownerFilter &&
            String(raw?.owner?.login ?? "").toLowerCase() !== ownerFilter.toLowerCase()
          ) {
            continue;
          }
          addRepo(raw);
        }
        url = nextLink(response.headers.get("link"), this.apiOrigin);
      }
    };

    const seenOwners = new Set<string>();
    for (const owner of owners) {
      const key = owner.toLowerCase();
      if (!owner || seenOwners.has(key)) continue;
      seenOwners.add(key);
      if (key === creds.login.toLowerCase()) {
        await paginateArray("/user/repos?per_page=100&affiliation=owner", owner);
      } else {
        try {
          await paginateArray(`/orgs/${encodeURIComponent(owner)}/repos?per_page=100`);
        } catch (error) {
          if (error instanceof GitHubApiError && error.status === 404) {
            await paginateArray(`/users/${encodeURIComponent(owner)}/repos?per_page=100`, owner);
          } else {
            throw error;
          }
        }
      }
    }

    const seenExplicit = new Set<string>();
    for (const fullName of selectedRepos) {
      const parsedName = GitHubRepository.safeParse(fullName);
      if (!parsedName.success) continue;
      const key = parsedName.data.toLowerCase();
      if (seenExplicit.has(key)) continue;
      seenExplicit.add(key);
      const [owner, name] = parsedName.data.split("/");
      try {
        const raw = await client.json(
          `/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(name!)}`,
        );
        addRepo(raw);
      } catch (error) {
        if (error instanceof GitHubApiError && error.status === 404) {
          continue;
        }
        throw error;
      }
    }

    return { state: "ready", repositories, manageUrl: this.patManageUrl };
  }

  async listRepositories(
    id: string,
    selection?: CatalogSelection | null,
  ): Promise<
    | { state: "ready"; repositories: CatalogRepository[]; manageUrl: string }
    | { state: "pending" | "suspended" | "removed"; manageUrl?: string }
  > {
    const { client, creds } = await this.clientFor(id);
    if (creds.kind === "pat") {
      return this.listPatRepositories(client, creds, selection);
    }

    const installations = await this.listUserInstallations(client);
    const manageUrl = this.manageUrlFor(installations);
    if (installations.length === 0) {
      return { state: creds.everInstalled ? "removed" : "pending", manageUrl };
    }
    if (!creds.everInstalled) {
      await this.saveCredentials(this.path(id), { ...creds, everInstalled: true });
    }
    const active = installations.filter((inst) => !inst.suspended_at);
    if (active.length === 0) return { state: "suspended", manageUrl };

    const repositories: CatalogRepository[] = [];
    const ids = new Set<string>();
    for (const inst of active) {
      const visited = new Set<string>();
      let total: number | undefined;
      let countForInst = 0;
      let url: string | null = `/user/installations/${inst.id}/repositories?per_page=100`;
      while (url) {
        if (visited.has(url) || visited.size >= 100_001) {
          throw new Error("Invalid GitHub pagination");
        }
        visited.add(url);
        const response = await client.rest(url);
        const body = (await response.json()) as {
          total_count?: unknown;
          repositories?: unknown;
        };
        if (
          !Number.isSafeInteger(body.total_count) ||
          (body.total_count as number) < 0 ||
          !Array.isArray(body.repositories)
        ) {
          throw new Error("Incomplete GitHub repository inventory");
        }
        if (total === undefined) total = body.total_count as number;
        else if (total !== body.total_count) {
          throw new Error("Incomplete GitHub repository inventory");
        }
        for (const raw of body.repositories as any[]) {
          const parsed = this.parseCatalogRepo(raw);
          countForInst++;
          if (ids.has(parsed.externalId)) continue;
          ids.add(parsed.externalId);
          repositories.push(parsed);
          if (repositories.length > MAX_CATALOG_REPOSITORIES) {
            throw new Error("Incomplete GitHub repository inventory");
          }
        }
        url = nextLink(response.headers.get("link"), this.apiOrigin);
      }
      if (total !== undefined && total !== countForInst) {
        throw new Error("Incomplete GitHub repository inventory");
      }
    }
    return { state: "ready", repositories, manageUrl };
  }

  private async fetchRepoIdFollowingRedirects(
    token: string,
    owner: string,
    name: string,
  ): Promise<string | null> {
    let url = new URL(
      `${this.restPrefix}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
      this.apiOrigin,
    );
    for (let redirects = 0; redirects < 5; redirects++) {
      let response: Response;
      try {
        response = await this.request(url, {
          redirect: "manual",
          headers: {
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            Authorization: `Bearer ${token}`,
          },
        });
      } catch {
        throw new Error("GitHub API unavailable");
      }
      if (response.status === 401) throw new Error(RECONNECT_MESSAGE);
      if (response.status === 404) return null;
      if ([301, 302, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        if (!location) throw new Error("Invalid GitHub repository redirect");
        url = new URL(location, url);
        if (url.origin !== this.apiOrigin) {
          throw new Error("Invalid GitHub repository redirect");
        }
        continue;
      }
      if (!response.ok) throw new Error(`GitHub API failed (${response.status})`);
      const repo = (await response.json()) as { id?: unknown };
      if (!Number.isSafeInteger(repo.id)) throw new Error("Invalid GitHub repository");
      return String(repo.id);
    }
    throw new Error("Too many GitHub repository redirects");
  }

  async resolveRemote(id: string, identity: string): Promise<string | null> {
    const parsed = parseRepoIdentity(identity);
    if (!parsed || parsed.authority !== this.authority) return null;
    const [owner, name] = parsed.repository.split("/");
    const match = [identity, owner!, name!] as const;
    const creds = await this.ensureCredentials(id);
    if (creds.kind === "pat") {
      return this.fetchRepoIdFollowingRedirects(creds.accessToken, match[1]!, match[2]!);
    }
    const result = await this.listRepositories(id);
    if (result.state !== "ready") throw new Error("GitHub installation unavailable");
    const found = result.repositories.find(
      (repo) => repo.webUrl.toLowerCase() === identity.toLowerCase(),
    );
    if (found) return found.externalId;
    const externalId = await this.fetchRepoIdFollowingRedirects(
      creds.accessToken,
      match[1]!,
      match[2]!,
    );
    if (!externalId) return null;
    return result.repositories.some((item) => item.externalId === externalId) ? externalId : null;
  }

  async issueCloneGrant(
    id: string,
    repository: CatalogRepository,
  ): Promise<{ token: string; expiresAt: string }> {
    if (
      repository.authority !== this.authority ||
      !/^[1-9][0-9]*$/.test(repository.externalId) ||
      !Number.isSafeInteger(Number(repository.externalId))
    ) {
      throw new Error("GitHub installation unavailable");
    }
    const creds = await this.ensureCredentials(id);
    if (creds.kind === "pat") {
      const verifiedId = await this.fetchRepoIdFollowingRedirects(
        creds.accessToken,
        repository.owner,
        repository.name,
      );
      if (verifiedId !== repository.externalId) {
        throw new Error("GitHub installation unavailable");
      }
      return {
        token: creds.accessToken,
        expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      };
    }
    const result = await this.listRepositories(id);
    if (
      result.state !== "ready" ||
      !result.repositories.some((repo) => repo.externalId === repository.externalId)
    ) {
      throw new Error("GitHub installation unavailable");
    }
    const refreshed = await this.ensureCredentials(id);
    const expiresAt =
      refreshed.accessTokenExpiresAt ?? new Date(Date.now() + 60 * 60_000).toISOString();
    return { token: refreshed.accessToken, expiresAt };
  }

  async releaseGrant(_token: string): Promise<void> {
    // User OAuth tokens and PATs are reused across refreshes; do not revoke after a single clone.
  }

  async disconnect(id: string): Promise<void> {
    this.flows.delete(id);
    await rm(this.path(id), { recursive: true, force: true });
  }

  async prView(id: string, input: DirectPrViewInput): Promise<GitHubViewResult> {
    let client: GitHubApiClient;
    try {
      ({ client } = await this.clientFor(id));
    } catch (error) {
      if (error instanceof Error && error.message === RECONNECT_MESSAGE) {
        const repository = GitHubRepository.safeParse(input.repository).success
          ? input.repository
          : null;
        const headRepository =
          input.headRepository && GitHubRepository.safeParse(input.headRepository).success
            ? input.headRepository
            : repository;
        const branch =
          typeof input.branch === "string" && input.branch && input.branch.length <= 255
            ? input.branch
            : null;
        return GitHubViewResult.parse({
          github: { available: false, reason: RECONNECT_MESSAGE },
          snapshot: {
            repository,
            headRepository,
            branch,
            fetchedAt: null,
            attemptedAt: new Date().toISOString(),
            status: "unavailable",
            reason: RECONNECT_MESSAGE,
            pullRequest: null,
            checks: [],
            checksComplete: false,
            threads: [],
            threadsComplete: false,
            truncated: false,
          },
        });
      }
      throw error;
    }
    return viewPullRequest(client, input);
  }

  async prFailedLogs(id: string, input: DirectPrLogsInput): Promise<GitHubLogs> {
    let client: GitHubApiClient;
    try {
      ({ client } = await this.clientFor(id));
    } catch (error) {
      if (error instanceof Error && error.message === RECONNECT_MESSAGE) {
        return GitHubLogs.parse({
          github: { available: false, reason: RECONNECT_MESSAGE },
          repository: GitHubRepository.parse(input.repository),
          number: input.number,
          headOid: GitHubSha.parse(input.expectedHeadOid.toLowerCase()),
          fetchedAt: new Date().toISOString(),
          status: "unavailable",
          reason: RECONNECT_MESSAGE,
          jobs: [],
          complete: false,
          truncated: false,
          omittedJobs: null,
        });
      }
      throw error;
    }
    return failedPullRequestLogs(client, input);
  }

  async prMerge(id: string, input: DirectPrMergeInput): Promise<GitHubMergeResult> {
    const { client } = await this.clientFor(id);
    return mergePullRequest(client, input);
  }

  async repoIssuesPage(id: string, input: RepoIssuesPageRequest): Promise<RepoIssuesPageResult> {
    const { client } = await this.clientFor(id);
    return repoIssuesPage(client, input);
  }

  async repoIssue(id: string, input: RepoIssueRequest): Promise<RepoIssueResult> {
    const { client } = await this.clientFor(id);
    return repoIssue(client, input);
  }

  async describeIssue(id: string, input: IssueDescriptionRequest): Promise<IssueDescriptionResult> {
    const { client } = await this.clientFor(id);
    return describeIssue(client, input);
  }

  async syncIssues(id: string, input: IssueHostSyncRequest): Promise<IssueSyncResult> {
    const { client, creds } = await this.clientFor(id);
    try {
      return await syncIssues(client, input);
    } catch (error) {
      // No app permission reaches a personal account's Projects board, so the usual
      // "accept the updated permissions" hint would send the user in circles.
      if (
        creds.kind !== "pat" &&
        input.board &&
        error instanceof GitHubApiError &&
        error.status === 403 &&
        (await this.isPersonalAccount(client, input.owner, creds.login))
      ) {
        throw new GitHubApiError(PERSONAL_BOARD_MESSAGE, 403, {
          responseMessage: error.responseMessage,
        });
      }
      throw error;
    }
  }

  private async isPersonalAccount(
    client: GitHubApiClient,
    owner: string,
    login: string,
  ): Promise<boolean> {
    if (owner.toLowerCase() === login.toLowerCase()) return true;
    try {
      const account = await client.json<{ type?: string }>(`/users/${encodeURIComponent(owner)}`);
      return account?.type === "User";
    } catch {
      return false;
    }
  }

  async setIssueStatus(
    id: string,
    input: IssueHostSetStatusRequest,
  ): Promise<IssueSetStatusResult> {
    const { client } = await this.clientFor(id);
    return setIssueStatus(client, input);
  }

  async createLinkedBranch(
    id: string,
    input: DirectCreateLinkedBranchInput,
  ): Promise<{ branch: string }> {
    const { client } = await this.clientFor(id);
    return createLinkedBranch(client, input);
  }

  async createPullRequest(
    id: string,
    input: DirectCreatePullRequestInput,
  ): Promise<CreatedPullRequest> {
    const { client } = await this.clientFor(id);
    return createPullRequest(client, input);
  }

  async commitChecks(id: string, input: DirectCommitChecksInput): Promise<CommitChecks> {
    const { client } = await this.clientFor(id);
    return commitChecks(client, input);
  }

  async branchHeads(id: string, input: DirectBranchHeadsInput): Promise<BranchHeads> {
    const { client } = await this.clientFor(id);
    return branchHeads(client, input);
  }

  async myOpenPullRequests(id: string, input: { repository: string }): Promise<OpenPullRequests> {
    const { client } = await this.clientFor(id);
    return myOpenPullRequests(client, input);
  }

  async retargetPullRequest(
    id: string,
    input: DirectRetargetPullRequestInput,
  ): Promise<{ base: string }> {
    const { client } = await this.clientFor(id);
    return retargetPullRequest(client, input);
  }
}
