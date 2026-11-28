import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type {
  CatalogConnectionStatus,
  CatalogRepository,
  GitHubMergeResult,
  GitHubViewResult,
  Project,
} from "@switchyard/protocol";
import type { RepositoryProvider } from "../../../coordinator/dist/index.js";
import { FakeRepositoryProvider } from "../../../test-fixtures/dist/index.js";
import type { Api } from "../support";

export const CATALOG_CONNECTIONS = "/api/catalog/connections";

type CatalogStatus = { connections: CatalogConnectionStatus[] };
type PrScenario = {
  repository: string;
  branch: string;
  head: string;
  title: string;
  merged?: boolean;
  cwd?: string;
};

function inventoryPath(root: string, account: string): string {
  if (!/^[a-z0-9-]+$/.test(account)) throw new Error("Invalid e2e fixture account");
  return join(root, "catalog", `${account}.json`);
}

function nextAccountPath(root: string): string {
  return join(root, "catalog", "_next_account.txt");
}

function findPrScenario(
  root: string,
  repository: string,
): { file: string; data: PrScenario } | null {
  const dir = join(root, "fake-gh");
  if (!existsSync(dir)) return null;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const file = join(dir, name);
    try {
      const data = JSON.parse(readFileSync(file, "utf8")) as PrScenario;
      if (data.repository?.toLowerCase() === repository.toLowerCase()) return { file, data };
    } catch {
      // ignore partial/unrelated files
    }
  }
  return null;
}

function recordGhCall(root: string, cwd: string | undefined, args: string[]): void {
  const dir = join(root, "fake-gh");
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify({ cwd: cwd ?? "", args })}\n`);
}

/** Each Playwright worker supplies an isolated inventory, so concurrent refreshes cannot coalesce. */
export function setCatalogInventory(
  root: string,
  account: string,
  inventory: CatalogRepository[] | null,
  setNext = false,
): void {
  const path = inventoryPath(root, account);
  mkdirSync(join(root, "catalog"), { recursive: true });
  // A provider refresh must only see complete writes. null simulates an unavailable inventory.
  writeFileSync(`${path}.tmp`, JSON.stringify(inventory));
  renameSync(`${path}.tmp`, path);
  if (setNext) writeFileSync(nextAccountPath(root), account);
}

export function e2eRepositoryProvider(root: string): RepositoryProvider {
  const providers = new Map<string, FakeRepositoryProvider>();
  const pendingAccounts = new Map<string, string>();
  const accounts = new Map<string, string>();
  const registration = new FakeRepositoryProvider(() => []);
  const provider = (id: string) => {
    const fake = providers.get(id);
    if (!fake) throw new Error("No e2e inventory for this connection");
    return fake;
  };
  return {
    authority: registration.authority,
    async beginDeviceAuth(connectionId) {
      const account = readFileSync(nextAccountPath(root), "utf8").trim();
      pendingAccounts.set(connectionId, account);
      return registration.beginDeviceAuth();
    },
    async pollDeviceAuth(connectionId) {
      const account = pendingAccounts.get(connectionId);
      if (!account) throw new Error("Missing e2e device auth flow");
      pendingAccounts.delete(connectionId);
      accounts.set(connectionId, account);
      const path = inventoryPath(root, account);
      providers.set(
        connectionId,
        new FakeRepositoryProvider(() => {
          const inventory = JSON.parse(readFileSync(path, "utf8")) as CatalogRepository[] | null;
          if (!inventory) throw new Error("E2E inventory unavailable");
          return inventory;
        }),
      );
      return {
        status: "complete",
        account,
        installUrl: "https://github.com/apps/switchyard/installations/new",
      };
    },
    async connectPat(connectionId, token) {
      if (!token.startsWith("ghp_") && !token.startsWith("github_pat_")) {
        throw new Error("Invalid token");
      }
      const account = token.startsWith("ghp_e2e_")
        ? token.slice("ghp_e2e_".length)
        : readFileSync(nextAccountPath(root), "utf8").trim();
      accounts.set(connectionId, account);
      const path = inventoryPath(root, account);
      providers.set(
        connectionId,
        new FakeRepositoryProvider(
          () => {
            const inventory = JSON.parse(readFileSync(path, "utf8")) as CatalogRepository[] | null;
            if (!inventory) throw new Error("E2E inventory unavailable");
            return inventory;
          },
          "github.com",
          account,
        ),
      );
      return { account };
    },
    listAvailable: async (id) => provider(id).listAvailable(),
    listRepositories: async (id, selection) => provider(id).listRepositories(id, selection),
    resolveRemote: async (id, remote) => provider(id).resolveRemote(id, remote),
    issueCloneGrant: () => registration.issueCloneGrant(),
    releaseGrant: () => registration.releaseGrant(),
    async prView(_connectionId, { repository, branch }): Promise<GitHubViewResult> {
      const now = new Date().toISOString();
      const found = findPrScenario(root, repository);
      if (!found) {
        return {
          github: { available: true, reason: null },
          snapshot: {
            status: "ready",
            repository,
            headRepository: repository,
            branch,
            pullRequest: null,
            checks: [],
            threads: [],
            checksComplete: true,
            threadsComplete: true,
            truncated: false,
            fetchedAt: now,
            attemptedAt: now,
            reason: null,
          },
        };
      }
      const s = found.data;
      recordGhCall(root, s.cwd, ["pr", "view"]);
      const url = `https://github.com/${s.repository}/pull/42`;
      return {
        github: { available: true, reason: null },
        snapshot: {
          status: "ready",
          repository: s.repository,
          headRepository: s.repository,
          branch: s.branch,
          pullRequest: {
            nodeId: `PR_node_${s.repository}`,
            number: 42,
            url,
            title: s.title,
            state: s.merged ? "MERGED" : "OPEN",
            isDraft: false,
            headRefName: s.branch,
            headRefOid: s.head,
            headRepository: s.repository,
            baseRefName: "main",
            mergeable: "MERGEABLE",
            mergeStateStatus: "CLEAN",
            reviewDecision: "APPROVED",
            squashMergeAllowed: true,
            mergeQueueEnabled: false,
            inMergeQueue: false,
            autoMergeEnabled: false,
          },
          checks: [
            {
              id: "b".repeat(64),
              name: "Isolated CI",
              state: "SUCCESS",
              bucket: "pass",
              link: `${url}/checks`,
              workflow: "CI",
              event: "pull_request",
              startedAt: now,
              completedAt: now,
              description: "Passed",
              actionsJob: null,
            },
          ],
          threads: [
            {
              id: "thread_1",
              isResolved: false,
              isOutdated: false,
              path: "README.md",
              line: 1,
              startLine: null,
              side: "RIGHT",
              commentsComplete: true,
              comments: [
                {
                  id: "comment_1",
                  author: "reviewer",
                  body: "Please clarify the isolated fixture.",
                  bodyTruncated: false,
                  createdAt: now,
                  url: `${url}#discussion_r1`,
                },
              ],
            },
          ],
          checksComplete: true,
          threadsComplete: true,
          truncated: false,
          fetchedAt: now,
          attemptedAt: now,
          reason: null,
        },
      };
    },
    async prMerge(
      _connectionId,
      { repository, number, expectedHeadOid },
    ): Promise<GitHubMergeResult> {
      const now = new Date().toISOString();
      const found = findPrScenario(root, repository);
      const url = `https://github.com/${repository}/pull/${number}`;
      if (!found) {
        return {
          status: "denied",
          github: { available: true, reason: null },
          repository,
          number,
          url,
          expectedHeadOid,
          reason: "Pull request not found",
        };
      }
      if (found.data.head !== expectedHeadOid) {
        return {
          status: "outcome_unknown",
          github: { available: true, reason: null },
          repository,
          number,
          url,
          expectedHeadOid,
          reason: "Merge outcome unknown. Refresh before retrying.",
        };
      }
      recordGhCall(root, found.data.cwd, [
        "api",
        "--method",
        "PUT",
        `repos/${repository}/pulls/${number}/merge`,
        expectedHeadOid,
      ]);
      const updated: PrScenario = { ...found.data, merged: true };
      writeFileSync(`${found.file}.tmp`, JSON.stringify(updated));
      renameSync(`${found.file}.tmp`, found.file);
      return {
        status: "merged",
        github: { available: true, reason: null },
        repository,
        number,
        url,
        expectedHeadOid,
        mergeCommitOid: "c".repeat(40),
        confirmedAt: now,
      };
    },
    async repoIssue(_connectionId, { repository, number }) {
      const url = `https://github.com/${repository}/issues/${number}`;
      const found = findPrScenario(root, repository);
      recordGhCall(root, found?.data.cwd, ["issue", "view", url]);
      return {
        state: "OPEN",
        issue: {
          itemId: `I_${repository}_${number}`,
          repository,
          number,
          title: `Fixture issue ${number}`,
          url,
          branches: [],
          assignees: [],
          pullRequest: null,
          board: null,
        },
      };
    },
    async describeIssue(_connectionId, { repository, number }) {
      return {
        body: `Details for ${repository}#${number} fetched via coordinator.`,
        truncated: false,
      };
    },
    async syncIssues(connectionId) {
      return {
        login: accounts.get(connectionId) ?? "e2e-user",
        items: [],
        board: null,
        truncated: false,
      };
    },
    async disconnect(id) {
      providers.delete(id);
      accounts.delete(id);
    },
  };
}

