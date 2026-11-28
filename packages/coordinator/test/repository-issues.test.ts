import { describe, expect, it, vi } from "vitest";
import type { CoordinatorContext } from "../src/context.js";
import { RepositoryIssuesService } from "../src/repository-issues.js";

const issue = {
  itemId: "node",
  repository: "acme/repo",
  number: 1,
  title: "Unassigned",
  url: "https://github.com/acme/repo/issues/1",
  assignees: [],
  branches: [],
  pullRequest: null,
  board: null,
};

function fixture() {
  const project = {
    id: "project",
    repoIdentity: "https://github.com/acme/repo",
    defaultHostId: null,
    catalog: {
      state: "listed" as const,
      authority: "github.com",
      externalId: "acme/repo",
      fullName: "acme/repo",
    },
  };
  const provider = {
    authority: "github.com",
    repoIssuesPage: vi.fn().mockResolvedValue({ items: [issue], nextCursor: null }),
    repoIssue: vi.fn().mockResolvedValue({ state: "OPEN", issue }),
    describeIssue: vi.fn().mockResolvedValue({ body: "Details", truncated: false }),
  };
  const catalog = {
    provider,
    resolveProjectConnection: vi
      .fn()
      .mockReturnValue({ connectionId: "cat_1", repository: "acme/repo" }),
    resolveConnection: vi.fn().mockReturnValue({ id: "cat_1", state: "ready" }),
  };
  const store = {
    projects: { require: vi.fn().mockReturnValue(project) },
    checkouts: { list: vi.fn().mockReturnValue([]) },
    issues: { list: vi.fn().mockReturnValue([]) },
    workspaces: { list: vi.fn().mockReturnValue([]) },
    sessions: { list: vi.fn().mockReturnValue([]), get: vi.fn() },
    getIssueWork: vi.fn(),
    putIssueWork: vi.fn(),
  };
  const services = new Map<string, unknown>([["catalog", catalog]]);
  return {
    service: new RepositoryIssuesService({ store, services } as unknown as CoordinatorContext),
    store,
    catalog,
    provider,
    project,
  };
}

describe("repository issues", () => {
  it("reads pages directly through the project's catalog connection with zero hosts and never persists a read", async () => {
    const f = fixture();
    const page = await f.service.page("project", "cursor");
    expect(f.catalog.resolveProjectConnection).toHaveBeenCalledWith(f.project);
    expect(f.provider.repoIssuesPage).toHaveBeenCalledWith("cat_1", {
      repository: "acme/repo",
      after: "cursor",
    });
    expect(page.items[0]).toMatchObject({
      ...issue,
      projectId: "project",
      branch: null,
      workspaceId: null,
      sessionId: null,
    });
    expect(f.store.putIssueWork).not.toHaveBeenCalled();
  });

  it("reads issue descriptions directly through the catalog connection with zero hosts", async () => {
    const f = fixture();
    const desc = await f.service.description("project", 1);
    expect(f.provider.describeIssue).toHaveBeenCalledWith("cat_1", {
      repository: "acme/repo",
      number: 1,
    });
    expect(desc).toEqual({ body: "Details", truncated: false });
  });

  it("does not retry provider permission failures", async () => {
    const f = fixture();
    f.provider.repoIssuesPage.mockRejectedValue(new Error("forbidden"));
    await expect(f.service.page("project")).rejects.toThrow("forbidden");
    expect(f.provider.repoIssuesPage).toHaveBeenCalledTimes(1);
  });

  it("rejects projects with no active GitHub connection or unavailable provider", async () => {
    const f = fixture();
    f.catalog.resolveProjectConnection.mockReturnValue(null);
    await expect(f.service.page("project")).rejects.toMatchObject({
      code: "unsupported_capability",
    });
    f.catalog.resolveProjectConnection.mockReturnValue({
      connectionId: "cat_1",
      repository: "acme/repo",
    });
    (f.catalog as { provider: unknown }).provider = undefined;
    await expect(f.service.description("project", 1)).rejects.toMatchObject({
      code: "unsupported_capability",
    });
  });

  it("rejects repository escape in a provider response", async () => {
    const f = fixture();
    f.provider.repoIssuesPage.mockResolvedValue({
      items: [{ ...issue, repository: "acme/other" }],
      nextCursor: null,
    });
    await expect(f.service.page("project")).rejects.toThrow("another repository");
  });

  it("rejects a project changed during the read", async () => {
    const f = fixture();
    f.provider.repoIssuesPage.mockImplementation(async () => {
      f.project.repoIdentity = "https://github.com/acme/other";
      return { items: [], nextCursor: null };
    });
    await expect(f.service.page("project")).rejects.toThrow("changed");
  });
});
