import { PiFiError } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  GitHubApiClient,
  GitHubApiError,
  nextLink,
  PERMISSION_HINT,
  RECONNECT_MESSAGE,
} from "../src/github-client.js";
import {
  createLinkedBranch,
  describeIssue,
  repoIssue,
  repoIssuesPage,
  setIssueStatus,
  syncIssues,
} from "../src/github-issues.js";
import {
  branchHeads,
  commitChecks,
  createPullRequest,
  failedPullRequestLogs,
  mergePullRequest,
  myOpenPullRequests,
  retargetPullRequest,
  viewPullRequest,
} from "../src/github-pr.js";

const HEAD_SHA = "a".repeat(40);
const MERGE_SHA = "b".repeat(40);
const PR_NODE_ID = "PR_kwDO_test_1";

const jsonResponse = (body: unknown, status = 200, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

function mockClient(
  handler: (url: URL, init: RequestInit) => Response | Promise<Response>,
  opts?: { maxRetries?: number; sleep?: (ms: number) => Promise<void> },
) {
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const client = new GitHubApiClient(
    "ghu_test_token_1234567890",
    (async (input, init) => {
      const url = new URL(String(input));
      const resolvedInit = init ?? {};
      calls.push({ url, init: resolvedInit });
      return handler(url, resolvedInit);
    }) as typeof fetch,
    { maxRetries: opts?.maxRetries ?? 1, sleep: opts?.sleep ?? (async () => {}) },
  );
  return { client, calls };
}

function makePrDetailPayload(
  overrides: {
    state?: "OPEN" | "CLOSED" | "MERGED";
    isDraft?: boolean;
    headRefOid?: string;
    headRepository?: { nameWithOwner: string } | null;
    mergeable?: string;
    mergeStateStatus?: string;
    reviewDecision?: "APPROVED" | "REVIEW_REQUIRED" | "CHANGES_REQUESTED" | null;
    squashMergeAllowed?: boolean;
    isMergeQueueEnabled?: boolean;
    isInMergeQueue?: boolean;
    autoMergeRequest?: { enabledAt: string } | null;
    checks?: any[];
    threads?: any[];
    threadsHasNextPage?: boolean;
    threadsEndCursor?: string | null;
  } = {},
) {
  return {
    data: {
      repository: {
        squashMergeAllowed: overrides.squashMergeAllowed ?? true,
        pullRequest: {
          id: PR_NODE_ID,
          number: 42,
          url: "https://github.com/acme/app/pull/42",
          title: "Add unified GitHub client",
          state: overrides.state ?? "OPEN",
          isDraft: overrides.isDraft ?? false,
          headRefName: "feat/direct-github",
          headRefOid: overrides.headRefOid ?? HEAD_SHA,
          headRepository:
            "headRepository" in overrides
              ? overrides.headRepository
              : { nameWithOwner: "acme/app" },
          baseRefName: "main",
          mergeable: overrides.mergeable ?? "MERGEABLE",
          mergeStateStatus: overrides.mergeStateStatus ?? "CLEAN",
          reviewDecision: "reviewDecision" in overrides ? overrides.reviewDecision : "APPROVED",
          isMergeQueueEnabled: overrides.isMergeQueueEnabled ?? false,
          isInMergeQueue: overrides.isInMergeQueue ?? false,
          autoMergeRequest: "autoMergeRequest" in overrides ? overrides.autoMergeRequest : null,
          commits: {
            nodes: [
              {
                commit: {
                  oid: overrides.headRefOid ?? HEAD_SHA,
                  statusCheckRollup: {
                    contexts: {
                      pageInfo: { hasNextPage: false, endCursor: null },
                      nodes: overrides.checks ?? [
                        {
                          __typename: "CheckRun",
                          name: "CI / test",
                          status: "COMPLETED",
                          conclusion: "SUCCESS",
                          detailsUrl: "https://github.com/acme/app/actions/runs/100/job/200",
                          startedAt: "2026-04-01T10:00:00Z",
                          completedAt: "2026-04-01T10:02:00Z",
                          title: "All tests passed",
                          summary: null,
                          checkSuite: {
                            workflowRun: {
                              event: "pull_request",
                              workflow: { name: "CI" },
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            ],
          },
          reviewThreads: {
            pageInfo: {
              hasNextPage: overrides.threadsHasNextPage ?? false,
              endCursor: overrides.threadsEndCursor ?? null,
            },
            nodes: overrides.threads ?? [],
          },
        },
      },
    },
  };
}

describe("GitHubApiClient", () => {
  it("sets standard headers, redirect:error, maps 401 and 403 permission hints, and retries short 429 on GET", async () => {
    let attempts = 0;
    const slept: number[] = [];
    const { client, calls } = mockClient(
      (url, init) => {
        const headers = new Headers(init.headers);
        expect(headers.get("accept")).toBe("application/vnd.github+json");
        expect(headers.get("x-github-api-version")).toBe("2022-11-28");
        expect(headers.get("authorization")).toBe("Bearer ghu_test_token_1234567890");
        expect(init.redirect).toBe("error");
        if (url.pathname === "/rate-limited") {
          attempts++;
          if (attempts === 1) {
            return new Response(null, { status: 429, headers: { "retry-after": "1" } });
          }
          return jsonResponse({ ok: true });
        }
        if (url.pathname === "/unauth") {
          return new Response(null, { status: 401 });
        }
        if (url.pathname === "/perm") {
          return new Response(JSON.stringify({ message: "Resource not accessible" }), {
            status: 403,
            headers: { "x-accepted-github-permissions": "pull_requests=write" },
          });
        }
        throw new Error(`unexpected ${url}`);
      },
      {
        sleep: async (ms) => {
          slept.push(ms);
        },
      },
    );

    expect(await client.json("/rate-limited")).toEqual({ ok: true });
    expect(slept).toEqual([1000]);
    expect(calls).toHaveLength(2);

    await expect(client.json("/unauth")).rejects.toThrow(RECONNECT_MESSAGE);
    await expect(client.json("/perm")).rejects.toThrow(PERMISSION_HINT);
  });

  it("validates nextLink origins", () => {
    expect(
      nextLink(
        '<https://api.github.com/user/repos?page=2>; rel="next", <https://api.github.com/user/repos?page=5>; rel="last"',
      ),
    ).toBe("https://api.github.com/user/repos?page=2");
    expect(nextLink('<https://api.github.com/user/repos?page=1>; rel="prev"')).toBeNull();
    expect(() => nextLink('<https://evil.example/user/repos?page=2>; rel="next"')).toThrow(
      "Invalid GitHub pagination origin",
    );
  });

  it("downloads job log tail with redirect:manual, validates https Location, and strips Authorization on blob fetch", async () => {
    const lines = `${Array.from({ length: 200 }, (_, i) => `line-${i + 1}`).join("\n")}\n`;
    const { client, calls } = mockClient((url, init) => {
      if (url.origin === "https://api.github.com") {
        expect(init.redirect).toBe("manual");
        expect(new Headers(init.headers).get("authorization")).toBe(
          "Bearer ghu_test_token_1234567890",
        );
        if (url.pathname === "/repos/acme/app/actions/jobs/200/logs") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://pipelines.actions.githubusercontent.com/blob?sig=abc" },
          });
        }
        if (url.pathname === "/repos/acme/app/actions/jobs/201/logs") {
          return new Response(null, {
            status: 302,
            headers: { location: "http://insecure.example/blob" },
          });
        }
      }
      if (url.origin === "https://pipelines.actions.githubusercontent.com") {
        expect(init.redirect).toBe("error");
        expect(new Headers(init.headers).get("authorization")).toBeNull();
        return new Response(lines, { status: 200 });
      }
      throw new Error(`unexpected ${url}`);
    });

    const tail = await client.downloadJobLogTail(
      "/repos/acme/app/actions/jobs/200/logs",
      65536,
      150,
    );
    expect(tail.lineCount).toBe(150);
    expect(tail.truncated).toBe(true);
    expect(tail.outputTail.startsWith("line-51\n")).toBe(true);
    expect(tail.outputTail.endsWith("line-200\n")).toBe(true);
    expect(calls).toHaveLength(2);

    await expect(
      client.downloadJobLogTail("/repos/acme/app/actions/jobs/201/logs"),
    ).rejects.toThrow("Invalid GitHub job log redirect URL");
  });

  it("caps job log tail by maxBytes without breaking UTF-8 sequences", async () => {
    const { client } = mockClient((url) => {
      if (url.origin === "https://api.github.com") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://blob.example/log.txt" },
        });
      }
      // 3-byte UTF-8 characters repeated
      return new Response(`${"€".repeat(30)}\nend\n`, { status: 200 });
    });

    const tail = await client.downloadJobLogTail("/repos/acme/app/actions/jobs/1/logs", 20, 150);
    expect(tail.truncated).toBe(true);
    expect(Buffer.byteLength(tail.outputTail)).toBeLessThanOrEqual(20);
    expect(tail.outputTail).not.toContain("\ufffd");
    expect(tail.outputTail.endsWith("end\n")).toBe(true);
  });
});

describe("direct GitHub PR operations", () => {
  it("views a PR with CheckRun + StatusContext checks and paginated unresolved review threads", async () => {
    const { client } = mockClient((_url, init) => {
      const { query, variables } = JSON.parse(String(init.body));
      if (query.includes("pullRequests(headRefName:")) {
        return jsonResponse({
          data: {
            repository: {
              pullRequests: {
                nodes: [
                  {
                    id: "PR_closed",
                    number: 10,
                    url: "https://github.com/acme/app/pull/10",
                    state: "CLOSED",
                    headRefName: "feat/direct-github",
                    headRepository: { nameWithOwner: "acme/app" },
                  },
                  {
                    id: PR_NODE_ID,
                    number: 42,
                    url: "https://github.com/acme/app/pull/42",
                    state: "OPEN",
                    headRefName: "feat/direct-github",
                    headRepository: { nameWithOwner: "acme/app" },
                  },
                ],
              },
            },
          },
        });
      }
      if (query.includes("statusCheckRollup")) {
        return jsonResponse(
          makePrDetailPayload({
            checks: [
              {
                __typename: "CheckRun",
                name: "build",
                status: "COMPLETED",
                conclusion: "SUCCESS",
                detailsUrl: "https://github.com/acme/app/actions/runs/100/job/200",
                startedAt: "2026-04-01T10:00:00Z",
                completedAt: "2026-04-01T10:01:00Z",
                title: "Build ok",
                checkSuite: { workflowRun: { event: "push", workflow: { name: "CI" } } },
              },
              {
                __typename: "StatusContext",
                context: "deploy/preview",
                state: "PENDING",
                targetUrl: "https://preview.example/42",
                createdAt: "2026-04-01T10:00:30Z",
                description: "Deploying",
              },
            ],
            threadsHasNextPage: true,
            threadsEndCursor: "cur_t1",
            threads: [
              {
                id: "t_resolved",
                isResolved: true,
                isOutdated: false,
                path: "a.ts",
                line: 1,
                startLine: null,
                diffSide: "RIGHT",
                comments: { pageInfo: { hasNextPage: false }, nodes: [] },
              },
              {
                id: "t_open_1",
                isResolved: false,
                isOutdated: false,
                path: "src/index.ts",
                line: 12,
                startLine: 10,
                diffSide: "RIGHT",
                comments: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    {
                      id: "c_1",
                      author: { login: "bob" },
                      body: "Please rename this helper",
                      url: "https://github.com/acme/app/pull/42#discussion_r1",
                      createdAt: "2026-04-01T10:05:00Z",
                    },
                  ],
                },
              },
            ],
          }),
        );
      }
      if (variables.cursor === "cur_t1") {
        return jsonResponse({
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: "t_open_2",
                      isResolved: false,
                      isOutdated: true,
                      path: "src/other.ts",
                      line: 3,
                      startLine: null,
                      diffSide: "LEFT",
                      comments: {
                        pageInfo: { hasNextPage: false },
                        nodes: [
                          {
                            id: "c_2",
                            author: null,
                            body: "Nit",
                            url: "https://github.com/acme/app/pull/42#discussion_r2",
                            createdAt: "2026-04-01T10:06:00Z",
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        });
      }
      throw new Error(`unexpected query: ${query}`);
    });

    const result = await viewPullRequest(client, {
      repository: "acme/app",
      branch: "feat/direct-github",
    });
    expect(result.github).toEqual({ available: true, reason: null });
    expect(result.snapshot.status).toBe("ready");
    expect(result.snapshot.pullRequest?.number).toBe(42);
    expect(result.snapshot.pullRequest?.nodeId).toBe(PR_NODE_ID);
    expect(result.snapshot.checks.map((c) => `${c.name}:${c.bucket}`)).toEqual([
      "build:pass",
      "deploy/preview:pending",
    ]);
    expect(result.snapshot.threads.map((t) => t.id)).toEqual(["t_open_1", "t_open_2"]);
    expect(result.snapshot.threadsComplete).toBe(true);
    expect(result.snapshot.checksComplete).toBe(true);
  });

  it("downloads failed CI logs via check-run -> Actions run -> job -> signed blob without auth", async () => {
    const authOnBlob: Array<string | null> = [];
    const { client } = mockClient((url, init) => {
      if (url.pathname === "/graphql") {
        return jsonResponse(
          makePrDetailPayload({
            checks: [
              {
                __typename: "CheckRun",
                name: "unit-tests",
                status: "COMPLETED",
                conclusion: "FAILURE",
                detailsUrl: "https://github.com/acme/app/runs/555",
                startedAt: "2026-04-01T10:00:00Z",
                completedAt: "2026-04-01T10:01:00Z",
                title: "Failed",
                checkSuite: { workflowRun: { event: "pull_request", workflow: { name: "CI" } } },
              },
            ],
          }),
        );
      }
      if (url.pathname === "/repos/acme/app/check-runs/555") {
        return jsonResponse({
          id: 555,
          head_sha: HEAD_SHA,
          details_url: "https://github.com/acme/app/actions/runs/777/attempts/2",
        });
      }
      if (url.pathname === "/repos/acme/app/actions/runs/777") {
        return jsonResponse({
          id: 777,
          head_sha: HEAD_SHA,
          run_attempt: 2,
          status: "completed",
          repository: { full_name: "acme/app" },
        });
      }
      if (url.pathname === "/repos/acme/app/actions/runs/777/attempts/2/jobs") {
        return jsonResponse({
          jobs: [{ id: 888, name: "unit-tests" }],
        });
      }
      if (url.pathname === "/repos/acme/app/actions/jobs/888") {
        return jsonResponse({
          id: 888,
          run_id: 777,
          run_attempt: 2,
          status: "completed",
        });
      }
      if (url.pathname === "/repos/acme/app/actions/jobs/888/logs") {
        expect(init.redirect).toBe("manual");
        return new Response(null, {
          status: 302,
          headers: { location: "https://actions-logs.example/signed-888" },
        });
      }
      if (url.origin === "https://actions-logs.example") {
        authOnBlob.push(new Headers(init.headers).get("authorization"));
        return new Response("AssertionError: expected 1 to be 2\n", { status: 200 });
      }
      throw new Error(`unexpected ${url}`);
    });

    const logs = await failedPullRequestLogs(client, {
      repository: "acme/app",
      number: 42,
      expectedHeadOid: HEAD_SHA,
    });
    expect(logs.status).toBe("ready");
    expect(logs.complete).toBe(true);
    expect(logs.jobs).toHaveLength(1);
    expect(logs.jobs[0]).toMatchObject({
      name: "unit-tests",
      status: "available",
      runId: "777",
      jobId: "888",
      attempt: 2,
      lineCount: 1,
      outputTail: "AssertionError: expected 1 to be 2\n",
    });
    expect(authOnBlob).toEqual([null]);
  });

  it("rejects failedPullRequestLogs when PR head SHA changed", async () => {
    const { client } = mockClient(() =>
      jsonResponse(makePrDetailPayload({ headRefOid: "c".repeat(40) })),
    );
    await expect(
      failedPullRequestLogs(client, {
        repository: "acme/app",
        number: 42,
        expectedHeadOid: HEAD_SHA,
      }),
    ).rejects.toThrow("PR head changed");
  });

  it("verifies merge eligibility, squash-merges with expectedHeadOid, and reconciles uncertain outcomes via MERGED_QUERY", async () => {
    let mode: "ok" | "502_merged" | "502_unknown" | "denied_405" = "ok";
    let putCalls = 0;
    const { client } = mockClient((url, init) => {
      if (url.pathname === "/graphql") {
        const { query } = JSON.parse(String(init.body));
        if (query.includes("mergeCommit")) {
          return jsonResponse({
            data: {
              repository: {
                pullRequest:
                  mode === "502_merged"
                    ? {
                        id: PR_NODE_ID,
                        state: "MERGED",
                        headRefOid: HEAD_SHA,
                        mergeCommit: { oid: MERGE_SHA },
                      }
                    : {
                        id: PR_NODE_ID,
                        state: "OPEN",
                        headRefOid: HEAD_SHA,
                        mergeCommit: null,
                      },
              },
            },
          });
        }
        return jsonResponse(makePrDetailPayload());
      }
      if (url.pathname === "/repos/acme/app/pulls/42/merge") {
        putCalls++;
        expect(init.method).toBe("PUT");
        expect(JSON.parse(String(init.body))).toEqual({
          sha: HEAD_SHA,
          merge_method: "squash",
        });
        if (mode === "ok") {
          return jsonResponse({ merged: true, sha: MERGE_SHA });
        }
        if (mode === "denied_405") {
          return jsonResponse({ message: "Pull Request is not mergeable" }, 405);
        }
        return new Response("Bad Gateway", { status: 502 });
      }
      throw new Error(`unexpected ${url}`);
    });

    const input = {
      repository: "acme/app",
      number: 42,
      expectedHeadOid: HEAD_SHA,
      expectedPullRequestNodeId: PR_NODE_ID,
    };

    // 1. Confirmed squash merge
    const merged = await mergePullRequest(client, input);
    expect(merged).toMatchObject({
      status: "merged",
      repository: "acme/app",
      number: 42,
      mergeCommitOid: MERGE_SHA,
    });
    expect(putCalls).toBe(1);

    // 2. 502 reconciled as merged via GraphQL MERGED_QUERY (PUT is never retried)
    mode = "502_merged";
    const reconciled = await mergePullRequest(client, input);
    expect(reconciled).toMatchObject({
      status: "merged",
      mergeCommitOid: MERGE_SHA,
    });
    expect(putCalls).toBe(2);

    // 3. 502 where MERGED_QUERY shows still OPEN -> outcome_unknown
    mode = "502_unknown";
    const unknown = await mergePullRequest(client, input);
    expect(unknown.status).toBe("outcome_unknown");
    expect(putCalls).toBe(3);

    // 4. 405 -> PiFiError("conflict")
    mode = "denied_405";
    await expect(mergePullRequest(client, input)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof PiFiError &&
        err.code === "conflict" &&
        err.message.includes("not mergeable"),
    );
  });

  it("refuses merge before PUT when PR is draft, has failing checks, or squash merge is disabled", async () => {
    let putCalled = false;
    let payload = makePrDetailPayload({ isDraft: true });
    const { client } = mockClient((url) => {
      if (url.pathname === "/graphql") return jsonResponse(payload);
      putCalled = true;
      return jsonResponse({ merged: true, sha: MERGE_SHA });
    });

    const input = {
      repository: "acme/app",
      number: 42,
      expectedHeadOid: HEAD_SHA,
      expectedPullRequestNodeId: PR_NODE_ID,
    };

    await expect(mergePullRequest(client, input)).rejects.toThrow("Draft PRs cannot be merged");
    payload = makePrDetailPayload({ squashMergeAllowed: false });
    await expect(mergePullRequest(client, input)).rejects.toThrow("Squash merging is disabled");
    payload = makePrDetailPayload({
      checks: [
        {
          __typename: "CheckRun",
          name: "ci",
          status: "COMPLETED",
          conclusion: "FAILURE",
          detailsUrl: null,
          startedAt: null,
          completedAt: null,
          title: null,
          checkSuite: null,
        },
      ],
    });
    await expect(mergePullRequest(client, input)).rejects.toThrow(
      "Checks are not all passing or skipped",
    );
    expect(putCalled).toBe(false);
  });
});

describe("direct GitHub issues & board operations", () => {
  const sampleIssueNode = (number: number, extra: Record<string, unknown> = {}) => ({
    id: `I_${number}`,
    number,
    title: `Issue ${number}`,
    url: `https://github.com/acme/app/issues/${number}`,
    state: "OPEN",
    repository: { nameWithOwner: "acme/app" },
    assignees: { nodes: [{ login: "alice" }] },
    linkedBranches: {
      nodes: [{ ref: { name: `${number}-fix`, repository: { nameWithOwner: "acme/app" } } }],
    },
    closedByPullRequestsReferences: { nodes: [] },
    parent: null,
    subIssuesSummary: { total: 2, completed: 1 },
    ...extra,
  });

  it("paginates repository issues, fetches single issues, and truncates long descriptions safely", async () => {
    const longBody = `${"x".repeat(32767)}\u{1F600}trailing`;
    const { client } = mockClient((_url, init) => {
      const { query, variables } = JSON.parse(String(init.body));
      if (query.includes("issues(states:[OPEN]")) {
        return jsonResponse({
          data: {
            repository: {
              issues: {
                pageInfo: { hasNextPage: true, endCursor: "cur_1" },
                nodes: [sampleIssueNode(7)],
              },
            },
          },
        });
      }
      if (query.includes("issue(number:$number){body}")) {
        if (variables.number === 404) {
          return jsonResponse({ data: { repository: { issue: null } } });
        }
        return jsonResponse({ data: { repository: { issue: { body: longBody } } } });
      }
      if (query.includes("issue(number:$number){")) {
        return jsonResponse({
          data: { repository: { issue: sampleIssueNode(7) } },
        });
      }
      throw new Error(`unexpected ${query}`);
    });

    const page = await repoIssuesPage(client, { repository: "acme/app" });
    expect(page.nextCursor).toBe("cur_1");
    expect(page.items[0]).toMatchObject({
      itemId: "I_7",
      number: 7,
      branches: ["7-fix"],
      subIssues: { total: 2, completed: 1 },
    });

    const single = await repoIssue(client, { repository: "acme/app", number: 7 });
    expect(single.state).toBe("OPEN");
    expect(single.issue.number).toBe(7);

    const desc = await describeIssue(client, { repository: "acme/app", number: 7 });
    expect(desc.truncated).toBe(true);
    // Avoids splitting the surrogate pair at index 32767.
    expect(desc.body.length).toBe(32767);

    await expect(describeIssue(client, { repository: "acme/app", number: 404 })).rejects.toSatisfy(
      (err: unknown) => err instanceof PiFiError && err.code === "not_found",
    );
  });

  it("reads status, labels and author only on detailed pages", async () => {
    const queries: string[] = [];
    const { client } = mockClient((_url, init) => {
      const { query } = JSON.parse(String(init.body));
      queries.push(query);
      const detail = query.includes("status{name}");
      return jsonResponse({
        data: {
          repository: {
            issues: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                sampleIssueNode(
                  9,
                  detail
                    ? {
                        status: { name: "Todo" },
                        labels: { nodes: [{ name: "bug" }, { name: "agent" }] },
                        author: { login: "bob" },
                      }
                    : {},
                ),
              ],
            },
          },
        },
      });
    });
    const plain = await repoIssuesPage(client, { repository: "acme/app" });
    expect(queries[0]).not.toContain("status{name}");
    expect(plain.items[0]).not.toHaveProperty("status");
    expect(plain.items[0]).not.toHaveProperty("labels");
    const detailed = await repoIssuesPage(client, { repository: "acme/app", detail: true });
    expect(queries[1]).toContain("status{name}");
    expect(detailed.items[0]).toMatchObject({
      status: "Todo",
      labels: ["bug", "agent"],
      author: "bob",
    });
  });

  it("syncs board issues with priority ranking and skips waiting backlog cards", async () => {
    const { client } = mockClient((_url, init) => {
      const { query } = JSON.parse(String(init.body));
      expect(query).toContain("projectV2(number:$number)");
      return jsonResponse({
        data: {
          viewer: { login: "alice" },
          repositoryOwner: {
            projectV2: {
              id: "PVT_1",
              field: {
                id: "PVTF_status",
                options: [
                  { id: "opt_backlog", name: "Backlog" },
                  { id: "opt_todo", name: "Todo" },
                  { id: "opt_inprog", name: "In progress" },
                ],
              },
              items: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    id: "PVTI_waiting",
                    fieldValueByName: { name: "Backlog", optionId: "opt_backlog" },
                    priority: null,
                    content: sampleIssueNode(1, { linkedBranches: { nodes: [] } }),
                  },
                  {
                    id: "PVTI_started_backlog",
                    fieldValueByName: { name: "Backlog", optionId: "opt_backlog" },
                    priority: {
                      name: "P0",
                      optionId: "p0",
                      field: {
                        options: [
                          { id: "p0", name: "P0" },
                          { id: "p1", name: "P1" },
                        ],
                      },
                    },
                    content: sampleIssueNode(2),
                  },
                  {
                    id: "PVTI_todo",
                    fieldValueByName: { name: "Todo", optionId: "opt_todo" },
                    priority: {
                      name: "P1",
                      optionId: "p1",
                      field: {
                        options: [
                          { id: "p0", name: "P0" },
                          { id: "p1", name: "P1" },
                        ],
                      },
                    },
                    content: sampleIssueNode(3, { linkedBranches: { nodes: [] } }),
                  },
                ],
              },
            },
          },
        },
      });
    });

    const synced = await syncIssues(client, {
      owner: "acme",
      repositories: null,
      follow: "board",
      backlog: ["Backlog"],
      board: { projectNumber: 5, statusField: "Status", priorityField: "Priority" },
    });
    expect(synced.login).toBe("alice");
    expect(synced.items.map((i) => i.number)).toEqual([2, 3]);
    expect(synced.items[0]?.board?.priority).toEqual({ name: "P0", rank: 0 });
    expect(synced.items[1]?.board?.priority).toEqual({ name: "P1", rank: 1 });
  });

  it("verifies assignees and expectedOptionId before moving a board card", async () => {
    let assignees = [{ login: "alice" }];
    let currentOption: string | null = "opt_todo";
    let moved = 0;

    const { client } = mockClient((_url, init) => {
      const { query } = JSON.parse(String(init.body));
      if (query.includes("updateProjectV2ItemFieldValue")) {
        moved++;
        return jsonResponse({
          data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: "PVTI_1" } } },
        });
      }
      return jsonResponse({
        data: {
          node: {
            content: { assignees: { nodes: assignees } },
            fieldValueByName: currentOption ? { optionId: currentOption } : null,
          },
        },
      });
    });

    const baseReq = {
      projectId: "PVT_1",
      projectItemId: "PVTI_1",
      fieldId: "PVTF_status",
      statusField: "Status",
      optionId: "opt_inprog",
      expectedOptionId: "opt_todo",
      login: "alice",
      allowShared: false,
    };

    expect(await setIssueStatus(client, baseReq)).toEqual({ status: "moved" });
    expect(moved).toBe(1);

    // Stale column
    currentOption = "opt_done";
    expect(await setIssueStatus(client, baseReq)).toEqual({ status: "skipped", reason: "stale" });

    // Shared issue when allowShared is false
    currentOption = "opt_todo";
    assignees = [{ login: "alice" }, { login: "bob" }];
    expect(await setIssueStatus(client, baseReq)).toEqual({ status: "skipped", reason: "shared" });

    // Unassigned
    assignees = [];
    expect(await setIssueStatus(client, baseReq)).toEqual({
      status: "skipped",
      reason: "not_assigned",
    });
    expect(await setIssueStatus(client, { ...baseReq, allowUnassigned: true })).toEqual({
      status: "moved",
    });
    expect(moved).toBe(2);
  });

  it("creates a linked branch after preflight checks and refuses when branch already exists", async () => {
    let existing = false;
    let mutations = 0;
    const { client } = mockClient((_url, init) => {
      const { query, variables } = JSON.parse(String(init.body));
      if (query.includes("createLinkedBranch")) {
        mutations++;
        expect(variables).toEqual({
          issueId: "I_42",
          oid: HEAD_SHA,
          name: "42-add-pat",
        });
        return jsonResponse({
          data: {
            createLinkedBranch: {
              linkedBranch: { id: "LB_1", ref: { name: "42-add-pat" } },
            },
          },
        });
      }
      return jsonResponse({
        data: {
          repository: {
            issue: { id: "I_42" },
            baseRef: { target: { oid: HEAD_SHA } },
            existingRef: existing ? { id: "REF_existing" } : null,
          },
        },
      });
    });

    const created = await createLinkedBranch(client, {
      repository: "acme/app",
      number: 42,
      branch: "42-add-pat",
      base: "main",
    });
    expect(created).toEqual({ branch: "42-add-pat" });
    expect(mutations).toBe(1);

    existing = true;
    await expect(
      createLinkedBranch(client, {
        repository: "acme/app",
        number: 42,
        branch: "42-add-pat",
        base: "main",
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof PiFiError &&
        err.code === "conflict" &&
        err.message.includes("already exists"),
    );
    expect(mutations).toBe(1);
  });

  it("does not retry GraphQL mutations on 429 rate limit", async () => {
    let calls = 0;
    const { client } = mockClient(() => {
      calls++;
      return new Response(null, { status: 429, headers: { "retry-after": "1" } });
    });

    await expect(
      client.graphql("mutation($id:ID!){ deleteThing(id:$id){ id } }", { id: "1" }),
    ).rejects.toSatisfy((err: unknown) => err instanceof GitHubApiError && err.status === 429);
    expect(calls).toBe(1);
  });

  it("routes REST and GraphQL requests to /api/v3 and /api/graphql for custom authorities", async () => {
    const urls: string[] = [];
    const client = new GitHubApiClient(
      "token",
      async (input) => {
        const url = String(input);
        urls.push(url);
        if (url.endsWith("/api/v3/user")) return jsonResponse({ login: "corp" });
        if (url.endsWith("/api/graphql"))
          return jsonResponse({ data: { viewer: { login: "corp" } } });
        return jsonResponse({}, 404);
      },
      { authority: "github.corp.example", maxRetries: 0 },
    );
    expect(await client.json("/user")).toEqual({ login: "corp" });
    expect(await client.graphql("query { viewer { login } }")).toEqual({
      viewer: { login: "corp" },
    });
    expect(urls).toEqual([
      "https://github.corp.example/api/v3/user",
      "https://github.corp.example/api/graphql",
    ]);
  });
});

