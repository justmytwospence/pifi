import { createHash } from "node:crypto";
import {
  BranchHeads,
  CommitChecks,
  CreatedPullRequest,
  type DirectBranchHeadsInput,
  type DirectCommitChecksInput,
  type DirectCreatePullRequestInput,
  type DirectPrLogsInput,
  type DirectPrMergeInput,
  type DirectPrViewInput,
  type DirectRetargetPullRequestInput,
  GitHubCheck,
  type GitHubJobLog,
  GitHubLogs,
  GitHubMergeResult,
  GitHubPullRequest,
  GitHubRepository,
  GitHubSha,
  type GitHubThread,
  GitHubViewResult,
  type HostGitHub,
  OpenPullRequests,
  PiFiError,
  type WorkspaceGitHub,
} from "@pifi/protocol";
import {
  buildApiError,
  type GitHubApiClient,
  GitHubApiError,
  PERMISSION_HINT,
  RECONNECT_MESSAGE,
  redactSecrets,
  sanitizeMessage,
} from "./github-client.js";

const SNAPSHOT_BYTES = 512 * 1024;
const MAX_CHECK_PAGES = 5;
const MAX_THREAD_PAGES = 5;

const PR_LIST_QUERY = `query($owner:String!,$name:String!,$headRefName:String!){
  repository(owner:$owner,name:$name){
    pullRequests(headRefName:$headRefName,first:20,orderBy:{field:UPDATED_AT,direction:DESC}){
      nodes{
        id
        number
        url
        state
        headRefName
        headRepository{ nameWithOwner }
      }
    }
  }
}`;

const CHECK_CONTEXT_FIELDS = `__typename
  ... on CheckRun{
    name
    status
    conclusion
    detailsUrl
    url
    startedAt
    completedAt
    title
    summary
    checkSuite{
      workflowRun{
        event
        workflow{ name }
      }
    }
  }
  ... on StatusContext{
    context
    state
    targetUrl
    createdAt
    description
  }`;

const REVIEW_THREAD_FIELDS = `id
  isResolved
  isOutdated
  path
  line
  startLine
  diffSide
  comments(first:10){
    pageInfo{ hasNextPage }
    nodes{
      id
      author{ login }
      body
      url
      createdAt
    }
  }`;

const PR_DETAIL_QUERY = `query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){
    squashMergeAllowed
    pullRequest(number:$number){
      id
      number
      url
      title
      state
      isDraft
      headRefName
      headRefOid
      headRepository{ nameWithOwner }
      baseRefName
      mergeable
      mergeStateStatus
      reviewDecision
      isMergeQueueEnabled
      isInMergeQueue
      autoMergeRequest{ enabledAt }
      commits(last:1){
        nodes{
          commit{
            oid
            statusCheckRollup{
              contexts(first:100){
                pageInfo{ hasNextPage endCursor }
                nodes{ ${CHECK_CONTEXT_FIELDS} }
              }
            }
          }
        }
      }
      reviewThreads(first:100){
        pageInfo{ hasNextPage endCursor }
        nodes{ ${REVIEW_THREAD_FIELDS} }
      }
    }
  }
}`;

const CHECK_ROLLUP_PAGE_QUERY = `query($owner:String!,$name:String!,$number:Int!,$cursor:String!){
  repository(owner:$owner,name:$name){
    pullRequest(number:$number){
      commits(last:1){
        nodes{
          commit{
            statusCheckRollup{
              contexts(first:100,after:$cursor){
                pageInfo{ hasNextPage endCursor }
                nodes{ ${CHECK_CONTEXT_FIELDS} }
              }
            }
          }
        }
      }
    }
  }
}`;

const REVIEW_THREADS_PAGE_QUERY = `query($owner:String!,$name:String!,$number:Int!,$cursor:String!){
  repository(owner:$owner,name:$name){
    pullRequest(number:$number){
      reviewThreads(first:100,after:$cursor){
        pageInfo{ hasNextPage endCursor }
        nodes{ ${REVIEW_THREAD_FIELDS} }
      }
    }
  }
}`;

const MERGED_QUERY = `query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){
    pullRequest(number:$number){
      id
      state
      headRefOid
      mergeCommit{ oid }
    }
  }
}`;

function same(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

function object(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid GitHub object");
  }
  return value as Record<string, any>;
}

function array(value: unknown): any[] {
  if (!Array.isArray(value)) throw new Error("Invalid GitHub list");
  return value;
}

function positive(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error("Invalid GitHub integer");
  }
  return value;
}

function actionsId(value: unknown): string {
  if (typeof value === "number" && (!Number.isSafeInteger(value) || value < 1)) {
    throw new Error("Unsafe Actions ID");
  }
  const result = String(value);
  if (!/^[1-9][0-9]{0,19}$/.test(result)) throw new Error("Invalid Actions ID");
  return result;
}

function sha(value: unknown): string {
  return GitHubSha.parse(typeof value === "string" ? value.toLowerCase() : value);
}

function instant(value: unknown): string | null {
  return value == null || value === "" ? null : new Date(String(value)).toISOString();
}

function displayUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 4096) return null;
  try {
    const u = new URL(value);
    return ["https:", "http:"].includes(u.protocol) && !u.username && !u.password ? value : null;
  } catch {
    return null;
  }
}

function publicUrl(value: unknown, authority = "github.com"): URL | null {
  const link = displayUrl(value);
  if (!link) return null;
  const u = new URL(link);
  return u.protocol === "https:" && u.hostname.toLowerCase() === authority.toLowerCase() && !u.port
    ? u
    : null;
}

function prIdentity(
  value: unknown,
  authority = "github.com",
): { repository: string; number: number; url: string } {
  const u = publicUrl(value, authority);
  const m = u && /^\/([^/]+\/[^/]+)\/pull\/([1-9][0-9]*)$/.exec(u.pathname);
  if (!u || !m || u.search || u.hash) throw new Error("Invalid public GitHub PR URL");
  const repository = GitHubRepository.parse(m[1]);
  const number = positive(Number(m[2]));
  return {
    repository,
    number,
    url: `https://${authority.toLowerCase()}/${repository}/pull/${number}`,
  };
}

