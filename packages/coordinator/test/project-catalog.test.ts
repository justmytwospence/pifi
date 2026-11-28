// @module-tag slow
import type { CatalogRepository } from "@switchyard/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { RepositoryProvider } from "../src/index.js";
import { getService } from "../src/services.js";
import { startCoordinator, type TestCoordinator } from "./helpers.js";

function repo(id: string, name: string, owner = "acme"): CatalogRepository {
  return {
    authority: "github.com",
    externalId: id,
    owner,
    name,
    webUrl: `https://github.com/${owner}/${name}`,
    cloneUrl: `https://github.com/${owner}/${name}.git`,
    defaultBranch: "main",
  };
}

let t: TestCoordinator | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

describe("project catalog", () => {
  async function setup() {
    const inventories = new Map<string, CatalogRepository[] | Error>();
    let nextAccount = "acme";
    const provider: RepositoryProvider = {
      authority: "github.com",
      async beginDeviceAuth() {
        return {
          userCode: "TEST-1234",
          verificationUri: "https://github.com/login/device",
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
          interval: 1,
        };
      },
      async pollDeviceAuth() {
        return {
          status: "complete",
          account: nextAccount,
          installUrl: "https://github.com/apps/test/installations/new",
        };
      },
      async connectPat(_id, token) {
        if (token === "bad-token-value") throw new Error("unauthorized");
        return { account: nextAccount };
      },
      async listAvailable(id) {
        const value = inventories.get(id);
        const repositories = Array.isArray(value) ? value : [];
        return {
          account: nextAccount,
          owners: [{ login: "acme", type: "organization" }],
          repositories,
        };
      },
      async listRepositories(id, selection) {
        const value = inventories.get(id);
        if (value instanceof Error) throw value;
        if (!value) return { state: "pending" };
        const filtered = selection
          ? value.filter(
              (r) =>
                selection.owners.some((o) => o.toLowerCase() === r.owner.toLowerCase()) ||
                selection.repositories.some(
                  (full) => full.toLowerCase() === `${r.owner}/${r.name}`.toLowerCase(),
                ),
            )
          : value;
        return {
          state: "ready",
          repositories: filtered,
          manageUrl: "https://github.com/settings/installations/1",
        };
      },
      async resolveRemote() {
        return null;
      },
      async issueCloneGrant() {
        throw new Error("not used");
      },
      async releaseGrant() {},
      async disconnect() {},
    };
    t = await startCoordinator({ repositoryProvider: provider });
    const catalog = getService(t.c.ctx, "catalog")!;
    const connect = async (account: string) => {
      nextAccount = account;
      const start = await catalog.begin("device");
      if (start.mode !== "device") throw new Error("expected device flow");
      const polled = await catalog.poll("device", start.flowId);
      if (polled.status !== "complete") throw new Error("expected completion");
      return polled.connection.id;
    };
    return { t, catalog, connect, inventories };
  }

  it("lists repositories with no hosts, preserves IDs and settings across rename, and does not reuse old slugs as IDs", async () => {
    const { t, catalog, connect, inventories } = await setup();
    const id = await connect("acme");
    inventories.set(id, [repo("1", "one")]);
    await catalog.refresh(id);
    const original = t.c.store.projects.list()[0]!;
    expect(original.catalog?.state).toBe("listed");
    expect(t.c.store.checkouts.list()).toEqual([]);
    t.c.store.putProject({ ...original, name: "Local name" });
    inventories.set(id, [repo("1", "renamed"), repo("2", "one")]);
    await catalog.refresh(id);
    expect(t.c.store.projects.require(original.id)).toMatchObject({
      name: "Local name",
      repoIdentity: "https://github.com/acme/renamed",
    });
    expect(t.c.store.projects.list().find((p) => p.catalog?.externalId === "2")?.id).not.toBe(
      original.id,
    );
  });

  it("keeps last-known membership on error, confirms absence twice, unions connections and reactivates the original ID", async () => {
    const { t, catalog, connect, inventories } = await setup();
    const a = await connect("one");
    const b = await connect("two");
    inventories.set(a, [repo("1", "one")]);
    inventories.set(b, [repo("1", "one")]);
    await catalog.refresh(a);
    await catalog.refresh(b);
    const p = t.c.store.projects.list()[0]!;
    await catalog.disconnect(b);
    inventories.set(a, []);
    await catalog.refresh(a);
    expect(t.c.store.projects.require(p.id).catalog?.state).toBe("listed");
    inventories.set(a, new Error("secret"));
    await catalog.refresh(a);
    expect(catalog.status().connections[0]).toMatchObject({ state: "stale" });
    expect(JSON.stringify(catalog.status())).not.toContain("secret");
    expect(t.c.store.projects.require(p.id).catalog?.state).toBe("listed");
    inventories.set(a, []);
    await catalog.refresh(a);
    expect(t.c.store.projects.require(p.id).catalog?.state).toBe("delisted");
    inventories.set(a, [repo("1", "one")]);
    await catalog.refresh(a);
    expect(t.c.store.projects.list()).toHaveLength(1);
    expect(t.c.store.projects.require(p.id).catalog?.state).toBe("listed");
  });

  it("does not silently choose between two legacy rows and adopts the chosen history in place", async () => {
    const { t, catalog, connect, inventories } = await setup();
    const id = await connect("acme");
    const stamp = t.c.store.nowIso();
    for (const n of ["prj_a", "prj_b"]) {
      t.c.store.putProject({
        id: n,
        name: n,
        repoIdentity: "https://github.com/ACME/ONE",
        catalog: { state: "legacy" },
        defaultProfileId: null,
        defaultHostId: null,
        maxConcurrentRuns: 7,
        automationEnabled: false,
        setupCommand: null,
        checks: [],
        workspaceSharing: "single_writer",
        worktreeDir: ".worktrees",
        ensureSessions: false,
        removeLanded: false,
        createdAt: stamp,
        updatedAt: stamp,
      });
    }
    inventories.set(id, [repo("1", "one")]);
    await catalog.refresh(id);
    expect(catalog.status().conflicts[0]?.projectIds).toEqual(["prj_a", "prj_b"]);
    expect(() => catalog.resolveHistory(id, "1", "prj_wrong")).toThrow(/does not match/);
    catalog.resolveHistory(id, "1", "prj_b");
    expect(t.c.store.projects.require("prj_b")).toMatchObject({
      catalog: { state: "listed", externalId: "1" },
      maxConcurrentRuns: 7,
    });
    expect(t.c.store.projects.require("prj_a").catalog?.state).toBe("legacy");
    inventories.set(id, [repo("1", "one"), repo("1", "duplicate")]);
    await catalog.refresh(id);
    expect(catalog.status().connections[0]?.state).toBe("stale");
    expect(t.c.store.projects.list()).toHaveLength(2);
  });

  it("binds device auth flow to the initiating device, expiry, and a single completion", async () => {
    const { t, catalog } = await setup();
    const first = await catalog.begin("first");
    if (first.mode !== "device") throw new Error("expected device");
    await expect(catalog.poll("second", first.flowId)).rejects.toMatchObject({ code: "forbidden" });
    const expired = await catalog.begin("first");
    if (expired.mode !== "device") throw new Error("expected device");
    t.clock.advance(900_001);
    await expect(catalog.poll("first", expired.flowId)).rejects.toMatchObject({
      code: "forbidden",
    });
    const fresh = await catalog.begin("first");
    if (fresh.mode !== "device") throw new Error("expected device");
    expect((await catalog.poll("first", fresh.flowId)).status).toBe("complete");
    await expect(catalog.poll("first", fresh.flowId)).rejects.toMatchObject({ code: "forbidden" });
    expect((await t.api("POST", "/api/catalog/connections/begin", { body: {} })).status).toBe(401);
  });

  it("connects PATs, lists available repos, updates selection, and prefers github_app over pat", async () => {
    const { t, catalog, connect, inventories } = await setup();
    const bad = await t.admin("POST", "/api/catalog/connections/pat", {
      token: "bad-token-value",
    });
    expect(bad.status).toBe(409);

    const created = await t.admin("POST", "/api/catalog/connections/pat", {
      token: "ghp_validtoken123456",
    });
    expect(created.status).toBe(201);
    const patId = created.body.connection.id as string;
    expect(created.body.connection).toMatchObject({
      kind: "pat",
      state: "ready",
      selection: { owners: [], repositories: [] },
    });

    inventories.set(patId, [repo("1", "one", "acme"), repo("2", "two", "work")]);
    const available = await t.admin("GET", `/api/catalog/connections/${patId}/available`);
    expect(available.status).toBe(200);
    expect(available.body.repositories).toHaveLength(2);

    const updated = await t.admin("PATCH", `/api/catalog/connections/${patId}/selection`, {
      selection: { owners: [], repositories: ["acme/one"] },
    });
    expect(updated.status).toBe(200);
    expect(t.c.store.projects.list().map((p) => p.repoIdentity)).toEqual([
      "https://github.com/acme/one",
    ]);

    const appId = await connect("app-user");
    inventories.set(appId, [repo("1", "one", "acme")]);
    await catalog.refresh(appId);
    const project = t.c.store.projects.list()[0]!;

    // Prefer github_app over pat when both connections list the repository.
    expect(catalog.resolveProjectConnection(project)).toEqual({
      connectionId: appId,
      authority: "github.com",
      repository: "acme/one",
    });
    expect(catalog.resolveConnection(patId).kind).toBe("pat");

    // Reject selection updates on github_app connections.
    const appPatch = await t.admin("PATCH", `/api/catalog/connections/${appId}/selection`, {
      selection: { owners: ["acme"], repositories: [] },
    });
    expect(appPatch.status).toBe(400);

    // Disconnecting github_app falls back to pat, and resolveConnection rejects disconnected.
    await catalog.disconnect(appId);
    expect(() => catalog.resolveConnection(appId)).toThrow(/disconnected/);
    expect(catalog.resolveProjectConnection(project)).toEqual({
      connectionId: patId,
      authority: "github.com",
      repository: "acme/one",
    });
  });
});