describe("pull request creation and commit checks", () => {
  const input = {
    repository: "acme/app",
    head: "12-fix",
    base: "main",
    title: "fix: things",
    body: "Closes #12",
    draft: true,
  };

  it("opens a pull request", async () => {
    const { client, calls } = mockClient(() =>
      jsonResponse(
        { number: 42, html_url: "https://github.com/acme/app/pull/42", draft: true },
        201,
      ),
    );
    expect(await createPullRequest(client, input)).toEqual({
      number: 42,
      url: "https://github.com/acme/app/pull/42",
      draft: true,
      existing: false,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.pathname).toBe("/repos/acme/app/pulls");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      title: "fix: things",
      body: "Closes #12",
      head: "12-fix",
      base: "main",
      draft: true,
    });
  });

  it("appends a closing keyword for each issue the body does not close", async () => {
    const created = () =>
      jsonResponse(
        { number: 42, html_url: "https://github.com/acme/app/pull/42", draft: true },
        201,
      );
    let { client, calls } = mockClient(created);
    await createPullRequest(client, { ...input, body: "Fixes #12\n", closes: [9, 12] });
    expect(JSON.parse(String(calls[0]!.init.body)).body).toBe("Fixes #12\n\nCloses #9");
    ({ client, calls } = mockClient(created));
    await createPullRequest(client, { ...input, body: "Some text\n" });
    expect(JSON.parse(String(calls[0]!.init.body)).body).toBe("Some text\n");
  });

  it("returns the open pull request when one already exists", async () => {
    const { client } = mockClient((url, init) => {
      if (url.pathname.endsWith("/pulls")) {
        return jsonResponse(
          {
            message: "Validation Failed",
            errors: [{ message: "A pull request already exists for acme:12-fix." }],
          },
          422,
        );
      }
      const { query } = JSON.parse(String(init.body));
      if (query.includes("pullRequests(headRefName")) {
        return jsonResponse({
          data: {
            repository: {
              pullRequests: {
                nodes: [
                  {
                    id: PR_NODE_ID,
                    number: 42,
                    url: "https://github.com/acme/app/pull/42",
                    state: "OPEN",
                    headRefName: "12-fix",
                    headRepository: { nameWithOwner: "acme/app" },
                  },
                ],
              },
            },
          },
        });
      }
      const payload = makePrDetailPayload({ isDraft: true });
      payload.data.repository.pullRequest.headRefName = "12-fix";
      return jsonResponse(payload);
    });
    expect(await createPullRequest(client, input)).toMatchObject({
      number: 42,
      draft: true,
      existing: true,
    });
  });

  it("reports other refusals as invalid requests", async () => {
    const { client } = mockClient(() =>
      jsonResponse(
        { message: "Validation Failed", errors: [{ message: "No commits between" }] },
        422,
      ),
    );
    await expect(createPullRequest(client, input)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof PiFiError &&
        err.code === "invalid_request" &&
        /No commits/.test(err.message),
    );
  });

  const rollup =
    (nodes: unknown[] | null, state = "X", totalCount: number | undefined = undefined) =>
    () =>
      jsonResponse({
        data: {
          repository: {
            object: {
              url: "https://github.com/acme/app/commit/abc",
              statusCheckRollup: nodes
                ? { state, contexts: { totalCount: totalCount ?? nodes.length, nodes } }
                : null,
            },
          },
        },
      });
  const run = (conclusion: string | null, status = "COMPLETED") => ({
    __typename: "CheckRun",
    name: `c-${conclusion}`,
    status,
    conclusion,
    detailsUrl: null,
    startedAt: null,
    completedAt: null,
    title: null,
    checkSuite: null,
  });

  it("maps a commit's check rollup", async () => {
    const sha = HEAD_SHA;
    let c = mockClient(rollup([])).client;
    expect(await commitChecks(c, { repository: "acme/app", sha })).toEqual({
      state: "none",
      total: 0,
      failing: 0,
      url: "https://github.com/acme/app/commit/abc/checks",
    });
    c = mockClient(rollup([run("SUCCESS"), run("FAILURE")])).client;
    expect(await commitChecks(c, { repository: "acme/app", sha })).toMatchObject({
      state: "fail",
      total: 2,
      failing: 1,
    });
    c = mockClient(rollup([run("SUCCESS"), run(null, "IN_PROGRESS")])).client;
    expect((await commitChecks(c, { repository: "acme/app", sha })).state).toBe("pending");
    c = mockClient(rollup([run("SUCCESS"), run("SKIPPED")])).client;
    expect((await commitChecks(c, { repository: "acme/app", sha })).state).toBe("pass");
  });

  it("reads a commit with no rollup yet as pending, so polling continues", async () => {
    const c = mockClient(rollup(null)).client;
    expect(await commitChecks(c, { repository: "acme/app", sha: HEAD_SHA })).toEqual({
      state: "pending",
      total: 0,
      failing: 0,
      url: "https://github.com/acme/app/commit/abc/checks",
    });
  });

  it("trusts the rollup state over the first 100 contexts", async () => {
    const sha = HEAD_SHA;
    const hundred = Array.from({ length: 100 }, () => run("SUCCESS"));
    let c = mockClient(rollup(hundred, "FAILURE", 130)).client;
    const failed = await commitChecks(c, { repository: "acme/app", sha });
    expect(failed).toMatchObject({ state: "fail", total: 130 });
    expect(failed.failing).toBeGreaterThanOrEqual(1);
    c = mockClient(rollup([run("SUCCESS")], "PENDING", 2)).client;
    expect((await commitChecks(c, { repository: "acme/app", sha })).state).toBe("pending");
    c = mockClient(rollup([run("SUCCESS"), run(null, "IN_PROGRESS")], "SUCCESS")).client;
    expect(await commitChecks(c, { repository: "acme/app", sha })).toMatchObject({
      state: "pass",
      total: 2,
    });
  });

  it("does not count runs a newer push cancelled as failures", async () => {
    const sha = HEAD_SHA;
    // The commit before a new push: its runs were cancelled, and GitHub rolls it up as FAILURE.
    let c = mockClient(
      rollup([run("CANCELLED"), run("CANCELLED"), run("SUCCESS")], "FAILURE"),
    ).client;
    expect(await commitChecks(c, { repository: "acme/app", sha })).toMatchObject({
      state: "none",
      failing: 0,
      total: 3,
    });
    // A real failure next to cancelled runs is still a failure, counted once.
    c = mockClient(rollup([run("CANCELLED"), run("FAILURE")], "FAILURE")).client;
    expect(await commitChecks(c, { repository: "acme/app", sha })).toMatchObject({
      state: "fail",
      failing: 1,
    });
    // Contexts that were not read may hold the failure: then it stays one.
    c = mockClient(rollup([run("CANCELLED")], "FAILURE", 130)).client;
    expect((await commitChecks(c, { repository: "acme/app", sha })).state).toBe("fail");
  });
});