function fail(message: string): never {
  throw new PiFiError("conflict", message);
}

function emptySnapshot(
  status: WorkspaceGitHub["status"],
  reason: string | null,
  repository: string | null,
  headRepository: string | null,
  branch: string | null,
): WorkspaceGitHub {
  return {
    repository,
    headRepository,
    branch,
    fetchedAt: null,
    attemptedAt: new Date().toISOString(),
    status,
    reason,
    pullRequest: null,
    checks: [],
    checksComplete: false,
    threads: [],
    threadsComplete: false,
    truncated: false,
  };
}

function fitSnapshot(snapshot: WorkspaceGitHub): void {
  const checks = snapshot.checks;
  const threads = snapshot.threads;
  snapshot.checks = [];
  snapshot.threads = [];
  const fits = () => Buffer.byteLength(JSON.stringify(snapshot)) <= SNAPSHOT_BYTES - 64;
  if (!fits()) throw new PiFiError("too_large", "GitHub snapshot metadata exceeds 512 KiB");
  for (const [items, target, flag] of [
    [checks, snapshot.checks, "checksComplete"],
    [threads, snapshot.threads, "threadsComplete"],
  ] as const) {
    for (const item of items) {
      (target as unknown[]).push(item);
      if (!fits()) {
        target.pop();
        snapshot[flag] = false;
        snapshot.truncated = true;
        break;
      }
    }
  }
}

function checkRunBucket(status: string, conclusion: string | null): GitHubCheck["bucket"] {
  const normalizedStatus = status.toUpperCase();
  if (normalizedStatus !== "COMPLETED") {
    return ["QUEUED", "IN_PROGRESS", "WAITING", "PENDING", "REQUESTED"].includes(normalizedStatus)
      ? "pending"
      : "unknown";
  }
  switch ((conclusion ?? "").toUpperCase()) {
    case "SUCCESS":
    case "NEUTRAL":
      return "pass";
    case "SKIPPED":
      return "skipping";
    case "CANCELLED":
      return "cancel";
    case "FAILURE":
    case "TIMED_OUT":
    case "ACTION_REQUIRED":
    case "STARTUP_FAILURE":
    case "STALE":
      return "fail";
    default:
      return "unknown";
  }
}

function statusContextBucket(state: string): GitHubCheck["bucket"] {
  switch (state.toUpperCase()) {
    case "SUCCESS":
      return "pass";
    case "PENDING":
    case "EXPECTED":
      return "pending";
    case "FAILURE":
    case "ERROR":
      return "fail";
    default:
      return "unknown";
  }
}

function normalizeCheckContext(node: any): GitHubCheck | null {
  if (!node || typeof node !== "object") return null;
  const isCheckRun =
    node.__typename === "CheckRun" ||
    (node.__typename !== "StatusContext" && typeof node.name === "string" && "status" in node);
  if (isCheckRun) {
    if (typeof node.name !== "string" || !node.name) return null;
    const status = typeof node.status === "string" && node.status ? node.status : "UNKNOWN";
    const conclusion =
      typeof node.conclusion === "string" && node.conclusion ? node.conclusion : null;
    const state = status.toUpperCase() === "COMPLETED" && conclusion ? conclusion : status;
    const workflow =
      typeof node.checkSuite?.workflowRun?.workflow?.name === "string" &&
      node.checkSuite.workflowRun.workflow.name
        ? node.checkSuite.workflowRun.workflow.name.slice(0, 300)
        : null;
    const event =
      typeof node.checkSuite?.workflowRun?.event === "string" && node.checkSuite.workflowRun.event
        ? node.checkSuite.workflowRun.event.slice(0, 100)
        : null;
    const link = displayUrl(node.detailsUrl ?? node.url);
    const descriptionRaw =
      typeof node.title === "string" && node.title
        ? node.title
        : typeof node.summary === "string" && node.summary
          ? node.summary
          : null;
    const id = createHash("sha256")
      .update(JSON.stringify([node.name, workflow, event, link]))
      .digest("hex");
    return GitHubCheck.parse({
      id,
      name: node.name.slice(0, 300),
      state: state.slice(0, 100),
      bucket: checkRunBucket(status, conclusion),
      link,
      workflow,
      event,
      startedAt: instant(node.startedAt),
      completedAt: instant(node.completedAt),
      description: descriptionRaw ? descriptionRaw.slice(0, 2000) : null,
      actionsJob: null,
    });
  }
  const isStatusContext = node.__typename === "StatusContext" || typeof node.context === "string";
  if (isStatusContext) {
    if (typeof node.context !== "string" || !node.context) return null;
    const state = typeof node.state === "string" && node.state ? node.state : "UNKNOWN";
    const link = displayUrl(node.targetUrl);
    const id = createHash("sha256")
      .update(JSON.stringify([node.context, null, null, link]))
      .digest("hex");
    return GitHubCheck.parse({
      id,
      name: node.context.slice(0, 300),
      state: state.slice(0, 100),
      bucket: statusContextBucket(state),
      link,
      workflow: null,
      event: null,
      startedAt: instant(node.createdAt),
      completedAt: null,
      description:
        typeof node.description === "string" && node.description
          ? node.description.slice(0, 2000)
          : null,
      actionsJob: null,
    });
  }
  return null;
}

function appendCheckNodes(nodes: any[], snapshot: WorkspaceGitHub, seen: Set<string>): void {
  for (const raw of nodes) {
    const check = normalizeCheckContext(raw);
    if (!check || seen.has(check.id)) continue;
    seen.add(check.id);
    if (snapshot.checks.length >= 500) {
      snapshot.checksComplete = false;
      snapshot.truncated = true;
      return;
    }
    snapshot.checks.push(check);
  }
}

