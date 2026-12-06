import type { GitHubCheck, GitHubLogs } from "@pifi/protocol";
import {
  ArrowRight,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleSlash,
  CircleX,
  Copy,
  ExternalLink as ExternalLinkIcon,
  GitBranch,
  GitMerge,
  Loader,
  MessageSquare,
  RefreshCw,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Markdown } from "../../components/intent/Markdown";
import { Badge, TONE_TEXT } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { copyText } from "../../components/ui/Copy";
import { IconButton } from "../../components/ui/IconButton";
import { ConfirmDialog } from "../../components/ui/Overlay";
import { PaneSection, PropRow } from "../../components/ui/PropertyGrid";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { errorMessage, isApiError } from "../../sync/api";
import { codeApi } from "./api";
import {
  cleanGitHubText,
  failingCiPrompt,
  githubFresh,
  githubStatus,
  mergeBlockReason,
  reviewCommentsPrompt,
  verifiedPullRequestNodeId,
} from "./githubLogic";
import { type SessionContext, useNow } from "./hooks";
import { composerBlockReason, isBusy, sendModes } from "./model";
import {
  CHECK_LABEL,
  checkDuration,
  checkSummary,
  groupChecks,
  mergeChip,
  prStateChip,
  reviewChip,
  threadsByFile,
} from "./prView";
import type { PullRequestState } from "./usePullRequest";

const CHECK_ICON = {
  pass: CircleCheck,
  fail: CircleX,
  cancel: CircleSlash,
  pending: Loader,
  skipping: CircleMinus,
  unknown: CircleDashed,
} as const;
const CHECK_TONE = {
  pass: "text-success",
  fail: "text-danger",
  cancel: "text-muted",
  pending: "text-warning",
  skipping: "text-subtle",
  unknown: "text-subtle",
} as const;

function ExternalLink({ url, children }: { url: string; children: React.ReactNode }) {
  return (
    <a
      className="text-accent underline break-words"
      href={url}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
    </a>
  );
}

const REFRESHING = "Refreshing PR data.";

function RefreshButton({
  loading,
  disabled,
  onClick,
}: {
  loading: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      size="sm"
      label="Refresh"
      disabled={loading || disabled}
      onClick={onClick}
      icon={<RefreshCw className={cn("size-4", loading && "animate-spin")} />}
    />
  );
}

/** Always visible in Details/Task, including before a conditional PR tab exists. */
export function GitHubStatus({
  ctx,
  state,
  onOpen,
  onRefresh,
}: {
  ctx: SessionContext;
  state: PullRequestState;
  onOpen?: () => void;
  onRefresh?: () => Promise<void>;
}) {
  const pr = state.snapshot?.pullRequest;
  const checks = state.snapshot?.checks ?? [];
  const second = [
    checks.length > 0 ? checkSummary(checks) : null,
    pr?.state === "OPEN" ? reviewChip(pr).label : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <PaneSection
      title="GitHub"
      action={
        <RefreshButton
          loading={state.loading}
          disabled={!ctx.workspace || !!ctx.workspace.archivedAt}
          onClick={() => void (onRefresh ? onRefresh() : state.refresh())}
        />
      }
    >
      {pr && onOpen ? (
        <div className="flex min-w-0 items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <Badge tone={prStateChip(pr).tone}>{prStateChip(pr).label}</Badge>
              <span className="shrink-0 text-muted tabular-nums">#{pr.number}</span>
              <span className="min-w-0 truncate font-medium" title={cleanGitHubText(pr.title)}>
                {cleanGitHubText(pr.title)}
              </span>
            </div>
            {second && <p className="text-xs text-muted">{second}</p>}
          </div>
          <Button size="sm" variant="secondary" onClick={onOpen}>
            Open PR
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted">
          {ctx.workspace
            ? githubStatus(state.snapshot, state.github?.available ?? null)
            : "No workspace linked to this session."}
        </p>
      )}
      {state.github?.reason && <p className="text-sm text-warning">{state.github.reason}</p>}
      {state.error && (
        <p role="alert" className="text-sm text-danger">
          {state.error} Showing cached data, if available.
        </p>
      )}
    </PaneSection>
  );
}

