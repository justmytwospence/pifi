import {
  type Automation,
  type AutomationHoldCode,
  type AutomationItemState,
  type AutomationSource,
  type IssueRef,
  type IssuesSource,
  type ItemSubject,
  PiFiError,
  type Project,
  type RepoIssueItem,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../../context.js";
import { trackedIssueLinks } from "../../issue-work.js";
import { requireService } from "../../services.js";
import { renderTemplate, type TemplateVars } from "../service.js";
import type { IssueBody } from "./prompts.js";
import {
  declaredBranch,
  groupByBranch,
  isCandidate,
  isNotCode,
  orderCandidates,
  startedElsewhere,
} from "./pure.js";

export interface SourceContext {
  ctx: CoordinatorContext;
  automation: Automation;
  project: Project;
  now: Date;
}

export interface Candidate {
  key: string;
  title: string;
  subject: ItemSubject;
  declaredBranch: string | null;
  hold: { code: AutomationHoldCode; message: string } | null;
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
   * Candidates for one project. `open` maps the keys of this automation's unfinished items there
   * to their state. `replace`: queued and held items that are not candidates any more go away.
   */
  select(
    c: SourceContext,
    source: S,
    open: Map<string, AutomationItemState>,
    firing: Firing | null,
  ): Promise<{ candidates: Candidate[]; replace: boolean }>;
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
    if (!firing) return { candidates: [], replace: false };
    const rendered = renderTemplate(c.automation, {
      ...firing.vars,
      project: { name: c.project.name, id: c.project.id },
    });
    return {
      candidates: [
        {
          key: `${firing.key}:${c.project.id}`,
          title: rendered.title,
          subject: { kind: "project" },
          declaredBranch: null,
          hold: null,
        },
      ],
      replace: false,
    };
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

/** Open issues a repository's own status, a board column, assignment or labels opt in. */
export const issuesSource: WorkSource<IssuesSource> = {
  kind: "issues",
  watched: true,
  async select(c, source, open) {
    const { ctx, project } = c;
    if (!project.automationEnabled) throw new Error("Auto-start is off for this project");
    const issues = requireService(ctx, "repositoryIssues");
    let account: string | null;
    try {
      account = issues.connection(project.id).account;
    } catch (err) {
      if (err instanceof PiFiError && err.code === "unsupported_capability") {
        throw new Error("GitHub is not connected for this project");
      }
      throw err;
    }
    const all: RepoIssueItem[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < PAGES; page++) {
      const res = await issues.page(project.id, cursor, { detail: true });
      all.push(...res.items);
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    const picked: { issue: RepoIssueItem; rank: number | null; number: number }[] = [];
    for (const issue of all) {
      const tracked = trackedIssueLinks(ctx.store, project.id, issue.itemId)[0];
      if (!isCandidate(issue, tracked?.board?.status ?? null, source, account)) continue;
      const key = `issue:${issue.itemId}`;
      if (startedElsewhere(issue) && !open.has(key)) continue;
      picked.push({ issue, rank: tracked?.board?.priority?.rank ?? null, number: issue.number });
    }
    const candidates: Candidate[] = [];
    const fresh: { issue: RepoIssueItem; declared: string | null; number: number }[] = [];
    let described = 0;
    for (const { issue } of orderCandidates(picked)) {
      const key = `issue:${issue.itemId}`;
      const state = open.get(key);
      const base = {
        key,
        title: issue.title,
        subject: { kind: "issue" as const, ...refOf(issue), also: [] },
        declaredBranch: null,
      };
      if (state && state !== "queued" && state !== "held") {
        // Already started: keep it as it is.
        candidates.push({ ...base, hold: null });
        continue;
      }
      const skip = source.skipLabels.find((l) =>
        (issue.labels ?? []).some((x) => x.toLowerCase() === l.toLowerCase()),
      );
      if (skip) {
        candidates.push({
          ...base,
          hold: { code: "skip_label", message: `Has the label ${skip}` },
        });
        continue;
      }
      if (described >= MAX_DESCRIPTIONS) continue;
      described++;
      const body = await issueBody(ctx, project.id, issue.number);
      if (!body) {
        candidates.push({
          ...base,
          hold: {
            code: "description_unavailable",
            message: "GitHub did not return the issue description",
          },
        });
        continue;
      }
      if (isNotCode(body.body)) {
        candidates.push({ ...base, hold: { code: "not_code", message: "Marked as not code" } });
        continue;
      }
      fresh.push({ issue, declared: declaredBranch(body.body), number: issue.number });
    }
    for (const group of groupByBranch(fresh)) {
      const [primary, ...also] = group;
      candidates.push({
        key: `issue:${primary!.issue.itemId}`,
        title: primary!.issue.title,
        subject: { kind: "issue", ...refOf(primary!.issue), also: also.map((a) => refOf(a.issue)) },
        declaredBranch: primary!.declared,
        hold: null,
      });
    }
    return { candidates, replace: true };
  },
};

registerSource(templateSource);
registerSource(issuesSource);