function appendReviewThreads(nodes: any[], snapshot: WorkspaceGitHub, seen: Set<string>): void {
  if (nodes.length > 100) throw new Error("GitHub thread page exceeded limit");
  for (const t of nodes) {
    if (!t || typeof t.isResolved !== "boolean") throw new Error("Incomplete review thread");
    if (t.isResolved) continue;
    if (seen.has(t.id)) throw new Error("Repeated review thread");
    seen.add(t.id);
    const comments = array(t.comments?.nodes);
    const normalized = comments.slice(0, 10).map((c) => {
      if (typeof c?.body !== "string") throw new Error("Incomplete GitHub comment body");
      const chars = Array.from(c.body);
      return {
        id: c.id,
        author: c.author?.login ?? null,
        body: chars.slice(0, 8000).join(""),
        bodyTruncated: chars.length > 8000,
        url: c.url,
        createdAt: instant(c.createdAt),
      };
    });
    const complete =
      comments.length <= 10 &&
      t.comments?.pageInfo?.hasNextPage === false &&
      normalized.every((c) => !c.bodyTruncated);
    const thread: GitHubThread = {
      id: t.id,
      isResolved: false,
      isOutdated: Boolean(t.isOutdated),
      path: t.path ?? null,
      line: t.line ?? null,
      startLine: t.startLine ?? null,
      side: t.diffSide ?? null,
      comments: normalized,
      commentsComplete: complete,
    };
    if (snapshot.threads.length >= 500) {
      snapshot.threadsComplete = false;
      snapshot.truncated = true;
      return;
    }
    snapshot.threads.push(thread);
    if (!complete) {
      snapshot.threadsComplete = false;
      snapshot.truncated = true;
    }
  }
}

function normalizePullRequest(
  repoRaw: Record<string, any>,
  prRaw: Record<string, any>,
  authority = "github.com",
): GitHubPullRequest {
  if (typeof prRaw.id !== "string" || !prRaw.id.trim()) {
    throw new Error("Missing verified GitHub PR node ID");
  }
  for (const value of [
    repoRaw.squashMergeAllowed,
    prRaw.isMergeQueueEnabled,
    prRaw.isInMergeQueue,
  ]) {
    if (typeof value !== "boolean") throw new Error("Incomplete GitHub merge settings");
  }
  if (!("autoMergeRequest" in prRaw)) throw new Error("Incomplete GitHub auto-merge settings");
  const p = prIdentity(prRaw.url, authority);
  const headRepository =
    typeof prRaw.headRepository?.nameWithOwner === "string"
      ? GitHubRepository.parse(prRaw.headRepository.nameWithOwner)
      : null;
  const reviewDecision =
    prRaw.reviewDecision == null || prRaw.reviewDecision === "" ? null : prRaw.reviewDecision;
  return GitHubPullRequest.parse({
    nodeId: prRaw.id,
    number: prRaw.number,
    url: p.url,
    title: prRaw.title,
    state: prRaw.state,
    isDraft: prRaw.isDraft,
    headRefName: prRaw.headRefName,
    headRefOid: sha(prRaw.headRefOid),
    headRepository,
    baseRefName: prRaw.baseRefName,
    mergeable: prRaw.mergeable,
    mergeStateStatus: prRaw.mergeStateStatus,
    reviewDecision,
    mergeQueueEnabled: prRaw.isMergeQueueEnabled,
    inMergeQueue: prRaw.isInMergeQueue,
    autoMergeEnabled: prRaw.autoMergeRequest !== null,
    squashMergeAllowed: repoRaw.squashMergeAllowed,
  });
}

async function loadPullRequestSnapshot(
  client: GitHubApiClient,
  repository: string,
  number: number,
  opts: { expectedBranch?: string; requestedHeadRepository?: string } = {},
): Promise<WorkspaceGitHub | null> {
  const [owner, name] = repository.split("/");
  const data = await client.graphql(PR_DETAIL_QUERY, { owner, name, number });
  const repoRaw = data?.repository;
  if (!repoRaw?.pullRequest) return null;
  const prRaw = object(repoRaw.pullRequest);
  const pr = normalizePullRequest(object(repoRaw), prRaw, client.authority);
  const p = prIdentity(pr.url, client.authority);
  if (!same(p.repository, repository) || p.number !== number) {
    throw new Error("PR identity changed");
  }
  const branch = opts.expectedBranch ?? pr.headRefName;
  const headRepository = pr.headRepository ?? opts.requestedHeadRepository ?? repository;
  const now = new Date().toISOString();
  const snapshot: WorkspaceGitHub = {
    repository: p.repository,
    headRepository,
    branch,
    fetchedAt: now,
    attemptedAt: now,
    status: "ready",
    reason: null,
    pullRequest: pr,
    checks: [],
    checksComplete: true,
    threads: [],
    threadsComplete: true,
    truncated: false,
  };

  if (pr.headRepository === null) {
    snapshot.status = "unavailable";
    snapshot.reason = "PR head repository is unavailable; its head association cannot be verified";
    snapshot.fetchedAt = null;
    snapshot.checksComplete = false;
    snapshot.threadsComplete = false;
    fitSnapshot(snapshot);
    return snapshot;
  }

  // Checks from statusCheckRollup (paginated up to MAX_CHECK_PAGES)
  const seenChecks = new Set<string>();
  const commitNode = Array.isArray(prRaw.commits?.nodes) ? prRaw.commits.nodes[0] : null;
  const firstContexts = commitNode?.commit?.statusCheckRollup?.contexts ?? null;
  if (firstContexts) {
    appendCheckNodes(array(firstContexts.nodes), snapshot, seenChecks);
    let checkCursor: string | undefined = firstContexts.pageInfo?.hasNextPage
      ? firstContexts.pageInfo?.endCursor
      : undefined;
    const seenCheckCursors = new Set<string>();
    for (let page = 1; page < MAX_CHECK_PAGES && checkCursor; page++) {
      if (seenCheckCursors.has(checkCursor)) throw new Error("Invalid check pagination cursor");
      seenCheckCursors.add(checkCursor);
      const pageData = await client.graphql(CHECK_ROLLUP_PAGE_QUERY, {
        owner,
        name,
        number,
        cursor: checkCursor,
      });
      const nextContexts =
        pageData?.repository?.pullRequest?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
      if (!nextContexts) break;
      appendCheckNodes(array(nextContexts.nodes), snapshot, seenChecks);
      if (nextContexts.pageInfo?.hasNextPage) {
        const next = nextContexts.pageInfo?.endCursor;
        if (typeof next !== "string" || !next) throw new Error("Invalid check pagination cursor");
        checkCursor = next;
      } else {
        checkCursor = undefined;
      }
    }
    if (checkCursor) {
      snapshot.checksComplete = false;
      snapshot.truncated = true;
    }
  }

  // Unresolved review threads (paginated up to MAX_THREAD_PAGES)
  const seenThreads = new Set<string>();
  const firstThreads = object(prRaw.reviewThreads);
  appendReviewThreads(array(firstThreads.nodes), snapshot, seenThreads);
  let threadCursor: string | undefined = firstThreads.pageInfo?.hasNextPage
    ? firstThreads.pageInfo?.endCursor
    : undefined;
  const seenThreadCursors = new Set<string>();
  for (let page = 1; page < MAX_THREAD_PAGES && threadCursor; page++) {
    if (seenThreadCursors.has(threadCursor)) {
      throw new Error("Invalid review pagination cursor");
    }
    seenThreadCursors.add(threadCursor);
    const pageData = await client.graphql(REVIEW_THREADS_PAGE_QUERY, {
      owner,
      name,
      number,
      cursor: threadCursor,
    });
    const nextThreads = object(pageData?.repository?.pullRequest?.reviewThreads);
    appendReviewThreads(array(nextThreads.nodes), snapshot, seenThreads);
    if (nextThreads.pageInfo?.hasNextPage) {
      const next = nextThreads.pageInfo?.endCursor;
      if (typeof next !== "string" || !next) {
        throw new Error("Invalid review pagination cursor");
      }
      threadCursor = next;
    } else {
      threadCursor = undefined;
    }
  }
  if (threadCursor) {
    snapshot.threadsComplete = false;
    snapshot.truncated = true;
  }

  fitSnapshot(snapshot);
  return snapshot;
}

