import type { CatalogAvailableInventory, CatalogRepository, CatalogSelection } from "./catalog.js";
import type { GitHubLogs, GitHubMergeResult, GitHubViewResult } from "./github.js";
import type {
  IssueDescriptionRequest,
  IssueDescriptionResult,
  IssueHostSetStatusRequest,
  IssueHostSyncRequest,
  IssueSetStatusResult,
  IssueSyncResult,
  RepoIssueRequest,
  RepoIssueResult,
  RepoIssuesPageRequest,
  RepoIssuesPageResult,
} from "./issues.js";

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
  connectPat?(
    connectionId: string,
    token: string,
  ): Promise<{ account: string; manageUrl?: string }>;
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
