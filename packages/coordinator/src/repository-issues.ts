import {
  IssueDescriptionResult,
  type OpenRepoIssueRequest,
  PiFiError,
  parseRepoIdentity,
  type RepoIssueItem,
  RepoIssueResult,
  type RepoIssuesPage,
  RepoIssuesPageResult,
  repoIdentityUrl,
  type SyncedIssue,
} from "@pifi/protocol";
import type { CoordinatorContext } from "./context.js";
import { resolveIssueWork } from "./issue-work.js";
import { getService, requireService } from "./services.js";

/** Read one project's GitHub inventory without changing scope membership. */
export class RepositoryIssuesService {
  constructor(private readonly ctx: CoordinatorContext) {}

  private repository(projectId: string) {
    const project = this.ctx.store.projects.require(projectId);
    const parsed = parseRepoIdentity(project.repoIdentity);
    if (!parsed) throw new PiFiError("invalid_request", "Project is not a GitHub repository");
    return { project, authority: parsed.authority, repository: parsed.repository };
  }

  private connectionLocator(
    projectId: string,
    method: "repoIssuesPage" | "repoIssue" | "describeIssue",
  ) {
    const { project, authority, repository } = this.repository(projectId);
    const catalog = getService(this.ctx, "catalog");
    const provider = catalog?.provider;
    if (!catalog || !provider?.[method]) {
      throw new PiFiError("unsupported_capability", "GitHub repository issues are unavailable");
    }
    const resolved = catalog.resolveProjectConnection(project);
    if (!resolved) {
      throw new PiFiError(
        "unsupported_capability",
        "Connect GitHub in Settings › Projects to access repository issues",
      );
    }
    return { authority, repository, connectionId: resolved.connectionId, provider };
  }

  private verify(projectId: string, repository: string, authority?: string): void {
    const project = this.ctx.store.projects.require(projectId);
    const parsed = parseRepoIdentity(project.repoIdentity);
    if (
      !parsed ||
      parsed.repository.toLowerCase() !== repository.toLowerCase() ||
      (authority &&
        project.repoIdentity.toLowerCase() !== repoIdentityUrl(authority, repository).toLowerCase())
    )
      throw new PiFiError("conflict", "Project repository changed while reading issues");
  }

  private item(projectId: string, issue: SyncedIssue): RepoIssueItem {
    const { branch, workspace, session } = resolveIssueWork(this.ctx.store, projectId, issue);
    return {
      ...issue,
      projectId,
      branch,
      workspaceId: workspace?.id ?? null,
      sessionId: session?.id ?? null,
    };
  }

  /** The project's GitHub connection and the account it acts as. */
  connection(projectId: string): {
    connectionId: string;
    repository: string;
    account: string | null;
  } {
    const { repository, connectionId } = this.connectionLocator(projectId, "repoIssuesPage");
    const account = requireService(this.ctx, "catalog").resolveConnection(connectionId).account;
    return { connectionId, repository, account: account || null };
  }

  async page(
    projectId: string,
    after?: string,
    opts: { detail?: boolean } = {},
  ): Promise<RepoIssuesPage> {
    const { repository, connectionId, provider } = this.connectionLocator(
      projectId,
      "repoIssuesPage",
    );
    const raw = await provider.repoIssuesPage!(connectionId, {
      repository,
      ...(after ? { after } : {}),
      ...(opts.detail ? { detail: true } : {}),
    });
    this.verify(projectId, repository);
    const page = RepoIssuesPageResult.parse(raw);
    if (page.items.some((i) => i.repository.toLowerCase() !== repository.toLowerCase()))
      throw new PiFiError("conflict", "Provider returned an issue from another repository");
    return {
      items: page.items.map((i) => this.item(projectId, i)),
      nextCursor: page.nextCursor,
    };
  }

  open(projectId: string, number: number, opts: OpenRepoIssueRequest) {
    return requireService(this.ctx, "issueWork").openIssueWork(
      projectId,
      opts.expectedNodeId,
      opts,
      "repository",
      async () => {
        const { repository, connectionId, provider } = this.connectionLocator(
          projectId,
          "repoIssue",
        );
        const changed = () =>
          new PiFiError(
            "conflict",
            "The issue changed or is no longer open; refresh the repository issues and try again",
          );
        let raw: unknown;
        try {
          raw = await provider.repoIssue!(connectionId, { repository, number });
        } catch (err) {
          if (err instanceof PiFiError && err.code === "not_found") throw changed();
          throw err;
        }
        const { state, issue } = RepoIssueResult.parse(raw);
        const assertCurrent = () => {
          this.verify(projectId, repository);
          if (
            issue.itemId !== opts.expectedNodeId ||
            issue.number !== number ||
            issue.repository.toLowerCase() !== repository.toLowerCase()
          )
            throw changed();
          requireService(this.ctx, "catalog").resolveConnection(connectionId);
        };
        return {
          issue,
          mutationConnectionId: connectionId,
          assertCurrent,
          assertCanStart: () => {
            if (state !== "OPEN" || issue.pullRequest?.state === "MERGED") throw changed();
          },
        };
      },
    );
  }

  async description(projectId: string, number: number): Promise<IssueDescriptionResult> {
    const { repository, connectionId, provider } = this.connectionLocator(
      projectId,
      "describeIssue",
    );
    const raw = await provider.describeIssue!(connectionId, { repository, number });
    this.verify(projectId, repository);
    return IssueDescriptionResult.parse(raw);
  }
}
