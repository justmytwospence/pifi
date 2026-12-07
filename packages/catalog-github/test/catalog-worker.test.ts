// @module-tag slow
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitHubApp, PERSONAL_BOARD_MESSAGE } from "../src/github-app.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture(
  handler: (url: URL, init: RequestInit) => Response | Promise<Response>,
  clientId = "Iv23liTestClient",
) {
  const dir = await mkdtemp(join(tmpdir(), "pifi-catalog-"));
  dirs.push(dir);
  const app = new GitHubApp(dir, {
    clientId,
    appSlug: "pifi-test",
    request: (async (input, init) => handler(new URL(String(input)), init ?? {})) as typeof fetch,
  });
  return { dir, app };
}

const json = (value: unknown, headers?: Record<string, string>) =>
  new Response(JSON.stringify(value), { headers });

const deviceCode = {
  device_code: "secret-device-code",
  user_code: "ABCD-1234",
  verification_uri: "https://github.com/login/device",
  expires_in: 900,
  interval: 5,
};

const tokenPayload = {
  access_token: "ghu_initial_token",
  expires_in: 28800,
  refresh_token: "ghr_initial_refresh",
  refresh_token_expires_in: 15897600,
};

const repo = (id: number, owner = "alice") => ({
  id,
  owner: { login: owner },
  name: `repo${id}`,
  full_name: `${owner}/repo${id}`,
  html_url: `https://github.com/${owner}/repo${id}`,
  default_branch: "main",
});

