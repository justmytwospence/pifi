import { type ChildProcess, fork } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type AuthStart,
  type BranchHeads,
  type CatalogAvailableInventory,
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
  ErrorCode,
  GitAuthority,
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
  type RepositoryProvider,
} from "@pifi/protocol";
import { RECONNECT_MESSAGE } from "./github-app.js";

export class CatalogProviderReconnectError extends Error {
  readonly code = "provider_reconnect_required";
}

const DEFAULT_TIMEOUT_MS = 60_000;
const LONG_TIMEOUT_MS = 120_000;

/** Resolve the compiled or bundled catalog worker entrypoint relative to this module. */
export function workerEntryPath(): string {
  for (const rel of ["./worker-entry.js", "./catalog/worker.js", "../../dist/catalog/worker.js"]) {
    const url = new URL(rel, import.meta.url);
    if (existsSync(url)) return fileURLToPath(url);
  }
  throw new Error("Catalog worker entrypoint is missing. Build @pifi/catalog-github first.");
}

/** The worker is lazy: provider failures never prevent coordinator startup. */
export class CatalogBridge implements RepositoryProvider {
  readonly authority: string;
  private readonly entry?: string;
  private child: ChildProcess | undefined;
  private pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  private sequence = 0;
  private stopped = false;
  private failures = 0;
  private retryAt = 0;
  constructor(
    private dataDir: string,
    opts: string | { entry?: string; authority?: string } = {},
  ) {
    const resolved = typeof opts === "string" ? { entry: opts } : opts;
    this.entry = resolved.entry;
    this.authority = GitAuthority.parse(
      resolved.authority ?? process.env.PIFI_GITHUB_AUTHORITY?.trim() ?? DEFAULT_GITHUB_AUTHORITY,
    );
  }
  private start(): ChildProcess {
    if (this.stopped) throw new Error("Catalog worker stopped");
    if (this.child?.connected) return this.child;
    if (Date.now() < this.retryAt) throw new Error("Catalog worker temporarily unavailable");
    const child = fork(this.entry ?? workerEntryPath(), ["--data-dir", this.dataDir], {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      execArgv: [],
    });
    this.child = child;
    child.on("message", (message: any) => {
      const item = this.pending.get(message?.id);
      if (!item) return;
      this.pending.delete(message.id);
      clearTimeout(item.timer);
      this.failures = 0;
      if (message.code === "provider_reconnect_required") {
        item.reject(new CatalogProviderReconnectError(RECONNECT_MESSAGE));
      } else if (typeof message.code === "string" && ErrorCode.safeParse(message.code).success) {
        item.reject(
          new PiFiError(
            message.code as ErrorCode,
            typeof message.error === "string" ? message.error : "Provider operation failed",
          ),
        );
      } else if (typeof message.error === "string") {
        item.reject(new Error(message.error));
      } else {
        item.resolve(message.value);
      }
    });
    const failed = () => {
      if (this.child !== child) return;
      this.child = undefined;
      this.failures++;
      this.retryAt = Date.now() + Math.min(30000, 250 * 2 ** Math.min(this.failures - 1, 7));
      for (const item of this.pending.values()) {
        clearTimeout(item.timer);
        item.reject(new Error("Catalog worker unavailable"));
      }
      this.pending.clear();
    };
    child.on("error", failed);
    child.on("exit", failed);
    return child;
  }
  private callWithTimeout(timeoutMs: number, method: string, ...args: unknown[]): Promise<any> {
    let child: ChildProcess;
    try {
      child = this.start();
    } catch (error) {
      return Promise.reject(error);
    }
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Catalog worker timed out"));
        child.kill();
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      child.send!({ id, method, args }, (error) => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new Error("Catalog worker unavailable"));
        }
      });
    });
  }
  private call(method: string, ...args: unknown[]): Promise<any> {
    return this.callWithTimeout(DEFAULT_TIMEOUT_MS, method, ...args);
  }
  beginAuth(input: { connectionId: string; returnUrl: string; state: string }): Promise<AuthStart> {
    return this.call("beginAuth", input);
  }
  completeWebAuth(input: {
    connectionId: string;
    code: string;
    returnUrl: string;
  }): Promise<{ account: string; installUrl: string }> {
    return this.call("completeWebAuth", input);
  }
  beginDeviceAuth(connectionId: string): Promise<DeviceAuthStart> {
    return this.call("beginDeviceAuth", connectionId);
  }
  pollDeviceAuth(connectionId: string): Promise<DeviceAuthPoll> {
    return this.call("pollDeviceAuth", connectionId);
  }
  connectPat(
    connectionId: string,
    token: string,
  ): Promise<{ account: string; manageUrl?: string }> {
    return this.call("connectPat", connectionId, token);
  }
  listAvailable(connectionId: string): Promise<CatalogAvailableInventory> {
    return this.call("listAvailable", connectionId);
  }
  listRepositories(
    id: string,
    selection?: CatalogSelection | null,
  ): Promise<
    | { state: "ready"; repositories: CatalogRepository[]; manageUrl: string }
    | { state: "pending" | "suspended" | "removed"; manageUrl?: string }
  > {
    return this.call("listRepositories", id, selection);
  }
  resolveRemote(id: string, identity: string): Promise<string | null> {
    return this.call("resolveRemote", id, identity);
  }
  issueCloneGrant(
    id: string,
    repository: CatalogRepository,
  ): Promise<{ token: string; expiresAt: string }> {
    return this.call("issueCloneGrant", id, repository);
  }
  releaseGrant(token: string): Promise<void> {
    return this.call("releaseGrant", token);
  }
  disconnect(id: string): Promise<void> {
    return this.call("disconnect", id);
  }
  prView(id: string, input: DirectPrViewInput): Promise<GitHubViewResult> {
    return this.call("prView", id, input);
  }
  prFailedLogs(id: string, input: DirectPrLogsInput): Promise<GitHubLogs> {
    return this.callWithTimeout(LONG_TIMEOUT_MS, "prFailedLogs", id, input);
  }
  prMerge(id: string, input: DirectPrMergeInput): Promise<GitHubMergeResult> {
    return this.call("prMerge", id, input);
  }
  repoIssuesPage(id: string, input: RepoIssuesPageRequest): Promise<RepoIssuesPageResult> {
    return this.call("repoIssuesPage", id, input);
  }
  repoIssue(id: string, input: RepoIssueRequest): Promise<RepoIssueResult> {
    return this.call("repoIssue", id, input);
  }
  describeIssue(id: string, input: IssueDescriptionRequest): Promise<IssueDescriptionResult> {
    return this.call("describeIssue", id, input);
  }
  syncIssues(id: string, input: IssueHostSyncRequest): Promise<IssueSyncResult> {
    return this.callWithTimeout(LONG_TIMEOUT_MS, "syncIssues", id, input);
  }
  setIssueStatus(id: string, input: IssueHostSetStatusRequest): Promise<IssueSetStatusResult> {
    return this.call("setIssueStatus", id, input);
  }
  createLinkedBranch(
    id: string,
    input: DirectCreateLinkedBranchInput,
  ): Promise<{ branch: string }> {
    return this.call("createLinkedBranch", id, input);
  }
  createPullRequest(id: string, input: DirectCreatePullRequestInput): Promise<CreatedPullRequest> {
    return this.call("createPullRequest", id, input);
  }
  commitChecks(id: string, input: DirectCommitChecksInput): Promise<CommitChecks> {
    return this.call("commitChecks", id, input);
  }
  branchHeads(id: string, input: DirectBranchHeadsInput): Promise<BranchHeads> {
    return this.call("branchHeads", id, input);
  }
  myOpenPullRequests(id: string, input: { repository: string }): Promise<OpenPullRequests> {
    return this.call("myOpenPullRequests", id, input);
  }
  retargetPullRequest(
    id: string,
    input: DirectRetargetPullRequestInput,
  ): Promise<{ base: string }> {
    return this.call("retargetPullRequest", id, input);
  }
  stop(): void {
    this.stopped = true;
    this.child?.kill();
  }
}
