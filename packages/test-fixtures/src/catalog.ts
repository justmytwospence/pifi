import {
  type BranchHeads,
  type CatalogAvailableInventory,
  type CatalogRepository,
  type CatalogSelection,
  type CommitChecks,
  type CreatedPullRequest,
  type DirectBranchHeadsInput,
  type DirectCommitChecksInput,
  type DirectCreatePullRequestInput,
  type DirectRetargetPullRequestInput,
  type GitHubLogs,
  type GitHubMergeResult,
  type GitHubViewResult,
  type IssueDescriptionRequest,
  type IssueDescriptionResult,
  type IssueHostSetStatusRequest,
  type IssueHostSyncRequest,
  type IssueSetStatusResult,
  type IssueSyncResult,
  type OpenPullRequests,
  PiFiError,
  type RepoIssueRequest,
  type RepoIssueResult,
  type RepoIssuesPageRequest,
  type RepoIssuesPageResult,
} from "@pifi/protocol";

export interface FakeDirectPrViewInput {
  repository: string;
  branch: string;
  headRepository?: string | null;
}

export interface FakeDirectPrLogsInput {
  repository: string;
  number: number;
  expectedHeadOid: string;
}

export interface FakeDirectPrMergeInput extends FakeDirectPrLogsInput {
  expectedPullRequestNodeId: string;
}

export interface FakeCreateLinkedBranchInput {
  repository: string;
  number: number;
  branch: string;
  base: string;
}