const SUMMARY =
  "tap flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-muted [&::-webkit-details-marker]:hidden";
const CHEVRON = "size-3.5 shrink-0 text-subtle transition-transform group-open:rotate-90";
const BAR_TONE = {
  fail: "bg-danger",
  cancel: "bg-subtle",
  pending: "bg-warning",
  pass: "bg-success",
  skipping: "bg-subtle",
  unknown: "bg-subtle",
} as const;

/** Checks as one bar, a segment per outcome. */
function CheckBar({ checks }: { checks: GitHubCheck[] }) {
  return (
    <div
      role="img"
      aria-label={checkSummary(checks)}
      className="flex h-1.5 overflow-hidden rounded-full bg-surface-3"
    >
      {groupChecks(checks).map((g) => (
        <div key={g.bucket} className={BAR_TONE[g.bucket]} style={{ flexGrow: g.checks.length }} />
      ))}
    </div>
  );
}

type Confirmation = {
  workspaceId: string;
  repository: string;
  number: number;
  sha: string;
  nodeId: string;
};

export function PullRequest({
  ctx,
  state,
  active,
}: {
  ctx: SessionContext;
  state: PullRequestState;
  active: boolean;
}) {
  const { snapshot, github } = state;
  const pr = snapshot?.pullRequest;
  const nodeId = verifiedPullRequestNodeId(pr ?? null);
  const now = useNow(active && state.pageVisible);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState<"ci" | "review" | "merge" | null>(null);
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<GitHubLogs | null>(null);
  const identity = `${ctx.workspace?.id}:${snapshot?.repository}:${pr?.number}:${pr?.headRefOid}`;
  const identityRef = useRef(identity);
  identityRef.current = identity;
  // A confirmation is an immutable reviewed identity, never an alias of the current head.
  useEffect(() => {
    if (
      !active ||
      (confirmation &&
        (confirmation.workspaceId !== ctx.workspace?.id ||
          confirmation.repository !== snapshot?.repository ||
          confirmation.number !== pr?.number ||
          confirmation.sha !== pr?.headRefOid ||
          confirmation.nodeId !== nodeId))
    )
      setConfirmation(null);
  }, [
    active,
    confirmation,
    ctx.workspace?.id,
    snapshot?.repository,
    pr?.number,
    pr?.headRefOid,
    nodeId,
  ]);
  // Do not keep another head's logs/errors when a workspace or PR changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on verified identity change
  useEffect(() => {
    setLogs(null);
    setError(null);
  }, [identity]);

  const dataBlock = ctx.session.readOnly
    ? "This session is view only."
    : ctx.session.archivedAt || ctx.workspace?.archivedAt
      ? "Archived sessions/workspaces cannot perform PR actions."
      : !github?.available
        ? (github?.reason ?? "GitHub integration is unavailable.")
        : state.loading
          ? REFRESHING
          : state.error
            ? "Refresh required after the last request failed."
            : !githubFresh(snapshot, now)
              ? "Refresh required: PR data is stale or unavailable."
              : !snapshot?.checksComplete || !snapshot.threadsComplete || snapshot.truncated
                ? "PR data is incomplete. Refresh before performing actions."
                : snapshot?.branch !== ctx.workspace?.branch
                  ? "Workspace branch changed. Refresh the PR association."
                  : null;
  const mergeBlock = state.mergeUncertain
    ? "Merge outcome unknown. Refresh before retrying."
    : (dataBlock ?? mergeBlockReason(snapshot, now));
  const modes = sendModes(ctx.session, ctx.host?.capabilities);
  const sendBlock =
    dataBlock ??
    composerBlockReason({ session: ctx.session, hostLink: ctx.link, hostName: ctx.hostName })
      ?.reason ??
    (isBusy(ctx.session) && !modes.followUp ? "This runtime cannot queue follow-ups." : null);
  const sendBlockRef = useRef(sendBlock);
  sendBlockRef.current = sendBlock;
  const failed = snapshot?.checks.some((c) => c.bucket === "fail" || c.bucket === "cancel");

  const refresh = async () => {
    if (inFlight.current) return;
    const value = await state.refresh();
    if (value?.snapshot?.status === "ready") {
      setError(null);
    }
  };
  const send = async (kind: "ci" | "review") => {
    if (sendBlock || busy || inFlight.current || !pr || !ctx.workspace || !snapshot) return;
    inFlight.current = true;
    setBusy(kind);
    setError(null);
    const requestedIdentity = identity;
    try {
      let text: string;
      if (kind === "ci") {
        const result = await codeApi.prFailedLogs(ctx.workspace.id, pr.headRefOid);
        if (identityRef.current !== requestedIdentity)
          throw new Error("PR head changed. Refresh and send again.");
        if (
          result.headOid !== pr.headRefOid ||
          result.repository.toLowerCase() !== snapshot.repository?.toLowerCase() ||
          result.number !== pr.number
        )
          throw new Error("CI logs do not match the displayed PR head. Refresh required.");
        setLogs(result);
        if (result.status !== "ready" || !result.jobs.some((j) => j.status === "available"))
          throw new Error(
            result.reason ?? "No failed-job logs are available. See job reasons below.",
          );
        text = failingCiPrompt(result);
      } else text = reviewCommentsPrompt(snapshot);
      if (sendBlockRef.current) throw new Error(sendBlockRef.current);
      const current = ctxRef.current;
      const blocked = composerBlockReason({
        session: current.session,
        hostLink: current.link,
        hostName: current.hostName,
      });
      if (blocked) throw new Error(blocked.reason);
      if (identityRef.current !== requestedIdentity)
        throw new Error("PR head changed. Refresh and send again.");
      if (
        isBusy(current.session) &&
        !sendModes(current.session, current.host?.capabilities).followUp
      )
        throw new Error("This runtime cannot queue follow-ups.");
      const result = await codeApi.prompt(current.session.id, {
        text,
        mode: isBusy(current.session) ? "followUp" : "prompt",
      });
      if (!result.ok) throw new Error("The prompt was not accepted.");
      toast.success(
        kind === "ci" ? "Failing CI sent to the agent." : "Review comments sent to the agent.",
      );
    } catch (e) {
      if (identityRef.current === requestedIdentity) setError(errorMessage(e));
      if (isApiError(e, "conflict")) {
        setConfirmation(null);
        void state.reload();
      }
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };
  const merge = async () => {
    if (
      !confirmation ||
      mergeBlock ||
      busy ||
      inFlight.current ||
      confirmation.sha !== pr?.headRefOid ||
      confirmation.workspaceId !== ctx.workspace?.id ||
      confirmation.repository !== snapshot?.repository ||
      confirmation.number !== pr?.number ||
      confirmation.nodeId !== nodeId
    )
      return;
    const reviewed = confirmation;
    inFlight.current = true;
    setBusy("merge");
    setError(null);
    try {
      const result = await codeApi.prMerge(reviewed.workspaceId, reviewed.sha);
      setConfirmation(null);
      if (result.status === "outcome_unknown") {
        state.markMergeUncertain();
        setError(`${result.reason} Refresh before retrying.`);
      } else {
        toast.success("Pull request squash merged. Task acceptance is unchanged.");
        void state.reload();
      }
    } catch (e) {
      setConfirmation(null);
      setError(errorMessage(e));
      if (isApiError(e, "conflict")) void state.reload();
      else state.markMergeUncertain(); // Never automatically retry a possibly applied mutation.
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  const open = pr?.state === "OPEN";
  const mergeShown = !!mergeBlock && mergeBlock !== REFRESHING;
  const sendShown = !!sendBlock && sendBlock !== REFRESHING;
  const canRefresh = !!ctx.workspace && !ctx.workspace.archivedAt;
  return (
    <section
      className="flex min-w-0 flex-col [&>section:first-child]:pt-1"
      aria-label="Pull request"
    >
      <header className="flex min-w-0 flex-col gap-1.5 border-b border-border pb-4">
        <div className="flex min-w-0 items-center gap-2">
          {pr && (
            <>
              <Badge tone={prStateChip(pr).tone}>{prStateChip(pr).label}</Badge>
              <span className="text-sm text-muted tabular-nums">#{pr.number}</span>
              {pr.autoMergeEnabled && <Badge tone="info">Auto-merge on</Badge>}
            </>
          )}
          <span className="flex-1" />
          <RefreshButton
            loading={state.loading}
            disabled={!canRefresh}
            onClick={() => void refresh()}
          />
          {pr && (
            <a
              href={pr.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open on GitHub"
              title="Open on GitHub"
              className="tap inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-text"
            >
              <ExternalLinkIcon aria-hidden className="size-4" />
            </a>
          )}
        </div>
        {pr && snapshot ? (
          <>
            <h3 className="text-base leading-snug font-semibold break-words">
              <a
                href={pr.url}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:underline"
              >
                {cleanGitHubText(pr.title)}
              </a>
            </h3>
            <p className="flex min-w-0 flex-wrap items-center gap-1 font-mono text-xs text-muted">
              <GitBranch aria-hidden className="size-3.5" />
              <span className="break-all">{pr.headRefName}</span>
              <ArrowRight aria-hidden className="size-3.5" />
              <span className="break-all">{pr.baseRefName}</span>
              {pr.headRepository && pr.headRepository !== snapshot.repository && (
                <span className="break-all">({pr.headRepository})</span>
              )}
            </p>
            <p className="flex min-w-0 items-center gap-1 text-xs text-muted">
              <span className="shrink-0">Head</span>
              <code className="min-w-0 truncate select-all">{pr.headRefOid}</code>
              <IconButton
                size="sm"
                label="Copy head SHA"
                className="-my-1 shrink-0"
                icon={<Copy className="size-3.5" />}
                onClick={() => void copyText(pr.headRefOid, "Copied")}
              />
            </p>
          </>
        ) : (
          <p className="text-sm">
            {ctx.workspace
              ? githubStatus(snapshot, github?.available ?? null)
              : "No workspace linked to this session."}
          </p>
        )}
        {snapshot && (
          <p
            className="text-xs text-muted"
            title={`Attempted ${formatRelative(snapshot.attemptedAt)}`}
          >
            {snapshot.fetchedAt
              ? `Fetched ${formatRelative(snapshot.fetchedAt)}`
              : "Never successfully fetched"}
            {state.error || !githubFresh(snapshot, Date.now()) ? " · Stale" : ""}
            {` · Attempted ${formatRelative(snapshot.attemptedAt)}`}
          </p>
        )}
        {github?.reason && <p className="text-sm text-warning">{github.reason}</p>}
        {state.error && (
          <p role="alert" className="text-sm text-danger">
            {state.error} Showing cached data, if available.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </header>
      {pr && snapshot && (
        <>
          {(!snapshot.checksComplete || !snapshot.threadsComplete || snapshot.truncated) && (
            <p className="border-b border-border py-3 text-sm text-warning">
              Partial data: {!snapshot.checksComplete ? "checks incomplete. " : ""}
              {!snapshot.threadsComplete ? "review threads incomplete. " : ""}
              {snapshot.truncated ? "Results truncated." : ""}
            </p>
          )}
          {open && (
            <PaneSection title="Status">
              <dl className="flex flex-col">
                <PropRow compact icon={MessageSquare} label="Review">
                  <span className={TONE_TEXT[reviewChip(pr).tone]}>{reviewChip(pr).label}</span>
                </PropRow>
                <PropRow compact icon={GitMerge} label="Merge">
                  <span className={TONE_TEXT[mergeChip(pr).tone]}>{mergeChip(pr).label}</span>
                </PropRow>
              </dl>
            </PaneSection>
          )}
          <PaneSection
            title="Checks"
            meta={snapshot.checks.length > 0 ? checkSummary(snapshot.checks) : undefined}
          >
            {snapshot.checks.length > 0 && <CheckBar checks={snapshot.checks} />}
            {!snapshot.checks.length && (
              <p className="text-sm text-muted">
                {snapshot.checksComplete
                  ? "No checks reported."
                  : "Checks are unavailable, not confirmed empty."}
              </p>
            )}
            {groupChecks(snapshot.checks).map((g) => (
              <details
                key={g.bucket}
                open={g.bucket !== "pass" && g.bucket !== "skipping"}
                className="group min-w-0"
              >
                <summary className={SUMMARY}>
                  <ChevronRight aria-hidden className={CHEVRON} />
                  {CHECK_LABEL[g.bucket]} ({g.checks.length})
                </summary>
                <ul className="mt-1 flex flex-col">
                  {g.checks.map((c) => {
                    const Icon = CHECK_ICON[c.bucket];
                    const took = checkDuration(c);
                    return (
                      <li key={c.id} className="flex min-w-0 items-start gap-2 py-1 text-sm">
                        <Icon
                          aria-hidden
                          className={cn(
                            "mt-0.5 size-4 shrink-0",
                            CHECK_TONE[c.bucket],
                            c.bucket === "pending" && "animate-spin",
                          )}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="break-words">
                            {c.link ? (
                              <ExternalLink url={c.link}>{cleanGitHubText(c.name)}</ExternalLink>
                            ) : (
                              cleanGitHubText(c.name)
                            )}
                          </div>
                          {(c.workflow || c.description) && (
                            <p className="text-xs break-words text-muted">
                              {[
                                c.workflow
                                  ? `${cleanGitHubText(c.workflow)}${c.event ? ` · ${cleanGitHubText(c.event)}` : ""}`
                                  : null,
                                c.description ? cleanGitHubText(c.description) : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </p>
                          )}
                        </div>
                        {took && (
                          <span className="shrink-0 text-xs text-muted tabular-nums">{took}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </details>
            ))}
          </PaneSection>
          <PaneSection
            title="Review threads"
            meta={snapshot.threads.length > 0 ? snapshot.threads.length : undefined}
          >
            {!snapshot.threads.length && (
              <p className="text-sm text-muted">
                {snapshot.threadsComplete
                  ? "No unresolved review threads."
                  : "Review threads are unavailable, not confirmed empty."}
              </p>
            )}
            {threadsByFile(snapshot.threads).map((g) => (
              <details key={g.path || "unknown"} open className="group min-w-0">
                <summary className={cn(SUMMARY, "font-mono")}>
                  <ChevronRight aria-hidden className={CHEVRON} />
                  <span className="min-w-0 truncate">
                    {cleanGitHubText(g.path || "Unknown file")} ({g.threads.length})
                  </span>
                </summary>
                <div className="mt-1 flex flex-col gap-2">
                  {g.threads.map((t) => (
                    <article
                      key={t.id}
                      className="rounded-xl border border-border bg-surface p-3 text-sm"
                    >
                      <p className="break-words font-mono text-xs">
                        {cleanGitHubText(t.path ?? "Unknown file")}
                        {t.line ? `:${t.startLine ? `${t.startLine}–` : ""}${t.line}` : ""}
                        {t.side ? ` (${t.side})` : ""}
                        {t.isOutdated ? " · Outdated" : ""}
                      </p>
                      {t.comments.map((c) => (
                        <div key={c.id} className="mt-2">
                          <ExternalLink url={c.url}>
                            {cleanGitHubText(c.author ?? "Unknown author")}
                          </ExternalLink>
                          {c.createdAt && (
                            <span className="ml-1 text-xs text-muted">
                              {formatRelative(c.createdAt)}
                            </span>
                          )}
                          <Markdown text={cleanGitHubText(c.body)} variant="dense" />
                          {c.bodyTruncated && (
                            <p className="text-warning text-xs">Comment truncated.</p>
                          )}
                        </div>
                      ))}
                      {!t.commentsComplete && (
                        <p className="text-warning text-xs">Thread comments incomplete.</p>
                      )}
                    </article>
                  ))}
                </div>
              </details>
            ))}
          </PaneSection>
          {open && (
            <PaneSection title="Actions">
              <div className="flex flex-wrap gap-2">
                <Button
                  variant={mergeBlock ? "secondary" : "primary"}
                  disabled={!!mergeBlock || !!busy}
                  title={mergeBlock ?? undefined}
                  onClick={() =>
                    setConfirmation({
                      workspaceId: ctx.workspace!.id,
                      repository: snapshot.repository!,
                      number: pr.number,
                      sha: pr.headRefOid,
                      nodeId: nodeId!,
                    })
                  }
                >
                  Squash merge
                </Button>
                {failed && (
                  <Button
                    disabled={!!sendBlock || !!busy}
                    title={sendBlock ?? undefined}
                    busy={busy === "ci"}
                    onClick={() => void send("ci")}
                  >
                    Send failing CI to the agent
                  </Button>
                )}
                {snapshot.threads.length > 0 && (
                  <Button
                    disabled={!!sendBlock || !!busy}
                    title={sendBlock ?? undefined}
                    busy={busy === "review"}
                    onClick={() => void send("review")}
                  >
                    Resolve review comments
                  </Button>
                )}
              </div>
              {mergeShown && <p className="text-xs text-muted">Can't merge: {mergeBlock}</p>}
              {sendShown && (failed || snapshot.threads.length > 0) && (
                <p className="text-xs text-muted">Can't send to the agent: {sendBlock}</p>
              )}
              <p className="text-xs text-muted">
                Merging never accepts the task or deletes the branch. Sending review comments asks
                the agent to change code; it does not resolve threads.
              </p>
            </PaneSection>
          )}
        </>
      )}
      {logs && (
        <PaneSection title="Failed CI logs">
          <p className="text-sm">
            {logs.complete ? "All selected failed jobs retrieved." : "Incomplete job coverage."}
            {logs.truncated ? " Truncated log tails." : ""} Omitted jobs:{" "}
            {logs.omittedJobs ?? "unknown"}.
          </p>
          {logs.jobs.map((j) => (
            <details key={j.checkId} className="text-sm">
              <summary>
                {cleanGitHubText(j.name)} · {j.status}
                {j.truncated ? " · truncated" : ""}
              </summary>
              {j.outputTail !== null ? (
                <pre className="overflow-x-auto overscroll-x-contain text-xs">
                  {cleanGitHubText(j.outputTail)}
                </pre>
              ) : (
                <p>{j.reason}</p>
              )}
            </details>
          ))}
        </PaneSection>
      )}
      <ConfirmDialog
        open={!!confirmation && active}
        onClose={() => !busy && setConfirmation(null)}
        title="Squash merge pull request?"
        description={
          <span>
            Merge {confirmation?.repository} #{confirmation?.number} at the reviewed head SHA{" "}
            <code className="break-all">{confirmation?.sha}</code>. GitHub protections still apply.
            The task will not be accepted.
          </span>
        }
        confirmLabel="Squash merge"
        onConfirm={() => void merge()}
        busy={busy === "merge"}
        confirmDisabled={!!mergeBlock || !!busy}
        disabledReason={mergeBlock}
      />
    </section>
  );
}
