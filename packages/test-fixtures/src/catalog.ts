import type { CatalogRepository } from "@switchyard/protocol";

/** The catalog and Git's inspected origin use the same HTTPS identity. */
export function fixtureRepository(
  owner: string,
  name: string,
  authority = "github.com",
): CatalogRepository {
  const webUrl = `https://${authority}/${owner}/${name}`;
  return {
    authority,
    externalId: `${owner}/${name}`,
    owner,
    name,
    webUrl,
    cloneUrl: `${webUrl}.git`,
    defaultBranch: "main",
  };
}

/** An inventory-only fake: tests attach real or simulated checkouts, never clone over HTTPS. */
export class FakeRepositoryProvider {
  constructor(
    private readonly inventory: () => CatalogRepository[] | Promise<CatalogRepository[]>,
    readonly authority = "github.com",
    private readonly account = "switchyard-fixture",
  ) {}

  async beginDeviceAuth() {
    return {
      userCode: "FIXT-CODE",
      verificationUri: `https://${this.authority}/login/device`,
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      interval: 1,
    };
  }

  async pollDeviceAuth() {
    return {
      status: "complete" as const,
      account: this.account,
      installUrl: `https://${this.authority}/apps/switchyard/installations/new`,
    };
  }

  async listRepositories() {
    return {
      state: "ready" as const,
      repositories: await this.inventory(),
      manageUrl: `https://${this.authority}/manage`,
    };
  }

  async resolveRemote(_connectionId: string, repoIdentity: string) {
    const repositories = await this.inventory();
    return (
      repositories.find((repo) => repo.webUrl.toLowerCase() === repoIdentity.toLowerCase())
        ?.externalId ?? null
    );
  }

  async issueCloneGrant(): Promise<never> {
    throw new Error("Fixture provider only supports existing checkouts");
  }

  async releaseGrant() {}
  async disconnect() {}
}

// Keep test-fixtures independent of the coordinator package (which consumes these fixtures).
interface FixtureCatalog {
  begin(device: string): Promise<{ flowId: string }>;
  poll(
    device: string,
    flowId: string,
  ): Promise<
    { status: "pending" } | { status: "complete"; connection: { id: string; state: string } }
  >;
  status(): { connections: { id: string; account: string; state: string }[] };
  refresh(id: string): Promise<void>;
}

/** Connect once via the catalog service, then sync the current fixture inventory. */
export async function connectFixtureCatalog(catalog: FixtureCatalog): Promise<string> {
  const device = "fixture-device";
  const account = "switchyard-fixture";
  const connection = () => catalog.status().connections.find((c) => c.account === account);
  if (!connection()) {
    const { flowId } = await catalog.begin(device);
    const result = await catalog.poll(device, flowId);
    if (result.status !== "complete") throw new Error("Fixture device auth did not complete");
  }
  const id = connection()?.id;
  if (!id) throw new Error("Fixture provider connection not found");
  await catalog.refresh(id);
  if (connection()?.state !== "ready") throw new Error("Fixture catalog did not become ready");
  return id;
}