export interface FakeRepositoryProviderHandlers {
  connectPat?: (
    connectionId: string,
    token: string,
  ) => Promise<{ account: string }> | { account: string };
  listAvailable?: (
    connectionId: string,
  ) => Promise<CatalogAvailableInventory> | CatalogAvailableInventory;
  prView?: (
    connectionId: string,
    input: FakeDirectPrViewInput,
  ) => Promise<GitHubViewResult> | GitHubViewResult;
  prFailedLogs?: (
    connectionId: string,
    input: FakeDirectPrLogsInput,
  ) => Promise<GitHubLogs> | GitHubLogs;
  prMerge?: (
    connectionId: string,
    input: FakeDirectPrMergeInput,
  ) => Promise<GitHubMergeResult> | GitHubMergeResult;
  repoIssuesPage?: (
    connectionId: string,
    input: RepoIssuesPageRequest,
  ) => Promise<RepoIssuesPageResult> | RepoIssuesPageResult;
  repoIssue?: (
    connectionId: string,
    input: RepoIssueRequest,
  ) => Promise<RepoIssueResult> | RepoIssueResult;
  describeIssue?: (
    connectionId: string,
    input: IssueDescriptionRequest,
  ) => Promise<IssueDescriptionResult> | IssueDescriptionResult;
  syncIssues?: (
    connectionId: string,
    input: IssueHostSyncRequest,
  ) => Promise<IssueSyncResult> | IssueSyncResult;
  setIssueStatus?: (
    connectionId: string,
    input: IssueHostSetStatusRequest,
  ) => Promise<IssueSetStatusResult> | IssueSetStatusResult;
  createLinkedBranch?: (
    connectionId: string,
    input: FakeCreateLinkedBranchInput,
  ) => Promise<{ branch: string }> | { branch: string };
  createPullRequest?: (
    connectionId: string,
    input: DirectCreatePullRequestInput,
  ) => Promise<CreatedPullRequest> | CreatedPullRequest;
  commitChecks?: (
    connectionId: string,
    input: DirectCommitChecksInput,
  ) => Promise<CommitChecks> | CommitChecks;
  branchHeads?: (
    connectionId: string,
    input: DirectBranchHeadsInput,
  ) => Promise<BranchHeads> | BranchHeads;
  myOpenPullRequests?: (
    connectionId: string,
    input: { repository: string },
  ) => Promise<OpenPullRequests> | OpenPullRequests;
  retargetPullRequest?: (
    connectionId: string,
    input: DirectRetargetPullRequestInput,
  ) => Promise<{ base: string }> | { base: string };
}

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
  handlers: FakeRepositoryProviderHandlers;

  constructor(
    private readonly inventory: () => CatalogRepository[] | Promise<CatalogRepository[]>,
    readonly authority = "github.com",
    private readonly account = "pifi-fixture",
    handlers: FakeRepositoryProviderHandlers = {},
  ) {
    this.handlers = handlers;
  }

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
      installUrl: `https://${this.authority}/apps/pifi-app/installations/new`,
    };
  }

  async connectPat(connectionId: string, token: string) {
    if (this.handlers.connectPat) return this.handlers.connectPat(connectionId, token);
    return { account: this.account };
  }

  async listAvailable(connectionId: string): Promise<CatalogAvailableInventory> {
    if (this.handlers.listAvailable) return this.handlers.listAvailable(connectionId);
    const repositories = await this.inventory();
    const seen = new Set<string>();
    const owners: CatalogAvailableInventory["owners"] = [];
    for (const repo of repositories) {
      const key = repo.owner.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      owners.push({
        login: repo.owner,
        type: key === this.account.toLowerCase() ? "personal" : "organization",
      });
    }
    return { account: this.account, owners, repositories };
  }

  async listRepositories(_connectionId: string, selection?: CatalogSelection | null) {
    let repositories = await this.inventory();
    if (selection) {
      const owners = new Set(selection.owners.map((o) => o.toLowerCase()));
      const exact = new Set(selection.repositories.map((r) => r.toLowerCase()));
      repositories = repositories.filter(
        (repo) =>
          owners.has(repo.owner.toLowerCase()) ||
          exact.has(`${repo.owner}/${repo.name}`.toLowerCase()),
      );
    }
    return {
      state: "ready" as const,
      repositories,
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

  async prView(connectionId: string, input: FakeDirectPrViewInput): Promise<GitHubViewResult> {
    if (this.handlers.prView) return this.handlers.prView(connectionId, input);
    const now = new Date().toISOString();
    return {
      github: { available: true, reason: null },
      snapshot: {
        repository: input.repository,
        headRepository: input.headRepository ?? input.repository,
        branch: input.branch,
        fetchedAt: now,
        attemptedAt: now,
        status: "ready",
        reason: null,
        pullRequest: null,
        checks: [],
        checksComplete: true,
        threads: [],
        threadsComplete: true,
        truncated: false,
      },
    };
  }

  async prFailedLogs(connectionId: string, input: FakeDirectPrLogsInput): Promise<GitHubLogs> {
    if (this.handlers.prFailedLogs) return this.handlers.prFailedLogs(connectionId, input);
    throw new Error("Fixture provider has no prFailedLogs handler");
  }

  async prMerge(connectionId: string, input: FakeDirectPrMergeInput): Promise<GitHubMergeResult> {
    if (this.handlers.prMerge) return this.handlers.prMerge(connectionId, input);
    throw new Error("Fixture provider has no prMerge handler");
  }

  async repoIssuesPage(
    connectionId: string,
    input: RepoIssuesPageRequest,
  ): Promise<RepoIssuesPageResult> {
    if (this.handlers.repoIssuesPage) return this.handlers.repoIssuesPage(connectionId, input);
    return { items: [], nextCursor: null };
  }

  async repoIssue(connectionId: string, input: RepoIssueRequest): Promise<RepoIssueResult> {
    if (this.handlers.repoIssue) return this.handlers.repoIssue(connectionId, input);
    throw new PiFiError("not_found", "Fixture issue not found");
  }

  async describeIssue(
    connectionId: string,
    input: IssueDescriptionRequest,
  ): Promise<IssueDescriptionResult> {
    if (this.handlers.describeIssue) return this.handlers.describeIssue(connectionId, input);
    return { body: "", truncated: false };
  }

  async syncIssues(connectionId: string, input: IssueHostSyncRequest): Promise<IssueSyncResult> {
    if (this.handlers.syncIssues) return this.handlers.syncIssues(connectionId, input);
    return { login: this.account, items: [], truncated: false };
  }

  async setIssueStatus(
    connectionId: string,
    input: IssueHostSetStatusRequest,
  ): Promise<IssueSetStatusResult> {
    if (this.handlers.setIssueStatus) return this.handlers.setIssueStatus(connectionId, input);
    return { status: "moved" };
  }

  async createLinkedBranch(
    connectionId: string,
    input: FakeCreateLinkedBranchInput,
  ): Promise<{ branch: string }> {
    if (this.handlers.createLinkedBranch) {
      return this.handlers.createLinkedBranch(connectionId, input);
    }
    return { branch: input.branch };
  }

  async createPullRequest(
    connectionId: string,
    input: DirectCreatePullRequestInput,
  ): Promise<CreatedPullRequest> {
    if (this.handlers.createPullRequest)
      return this.handlers.createPullRequest(connectionId, input);
    return {
      number: 1,
      url: `https://github.com/${input.repository}/pull/1`,
      draft: input.draft,
      existing: false,
    };
  }

  async commitChecks(connectionId: string, input: DirectCommitChecksInput): Promise<CommitChecks> {
    if (this.handlers.commitChecks) return this.handlers.commitChecks(connectionId, input);
    return { state: "none", total: 0, failing: 0, url: null };
  }

  async branchHeads(connectionId: string, input: DirectBranchHeadsInput): Promise<BranchHeads> {
    if (this.handlers.branchHeads) return this.handlers.branchHeads(connectionId, input);
    return { heads: Object.fromEntries(input.branches.map((b) => [b, null])) };
  }

  async myOpenPullRequests(
    connectionId: string,
    input: { repository: string },
  ): Promise<OpenPullRequests> {
    if (this.handlers.myOpenPullRequests) {
      return this.handlers.myOpenPullRequests(connectionId, input);
    }
    return { login: this.account, items: [] };
  }

  async retargetPullRequest(
    connectionId: string,
    input: DirectRetargetPullRequestInput,
  ): Promise<{ base: string }> {
    if (this.handlers.retargetPullRequest) {
      return this.handlers.retargetPullRequest(connectionId, input);
    }
    return { base: input.base };
  }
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
  const account = "pifi-fixture";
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