function selectPullRequestCandidate(
  nodes: any[],
  repository: string,
  branch: string,
  headRepository?: string | null,
): { number: number } | null {
  const matchingBranch = nodes.filter(
    (node) => node && typeof node.number === "number" && node.headRefName === branch,
  );
  if (matchingBranch.length === 0) return null;

  let filtered: any[];
  if (headRepository) {
    const verified = matchingBranch.filter((node) =>
      same(node.headRepository?.nameWithOwner, headRepository),
    );
    filtered =
      verified.length > 0
        ? verified
        : matchingBranch.filter((node) => node.headRepository === null);
  } else {
    filtered = matchingBranch;
  }
  if (filtered.length === 0) return null;

  const open = filtered.filter((node) => node.state === "OPEN");
  if (open.length === 1) return { number: open[0].number };
  if (open.length > 1) {
    if (!headRepository) {
      const sameRepo = open.filter((node) => same(node.headRepository?.nameWithOwner, repository));
      if (sameRepo.length === 1) return { number: sameRepo[0].number };
    }
    throw new Error("Ambiguous PR association: multiple open pull requests match this branch");
  }

  // No open PR; pick most recently updated merged/closed PR (preferring same-repo if unspecified).
  if (!headRepository && filtered.length > 1) {
    const sameRepo = filtered.filter((node) =>
      same(node.headRepository?.nameWithOwner, repository),
    );
    if (sameRepo.length > 0) return { number: sameRepo[0].number };
  }
  return { number: filtered[0].number };
}

