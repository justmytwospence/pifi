import {
  type AutomationItem,
  type AutomationItemGroup,
  type AutomationItemState,
  type AutomationItemView,
  ITEM_GROUP,
  ITEM_LABEL,
  STAGE_LABEL,
} from "@pifi/protocol";
import {
  Check,
  CircleAlert,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  ListTodo,
  Loader,
  type LucideIcon,
  MessageCircleQuestion,
  Minus,
  PauseCircle,
  RotateCcw,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { ROUTES } from "../../app/routes";
import { Badge, type Tone } from "../../components/ui/Badge";
import { Button, buttonClasses } from "../../components/ui/Button";
import { toast } from "../../components/ui/Toast";
import { formatRelative } from "../../lib/time";
import { apiPost, errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";

/* Automation items (the pieces of work an automation took on), grouped as in the report. */

export const ITEM_STATUS: Record<AutomationItemState, { icon: LucideIcon; tone: Tone }> = {
  queued: { icon: Loader, tone: "info" },
  running: { icon: Loader, tone: "info" },
  delivering: { icon: Loader, tone: "info" },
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
  rejected: { icon: Check, tone: "neutral" },
};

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

/** An item's status label: a running item says which stage it is in. */
export function itemLabel(item: Pick<AutomationItem, "state" | "stage">): string {
  if (item.state === "running" && item.stage) return STAGE_LABEL[item.stage];
  return ITEM_LABEL[item.state];
}

/** Item counts per report group. */
export function groupCounts(
  items: Pick<AutomationItem, "state">[],
): Record<AutomationItemGroup, number> {
  const out = Object.fromEntries(GROUP_ORDER.map((g) => [g, 0])) as Record<
    AutomationItemGroup,
    number
  >;
  for (const i of items) out[ITEM_GROUP[i.state]] += 1;
  return out;
}

/** "2 ready to review · 1 needs you" (non-zero groups in report order), or "" for none. */
export function countsLine(items: Pick<AutomationItem, "state">[]): string {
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
    items: items.filter((i) => ITEM_GROUP[i.state] === g),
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

function ItemRow({
  item,
  projectName,
  automationName,
  onChanged,
}: {
  item: ListItem;
  projectName: string;
  automationName: string | null;
  onChanged?: () => void;
}) {
  const [retrying, setRetrying] = useState(false);
  const status = ITEM_STATUS[item.state];
  const Icon = status.icon;
  const label = itemLabel(item);
  const subject = item.subject;
  const meta = [automationName, projectName].filter(Boolean).join(" · ");

  const facts: ReactNode[] = [];
  if (item.branch)
    facts.push(
      <span key="branch" className="font-mono">
        {item.branch}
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
              #{subject.number} {item.title}
            </a>
            {subject.also.length > 0 && (
              <span className="font-normal text-muted">
                {" "}
                +{subject.also.map((a) => `#${a.number}`).join(", ")}
              </span>
            )}
          </>
        ) : (
          item.title
        )}
      </p>
      {facts.length > 0 && (
        <p className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted">
          {facts.map((f, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: separators are positional
            <span key={i} className="inline-flex items-center gap-1">
              {i > 0 && <span aria-hidden>·</span>}
              {f}
            </span>
          ))}
        </p>
      )}
      {message && <p className="min-w-0 text-sm break-words text-muted">{message}</p>}
      {(item.sessionId || item.taskId || item.hold?.code === "retry_blocked") && (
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
