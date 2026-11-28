import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AuthStart,
  DeviceAuthPoll,
  DeviceAuthStart,
  RepositoryProvider,
} from "@switchyard/coordinator";
import type { CatalogRepository } from "@switchyard/protocol";

export const DEFAULT_GITHUB_APP_CLIENT_ID = "Iv23lim0IgWf12rjO2B2";
export const DEFAULT_GITHUB_APP_SLUG = "switchyard-pi";
export const RECONNECT_MESSAGE = "Reconnect provider: GitHub credentials are missing or invalid";

type StoredCredentials = {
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
  clientId?: string;
  clientSecret?: string;
  appSlug?: string;
  request?: typeof fetch;
}

/** GitHub Device Flow credentials and all GitHub traffic stay in the catalog worker. */
export class GitHubApp implements RepositoryProvider {
  readonly authority = "github.com";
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
    this.clientId = (
      resolved.clientId ??
      process.env.SWITCHYARD_GITHUB_APP_CLIENT_ID ??
      DEFAULT_GITHUB_APP_CLIENT_ID
    ).trim();
    this.clientSecret = (
      resolved.clientSecret ??
      process.env.SWITCHYARD_GITHUB_APP_CLIENT_SECRET ??
      ""
    ).trim();
    this.appSlug = (
      resolved.appSlug ??
      process.env.SWITCHYARD_GITHUB_APP_SLUG ??
      DEFAULT_GITHUB_APP_SLUG
    ).trim();
    this.request = resolved.request ?? fetch;
  }

  private installUrl(): string {
    return `https://github.com/apps/${encodeURIComponent(this.appSlug || DEFAULT_GITHUB_APP_SLUG)}/installations/new`;
  }

  private requireClientId(): string {
    if (!this.clientId) {
      throw new Error(
        "GitHub App Client ID is not configured (set SWITCHYARD_GITHUB_APP_CLIENT_ID)",
      );
    }
    return this.clientId;
  }

  private path(id: string): string {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error("Invalid connection ID");
    return join(this.dataDir, "catalog-secrets", id);
  }

  private async oauthPost(path: string, params: Record<string, string>): Promise<any> {
    const url = new URL(path, "https://github.com");
    if (url.origin !== "https://github.com") throw new Error("Invalid GitHub OAuth URL");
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

  private async api(path: string, token: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(path, "https://api.github.com");
    if (url.origin !== "https://api.github.com") throw new Error("Invalid GitHub API URL");
    let response: Response;
    try {
      response = await this.request(url, {
        ...init,
        redirect: "error",
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          Authorization: `Bearer ${token}`,
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
      });
    } catch {
      throw new Error("GitHub API unavailable");
    }
    if (response.status === 401) throw new Error(RECONNECT_MESSAGE);
    if (!response.ok) {
      const retry =
        response.headers.get("retry-after") ?? response.headers.get("x-ratelimit-reset");
      throw new Error(
        `GitHub API failed (${response.status})${retry && /^\d{1,12}$/.test(retry) ? `; retry: ${retry}` : ""}`,
      );
    }
    return response;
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
      ) as StoredCredentials;
      if (
        !Number.isSafeInteger(value.userId) ||
        typeof value.login !== "string" ||
        !value.login ||
        typeof value.accessToken !== "string" ||
        !value.accessToken
      ) {
        throw new Error();
      }
      return value;
    } catch {
      throw new Error(RECONNECT_MESSAGE);
    }
  }

  private parseTokenPayload(
    payload: any,
    existing?: Pick<StoredCredentials, "userId" | "login" | "everInstalled">,
  ): Omit<StoredCredentials, "userId" | "login"> {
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
    if (!creds.accessTokenExpiresAt) return creds;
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
      const authorize = new URL("https://github.com/login/oauth/authorize");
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
    const userRes = await this.api("/user", tokenFields.accessToken);
    const user = (await userRes.json()) as { id?: unknown; login?: unknown };
    if (!Number.isSafeInteger(user.id) || typeof user.login !== "string" || !user.login) {
      throw new Error("Invalid GitHub user profile");
    }
    const creds: StoredCredentials = {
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
    if (verification.protocol !== "https:" || verification.host !== "github.com") {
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
    const userRes = await this.api("/user", tokenFields.accessToken);
    const user = (await userRes.json()) as { id?: unknown; login?: unknown };
    if (!Number.isSafeInteger(user.id) || typeof user.login !== "string" || !user.login) {
      throw new Error("Invalid GitHub user profile");
    }
    const creds: StoredCredentials = {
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

  private nextLink(link: string | null): string | null {
    if (!link) return null;
    const entry = link.split(",").find((part) => /;\s*rel="?next"?/.test(part));
    if (!entry) return null;
    const match = /^\s*<([^>]+)>/.exec(entry);
    if (!match) throw new Error("Invalid GitHub pagination");
    const url = new URL(match[1]!);
    if (url.origin !== "https://api.github.com") {
      throw new Error("Invalid GitHub pagination origin");
    }
    return url.href;
  }

  private async listUserInstallations(token: string): Promise<Installation[]> {
    const all: Installation[] = [];
    const seen = new Set<number>();
    const visited = new Set<string>();
    let total: number | undefined;
    let url: string | null = "https://api.github.com/user/installations?per_page=100";
    while (url) {
      if (visited.has(url) || visited.size >= 1001) throw new Error("Invalid GitHub pagination");
      visited.add(url);
      const response = await this.api(url, token);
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
      url = this.nextLink(response.headers.get("link"));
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
        if (parsed.protocol === "https:" && parsed.host === "github.com") return parsed.href;
      } catch {
        // Fall through to app installation URL.
      }
    }
    return this.installUrl();
  }

  async listRepositories(
    id: string,
  ): Promise<
    | { state: "ready"; repositories: CatalogRepository[]; manageUrl: string }
    | { state: "pending" | "suspended" | "removed"; manageUrl?: string }
  > {
    const creds = await this.ensureCredentials(id);
    const installations = await this.listUserInstallations(creds.accessToken);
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
      let url: string | null =
        `https://api.github.com/user/installations/${inst.id}/repositories?per_page=100`;
      while (url) {
        if (visited.has(url) || visited.size >= 100_001) {
          throw new Error("Invalid GitHub pagination");
        }
        visited.add(url);
        const response = await this.api(url, creds.accessToken);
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
        for (const repo of body.repositories as any[]) {
          const externalId = Number.isSafeInteger(repo?.id) ? String(repo.id) : "";
          const owner = typeof repo?.owner?.login === "string" ? repo.owner.login : "";
          const name = typeof repo?.name === "string" ? repo.name : "";
          const fullName = `${owner}/${name}`;
          if (
            !externalId ||
            !owner ||
            !name ||
            repo.full_name?.toLowerCase() !== fullName.toLowerCase() ||
            repo.html_url?.toLowerCase() !== `https://github.com/${fullName}`.toLowerCase()
          ) {
            throw new Error("Invalid GitHub repository");
          }
          countForInst++;
          if (ids.has(externalId)) continue;
          ids.add(externalId);
          const webUrl = `https://github.com/${fullName}`;
          repositories.push({
            authority: this.authority,
            externalId,
            owner,
            name,
            webUrl,
            cloneUrl: `${webUrl}.git`,
            defaultBranch:
              typeof repo.default_branch === "string" && repo.default_branch
                ? repo.default_branch
                : null,
          });
          if (repositories.length > 100_000) {
            throw new Error("Incomplete GitHub repository inventory");
          }
        }
        url = this.nextLink(response.headers.get("link"));
      }
      if (total !== undefined && total !== countForInst) {
        throw new Error("Incomplete GitHub repository inventory");
      }
    }
    return { state: "ready", repositories, manageUrl };
  }

  async resolveRemote(id: string, identity: string): Promise<string | null> {
    const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/i.exec(identity);
    if (!match) return null;
    const result = await this.listRepositories(id);
    if (result.state !== "ready") throw new Error("GitHub installation unavailable");
    const found = result.repositories.find(
      (repo) => repo.webUrl.toLowerCase() === identity.toLowerCase(),
    );
    if (found) return found.externalId;
    const creds = await this.ensureCredentials(id);
    let url = new URL(
      `/repos/${encodeURIComponent(match[1]!)}/${encodeURIComponent(match[2]!)}`,
      "https://api.github.com",
    );
    for (let redirects = 0; redirects < 5; redirects++) {
      let response: Response;
      try {
        response = await this.request(url, {
          redirect: "manual",
          headers: {
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            Authorization: `Bearer ${creds.accessToken}`,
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
        if (url.origin !== "https://api.github.com") {
          throw new Error("Invalid GitHub repository redirect");
        }
        continue;
      }
      if (!response.ok) throw new Error(`GitHub API failed (${response.status})`);
      const repo = (await response.json()) as { id?: unknown };
      if (!Number.isSafeInteger(repo.id)) throw new Error("Invalid GitHub repository");
      const externalId = String(repo.id);
      return result.repositories.some((item) => item.externalId === externalId) ? externalId : null;
    }
    throw new Error("Too many GitHub repository redirects");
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
    const result = await this.listRepositories(id);
    if (
      result.state !== "ready" ||
      !result.repositories.some((repo) => repo.externalId === repository.externalId)
    ) {
      throw new Error("GitHub installation unavailable");
    }
    const creds = await this.ensureCredentials(id);
    const expiresAt =
      creds.accessTokenExpiresAt ?? new Date(Date.now() + 60 * 60_000).toISOString();
    return { token: creds.accessToken, expiresAt };
  }

  async releaseGrant(_token: string): Promise<void> {
    // Device Flow user tokens are reused across refreshes; do not revoke after a single clone.
  }

  async disconnect(id: string): Promise<void> {
    this.flows.delete(id);
    await rm(this.path(id), { recursive: true, force: true });
  }
}
