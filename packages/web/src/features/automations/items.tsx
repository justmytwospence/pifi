import {
  type AutomationItem,
  type AutomationItemGroup,
  type AutomationItemState,
  type AutomationItemView,
  ITEM_GROUP,
  ITEM_LABEL,
  STAGE_LABEL,
  TERMINAL_ITEM_STATES,
} from "@pifi/protocol";
import {
  Check,
  CircleAlert,
  CircleDot,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  Layers,
  ListTodo,
  Loader,
  type LucideIcon,
  MessageCircleQuestion,
  Minus,
  PauseCircle,
  Play,
  RotateCcw,
} from "lucide-react";
import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { ROUTES } from "../../app/routes";
import { Badge, TONE_TEXT, type Tone } from "../../components/ui/Badge";
import { Button, buttonClasses } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { toast } from "../../components/ui/Toast";
import { formatRelative, formatTime } from "../../lib/time";
import { apiPost, errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { DecisionCard } from "../decisions/DecisionCard";
import { useDecision } from "../decisions/useDecisions";

/* Automation items (the pieces of work an automation took on), grouped as in the report. */

export const ITEM_STATUS: Record<AutomationItemState, { icon: LucideIcon; tone: Tone }> = {
  queued: { icon: Loader, tone: "info" },
  running: { icon: Loader, tone: "info" },
  delivering: { icon: Loader, tone: "info" },
  refreshing: { icon: Loader, tone: "info" },
  gated: { icon: MessageCircleQuestion, tone: "warning" },
  waiting: { icon: MessageCircleQuestion, tone: "warning" },
  prepared: { icon: MessageCircleQuestion, tone: "warning" },
  needs_you: { icon: MessageCircleQuestion, tone: "warning" },
  committed: { icon: GitCommitHorizontal, tone: "success" },
  pushed: { icon: GitBranch, tone: "success" },
  pr_open: { icon: GitPullRequest, tone: "success" },
  held: { icon: PauseCircle, tone: "neutral" },
  no_change: { icon: Minus, tone: "neutral" },
  failed: { icon: CircleAlert, tone: "danger" },
  merged: { icon: Check, tone: "success" },
  accepted: { icon: Check, tone: "success" },
  rejected: { icon: Check, tone: "neutral" },
};

/*
 * The main web app runs against newer backends, so a state, stage or event it does not know
 * must still show: under Needs you, with a neutral icon and its raw name as its label.
 */

/** "deploy_ready" -> "Deploy ready": the label of a name this app does not know. */
export function rawLabel(name: string): string {
  const text = String(name).replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function known<K extends string, V>(map: Record<K, V>, key: string): V | undefined {
  return Object.hasOwn(map, key) ? map[key as K] : undefined;
}

const UNKNOWN_STATUS = { icon: CircleDot, tone: "neutral" as Tone };

/** An item's icon and tone; a neutral one for a state this app does not know. */
export function itemStatus(state: string): { icon: LucideIcon; tone: Tone } {
  return known(ITEM_STATUS, state) ?? UNKNOWN_STATUS;
}

/** The group an item shows under; an unknown state needs you (it is never hidden). */
export function itemGroup(item: { state: string; blocked?: unknown }): AutomationItemGroup {
  if (item.blocked) return "needs_you";
  return known(ITEM_GROUP, item.state) ?? "needs_you";
}

function stateLabel(state: string): string {
  return known(ITEM_LABEL, state) ?? rawLabel(state);
}

export const GROUP_ORDER: AutomationItemGroup[] = [
  "ready",
  "needs_you",
  "in_progress",
  "failed",
  "held",
  "nothing",
  "landed",
];

export const GROUP_TITLE: Record<AutomationItemGroup, string> = {
  ready: "Ready to review",
  needs_you: "Needs you",
  in_progress: "In progress",
  failed: "Failed",
  held: "Held",
  nothing: "Nothing to do",
  landed: "Landed",
};

/** A revised assessment waits for a free slot: the item is queued on its existing task. */
export function isRevisionQueued(
  item: Partial<Pick<AutomationItem, "state" | "taskId" | "revisionRequested">>,
): boolean {
  return item.state === "queued" && !!item.taskId && !!item.revisionRequested;
}

/**
 * An item's status label: a running item says which stage it is in, and an assessment says what
 * it asks of you (choose an approach, approve the plan, nothing until evidence arrives).
 */
export function itemLabel(
  item: Pick<AutomationItem, "state" | "stage"> &
    Partial<Pick<AutomationItem, "taskId" | "revisionRequested" | "assessmentDisposition">> &
    Partial<Pick<AutomationItem, "gateStage">>,
): string {
  if (isRevisionQueued(item)) return "Revision queued";
  if (
    item.assessmentDisposition === "choice" &&
    (item.state === "gated" || item.state === "needs_you")
  )
    return "Choose an approach";
  if (item.assessmentDisposition === "verification" && item.state === "prepared")
    return "Waiting for evidence";
  if (item.state === "gated" && item.gateStage === "implement") return "Approve plan";
  const stage = item.state === "running" && item.stage ? known(STAGE_LABEL, item.stage) : undefined;
  return stage ?? stateLabel(item.state);
}

/** Item counts per report group. */
export function groupCounts(
  items: Pick<AutomationItem, "state" | "blocked">[],
): Record<AutomationItemGroup, number> {
  const out = Object.fromEntries(GROUP_ORDER.map((g) => [g, 0])) as Record<
    AutomationItemGroup,
    number
  >;
  for (const i of items) out[itemGroup(i)] += 1;
  return out;
}

/** "2 ready to review · 1 needs you" (non-zero groups in report order), or "" for none. */
export function countsLine(items: Pick<AutomationItem, "state" | "blocked">[]): string {
  const counts = groupCounts(items);
  return GROUP_ORDER.filter((g) => counts[g] > 0)
    .map((g) => `${counts[g]} ${GROUP_TITLE[g].toLowerCase()}`)
    .join(" · ");
}

export const ITEMS_REFRESH_MS = 30_000;

/** Call `load` now (when `key` changes) and every `ms` while the page is visible. */
export function useVisiblePoll(load: () => void, key: string, ms = ITEMS_REFRESH_MS) {
  const latest = useRef(load);
  latest.current = load;
  // biome-ignore lint/correctness/useExhaustiveDependencies: key restarts the poll
  useEffect(() => {
    latest.current();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") latest.current();
    }, ms);
    return () => window.clearInterval(t);
  }, [key, ms]);
}

