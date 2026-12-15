import {
  type Automation,
  type AutomationHoldCode,
  type AutomationItem,
  type AutomationItemState,
  type AutomationSource,
  automationWork,
  type BranchesSource,
  deliveryOf,
  type IssueRef,
  type IssuesSource,
  type ItemSubject,
  OpenPullRequests,
  PiFiError,
  type Project,
  type RepoIssueItem,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../../context.js";
import { trackedIssueLinks } from "../../issue-work.js";
import { getService, requireService } from "../../services.js";
import { renderTemplate, type TemplateVars } from "../service.js";
import type { IssueBody } from "./prompts.js";
import {
  declaredBase,
  declaredBranch,
  groupByBranch,
  isNotCode,
  matchReasons,
  orderCandidates,
  startedElsewhere,
} from "./pure.js";
import type { SelectionTrace } from "./selection-trace.js";

export interface SourceContext {
  ctx: CoordinatorContext;
  automation: Automation;
  project: Project;
  now: Date;
  /** Revalidate only these issue descriptions; never infer eligibility from deferred results. */
  selection?: { members: Set<string>; seed?: AutomationItem };
  /** What this read saw, for the record of why a planning pass took what it took. */
  trace?: SelectionTrace;
}

/** Work that already exists for a candidate: an item for it starts as delivered. */
export interface ExistingWork {
  branch: string;
  base: string;
  head: string;
  pullRequest: { number: number; url: string; draft: boolean } | null;
}

export interface Candidate {
  key: string;
  /** Other keys the same work answers to (the issues a pull request closes). */
  aliases: string[];
  title: string;
  subject: ItemSubject;
  declaredBranch: string | null;
  /** The branch to stack on instead of the project's base. */
  parentBranch: string | null;
  hold: { code: AutomationHoldCode; message: string } | null;
  existing: ExistingWork | null;
  /**
   * Selected, but not looked at this time (its description waits for a later check): it counts
   * for where "from now on" starts, and an item for it stays as it is.
   */
  deferred?: boolean;
}

/** An unfinished item's state, and whether it is settled: started, or held until you lift it. */
export interface OpenItem {
  state: AutomationItemState;
  settled: boolean;
}

export interface Firing {
  key: string;
  vars: TemplateVars;
}

export interface WorkSource<S extends AutomationSource = AutomationSource> {
  kind: S["kind"];
  /** Polled by the engine (true) or run once per trigger firing (false). */
  watched: boolean;
  /**
   * Candidates for one project. `open` maps the keys (and aliases) of this automation's
   * unfinished items there to their state; a settled one needs no new look.
   */
  select(
    c: SourceContext,
    source: S,
    open: Map<string, OpenItem>,
    firing: Firing | null,
  ): Promise<Candidate[]>;
}

export const SOURCES = new Map<string, WorkSource>();

/** Add a source of work (core registry, keyed by kind). */
export function registerSource<S extends AutomationSource>(source: WorkSource<S>): void {
  SOURCES.set(source.kind, source as unknown as WorkSource);
}

/** One item per target project, from the automation's own task template. */
export const templateSource: WorkSource<{ kind: "template" }> = {
  kind: "template",
  watched: false,
  async select(c, _source, _open, firing) {
    if (!firing) return [];
    const rendered = renderTemplate(c.automation, {
      ...firing.vars,
      project: { name: c.project.name, id: c.project.id },
    });
    return [
      {
        key: `${firing.key}:${c.project.id}`,
        aliases: [],
        title: rendered.title,
        subject: { kind: "project" },
        declaredBranch: null,
        parentBranch: null,
        hold: null,
        existing: null,
      },
    ];
  },
};

const PAGES = 4;
/** Descriptions read per project and poll (the rest wait for a later poll). */
const MAX_DESCRIPTIONS = 20;

const refOf = (i: RepoIssueItem): IssueRef => ({
  nodeId: i.itemId,
  repository: i.repository,
  number: i.number,
  title: i.title,
  url: i.url,
});

/** Read an issue's description for an item (null when GitHub does not return it). */
export async function issueBody(
  ctx: CoordinatorContext,
  projectId: string,
  number: number,
): Promise<IssueBody | null> {
  try {
    return await requireService(ctx, "repositoryIssues").description(projectId, number);
  } catch {
    return null;
  }
}

function connectionOf(c: SourceContext) {
  if (!c.project.automationEnabled) throw new Error("Auto-start is off for this project");
  try {
    return requireService(c.ctx, "repositoryIssues").connection(c.project.id);
  } catch (err) {
    if (err instanceof PiFiError && err.code === "unsupported_capability") {
      throw new Error("This project has no repository connection");
    }
    throw err;
  }
}

/** Open issues that a status, a board column, assignment or labels opt in. */
export const issuesSource: WorkSource<IssuesSource> = {
  kind: "issues",
  watched: true,
  async select(c, source, open) {
    const { ctx, project } = c;
    const { account } = connectionOf(c);
    const { trace } = c;
    const issues = requireService(ctx, "repositoryIssues");
    const all: RepoIssueItem[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < PAGES; page++) {
      const res = await issues.page(project.id, cursor, { detail: true });
      all.push(...res.items);
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
      if (page === PAGES - 1) {
        if (trace) trace.complete = false;
        if (c.selection) throw new Error("Cannot validate issues: the source scan is incomplete");
      }
    }
    const candidates: Candidate[] = [];
    const picked: {
      issue: RepoIssueItem;
      rank: number | null;
      number: number;
      elsewhere: boolean;
    }[] = [];
    for (const issue of all) {
      const tracked = trackedIssueLinks(ctx.store, project.id, issue.itemId)[0];
      const reasons = matchReasons(issue, tracked?.board?.status ?? null, source, account);
      if (reasons.length === 0) continue;
      trace?.match(issue, reasons);
      const key = `issue:${issue.itemId}`;
      const seed = c.selection?.seed;
      const ownSeed = seed?.subject.kind === "issue" && seed.subject.nodeId === issue.itemId;
      const session =
        ownSeed && seed.sessionId ? ctx.store.sessions.get(seed.sessionId) : undefined;
      const workspaceId = session?.workspaceId ?? null;
      const work = ownSeed ? ctx.store.getIssueWork(project.id, issue.itemId) : undefined;
      const links = ownSeed ? trackedIssueLinks(ctx.store, project.id, issue.itemId) : [];
      const ownLink =
        ownSeed &&
        !!seed.branch &&
        (!work ||
          (!work.remote &&
            work.branch === seed.branch &&
            (!work.workspaceId || work.workspaceId === workspaceId) &&
            (!work.pendingSessionId || work.pendingSessionId === seed.sessionId))) &&
        links.every(
          (link) =>
            (!link.branch || link.branch === seed.branch) &&
            (!link.workspaceId || link.workspaceId === workspaceId),
        ) &&
        (!issue.branch || issue.branch === seed.branch) &&
        (!issue.workspaceId || issue.workspaceId === workspaceId) &&
        (!issue.sessionId || issue.sessionId === seed.sessionId);
      const elsewhere = ownLink
        ? startedElsewhere({ ...issue, branch: null, workspaceId: null, sessionId: null })
        : startedElsewhere(issue) ||
          (ownSeed && (!!work || links.some((link) => !!link.branch || !!link.workspaceId)));
      // Known before any shortcut below: work that exists is not the same as a read left for later.
      if (elsewhere) trace?.exists.add(issue.itemId);
      if (elsewhere && !open.has(key) && !c.selection?.members.has(issue.itemId)) {
        // Left alone, but it was there: it counts for where "from now on" starts.
        candidates.push({
          key,
          aliases: [],
          title: issue.title,
          subject: { kind: "issue", ...refOf(issue), also: [] },
          declaredBranch: null,
          parentBranch: null,
          hold: null,
          existing: null,
          deferred: true,
        });
        continue;
      }
      picked.push({
        issue,
        rank: tracked?.board?.priority?.rank ?? null,
        number: issue.number,
        elsewhere,
      });
    }
    const fresh: {
      issue: RepoIssueItem;
      declared: string | null;
      base: string | null;
      number: number;
    }[] = [];
    let described = 0;
    const ordered = orderCandidates(picked);
    // A coordinated backlog must eventually describe its unseen tail, rather than rereading
    // the same queued first page forever. Admission must still revalidate its chosen page.
    const recipe = automationWork(c.automation).recipe;
    if (!c.selection && recipe.kind === "staged" && recipe.coordinate) {
      ordered.sort(
        (a, b) =>
          Number(open.has(`issue:${a.issue.itemId}`)) - Number(open.has(`issue:${b.issue.itemId}`)),
      );
    }
    for (const { issue, elsewhere } of ordered) {
      const key = `issue:${issue.itemId}`;
      const item = open.get(key);
      const base: Candidate = {
        key,
        aliases: [],
        title: issue.title,
        subject: { kind: "issue", ...refOf(issue), also: [] },
        declaredBranch: null,
        parentBranch: null,
        hold: null,
        existing: null,
      };
      if (
        elsewhere &&
        (c.selection?.members.has(issue.itemId) ||
          item?.state === "queued" ||
          item?.state === "held")
      ) {
        // Not started yet, and someone started on it: it is not started a second time.
        candidates.push({
          ...base,
          hold: { code: "exists", message: "Work on this already exists elsewhere" },
        });
        continue;
      }
      if (c.selection && !c.selection.members.has(issue.itemId)) {
        candidates.push({ ...base, deferred: true });
        continue;
      }
      if (item?.settled) {
        // Started, or held until you lift it: keep it as it is, without reading it again.
        candidates.push(base);
        continue;
      }
      const skip = source.skipLabels.find((l) =>
        (issue.labels ?? []).some((x) => x.toLowerCase() === l.toLowerCase()),
      );
      if (skip) {
        const hold = { code: "skip_label" as const, message: `Has the label ${skip}` };
        trace?.hold(key, hold);
        candidates.push({ ...base, hold });
        continue;
      }
      if (described >= MAX_DESCRIPTIONS) {
        trace?.deferredRead.add(issue.itemId);
        candidates.push({ ...base, deferred: true });
        continue;
      }
      described++;
      const body = await issueBody(ctx, project.id, issue.number);
      if (!body) {
        const hold = {
          code: "description_unavailable" as const,
          message: "The issue's description could not be read",
        };
        trace?.hold(key, hold);
        candidates.push({ ...base, hold });
        continue;
      }
      if (isNotCode(body.body)) {
        const hold = { code: "not_code" as const, message: "Marked as not code" };
        trace?.hold(key, hold);
        candidates.push({ ...base, hold });
        continue;
      }
      const declared = declaredBranch(body.body);
      const declaredBaseBranch = declaredBase(body.body);
      trace?.branches.set(issue.itemId, { declared, base: declaredBaseBranch });
      fresh.push({
        issue,
        declared,
        base: declaredBaseBranch,
        number: issue.number,
      });
    }
    for (const group of groupByBranch(fresh)) {
      const [primary, ...also] = group;
      candidates.push({
        key: `issue:${primary!.issue.itemId}`,
        aliases: also.map((a) => `issue:${a.issue.itemId}`),
        title: primary!.issue.title,
        subject: { kind: "issue", ...refOf(primary!.issue), also: also.map((a) => refOf(a.issue)) },
        declaredBranch: primary!.declared,
        parentBranch: primary!.base,
        hold: null,
        existing: null,
      });
    }
    return candidates;
  },
};

/** Your open pull requests in the project: existing work the automation takes over. */
export const branchesSource: WorkSource<BranchesSource> = {
  kind: "branches",
  watched: true,
  async select(c) {
    const { ctx, project } = c;
    const { connectionId, repository } = connectionOf(c);
    const provider = getService(ctx, "catalog")?.provider;
    if (!provider?.myOpenPullRequests) {
      throw new Error("This project has no repository connection");
    }
    const { items } = OpenPullRequests.parse(
      await provider.myOpenPullRequests(connectionId, { repository }),
    );
    const checkout = ctx.store.checkouts.list("project_id = ?", [project.id])[0];
    const projectBase = deliveryOf(project).base ?? checkout?.defaultBranch ?? null;
    return items.map((pr): Candidate => {
      const [first, ...rest] = pr.closes;
      const subject: ItemSubject = first
        ? {
            kind: "issue",
            nodeId: first.nodeId,
            repository,
            number: first.number,
            title: first.title,
            url: first.url,
            also: rest.slice(0, 5).map((r) => ({ ...r, repository })),
          }
        : { kind: "branch", branch: pr.headRefName };
      return {
        key: `branch:${pr.headRefName}`,
        aliases: pr.closes.map((i) => `issue:${i.nodeId}`),
        title: pr.title,
        subject,
        declaredBranch: pr.headRefName,
        parentBranch: pr.baseRefName !== projectBase ? pr.baseRefName : null,
        hold: null,
        existing: {
          branch: pr.headRefName,
          base: pr.baseRefName,
          head: pr.headRefOid,
          pullRequest: { number: pr.number, url: pr.url, draft: pr.isDraft },
        },
      };
    });
  },
};

registerSource(templateSource);
registerSource(issuesSource);
registerSource(branchesSource);