describe("branchHeads", () => {
  it("sends names as variables and maps a missing ref to null", async () => {
    const { client, calls } = mockClient(() =>
      jsonResponse({ data: { repository: { b0: { target: { oid: HEAD_SHA } }, b1: null } } }),
    );
    const out = await branchHeads(client, {
      repository: "acme/app",
      branches: ["main", 'we"ird'],
    });
    expect(out).toEqual({ heads: { main: HEAD_SHA, 'we"ird': null } });
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body.variables).toMatchObject({
      owner: "acme",
      name: "app",
      b0: "refs/heads/main",
      b1: 'refs/heads/we"ird',
    });
    expect(body.query).not.toContain("we");
  });

  it("makes no request for an empty list", async () => {
    const { client, calls } = mockClient(() => jsonResponse({}));
    expect(await branchHeads(client, { repository: "acme/app", branches: [] })).toEqual({
      heads: {},
    });
    expect(calls).toHaveLength(0);
  });
});

describe("myOpenPullRequests", () => {
  it("keeps the viewer's same-repository pull requests and maps closes", async () => {
    const pr = (n: number, author: string, head: string) => ({
      number: n,
      title: `t${n}`,
      url: `https://github.com/acme/app/pull/${n}`,
      isDraft: false,
      headRefName: `b${n}`,
      headRefOid: HEAD_SHA,
      baseRefName: "main",
      author: { login: author },
      headRepository: { nameWithOwner: head },
      closingIssuesReferences: {
        nodes: [
          {
            id: "I_1",
            number: 5,
            title: "x",
            url: "u1",
            repository: { nameWithOwner: "Acme/App" },
          },
          { id: "I_2", number: 6, title: "y", url: "u2", repository: { nameWithOwner: "o/other" } },
        ],
      },
    });
    const { client } = mockClient(() =>
      jsonResponse({
        data: {
          viewer: { login: "Me" },
          repository: {
            pullRequests: {
              nodes: [pr(1, "me", "acme/app"), pr(2, "someone", "acme/app"), pr(3, "me", "me/app")],
            },
          },
        },
      }),
    );
    const out = await myOpenPullRequests(client, { repository: "acme/app" });
    expect(out.login).toBe("Me");
    expect(out.items.map((i) => i.number)).toEqual([1]);
    expect(out.items[0]?.closes).toEqual([{ nodeId: "I_1", number: 5, title: "x", url: "u1" }]);
  });

  it("pages until GitHub reports no next page", async () => {
    const pr = (n: number) => ({
      number: n,
      title: `t${n}`,
      url: `https://github.com/acme/app/pull/${n}`,
      isDraft: false,
      headRefName: `b${n}`,
      headRefOid: HEAD_SHA,
      baseRefName: "main",
      author: { login: "me" },
      headRepository: { nameWithOwner: "acme/app" },
      closingIssuesReferences: { nodes: [] },
    });
    const pages: Record<string, { nodes: unknown[]; next: string | null }> = {
      first: { nodes: [pr(1), pr(2)], next: "c1" },
      c1: { nodes: [pr(3)], next: null },
    };
    const { client, calls } = mockClient((_url, init) => {
      const { variables } = JSON.parse(String(init.body));
      const page = pages[variables.after ?? "first"]!;
      return jsonResponse({
        data: {
          viewer: { login: "me" },
          repository: {
            pullRequests: {
              pageInfo: { hasNextPage: page.next !== null, endCursor: page.next ?? "end" },
              nodes: page.nodes,
            },
          },
        },
      });
    });
    const out = await myOpenPullRequests(client, { repository: "acme/app" });
    expect(out.items.map((i) => i.number)).toEqual([1, 2, 3]);
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[1]!.init.body)).variables.after).toBe("c1");
  });
});

describe("retargetPullRequest", () => {
  it("sends the PATCH body and returns the new base", async () => {
    const { client, calls } = mockClient(() => jsonResponse({ base: { ref: "dev" } }));
    expect(
      await retargetPullRequest(client, { repository: "acme/app", number: 7, base: "dev" }),
    ).toEqual({
      base: "dev",
    });
    expect(calls[0]?.url.pathname).toBe("/repos/acme/app/pulls/7");
    expect(calls[0]?.init.method).toBe("PATCH");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ base: "dev" });
  });

  it("maps a 422 to invalid_request", async () => {
    const { client } = mockClient(() =>
      jsonResponse({ message: "Validation Failed", errors: [{ message: "Base is invalid" }] }, 422),
    );
    await expect(
      retargetPullRequest(client, { repository: "acme/app", number: 7, base: "nope" }),
    ).rejects.toSatisfy((e) => e instanceof PiFiError && e.code === "invalid_request");
  });
});