describe("GitHub catalog worker (Web OAuth + Device Flow)", () => {
  it("uses web OAuth when clientSecret is configured and exchanges code for user token", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pifi-catalog-"));
    dirs.push(dir);
    const app = new GitHubApp(dir, {
      clientId: "Iv23liWeb",
      clientSecret: "sec_test_123",
      appSlug: "pifi-test",
      request: (async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/login/oauth/access_token") {
          const body = String(init?.body ?? "");
          expect(body).toContain("client_secret=sec_test_123");
          expect(body).toContain("code=oauth-code");
          return json(tokenPayload);
        }
        if (url.pathname === "/user") return json({ id: 7, login: "alice" });
        throw new Error(`unexpected ${url}`);
      }) as typeof fetch,
    });
    const started = await app.beginAuth({
      connectionId: "cat_web",
      returnUrl: "https://pifi.example/settings/projects/connect/callback",
      state: "st_123",
    });
    expect(started.mode).toBe("oauth");
    if (started.mode !== "oauth") throw new Error("expected oauth");
    const authUrl = new URL(started.authorizeUrl);
    expect(authUrl.origin + authUrl.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(authUrl.searchParams.get("client_id")).toBe("Iv23liWeb");
    expect(authUrl.searchParams.get("state")).toBe("st_123");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(
      "https://pifi.example/settings/projects/connect/callback",
    );
    const done = await app.completeWebAuth({
      connectionId: "cat_web",
      code: "oauth-code",
      returnUrl: "https://pifi.example/settings/projects/connect/callback",
    });
    expect(done).toEqual({
      account: "alice",
      installUrl: "https://github.com/apps/pifi-test/installations/new",
    });
  });

  it("completes Device Flow, stores tokens securely, and never persists device_code", async () => {
    let pollCount = 0;
    const { app, dir } = await fixture((url) => {
      if (url.pathname === "/login/device/code") return json(deviceCode);
      if (url.pathname === "/login/oauth/access_token") {
        pollCount++;
        return pollCount === 1 ? json({ error: "authorization_pending" }) : json(tokenPayload);
      }
      if (url.pathname === "/user") return json({ id: 7, login: "alice" });
      throw new Error(`unexpected ${url}`);
    });

    const started = await app.beginDeviceAuth("cat_123");
    expect(started).toMatchObject({
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
      interval: 5,
    });
    expect(JSON.stringify(started)).not.toContain("secret-device-code");

    expect(await app.pollDeviceAuth("cat_123")).toEqual({ status: "pending" });
    expect(await app.pollDeviceAuth("cat_123")).toEqual({
      status: "complete",
      account: "alice",
      installUrl: "https://github.com/apps/pifi-test/installations/new",
    });

    const file = join(dir, "catalog-secrets/cat_123/token.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, "catalog-secrets/cat_123"))).mode & 0o777).toBe(0o700);
    const saved = await readFile(file, "utf8");
    expect(saved).not.toContain("secret-device-code");
  });

  it("says a personal account's board needs a token, not new app permissions", async () => {
    let polls = 0;
    const { app } = await fixture((url) => {
      if (url.pathname === "/login/device/code") return json(deviceCode);
      if (url.pathname === "/login/oauth/access_token") {
        polls++;
        return polls === 1 ? json({ error: "authorization_pending" }) : json(tokenPayload);
      }
      if (url.pathname === "/user") return json({ id: 7, login: "alice" });
      if (url.pathname === "/users/bob") return json({ login: "bob", type: "User" });
      if (url.pathname === "/users/acme") return json({ login: "acme", type: "Organization" });
      if (url.pathname === "/graphql") {
        return json({
          data: null,
          errors: [{ type: "FORBIDDEN", message: "Resource not accessible by integration" }],
        });
      }
      throw new Error(`unexpected ${url}`);
    });
    await app.beginDeviceAuth("cat_1");
    await app.pollDeviceAuth("cat_1");
    await app.pollDeviceAuth("cat_1");
    const sync = (owner: string) =>
      app.syncIssues("cat_1", {
        owner,
        repositories: null,
        follow: "board",
        board: { projectNumber: 5, statusField: "Status" },
      });
    await expect(sync("alice")).rejects.toThrow(PERSONAL_BOARD_MESSAGE);
    await expect(sync("bob")).rejects.toThrow(PERSONAL_BOARD_MESSAGE);
    await expect(sync("acme")).rejects.toThrow("Accept the updated PiFi App permissions");
  });

  it("requires a configured Client ID and surfaces missing credentials as reconnect", async () => {
    const { app } = await fixture(() => json({}), "");
    await expect(app.beginDeviceAuth("cat_1")).rejects.toThrow("PIFI_GITHUB_APP_CLIENT_ID");
    await expect(app.listRepositories("cat_1")).rejects.toThrow("Reconnect provider");
  });

  it("lists repositories across personal and org installations with pagination and refreshes expired tokens", async () => {
    let refreshed = false;
    const { app } = await fixture((url, init) => {
      if (url.pathname === "/login/device/code") return json(deviceCode);
      if (url.pathname === "/login/oauth/access_token") {
        const body = String(init.body ?? "");
        if (body.includes("grant_type=refresh_token")) {
          refreshed = true;
          expect(body).not.toContain("client_secret");
          return json({
            access_token: "ghu_refreshed",
            expires_in: 28800,
            refresh_token: "ghr_rotated",
            refresh_token_expires_in: 15897600,
          });
        }
        return json({ ...tokenPayload, expires_in: 60 }); // forces refresh on next API call
      }
      if (url.pathname === "/user") return json({ id: 7, login: "alice" });
      if (url.pathname === "/user/installations") {
        return json({
          total_count: 2,
          installations: [
            { id: 10, html_url: "https://github.com/settings/installations/10" },
            { id: 20, html_url: "https://github.com/organizations/acme/settings/installations/20" },
          ],
        });
      }
      if (url.pathname === "/user/installations/10/repositories") {
        if (url.searchParams.get("page") === "2") {
          return json({ total_count: 2, repositories: [repo(2, "alice")] });
        }
        return json(
          { total_count: 2, repositories: [repo(1, "alice")] },
          {
            link: '<https://api.github.com/user/installations/10/repositories?page=2>; rel="next"',
          },
        );
      }
      if (url.pathname === "/user/installations/20/repositories") {
        return json({ total_count: 1, repositories: [repo(3, "acme")] });
      }
      throw new Error(`unexpected ${url}`);
    });

    await app.beginDeviceAuth("cat_multi");
    await app.pollDeviceAuth("cat_multi");
    const result = await app.listRepositories("cat_multi");
    expect(refreshed).toBe(true);
    expect(result.state).toBe("ready");
    if (result.state !== "ready") throw new Error("unexpected state");
    expect(result.repositories.map((r) => `${r.externalId}:${r.owner}/${r.name}`)).toEqual([
      "1:alice/repo1",
      "2:alice/repo2",
      "3:acme/repo3",
    ]);

    const grant = await app.issueCloneGrant("cat_multi", result.repositories[2]!);
    expect(grant.token).toBe("ghu_refreshed");
    await app.releaseGrant(grant.token); // must not revoke shared user token
  });

  it("distinguishes initial pending from verified removal after an installation disappears", async () => {
    let state: "pending" | "installed" | "removed" | "suspended" | "error" = "pending";
    const { app } = await fixture((url) => {
      if (url.pathname === "/login/device/code") return json(deviceCode);
      if (url.pathname === "/login/oauth/access_token") return json(tokenPayload);
      if (url.pathname === "/user") return json({ id: 7, login: "alice" });
      if (url.pathname === "/user/installations") {
        if (state === "error") return new Response(null, { status: 500 });
        if (state === "pending" || state === "removed") {
          return json({ total_count: 0, installations: [] });
        }
        return json({
          total_count: 1,
          installations: [
            { id: 10, suspended_at: state === "suspended" ? "2026-01-01T00:00:00Z" : null },
          ],
        });
      }
      if (url.pathname === "/user/installations/10/repositories") {
        return json({ total_count: 1, repositories: [repo(1)] });
      }
      throw new Error(`unexpected ${url}`);
    });

    await app.beginDeviceAuth("cat_state");
    await app.pollDeviceAuth("cat_state");
    expect((await app.listRepositories("cat_state")).state).toBe("pending");
    state = "installed";
    expect((await app.listRepositories("cat_state")).state).toBe("ready");
    state = "suspended";
    expect((await app.listRepositories("cat_state")).state).toBe("suspended");
    state = "error";
    await expect(app.listRepositories("cat_state")).rejects.toThrow("GitHub API failed");
    state = "removed";
    expect((await app.listRepositories("cat_state")).state).toBe("removed");
  });

  it("connects a PAT, redacts invalid tokens, lists available inventory, and filters by selection", async () => {
    const secretToken = "ghp_super_secret_pat_token_123456";
    const { app, dir } = await fixture((url, init) => {
      const auth = new Headers(init.headers).get("authorization");
      if (url.pathname === "/user") {
        if (auth === `Bearer ${secretToken}`) return json({ id: 42, login: "alice" });
        return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
      }
      if (url.pathname === "/user/orgs") {
        return json([{ login: "work-org" }, { login: "side-org" }]);
      }
      if (url.pathname === "/user/repos") {
        if (url.searchParams.get("affiliation") === "owner") {
          return json([repo(1, "alice"), repo(99, "someone-else")]);
        }
        return json([
          repo(1, "alice"),
          { ...repo(2, "work-org"), owner: { login: "work-org", type: "Organization" } },
          { ...repo(3, "side-org"), owner: { login: "side-org", type: "Organization" } },
        ]);
      }
      if (url.pathname === "/orgs/work-org/repos") {
        return json([repo(2, "work-org"), repo(4, "work-org")]);
      }
      if (url.pathname === "/repos/side-org/repo3") {
        return json(repo(3, "side-org"));
      }
      if (url.pathname === "/repos/side-org/missing") {
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }
      if (url.pathname === "/repos/work-org/repo2") {
        return json(repo(2, "work-org"));
      }
      throw new Error(`unexpected ${url}`);
    });

    const badToken = "ghp_invalid_secret_token_99999";
    let rejectedMessage = "";
    try {
      await app.connectPat("cat_bad", badToken);
    } catch (error) {
      rejectedMessage = error instanceof Error ? error.message : String(error);
    }
    expect(rejectedMessage).toContain("Invalid GitHub personal access token");
    expect(rejectedMessage).not.toContain(badToken);

    const connected = await app.connectPat("cat_pat", `  ${secretToken}  `);
    expect(connected).toEqual({
      account: "alice",
      manageUrl: "https://github.com/settings/tokens",
    });

    const saved = JSON.parse(
      await readFile(join(dir, "catalog-secrets/cat_pat/token.json"), "utf8"),
    );
    expect(saved.kind).toBe("pat");
    expect(saved.login).toBe("alice");

    const available = await app.listAvailable("cat_pat");
    expect(available.account).toBe("alice");
    expect(available.owners).toEqual([
      { login: "alice", type: "personal" },
      { login: "side-org", type: "organization" },
      { login: "work-org", type: "organization" },
    ]);
    expect(available.repositories.map((r) => `${r.externalId}:${r.owner}/${r.name}`)).toEqual([
      "1:alice/repo1",
      "2:work-org/repo2",
      "3:side-org/repo3",
    ]);

    // Empty selection imports nothing.
    const empty = await app.listRepositories("cat_pat", { owners: [], repositories: [] });
    expect(empty).toEqual({
      state: "ready",
      repositories: [],
      manageUrl: "https://github.com/settings/tokens",
    });

    // Owner + explicit repository selection deduplicates by repo ID and skips 404 explicit repos.
    const filtered = await app.listRepositories("cat_pat", {
      owners: ["alice", "work-org"],
      repositories: ["work-org/repo2", "side-org/repo3", "side-org/missing"],
    });
    expect(filtered.state).toBe("ready");
    if (filtered.state !== "ready") throw new Error("expected ready");
    expect(filtered.manageUrl).toBe("https://github.com/settings/tokens");
    expect(filtered.repositories.map((r) => `${r.externalId}:${r.owner}/${r.name}`)).toEqual([
      "1:alice/repo1",
      "2:work-org/repo2",
      "4:work-org/repo4",
      "3:side-org/repo3",
    ]);

    // Clone grant and remote resolution work for PAT connections without selection.
    expect(await app.resolveRemote("cat_pat", "https://github.com/work-org/repo2")).toBe("2");
    const grant = await app.issueCloneGrant("cat_pat", filtered.repositories[1]!);
    expect(grant.token).toBe(secretToken);
  });

  it("falls back gracefully when a fine-grained PAT receives 403 on /user/orgs", async () => {
    const { app } = await fixture((url) => {
      if (url.pathname === "/user") return json({ id: 7, login: "alice" });
      if (url.pathname === "/user/orgs") {
        return new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 });
      }
      if (url.pathname === "/user/repos") {
        return json([
          { ...repo(10, "fine-org"), owner: { login: "fine-org", type: "Organization" } },
        ]);
      }
      throw new Error(`unexpected ${url}`);
    });
    await app.connectPat("cat_fg", "github_pat_1234567890abcdef");
    const available = await app.listAvailable("cat_fg");
    expect(available.owners).toEqual([
      { login: "alice", type: "personal" },
      { login: "fine-org", type: "organization" },
    ]);
    expect(available.repositories).toHaveLength(1);
  });

  it("returns structured unavailable results from prView/prFailedLogs when credentials are missing", async () => {
    const { app } = await fixture(() => json({}));
    const view = await app.prView("cat_missing", { repository: "alice/repo1", branch: "feat" });
    expect(view.github.available).toBe(false);
    expect(view.snapshot.status).toBe("unavailable");
    expect(view.snapshot.reason).toContain("Reconnect provider");

    const logs = await app.prFailedLogs("cat_missing", {
      repository: "alice/repo1",
      number: 5,
      expectedHeadOid: "a".repeat(40),
    });
    expect(logs.github.available).toBe(false);
    expect(logs.status).toBe("unavailable");
  });

  it("routes PAT and catalog traffic to a configured GitHub Enterprise authority", async () => {
    const seen: string[] = [];
    const dir = await mkdtemp(join(tmpdir(), "pifi-catalog-ghe-"));
    dirs.push(dir);
    const app = new GitHubApp(dir, {
      authority: "github.corp.example",
      request: async (input) => {
        const url = new URL(String(input));
        seen.push(url.href);
        if (url.origin !== "https://github.corp.example") {
          throw new Error(`unexpected origin ${url.origin}`);
        }
        if (url.pathname === "/api/v3/user") return json({ id: 7, login: "octo" });
        if (url.pathname === "/api/v3/user/repos") {
          return json([
            {
              id: 501,
              owner: { login: "octo" },
              name: "internal",
              full_name: "octo/internal",
              html_url: "https://github.corp.example/octo/internal",
              default_branch: "main",
            },
          ]);
        }
        throw new Error(`unexpected ${url.href}`);
      },
    });
    const connected = await app.connectPat("cat_ghe", "ghp_1234567890abcdef");
    expect(connected).toEqual({
      account: "octo",
      manageUrl: "https://github.corp.example/settings/tokens",
    });
    const listed = await app.listRepositories("cat_ghe", { owners: ["octo"], repositories: [] });
    expect(listed.state).toBe("ready");
    if (listed.state === "ready") {
      expect(listed.manageUrl).toBe("https://github.corp.example/settings/tokens");
      expect(listed.repositories[0]).toMatchObject({
        authority: "github.corp.example",
        webUrl: "https://github.corp.example/octo/internal",
        cloneUrl: "https://github.corp.example/octo/internal.git",
      });
    }
    expect(seen.every((u) => u.startsWith("https://github.corp.example/api/v3/"))).toBe(true);
  });
});