export async function catalogConnection(
  api: Api,
  account: string,
): Promise<CatalogConnectionStatus> {
  const { connections } = await api<CatalogStatus>("GET", CATALOG_CONNECTIONS);
  const connection = connections.find((c) => c.account === account);
  if (!connection) throw new Error(`Missing e2e catalog connection for ${account}`);
  return connection;
}

export async function registerFixtureCatalog(
  api: Api,
  account: string,
  selection = { owners: [account], repositories: [] as string[] },
): Promise<string> {
  const { connection } = await api<{ connection: CatalogConnectionStatus }>(
    "POST",
    `${CATALOG_CONNECTIONS}/pat`,
    {
      token: `ghp_e2e_${account}`,
      selection,
    },
  );
  return connection.id;
}

export async function listedCatalogProject(api: Api, repo: CatalogRepository): Promise<Project> {
  const projects = await api<Project[]>("GET", "/api/projects");
  const project = projects.find(
    (p) =>
      p.catalog?.state === "listed" &&
      p.catalog.authority === repo.authority &&
      p.catalog.externalId === repo.externalId,
  );
  if (!project) throw new Error(`Missing listed e2e Project for ${repo.webUrl}`);
  return project;
}

export async function seedCatalogProject(
  api: Api,
  root: string,
  account: string,
  repo: CatalogRepository,
): Promise<Project> {
  setCatalogInventory(root, account, [repo]);
  const id = await registerFixtureCatalog(api, account, {
    owners: [],
    repositories: [`${repo.owner}/${repo.name}`],
  });
  await api("POST", `${CATALOG_CONNECTIONS}/${id}/refresh`);
  return listedCatalogProject(api, repo);
}
