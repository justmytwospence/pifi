import type { GitHubLogs } from "@pifi/protocol";
import {
  ArrowRight,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleSlash,
  CircleX,
  GitBranch,
  Loader,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Markdown } from "../../components/intent/Markdown";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/Overlay";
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

/** The PR at a glance: title, state, review and merge chips, and the checks rollup. */
function PrSummary({
  pr,
  checks,
}: {
  pr: NonNullable<PullRequestState["snapshot"]>["pullRequest"] & {};
  checks: NonNullable<PullRequestState["snapshot"]>["checks"];
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="font-medium break-words">
        #{pr.number} {cleanGitHubText(pr.title)}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {[prStateChip(pr), reviewChip(pr), mergeChip(pr)].map((c) => (
          <Badge key={c.label} tone={c.tone}>
            {c.label}
          </Badge>
        ))}
      </div>
      {checks.length > 0 && <p className="text-xs text-muted">Checks: {checkSummary(checks)}</p>}
    </div>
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
  return (
    <section aria-label="GitHub" className="flex flex-col gap-2 text-sm">
      <h3 className="text-xs font-semibold text-subtle">GitHub</h3>
      <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-3">
        <p>
          {ctx.workspace
            ? githubStatus(state.snapshot, state.github?.available ?? null)
            : "No workspace linked to this session."}
        </p>
        {state.github?.reason && <p className="text-warning">{state.github.reason}</p>}
        {onOpen && state.snapshot?.pullRequest && (
          <PrSummary pr={state.snapshot.pullRequest} checks={state.snapshot.checks} />
        )}
        {state.snapshot && (
          <p className="text-xs text-muted">
            {state.snapshot.fetchedAt
              ? `Fetched ${formatRelative(state.snapshot.fetchedAt)}`
              : "Never successfully fetched"}
            {state.error || !githubFresh(state.snapshot, Date.now()) ? " · Stale" : ""}
            {` · Attempted ${formatRelative(state.snapshot.attemptedAt)}`}
          </p>
        )}
        {state.error && (
          <p role="alert" className="text-danger">
            {state.error} Showing cached data, if available.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            busy={state.loading}
            disabled={!ctx.workspace || !!ctx.workspace.archivedAt}
            onClick={() => void (onRefresh ? onRefresh() : state.refresh())}
          >
            Refresh
          </Button>
          {state.snapshot?.pullRequest && onOpen && (
            <Button size="sm" onClick={onOpen}>
              Open PR
            </Button>
          )}
        </div>
      </div>
    </section>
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
          ? "Refreshing PR data."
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

  return (
    <section className="flex min-w-0 flex-col gap-4" aria-label="Pull request">
      <GitHubStatus ctx={ctx} state={state} onRefresh={refresh} />
      {error && (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}
      {pr && snapshot && (
        <>
          <header className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-surface p-3">
            <h3 className="text-sm font-semibold">
              <ExternalLink url={pr.url}>
                #{pr.number} {cleanGitHubText(pr.title)}
              </ExternalLink>
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {[prStateChip(pr), reviewChip(pr), mergeChip(pr)].map((c) => (
                <Badge key={c.label} tone={c.tone}>
                  {c.label}
                </Badge>
              ))}
              {pr.autoMergeEnabled && <Badge tone="info">Auto-merge on</Badge>}
            </div>
            <p className="flex min-w-0 flex-wrap items-center gap-1 font-mono text-xs text-muted">
              <GitBranch aria-hidden className="size-3.5" />
              <span className="break-all">{pr.headRefName}</span>
              <ArrowRight aria-hidden className="size-3.5" />
              <span className="break-all">{pr.baseRefName}</span>
              {pr.headRepository && pr.headRepository !== snapshot.repository && (
                <span className="break-all">({pr.headRepository})</span>
              )}
            </p>
            <p className="text-xs break-all text-muted">
              Head <code className="select-all">{pr.headRefOid}</code>
            </p>
          </header>
          {(!snapshot.checksComplete || !snapshot.threadsComplete || snapshot.truncated) && (
            <p className="text-sm text-warning">
              Partial data: {!snapshot.checksComplete ? "checks incomplete. " : ""}
              {!snapshot.threadsComplete ? "review threads incomplete. " : ""}
              {snapshot.truncated ? "Results truncated." : ""}
            </p>
          )}
          <section aria-label="Checks" className="flex flex-col gap-2">
            <h4 className="flex items-baseline gap-2 text-sm font-semibold">
              Checks
              {snapshot.checks.length > 0 && (
                <span className="text-xs font-normal text-muted">
                  {checkSummary(snapshot.checks)}
                </span>
              )}
            </h4>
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
                className="min-w-0"
              >
                <summary className="cursor-pointer text-xs font-medium text-muted">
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
          </section>
          <section aria-label="Open review threads" className="flex flex-col gap-2">
            <h4 className="flex items-baseline gap-2 text-sm font-semibold">
              Open review threads
              {snapshot.threads.length > 0 && (
                <span className="text-xs font-normal text-muted">{snapshot.threads.length}</span>
              )}
            </h4>
            {!snapshot.threads.length && (
              <p className="text-sm text-muted">
                {snapshot.threadsComplete
                  ? "No unresolved review threads."
                  : "Review threads are unavailable, not confirmed empty."}
              </p>
            )}
            {threadsByFile(snapshot.threads).map((g) => (
              <details key={g.path || "unknown"} open className="min-w-0">
                <summary className="cursor-pointer truncate font-mono text-xs text-muted">
                  {cleanGitHubText(g.path || "Unknown file")} ({g.threads.length})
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
          </section>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!!sendBlock || !failed || !!busy}
              title={sendBlock ?? undefined}
              busy={busy === "ci"}
              onClick={() => void send("ci")}
            >
              Send failing CI to the agent
            </Button>
            <Button
              disabled={!!sendBlock || !snapshot.threads.length || !!busy}
              title={sendBlock ?? undefined}
              busy={busy === "review"}
              onClick={() => void send("review")}
            >
              Resolve review comments
            </Button>
            <Button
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
          </div>
          {sendBlock && <p className="text-xs text-muted">Agent prompts: {sendBlock}</p>}
          {mergeBlock && <p className="text-xs text-muted">Merge: {mergeBlock}</p>}
          <p className="text-xs text-muted">
            Sending comments asks the agent to change code, not resolve GitHub threads or commit.
            Merging never accepts the task or deletes the branch.
          </p>
        </>
      )}
      {logs && (
        <section aria-label="Failed CI logs" className="flex flex-col gap-2 text-sm">
          <h4 className="font-semibold">Failed CI logs</h4>
          <p>
            {logs.complete ? "All selected failed jobs retrieved." : "Incomplete job coverage."}
            {logs.truncated ? " Truncated log tails." : ""} Omitted jobs:{" "}
            {logs.omittedJobs ?? "unknown"}.
          </p>
          {logs.jobs.map((j) => (
            <details key={j.checkId}>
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
        </section>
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