export async function viewPullRequest(
  client: GitHubApiClient,
  input: DirectPrViewInput,
): Promise<GitHubViewResult> {
  const repository = GitHubRepository.parse(input.repository);
  const branch = input.branch;
  if (typeof branch !== "string" || !branch || branch.length > 255) {
    throw new PiFiError("invalid_request", "Invalid branch name");
  }
  const requestedHeadRepository = input.headRepository
    ? GitHubRepository.parse(input.headRepository)
    : null;
  const fallbackHeadRepository = requestedHeadRepository ?? repository;
  const [owner, name] = repository.split("/");

  try {
    const listData = await client.graphql(PR_LIST_QUERY, {
      owner,
      name,
      headRefName: branch,
    });
    if (!listData?.repository) {
      throw new Error("Repository not found on GitHub");
    }
    const candidates = Array.isArray(listData.repository.pullRequests?.nodes)
      ? listData.repository.pullRequests.nodes.filter(Boolean)
      : [];
    const chosen = selectPullRequestCandidate(
      candidates,
      repository,
      branch,
      requestedHeadRepository,
    );
    if (!chosen) {
      const now = new Date().toISOString();
      return GitHubViewResult.parse({
        github: { available: true, reason: null },
        snapshot: {
          repository,
          headRepository: fallbackHeadRepository,
          branch,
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
      });
    }
    const snapshot = await loadPullRequestSnapshot(client, repository, chosen.number, {
      expectedBranch: branch,
      requestedHeadRepository: fallbackHeadRepository,
    });
    if (!snapshot) {
      const now = new Date().toISOString();
      return GitHubViewResult.parse({
        github: { available: true, reason: null },
        snapshot: {
          repository,
          headRepository: fallbackHeadRepository,
          branch,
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
      });
    }
    return GitHubViewResult.parse({
      github: { available: true, reason: null },
      snapshot,
    });
  } catch (error) {
    const message = sanitizeMessage(error);
    if (error instanceof GitHubApiError && (error.status === 401 || error.status === 403)) {
      const github: HostGitHub = { available: false, reason: message };
      return GitHubViewResult.parse({
        github,
        snapshot: emptySnapshot("unavailable", message, repository, fallbackHeadRepository, branch),
      });
    }
    const status = /ambiguous/i.test(message) ? "ambiguous" : "error";
    return GitHubViewResult.parse({
      github: { available: true, reason: null },
      snapshot: emptySnapshot(status, message, repository, fallbackHeadRepository, branch),
    });
  }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

function actionLink(
  link: unknown,
  repository: string,
  authority = "github.com",
): { runId?: string; jobId?: string; checkRunId?: string; attempt?: number } | null {
  const u = publicUrl(link, authority);
  if (!u) return null;
  const m =
    /^\/([^/]+\/[^/]+)\/(?:actions\/runs\/([1-9][0-9]{0,19})(?:\/attempts\/([1-9][0-9]*))?(?:\/job\/([1-9][0-9]{0,19}))?|runs\/([1-9][0-9]{0,19}))\/?$/.exec(
      u.pathname,
    );
  if (!m || !same(m[1], repository)) return null;
  return {
    runId: m[2],
    attempt: m[3] ? positive(Number(m[3])) : undefined,
    jobId: m[4],
    checkRunId: m[5],
  };
}

async function resolveActionsJob(
  client: GitHubApiClient,
  check: GitHubCheck,
  repository: string,
  expectedHeadOid: string,
): Promise<{ runId: string; jobId: string; attempt: number; complete: boolean } | null> {
  let link = actionLink(check.link, repository, client.authority);
  if (!link) return null;
  if (link.checkRunId) {
    const cr = object(await client.json(`/repos/${repository}/check-runs/${link.checkRunId}`));
    if (actionsId(cr.id) !== link.checkRunId || sha(cr.head_sha) !== expectedHeadOid) {
      return null;
    }
    link = actionLink(cr.details_url, repository, client.authority);
    if (!link || link.checkRunId || !link.runId) return null;
  }
  if (!link.runId) return null;
  const runId = actionsId(link.runId);
  const run = object(await client.json(`/repos/${repository}/actions/runs/${runId}`));
  if (
    actionsId(run.id) !== runId ||
    sha(run.head_sha) !== expectedHeadOid ||
    !same(run.repository?.full_name, repository)
  ) {
    return null;
  }
  const latestAttempt = positive(run.run_attempt);
  const requestedAttempt = link.attempt ?? (link.jobId ? undefined : latestAttempt);
  if (requestedAttempt !== undefined && requestedAttempt > latestAttempt) return null;

  let job: Record<string, any>;
  if (link.jobId) {
    job = object(await client.json(`/repos/${repository}/actions/jobs/${link.jobId}`));
  } else {
    const found: any[] = [];
    let complete = false;
    for (let page = 1; page <= 5; page++) {
      const result = object(
        await client.json(
          `/repos/${repository}/actions/runs/${runId}/attempts/${requestedAttempt}/jobs?per_page=100&page=${page}`,
        ),
      );
      const jobs = array(result.jobs);
      if (jobs.length > 100) return null;
      for (const candidate of jobs) {
        if (candidate?.name === check.name) found.push(candidate);
      }
      if (jobs.length < 100) {
        complete = true;
        break;
      }
    }
    if (!complete || found.length !== 1) return null;
    job = object(await client.json(`/repos/${repository}/actions/jobs/${actionsId(found[0].id)}`));
  }

  const jobId = actionsId(job.id);
  const attempt = positive(job.run_attempt);
  if (
    (link.jobId && jobId !== link.jobId) ||
    actionsId(job.run_id) !== runId ||
    attempt > latestAttempt ||
    (requestedAttempt !== undefined && attempt !== requestedAttempt)
  ) {
    return null;
  }
  return {
    runId,
    jobId,
    attempt,
    complete: job.status === "completed" && run.status === "completed",
  };
}

export async function failedPullRequestLogs(
  client: GitHubApiClient,
  input: DirectPrLogsInput,
): Promise<GitHubLogs> {
  const repository = GitHubRepository.parse(input.repository);
  const number = positive(input.number);
  const expectedHeadOid = sha(input.expectedHeadOid);

  let snapshot: WorkspaceGitHub | null;
  try {
    snapshot = await loadPullRequestSnapshot(client, repository, number);
  } catch (error) {
    const message = sanitizeMessage(error);
    const unavailable =
      error instanceof GitHubApiError && (error.status === 401 || error.status === 403);
    return GitHubLogs.parse({
      github: unavailable
        ? { available: false, reason: message }
        : { available: true, reason: null },
      repository,
      number,
      headOid: expectedHeadOid,
      fetchedAt: new Date().toISOString(),
      status: unavailable ? "unavailable" : "error",
      reason: message,
      jobs: [],
      complete: false,
      truncated: false,
      omittedJobs: null,
    });
  }

  if (!snapshot?.pullRequest) {
    fail("PR association changed. Refresh before continuing.");
  }
  if (snapshot.pullRequest.headRefOid !== expectedHeadOid) {
    fail("PR head changed. Refresh and review the new head.");
  }
  if (snapshot.status !== "ready") {
    return GitHubLogs.parse({
      github: { available: true, reason: null },
      repository,
      number,
      headOid: expectedHeadOid,
      fetchedAt: new Date().toISOString(),
      status: "error",
      reason: snapshot.reason ?? "GitHub snapshot is unavailable",
      jobs: [],
      complete: false,
      truncated: false,
      omittedJobs: null,
    });
  }

  const failed = snapshot.checks.filter((c) => c.bucket === "fail" || c.bucket === "cancel");
  const omittedJobs = snapshot.checksComplete ? Math.max(0, failed.length - 10) : null;

  const jobs = await mapLimit(failed.slice(0, 10), 2, async (check): Promise<GitHubJobLog> => {
    const base: GitHubJobLog = {
      checkId: check.id,
      name: check.name,
      url: check.link,
      runId: null,
      jobId: null,
      attempt: null,
      status: "unmapped",
      outputTail: null,
      lineCount: 0,
      truncated: false,
      reason: "Check could not be uniquely mapped to a verified Actions job",
    };
    try {
      const mapping = await resolveActionsJob(client, check, repository, expectedHeadOid);
      if (!mapping) return base;
      Object.assign(base, {
        runId: mapping.runId,
        jobId: mapping.jobId,
        attempt: mapping.attempt,
      });
      if (!mapping.complete) {
        return { ...base, status: "incomplete", reason: "Actions job or run is not complete" };
      }
      const tail = await client.downloadJobLogTail(
        `/repos/${repository}/actions/jobs/${mapping.jobId}/logs`,
        65536,
        150,
      );
      return {
        ...base,
        status: "available",
        reason: null,
        outputTail: tail.outputTail,
        lineCount: tail.lineCount,
        truncated: tail.truncated,
      };
    } catch (error) {
      const message = sanitizeMessage(error);
      const status = /timeout|timed out|deadline/i.test(message)
        ? "timeout"
        : (error instanceof GitHubApiError && error.status === 403) ||
            /403|forbidden|permission/i.test(message)
          ? "forbidden"
          : (error instanceof GitHubApiError && (error.status === 404 || error.status === 410)) ||
              /404|410|expired|not found/i.test(message)
            ? "expired"
            : "error";
      return { ...base, status, reason: message };
    }
  });

  return GitHubLogs.parse({
    github: { available: true, reason: null },
    repository,
    number,
    headOid: expectedHeadOid,
    fetchedAt: new Date().toISOString(),
    status: "ready",
    reason: null,
    jobs,
    complete:
      snapshot.checksComplete && omittedJobs === 0 && jobs.every((j) => j.status === "available"),
    truncated:
      snapshot.truncated ||
      omittedJobs === null ||
      omittedJobs > 0 ||
      jobs.some((j) => j.truncated),
    omittedJobs,
  });
}

async function readMergeError(response: Response): Promise<string> {
  if (response.status === 401) return RECONNECT_MESSAGE;
  if (response.status === 403 && response.headers.get("x-accepted-github-permissions") !== null) {
    return `GitHub API failed (403): ${PERMISSION_HINT}`;
  }
  try {
    const body = (await response.json()) as { message?: unknown };
    if (typeof body?.message === "string" && body.message.trim()) {
      return redactSecrets(body.message).trim().slice(0, 2000);
    }
  } catch {
    // Ignore parse failures.
  }
  return `GitHub API failed (${response.status})`;
}

export async function mergePullRequest(
  client: GitHubApiClient,
  input: DirectPrMergeInput,
): Promise<GitHubMergeResult> {
  const repository = GitHubRepository.parse(input.repository);
  const number = positive(input.number);
  const expectedHeadOid = sha(input.expectedHeadOid);
  const expectedPullRequestNodeId = input.expectedPullRequestNodeId;
  if (typeof expectedPullRequestNodeId !== "string" || !expectedPullRequestNodeId.trim()) {
    fail("PR identity changed or could not be verified. Refresh before continuing.");
  }

  let snapshot: WorkspaceGitHub | null;
  try {
    snapshot = await loadPullRequestSnapshot(client, repository, number);
  } catch (error) {
    fail(sanitizeMessage(error, "GitHub snapshot is unavailable"));
  }
  if (!snapshot?.pullRequest) {
    fail("PR association changed. Refresh before continuing.");
  }
  if (snapshot.status !== "ready") {
    fail(snapshot.reason ?? "GitHub snapshot is unavailable");
  }
  const pr = snapshot.pullRequest;
  if (pr.headRefOid !== expectedHeadOid) {
    fail("PR head changed. Refresh and review the new head.");
  }
  if (!pr.nodeId || pr.nodeId !== expectedPullRequestNodeId) {
    fail("PR identity changed or could not be verified. Refresh before continuing.");
  }
  if (pr.mergeQueueEnabled || pr.inMergeQueue) {
    fail("Merge queues are not supported by this action; merge on GitHub.");
  }
  if (pr.autoMergeEnabled) fail("Auto-merge is enabled; merge on GitHub.");
  if (pr.state !== "OPEN") fail("PR is not open");
  if (pr.isDraft) fail("Draft PRs cannot be merged");
  if (pr.mergeable !== "MERGEABLE" || pr.mergeStateStatus !== "CLEAN") {
    fail("PR is not clean and mergeable");
  }
  if (pr.reviewDecision !== null && pr.reviewDecision !== "APPROVED") {
    fail("Required reviews are not approved");
  }
  if (!pr.squashMergeAllowed) fail("Squash merging is disabled");
  if (!snapshot.checksComplete || !snapshot.threadsComplete || snapshot.truncated) {
    fail("GitHub snapshot is incomplete");
  }
  if (snapshot.checks.some((c) => c.bucket !== "pass" && c.bucket !== "skipping")) {
    fail("Checks are not all passing or skipped");
  }

  const fields = {
    github: { available: true, reason: null } as HostGitHub,
    repository,
    number,
    url: pr.url,
    expectedHeadOid,
  };
  const attemptedAt = new Date().toISOString();
  let merged: { commit: string | null } | undefined;
  let denied: Error | undefined;

  try {
    const response = await client.restRaw(
      `/repos/${repository}/pulls/${number}/merge`,
      {
        method: "PUT",
        redirect: "error",
        body: JSON.stringify({
          sha: expectedHeadOid,
          merge_method: "squash",
        }),
      },
      { retryRateLimit: false },
    );
    if (response.ok) {
      const body = object(await response.json());
      if (body.merged === true) {
        merged = { commit: body.sha == null ? null : sha(body.sha) };
      } else if (body.merged === false) {
        denied = new Error(
          redactSecrets(String(body.message || "GitHub refused the merge")).trim(),
        );
      }
    } else if ([400, 401, 403, 404, 405, 409, 422].includes(response.status)) {
      denied = new Error(await readMergeError(response));
    }
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 401) {
      denied = error;
    }
    // Any network/timeout/malformed error is uncertain: reconcile via GraphQL, never retry PUT.
  }

  if (!merged && !denied) {
    const [owner, name] = repository.split("/");
    try {
      const data = await client.graphql(MERGED_QUERY, { owner, name, number });
      const state = data?.repository?.pullRequest;
      if (
        state?.id === expectedPullRequestNodeId &&
        state.state === "MERGED" &&
        sha(state.headRefOid) === expectedHeadOid
      ) {
        merged = {
          commit: state.mergeCommit?.oid == null ? null : sha(state.mergeCommit.oid),
        };
      }
    } catch {
      // Remain uncertain.
    }
  }

  if (denied) fail(sanitizeMessage(denied));
  if (merged) {
    return GitHubMergeResult.parse({
      status: "merged",
      ...fields,
      mergeCommitOid: merged.commit,
      confirmedAt: new Date().toISOString(),
    });
  }
  return GitHubMergeResult.parse({
    status: "outcome_unknown",
    ...fields,
    attemptedAt,
    reason: "Merge outcome unknown. Refresh before retrying.",
  });
}

const ALREADY_EXISTS = /a pull request already exists/i;

/** GitHub's own error messages from a REST error body (`errors[].message`, then `message`). */
async function restErrorMessages(response: Response): Promise<string[]> {
  try {
    const body = (await response.json()) as {
      message?: unknown;
      errors?: { message?: unknown }[];
    };
    const out: string[] = [];
    for (const e of Array.isArray(body.errors) ? body.errors : []) {
      if (typeof e?.message === "string") out.push(e.message);
    }
    if (typeof body.message === "string") out.push(body.message);
    return out;
  } catch {
    return [];
  }
}

/**
 * Append a `Closes #n` line for each issue the body does not already close with one of GitHub's
 * closing keywords, after a blank line.
 */
function withClosingKeywords(body: string, closes: number[]): string {
  const missing = [...new Set(closes)].filter(
    (n) =>
      !new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\\s+#${n}\\b`, "i").test(body),
  );
  if (missing.length === 0) return body;
  const lines = missing.map((n) => `Closes #${n}`).join("\n");
  const trimmed = body.trimEnd();
  return trimmed ? `${trimmed}\n\n${lines}` : lines;
}

/**
 * Open a pull request as the connected account. Never retried: a 422 because one is already open
 * for the head returns that one (`existing: true`).
 */
export async function createPullRequest(
  client: GitHubApiClient,
  input: DirectCreatePullRequestInput,
): Promise<CreatedPullRequest> {
  const repository = GitHubRepository.parse(input.repository);
  const bad = (m: string): never => {
    throw new PiFiError("invalid_request", m);
  };
  const head = typeof input.head === "string" ? input.head.trim() : "";
  const base = typeof input.base === "string" ? input.base.trim() : "";
  if (!head || head.length > 255) bad("Invalid head branch");
  if (!base || base.length > 255) bad("Invalid base branch");
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title || title.length > 256) bad("The pull request title must be 1-256 characters");
  const closes: unknown = input.closes ?? [];
  if (
    !Array.isArray(closes) ||
    closes.length > 50 ||
    closes.some((n) => !Number.isSafeInteger(n) || n <= 0)
  ) {
    bad("Invalid list of issues to close");
  }
  const body = withClosingKeywords(
    typeof input.body === "string" ? input.body : "",
    closes as number[],
  );
  if (body.length > 60_000) bad("The pull request body is too long");
  const response = await client.restRaw(
    `/repos/${repository}/pulls`,
    {
      method: "POST",
      redirect: "error",
      body: JSON.stringify({ title, body, head, base, draft: input.draft === true }),
    },
    { retryRateLimit: false },
  );
  if (response.ok) {
    const created = object(await response.json());
    return CreatedPullRequest.parse({
      number: created.number,
      url: created.html_url,
      draft: created.draft === true,
      existing: false,
    });
  }
  if (response.status === 422) {
    const messages = await restErrorMessages(response);
    if (messages.some((m) => ALREADY_EXISTS.test(m))) {
      const view = await viewPullRequest(client, { repository, branch: head });
      const pr = view.snapshot.pullRequest;
      if (pr) {
        return CreatedPullRequest.parse({
          number: pr.number,
          url: pr.url,
          draft: pr.isDraft,
          existing: true,
        });
      }
      throw new PiFiError("conflict", "A pull request already exists for this branch");
    }
    throw new PiFiError(
      "invalid_request",
      sanitizeMessage(new Error(messages[0] ?? "GitHub refused the pull request")),
    );
  }
  throw await buildApiError(response);
}

const COMMIT_CHECKS_QUERY = `query($owner:String!,$name:String!,$oid:GitObjectID!){
  repository(owner:$owner,name:$name){
    object(oid:$oid){
      ... on Commit{
        url
        statusCheckRollup{
          state
          contexts(first:100){ totalCount nodes{ ${CHECK_CONTEXT_FIELDS} } }
        }
      }
    }
  }
}`;

/** The check rollup of one commit (no pull request needed). */
export async function commitChecks(
  client: GitHubApiClient,
  input: DirectCommitChecksInput,
): Promise<CommitChecks> {
  const repository = GitHubRepository.parse(input.repository);
  const oid = GitHubSha.parse(input.sha);
  const [owner, name] = repository.split("/");
  const data = await client.graphql(COMMIT_CHECKS_QUERY, { owner, name, oid });
  const commit = data?.repository?.object;
  const url = typeof commit?.url === "string" ? `${commit.url}/checks` : null;
  const rollup = commit?.statusCheckRollup;
  // No rollup yet (right after a push, before any check registered): pending, so the caller keeps
  // polling instead of reading "no checks" and never seeing a later failure.
  if (!rollup) return CommitChecks.parse({ state: "pending", total: 0, failing: 0, url });
  const nodes: unknown[] = Array.isArray(rollup.contexts?.nodes) ? rollup.contexts.nodes : [];
  const checks = nodes
    .map((n) => normalizeCheckContext(n))
    .filter((c): c is GitHubCheck => c !== null);
  const totalCount = rollup.contexts?.totalCount;
  const total =
    typeof totalCount === "number" &&
    Number.isSafeInteger(totalCount) &&
    totalCount >= checks.length
      ? totalCount
      : checks.length;
  // A cancelled run did not fail: a newer push to the branch cancels the runs of the commit
  // before it, and GitHub then rolls that commit up as FAILURE.
  let failing = checks.filter((c) => c.bucket === "fail").length;
  const cancelled = checks.filter((c) => c.bucket === "cancel").length;
  const superseded = failing === 0 && cancelled > 0 && checks.length >= total;
  const pending = checks.some((c) => c.bucket === "pending" || c.bucket === "unknown");
  // GitHub's rollup state covers every context, not only the first 100 read: trust it when it is
  // conclusive, and fall back to the contexts read otherwise.
  let state: CommitChecks["state"];
  switch (rollup.state) {
    case "FAILURE":
    case "ERROR":
      // Nothing failed and nothing more will come: there is nothing to wait for or to fix.
      if (superseded) state = "none";
      else {
        state = "fail";
        failing = Math.max(failing, 1);
      }
      break;
    case "PENDING":
    case "EXPECTED":
      state = "pending";
      break;
    case "SUCCESS":
      state = "pass";
      break;
    default:
      state =
        failing > 0 ? "fail" : pending ? "pending" : total === 0 || superseded ? "none" : "pass";
  }
  if (total === 0 && checks.length === 0 && state === "pass") state = "none";
  return CommitChecks.parse({ state, total, failing, url });
}

/** The tips of some branches: one aliased query, names passed as variables. */
export async function branchHeads(
  client: GitHubApiClient,
  input: DirectBranchHeadsInput,
): Promise<BranchHeads> {
  const repository = GitHubRepository.parse(input.repository);
  const branches: unknown = input.branches;
  if (
    !Array.isArray(branches) ||
    branches.length > 50 ||
    branches.some((b) => typeof b !== "string" || b.length < 1 || b.length > 255)
  ) {
    throw new PiFiError("invalid_request", "Invalid branch list");
  }
  if (branches.length === 0) return BranchHeads.parse({ heads: {} });
  const [owner, name] = repository.split("/");
  const vars: Record<string, string> = { owner, name };
  const decls = ["$owner:String!", "$name:String!"];
  const fields: string[] = [];
  branches.forEach((branch: string, i) => {
    vars[`b${i}`] = `refs/heads/${branch}`;
    decls.push(`$b${i}:String!`);
    fields.push(`b${i}: ref(qualifiedName:$b${i}){target{oid}}`);
  });
  const query = `query(${decls.join(",")}){repository(owner:$owner,name:$name){ ${fields.join(" ")} }}`;
  const data = await client.graphql(query, vars);
  const repo = data?.repository;
  if (!repo) throw new PiFiError("not_found", "Repository not found");
  const heads: Record<string, string | null> = {};
  branches.forEach((branch: string, i) => {
    const oid = repo[`b${i}`]?.target?.oid;
    heads[branch] = typeof oid === "string" ? oid : null;
  });
  return BranchHeads.parse({ heads });
}

const MY_OPEN_PULL_REQUESTS_QUERY = `query($owner:String!,$name:String!,$after:String){
  viewer{ login }
  repository(owner:$owner,name:$name){
    pullRequests(states:OPEN,first:100,after:$after,orderBy:{field:UPDATED_AT,direction:DESC}){
      pageInfo{ hasNextPage endCursor }
      nodes{
        number
        title
        url
        isDraft
        headRefName
        headRefOid
        baseRefName
        author{ login }
        headRepository{ nameWithOwner }
        closingIssuesReferences(first:10){
          nodes{ id number title url repository{ nameWithOwner } }
        }
      }
    }
  }
}`;

/** Pages of 100 open pull requests read at most, newest first. */
const MY_OPEN_PULL_REQUESTS_PAGES = 5;
/** `OpenPullRequests` holds at most 100 items. */
const MY_OPEN_PULL_REQUESTS_MAX = 100;

/** The connected account's open pull requests whose head is in the repository itself. */
export async function myOpenPullRequests(
  client: GitHubApiClient,
  input: { repository: string },
): Promise<OpenPullRequests> {
  const repository = GitHubRepository.parse(input.repository);
  const [owner, name] = repository.split("/");
  const lower = repository.toLowerCase();
  let login: string | null = null;
  let after: string | null = null;
  const mine: any[] = [];
  for (let page = 0; page < MY_OPEN_PULL_REQUESTS_PAGES; page++) {
    const data: any = await client.graphql(MY_OPEN_PULL_REQUESTS_QUERY, { owner, name, after });
    const viewer = data?.viewer?.login;
    if (typeof viewer !== "string" || !viewer) {
      throw new PiFiError("internal", "GitHub did not return the signed-in account");
    }
    if (!data?.repository) throw new PiFiError("not_found", "Repository not found");
    login = viewer;
    const connection = data.repository.pullRequests;
    const nodes: any[] = Array.isArray(connection?.nodes) ? connection.nodes : [];
    mine.push(
      ...nodes.filter(
        (n) =>
          n &&
          typeof n.author?.login === "string" &&
          n.author.login.toLowerCase() === viewer.toLowerCase() &&
          typeof n.headRepository?.nameWithOwner === "string" &&
          n.headRepository.nameWithOwner.toLowerCase() === lower,
      ),
    );
    if (mine.length >= MY_OPEN_PULL_REQUESTS_MAX) break;
    const cursor = connection?.pageInfo?.endCursor;
    if (connection?.pageInfo?.hasNextPage !== true || typeof cursor !== "string") break;
    after = cursor;
  }
  const items = mine.slice(0, MY_OPEN_PULL_REQUESTS_MAX).map((n) => ({
    number: n.number,
    title: n.title,
    url: n.url,
    headRefName: n.headRefName,
    headRefOid: n.headRefOid,
    baseRefName: n.baseRefName,
    isDraft: n.isDraft === true,
    closes: (Array.isArray(n.closingIssuesReferences?.nodes) ? n.closingIssuesReferences.nodes : [])
      .filter(
        (i: any) =>
          i &&
          typeof i.repository?.nameWithOwner === "string" &&
          i.repository.nameWithOwner.toLowerCase() === lower,
      )
      .map((i: any) => ({ nodeId: i.id, number: i.number, title: i.title, url: i.url })),
  }));
  return OpenPullRequests.parse({ login, items });
}

/** Point an open pull request at another base branch. Never retried. */
export async function retargetPullRequest(
  client: GitHubApiClient,
  input: DirectRetargetPullRequestInput,
): Promise<{ base: string }> {
  const repository = GitHubRepository.parse(input.repository);
  const number = input.number;
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new PiFiError("invalid_request", "Invalid pull request number");
  }
  const base = typeof input.base === "string" ? input.base.trim() : "";
  if (!base || base.length > 255) throw new PiFiError("invalid_request", "Invalid base branch");
  const response = await client.restRaw(
    `/repos/${repository}/pulls/${number}`,
    { method: "PATCH", redirect: "error", body: JSON.stringify({ base }) },
    { retryRateLimit: false },
  );
  if (response.ok) {
    const updated = object(await response.json());
    return { base: String(updated.base?.ref ?? base) };
  }
  if (response.status === 422) {
    const messages = await restErrorMessages(response);
    throw new PiFiError(
      "invalid_request",
      sanitizeMessage(new Error(messages[0] ?? "GitHub refused the new base branch")),
    );
  }
  throw await buildApiError(response);
}