type ListItem = AutomationItem | AutomationItemView;

/** Items in report groups, each a section with a heading and count. */
export function ItemList({
  items,
  showAutomation,
  onChanged,
}: {
  items: ListItem[];
  showAutomation?: boolean;
  /** Called after an action on an item (to reload the list). */
  onChanged?: () => void;
}) {
  const ids = useId();
  const projects = useSyncStore((s) => s.projects);
  const groups = GROUP_ORDER.map((g) => ({
    group: g,
    items: items.filter((i) => itemGroup(i) === g),
  })).filter((g) => g.items.length > 0);
  return (
    <div data-keyboard-scope className="flex min-w-0 flex-col gap-4" data-testid="item-list">
      {groups.map(({ group, items: rows }) => (
        <section
          key={group}
          aria-labelledby={`${ids}-${group}`}
          data-group={group}
          className="flex min-w-0 flex-col gap-2"
        >
          <h2 id={`${ids}-${group}`} className="flex items-center gap-2 text-sm font-semibold">
            {GROUP_TITLE[group]}
            <Badge label={`${rows.length} ${rows.length === 1 ? "item" : "items"}`}>
              {rows.length}
            </Badge>
          </h2>
          {rows.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              siblings={items}
              projectName={
                "projectName" in item
                  ? item.projectName
                  : (projects[item.projectId]?.name ?? "Unknown project")
              }
              automationName={
                showAutomation && "automationName" in item ? item.automationName : null
              }
              onChanged={onChanged}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

function ExternalA({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-0.5 text-accent hover:underline"
    >
      {children}
      <ExternalLink aria-hidden className="size-3" />
    </a>
  );
}

function checksText(c: NonNullable<AutomationItem["checks"]>): string | null {
  switch (c.state) {
    case "pass":
      return "Checks passed";
    case "fail":
      return `Checks failing (${c.failing})`;
    case "pending":
      return "Checks running";
    default:
      return null;
  }
}

const PENDING_LABEL: Record<AutomationItem["pending"][number]["event"], string> = {
  base_moved: "Base moved",
  checks_failed: "Checks failed",
};

/** An issue item still at its plan can take another not yet started issue into it. */
function canCombine(item: ListItem): boolean {
  if (item.subject.kind !== "issue") return false;
  if (item.state === "queued" || item.state === "held") return true;
  // A gate before publishing, an update or a fix is past its plan.
  if (item.state === "gated")
    return (
      item.gateStage === "prompt" || item.gateStage === "assess" || item.gateStage === "implement"
    );
  return (
    (item.state === "running" || item.state === "prepared") &&
    (item.stage === null || item.stage === "assess")
  );
}

function combineCandidates(item: ListItem, siblings: ListItem[]): ListItem[] {
  const reserved = new Set(
    siblings.flatMap((s) =>
      s.coordination?.phase === "planning" && !TERMINAL_ITEM_STATES.includes(s.state)
        ? s.coordination.candidates.map((candidate) => candidate.id)
        : [],
    ),
  );
  if (!canCombine(item) || reserved.has(item.id) || item.coordination?.phase === "planning")
    return [];
  return siblings.filter(
    (o) =>
      !reserved.has(o.id) &&
      o.coordination?.phase !== "planning" &&
      o.id !== item.id &&
      o.automationId === item.automationId &&
      o.projectId === item.projectId &&
      o.subject.kind === "issue" &&
      o.taskId === null &&
      (o.state === "queued" || o.state === "held" || o.state === "gated"),
  );
}

function issueLabel(item: ListItem): string {
  return item.subject.kind === "issue" ? `#${item.subject.number} ${item.title}` : item.title;
}

/** The open decision a gated item waits on, with the plan's proposal above it. */
function ItemDecision({ item, onChanged }: { item: ListItem; onChanged?: () => void }) {
  if (item.state === "gated" && item.decisionId)
    return <GatedDecision item={item} decisionId={item.decisionId} onChanged={onChanged} />;
  return item.proposal ? <Proposal proposal={item.proposal} /> : null;
}

function Proposal({ proposal }: { proposal: NonNullable<AutomationItem["proposal"]> }) {
  return (
    <div className="min-w-0 text-sm" data-testid="item-proposal">
      <p className="font-medium">Proposes doing these together:</p>
      <ul className="list-disc pl-5">
        {proposal.combine.map((i) => (
          <li key={i.nodeId} className="break-words">
            #{i.number} {i.title}
          </li>
        ))}
      </ul>
      {proposal.reason && <p className="break-words text-muted">{proposal.reason}</p>}
    </div>
  );
}

function GatedDecision({
  item,
  decisionId,
  onChanged,
}: {
  item: ListItem;
  decisionId: string;
  onChanged?: () => void;
}) {
  const decision = useDecision(decisionId);
  if (!item.proposal && !decision) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {item.proposal && <Proposal proposal={item.proposal} />}
      {decision && <DecisionCard decision={decision} compact onAnswered={() => onChanged?.()} />}
    </div>
  );
}

function ItemRow({
  item,
  siblings = [],
  projectName,
  automationName,
  onChanged,
}: {
  item: ListItem;
  /** The other items of the list, for "Combine with…". */
  siblings?: ListItem[];
  projectName: string;
  automationName: string | null;
  onChanged?: () => void;
}) {
  const [retrying, setRetrying] = useState(false);
  const [starting, setStarting] = useState(false);
  const status = itemStatus(item.state);
  const Icon = status.icon;
  const label = itemLabel(item);
  const subject = item.subject;
  const meta = [automationName, projectName].filter(Boolean).join(" · ");

  const facts: ReactNode[] = [];
  if (item.branch)
    facts.push(
      <span key="branch" className="min-w-0 font-mono break-all">
        {item.branch}
      </span>,
    );
  if (item.parent)
    facts.push(
      <span key="parent" className="min-w-0 break-words">
        Stacked on <span className="font-mono break-all">{item.parent.branch}</span>
      </span>,
    );
  if (item.pullRequest)
    facts.push(
      <ExternalA key="pr" href={item.pullRequest.url}>
        PR #{item.pullRequest.number}
        {item.pullRequest.draft ? " (draft)" : ""}
      </ExternalA>,
    );
  if (item.previewUrl)
    facts.push(
      <ExternalA key="preview" href={item.previewUrl}>
        Preview
      </ExternalA>,
    );
  const checks = item.checks ? checksText(item.checks) : null;
  if (checks && item.checks)
    facts.push(
      item.checks.url ? (
        <ExternalA key="checks" href={item.checks.url}>
          {checks}
        </ExternalA>
      ) : (
        <span key="checks">{checks}</span>
      ),
    );
  if (item.costUsd !== null) facts.push(<span key="cost">${item.costUsd.toFixed(2)}</span>);

  const message = item.hold?.message ?? item.waitReason?.message ?? item.note;
  // Grouped work belongs to the batch its seed planned; a planning seed is that batch's own item.
  const batchSeed =
    item.coordination?.phase === "grouped"
      ? item.coordination.seedId
      : item.coordination?.phase === "planning"
        ? item.id
        : null;
  const candidates = combineCandidates(item, siblings);
  // Held from the start (an old match, or skipped at its start): you start it by hand.
  const startable = item.hold?.code === "backlog" || item.hold?.code === "skipped";

  const retry = async () => {
    setRetrying(true);
    try {
      await apiPost(`/api/automations/items/${encodeURIComponent(item.id)}/retry`);
      toast.success("It will be considered again");
      onChanged?.();
    } catch (e) {
      toast.error(`Could not allow another attempt: ${errorMessage(e)}`);
    } finally {
      setRetrying(false);
    }
  };

  const start = async () => {
    setStarting(true);
    try {
      await apiPost(`/api/automations/items/${encodeURIComponent(item.id)}/release`);
      toast.success("It will start soon");
      onChanged?.();
    } catch (e) {
      toast.error(`Could not start it: ${errorMessage(e)}`);
    } finally {
      setStarting(false);
    }
  };

  const combine = async (from: ListItem) => {
    try {
      await apiPost(`/api/automations/items/${encodeURIComponent(item.id)}/combine`, {
        from: from.id,
      });
      toast.success("Combined into this one");
      onChanged?.();
    } catch (e) {
      toast.error(`Could not combine them: ${errorMessage(e)}`);
    }
  };

  return (
    <article
      aria-label={`${label}: ${item.title}`}
      tabIndex={-1}
      data-keyboard-item
      data-testid="automation-item"
      data-state={item.state}
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-surface p-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Badge tone={status.tone} className="gap-1 px-2">
          <span className="inline-flex items-center gap-1">
            <Icon aria-hidden className="size-3.5 shrink-0" />
            {label}
          </span>
        </Badge>
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{meta}</span>
        <time dateTime={item.updatedAt} className="shrink-0 text-xs text-subtle">
          {formatRelative(item.updatedAt)}
        </time>
      </div>
      <p className="min-w-0 text-sm font-medium break-words">
        {subject.kind === "issue" ? (
          <>
            <a href={subject.url} target="_blank" rel="noreferrer" className="hover:underline">
              #{subject.number}
            </a>
            {subject.also.map((a) => (
              <Fragment key={a.url}>
                {" + "}
                <a href={a.url} target="_blank" rel="noreferrer" className="hover:underline">
                  #{a.number}
                </a>
              </Fragment>
            ))}
            {": "}
            {item.coordination?.phase === "grouped" ? item.coordination.title : item.title}
          </>
        ) : subject.kind === "branch" ? (
          <span className="font-mono break-all">{subject.branch}</span>
        ) : (
          item.title
        )}
      </p>
      {item.coordination?.phase === "grouped" && (
        <p className="min-w-0 whitespace-pre-wrap text-sm break-words text-muted">
          {item.coordination.reason}
        </p>
      )}
      {facts.length > 0 && (
        <p className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted">
          {facts.map((f, i) => (
            // A long branch name without hyphens wraps instead of widening the row on a phone.
            // biome-ignore lint/suspicious/noArrayIndexKey: separators are positional
            <span key={i} className="inline-flex max-w-full min-w-0 items-center gap-1">
              {i > 0 && <span aria-hidden>·</span>}
              {f}
            </span>
          ))}
        </p>
      )}
      {item.blocked && (
        <div className="flex min-w-0 flex-col gap-1" data-testid="item-blocked">
          <p className={`min-w-0 text-sm font-medium break-words ${TONE_TEXT.warning}`}>
            {item.blocked.message}
          </p>
          {item.blocked.files.length > 0 && (
            <details className="min-w-0 text-xs text-muted">
              <summary className="cursor-pointer">
                {item.blocked.files.length}{" "}
                {item.blocked.files.length === 1 ? "conflicting file" : "conflicting files"}
              </summary>
              <ul className="mt-1 flex flex-col gap-0.5 font-mono">
                {item.blocked.files.map((f) => (
                  <li key={f} className="break-all">
                    {f}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {item.pending.map((p) => (
        <p key={p.event} className="min-w-0 text-xs break-words text-muted">
          {known(PENDING_LABEL, p.event) ?? rawLabel(p.event)}
          {p.until
            ? ` · Next update after ${formatTime(p.until)}`
            : p.message
              ? ` · ${p.message}`
              : ""}
        </p>
      ))}
      {message && (
        <p className="min-w-0 whitespace-pre-wrap text-sm break-words text-muted">{message}</p>
      )}
      <ItemDecision item={item} onChanged={onChanged} />
      {(item.sessionId ||
        item.taskId ||
        batchSeed ||
        item.hold?.code === "retry_blocked" ||
        startable ||
        candidates.length > 0) && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {item.sessionId && (
            <Link to={ROUTES.session(item.sessionId)} className={buttonClasses("ghost", "sm")}>
              <ExternalLink aria-hidden className="size-3.5" />
              Open session
            </Link>
          )}
          {item.taskId && (
            <Link to={ROUTES.task(item.taskId)} className={buttonClasses("ghost", "sm")}>
              <ListTodo aria-hidden className="size-3.5" />
              Task
            </Link>
          )}
          {batchSeed && (
            <Link
              to={ROUTES.batch(batchSeed)}
              data-testid="item-batch-link"
              className={buttonClasses("ghost", "sm")}
            >
              <Layers aria-hidden className="size-3.5" />
              View run
            </Link>
          )}
          {startable && (
            <Button
              variant="ghost"
              size="sm"
              busy={starting}
              icon={<Play className="size-3.5" />}
              onClick={() => void start()}
            >
              Start it
            </Button>
          )}
          {candidates.length > 0 && (
            <Menu
              label="Combine with"
              align="start"
              presentation="dropdown"
              floating
              items={candidates.map((c) => ({
                id: c.id,
                label: issueLabel(c),
                onSelect: () => void combine(c),
              }))}
              trigger={(p) => (
                <Button {...p} variant="ghost" size="sm" icon={<GitMerge className="size-3.5" />}>
                  Combine with…
                </Button>
              )}
            />
          )}
          {item.hold?.code === "retry_blocked" && (
            <Button
              variant="ghost"
              size="sm"
              busy={retrying}
              icon={<RotateCcw className="size-3.5" />}
              onClick={() => void retry()}
            >
              Allow another attempt
            </Button>
          )}
        </div>
      )}
    </article>
  );
}
