import type { DiffFile as ChangedFile, DiffResult, LogResult } from "@pifi/protocol";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileDiff,
  MessageSquarePlus,
  RefreshCw,
  Send,
  Trash2,
  Undo2,
  WrapText,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type DiffFile, parseUnifiedDiff } from "../../components/intent/diff";
import { CountBadge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { Dialog, Sheet } from "../../components/ui/Overlay";
import { Screen } from "../../components/ui/Screen";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import {
  EmptyState,
  ErrorState,
  HostUnavailable,
  LoadingState,
  UnsupportedCapability,
} from "../../components/ui/states";
import { TextArea } from "../../components/ui/TextArea";
import { formatReviewFollowUp, type ReviewComment, useReviewComments } from "../../drafts";
import { cn } from "../../lib/cn";
import { formatTime } from "../../lib/time";
import { errorMessage, isApiError } from "../../sync/api";
import { codeApi } from "./api";
import {
  commitMeta,
  commitsHeading,
  type DiffScope,
  emptyScopeText,
  scopeLabel,
  scopeRev,
} from "./commits";
import { useCodeContext } from "./context";
import { useActiveDocument } from "./documents";
import type { SessionContext } from "./hooks";
import { useMutation } from "./hooks";
import { composerBlockReason, isBusy } from "./model";
import { RichDiff } from "./RichDiffView";
import { sideOf } from "./richDiff";
import { isCommentable, useDiffPresentation } from "./useDiffPresentation";

/* ------------------------------------------------------------------ */
/* Data                                                                */
/* ------------------------------------------------------------------ */

export interface WorkspaceDiff {
  result: DiffResult | null;
  parsed: Map<string, DiffFile>;
  loading: boolean;
  error: unknown;
  fetchedAt: string | null;
  /** The workspace changed (git state event) after the last fetch. */
  outdated: boolean;
  refresh: () => void;
  /** What this diff covers. */
  scope: DiffScope;
}

/** Changed files and the patch of a workspace; refetches on demand. */
export function useWorkspaceDiff(
  ctx: SessionContext,
  scope: DiffScope = "all",
  enabled = true,
): WorkspaceDiff {
  const ws = ctx.workspace;
  const connected = ctx.link === "connected";
  const [result, setResult] = useState<DiffResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const wsId = ws?.id ?? null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce triggers a refetch
  useEffect(() => {
    if (!wsId || !connected || !enabled) return;
    const ac = new AbortController();
    setLoading(true);
    setError(null);
    codeApi
      .diff(wsId, undefined, ac.signal, scopeRev(scope))
      .then((r) => {
        setResult(r);
        setFetchedAt(new Date().toISOString());
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e);
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [wsId, connected, nonce, scope, enabled]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: clear when the workspace or scope changes
  useEffect(() => {
    setResult(null);
    setFetchedAt(null);
  }, [wsId, scope]);

  const parsed = useMemo(() => {
    const m = new Map<string, DiffFile>();
    if (result?.patch) for (const f of parseUnifiedDiff(result.patch)) m.set(f.path, f);
    return m;
  }, [result]);

  const outdated = !!ws && !!fetchedAt && ws.updatedAt > fetchedAt;
  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  return { result, parsed, loading, error, fetchedAt, outdated, refresh, scope };
}

/**
 * The workspace's commits; refetches when `refreshKey` changes. `unsupported` when the host agent
 * is too old. Exported for tests.
 */
export function useWorkspaceCommits(
  ctx: SessionContext,
  refreshKey: string | null,
  enabled = true,
): { log: LogResult | null; unsupported: boolean; error: unknown } {
  const wsId = ctx.workspace?.id ?? null;
  const connected = ctx.link === "connected";
  const [log, setLog] = useState<LogResult | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey triggers a refetch
  useEffect(() => {
    if (!wsId || !connected || !enabled) return;
    const ac = new AbortController();
    codeApi
      .commits(wsId, ac.signal)
      .then((r) => {
        setLog(r);
        setUnsupported(false);
        setError(null);
      })
      .catch((e) => {
        if (ac.signal.aborted) return;
        if (isApiError(e, "unsupported_capability")) setUnsupported(true);
        else setError(e);
      });
    return () => ac.abort();
  }, [wsId, connected, refreshKey, enabled]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear when the workspace changes
  useEffect(() => {
    setLog(null);
    setUnsupported(false);
    setError(null);
  }, [wsId]);
  return { log, unsupported, error };
}

/**
 * The Changes tab's scope: the scoped diff to show, and the commit list to pick it from. Exported
 * for tests.
 */
export function useChangesScope(ctx: SessionContext, diff: WorkspaceDiff, withCommits = true) {
  const [scope, setScope] = useState<DiffScope>("all");
  const commits = useWorkspaceCommits(ctx, diff.fetchedAt, withCommits);
  const scoped = useWorkspaceDiff(ctx, scope, scope !== "all");
  const wsId = ctx.workspace?.id ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the workspace changes
  useEffect(() => setScope("all"), [wsId]);
  useEffect(() => {
    if (scope === "all" || scope === "uncommitted" || !commits.log) return;
    if (!commits.log.commits.some((c) => c.sha === scope)) setScope("all");
  }, [scope, commits.log]);
  const shown = scope === "all" ? diff : scoped;
  const refresh = () => {
    diff.refresh();
    if (scope !== "all") scoped.refresh();
  };
  return { scope, setScope, commits, shown, refresh };
}

function ScopeRow({
  title,
  detail,
  current,
  onClick,
  large,
}: {
  title: string;
  detail: string;
  current: boolean;
  onClick: () => void;
  large?: boolean;
}) {
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-current={current ? "true" : undefined}
        onClick={onClick}
        className={cn(
          "tap flex w-full min-w-0 flex-col rounded-md px-2 text-left text-sm hover:bg-surface-2",
          large ? "min-h-12 py-2" : "py-1.5",
          current && "bg-surface-2",
        )}
      >
        <span className="block truncate" title={title}>
          {title}
        </span>
        <span className="block truncate text-xs text-muted">{detail}</span>
      </button>
    </li>
  );
}

/** The branch's commits as a picker: all changes, uncommitted work, or one commit. */
function ScopePicker({
  log,
  unsupported,
  scope,
  onScope,
  base,
  large,
}: {
  log: LogResult | null;
  unsupported: boolean;
  scope: DiffScope;
  onScope: (s: DiffScope) => void;
  base: string | null;
  large?: boolean;
}) {
  if (unsupported) {
    return <p className="text-xs text-muted">Update this host's agent to see commits.</p>;
  }
  if (!log) return null;
  const n = log.uncommitted;
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h3 className="text-xs font-semibold text-subtle">{commitsHeading(log)}</h3>
      <ul
        aria-label="Commits"
        className="flex max-h-56 min-w-0 flex-col overflow-y-auto overscroll-contain"
      >
        <ScopeRow
          title="All changes"
          detail={`Against ${base ?? log.base}`}
          current={scope === "all"}
          onClick={() => onScope("all")}
          large={large}
        />
        {n > 0 && (
          <ScopeRow
            title="Uncommitted"
            detail={`${n} ${n === 1 ? "file" : "files"}`}
            current={scope === "uncommitted"}
            onClick={() => onScope("uncommitted")}
            large={large}
          />
        )}
        {log.commits.map((c) => (
          <ScopeRow
            key={c.sha}
            title={c.subject}
            detail={commitMeta(c)}
            current={scope === c.sha}
            onClick={() => onScope(c.sha)}
            large={large}
          />
        ))}
      </ul>
      {log.truncated && (
        <p className="text-xs text-muted">Showing the latest {log.commits.length} commits.</p>
      )}
    </section>
  );
}

/** Parsed diff of one file: from the full patch, else fetched with `?file=`. */
export function useFileDiff(ctx: SessionContext, diff: WorkspaceDiff, path: string | null) {
  const fromPatch = path ? diff.parsed.get(path) : undefined;
  const [fetched, setFetched] = useState<{ path: string; file: DiffFile | null } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);
  const wsId = ctx.workspace?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch on retry and after a refresh
  useEffect(() => {
    if (!path || fromPatch || !wsId || ctx.link !== "connected") return;
    const ac = new AbortController();
    setError(null);
    codeApi
      .diff(wsId, path, ac.signal, scopeRev(diff.scope))
      .then((r) => {
        const files = r.patch ? parseUnifiedDiff(r.patch) : [];
        setFetched({ path, file: files.find((f) => f.path === path) ?? files[0] ?? null });
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e);
      });
    return () => ac.abort();
  }, [path, fromPatch, wsId, ctx.link, nonce, diff.fetchedAt, diff.scope]);
  if (!path) return { file: null, loading: false, error: null, retry: () => {} };
  if (fromPatch) return { file: fromPatch, loading: false, error: null, retry: () => {} };
  const mine = fetched?.path === path ? fetched : null;
  return {
    file: mine?.file ?? null,
    loading: !mine && !error,
    error,
    retry: () => setNonce((n) => n + 1),
  };
}

/* ------------------------------------------------------------------ */
/* Pieces                                                              */
/* ------------------------------------------------------------------ */

export const STATUS_LABEL: Record<ChangedFile["status"], string> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  renamed: "Renamed",
  untracked: "Untracked",
  binary: "Binary",
};

export function ChangedFileList({
  files,
  selected,
  onSelect,
  commentCounts,
  large,
  onPin,
}: {
  files: ChangedFile[];
  selected: string | null;
  onSelect: (path: string) => void;
  /** Double click: keep the file's tab open. */
  onPin?: (path: string) => void;
  commentCounts: Map<string, number>;
  large?: boolean;
}) {
  return (
    <ul aria-label="Changed files" className="flex min-w-0 flex-col">
      {files.map((f) => {
        const comments = commentCounts.get(f.path) ?? 0;
        return (
          <li key={f.path} className="min-w-0">
            <button
              type="button"
              aria-current={selected === f.path ? "true" : undefined}
              onClick={() => onSelect(f.path)}
              onDoubleClick={onPin ? () => onPin(f.path) : undefined}
              className={cn(
                "tap flex w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-surface-2",
                large ? "min-h-12 py-2" : "py-1.5",
                selected === f.path && "bg-surface-2",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-mono text-xs" title={f.path}>
                  {f.path}
                </span>
                <span className="block text-xs text-muted">
                  {STATUS_LABEL[f.status]}
                  {comments > 0 && ` · ${comments} comment${comments === 1 ? "" : "s"}`}
                </span>
              </span>
              <span className="shrink-0 font-mono text-xs tabular-nums">
                <span className="text-success">
                  +{f.added}
                  <span className="sr-only"> added</span>
                </span>{" "}
                <span className="text-danger">
                  -{f.deleted}
                  <span className="sr-only"> deleted</span>
                </span>
              </span>
              {large && <ChevronRight aria-hidden className="size-4 shrink-0 text-subtle" />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export interface CommentDraft {
  file: string;
  line: number | null;
  /** Which side `line` counts on (a deleted line's number is the old file's). */
  side?: "old" | "new";
  excerpt: string | null;
}

/**
 * Diff of one file on a phone: the wide viewer's own diff, with its gaps and inline comments.
 * Tapping a line opens a comment form, except in a commit, which is history.
 */
export function FileDiffView({
  ctx,
  diff,
  path,
  comments,
  onComment,
  onRemoveComment,
}: {
  ctx: SessionContext;
  diff: WorkspaceDiff;
  path: string;
  comments: ReviewComment[];
  onComment: (d: CommentDraft) => void;
  onRemoveComment: (id: string) => void;
}) {
  const fd = useFileDiff(ctx, diff, path);
  const commentable = isCommentable(diff.scope);
  const status = diff.result?.files.find((f) => f.path === path)?.status;
  const { ref, canSplit, layout, setLayout, wrap, setWrap, expand } = useDiffPresentation(
    ctx,
    diff,
    path,
    diff.scope,
    commentable && status !== "deleted" && fd.file?.status !== "binary",
  );
  // One element from the start: its width is measured once it is mounted.
  const frame = (body: React.ReactNode) => (
    <div ref={ref} className="flex min-w-0 flex-col gap-2">
      {body}
    </div>
  );
  if (fd.error)
    return frame(
      <ErrorState compact title="Could not load this diff" error={fd.error} onRetry={fd.retry} />,
    );
  if (fd.loading) return frame(<LoadingState label="Loading diff…" />);
  if (!fd.file) return frame(<p className="text-sm text-muted">No textual diff for this file.</p>);
  const mine = comments.filter((c) => c.file === path);
  return frame(
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted">
          {commentable ? "Tap a line to add a review comment." : "A commit is read-only."}
        </p>
        {canSplit && (
          <SegmentedControl
            label="Diff layout"
            value={layout}
            onChange={setLayout}
            options={[
              { value: "unified", label: "Unified" },
              { value: "split", label: "Split" },
            ]}
          />
        )}
        {layout === "unified" && (
          <IconButton
            size="sm"
            label={wrap ? "Don't wrap lines" : "Wrap lines"}
            aria-pressed={wrap}
            className={cn(wrap && "bg-accent-soft text-accent")}
            icon={<WrapText className="size-4" />}
            onClick={() => setWrap(!wrap)}
          />
        )}
      </div>
      {commentable &&
        mine
          .filter((c) => c.line === null)
          .map((c) => (
            <div
              key={c.id}
              className="flex items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm"
            >
              <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">{c.text}</p>
              <IconButton
                size="sm"
                label="Remove comment"
                icon={<Trash2 className="size-3.5" />}
                onClick={() => onRemoveComment(c.id)}
              />
            </div>
          ))}
      <RichDiff
        file={fd.file}
        layout={layout}
        wrap={wrap}
        onLineClick={
          commentable
            ? (l) =>
                onComment({
                  file: path,
                  line: l.newLine ?? l.oldLine,
                  side: sideOf(l),
                  excerpt: l.text,
                })
            : undefined
        }
        comments={mine.filter((c) => c.line !== null)}
        onRemoveComment={commentable ? onRemoveComment : undefined}
        expand={expand}
      />
      {commentable && (
        <Button
          size="sm"
          variant="ghost"
          icon={<MessageSquarePlus className="size-4" />}
          onClick={() => onComment({ file: path, line: null, excerpt: null })}
          className="self-start"
        >
          Comment on this file
        </Button>
      )}
    </>,
  );
}

export function CommentForm({
  draft,
  mobile,
  onClose,
  onSave,
}: {
  draft: CommentDraft | null;
  mobile: boolean;
  onClose: () => void;
  onSave: (text: string) => void;
}) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset for each new target line
  useEffect(() => setText(""), [draft]);
  const Surface = mobile ? Sheet : Dialog;
  const where = draft ? (draft.line === null ? draft.file : `${draft.file}:${draft.line}`) : "";
  return (
    <Surface
      open={!!draft}
      onClose={onClose}
      title="Add review comment"
      description={where}
      initialFocus={ref}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!text.trim()} onClick={() => onSave(text.trim())}>
            Add comment
          </Button>
        </>
      }
    >
      {draft?.excerpt && (
        <pre className="mb-2 max-w-full overflow-x-auto overscroll-x-contain rounded bg-surface-2 px-2 py-1 font-mono text-xs">
          {draft.excerpt}
        </pre>
      )}
      <label htmlFor="pifi-review-comment" className="sr-only">
        Comment
      </label>
      <TextArea
        id="pifi-review-comment"
        ref={ref}
        minRows={3}
        value={text}
        placeholder="What should change here?"
        onChange={(e) => setText(e.target.value)}
      />
      <p className="mt-1 text-xs text-muted">
        Comments are collected and sent together, never one at a time.
      </p>
    </Surface>
  );
}

export type ReviewComments = ReturnType<typeof useReviewComments>;

/** Sending the collected review comments to Pi as one follow-up; they are cleared once sent. */
export function useReviewSend(ctx: SessionContext, review: ReviewComments) {
  const block = composerBlockReason({
    session: ctx.session,
    hostLink: ctx.link,
    hostName: ctx.hostName,
  });
  const send = useMutation(
    () =>
      codeApi.prompt(ctx.session.id, {
        text: formatReviewFollowUp(review.comments),
        mode: isBusy(ctx.session) ? "followUp" : "prompt",
      }),
    { success: "Review comments sent as one follow-up." },
  );
  const run = () => void send.run().then((ok) => ok && review.clear());
  return { send, run, blocked: block?.reason ?? null };
}

/** Collected comments with "Send as one follow-up" and, for a task in Review, the review actions. */
function ReviewPanel({ ctx, review }: { ctx: SessionContext; review: ReviewComments }) {
  const { task } = ctx;
  const { mobile } = useCodeContext();
  const [overall, setOverall] = useState("");
  const { send, run: runSend, blocked: sendBlocked } = useReviewSend(ctx, review);
  const feedback = [
    ...(overall.trim() ? [overall.trim()] : []),
    ...review.comments.map((c) => {
      const where = c.line === null ? c.file : `${c.file}:${c.line}`;
      return `${where}: ${c.text}`;
    }),
  ];
  const requestChanges = useMutation(() => codeApi.requestChanges(task!.id, feedback), {
    success: "Changes requested. The task stays in Review until a new attempt starts.",
  });
  const accept = useMutation((confirm?: boolean) => codeApi.accept(task!.id, confirm), {
    success: "Task accepted and marked Done.",
  });
  const acceptNeedsConfirm =
    isApiError(accept.error, "invalid_transition") &&
    (accept.error.details as { needsConfirm?: boolean } | undefined)?.needsConfirm === true;
  const inReview = task?.state === "review";

  return (
    <section
      aria-label="Review"
      className="flex min-w-0 flex-col gap-2 border-t border-border pt-3"
    >
      <h3 className="text-sm font-semibold">
        Review comments{review.comments.length > 0 && ` (${review.comments.length})`}
      </h3>
      {review.comments.length === 0 ? (
        <p className="text-sm text-muted">
          {`${mobile ? "Tap" : "Click"} a line in the diff to comment. Comments go to Pi together as one message.`}
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {review.comments.map((c) => (
            <li
              key={c.id}
              className="flex min-w-0 items-start gap-2 rounded-xl border border-border bg-surface px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono text-xs text-muted">
                  {c.line === null ? c.file : `${c.file}:${c.line}`}
                </div>
                <p className="text-sm break-words whitespace-pre-wrap">{c.text}</p>
              </div>
              <IconButton
                size="sm"
                label="Remove comment"
                icon={<Trash2 className="size-3.5" />}
                onClick={() => review.remove(c.id)}
              />
            </li>
          ))}
        </ul>
      )}
      {review.comments.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={inReview ? "secondary" : "primary"}
            icon={<Send className="size-3.5" />}
            disabled={!!sendBlocked}
            busy={send.busy}
            onClick={runSend}
          >
            Send as one follow-up
          </Button>
          {review.comments.length > 0 && (
            <Button size="sm" variant="ghost" onClick={review.clear}>
              Clear all
            </Button>
          )}
        </div>
      )}
      {sendBlocked && review.comments.length > 0 && (
        <p className="text-xs text-muted">{sendBlocked}</p>
      )}
      {send.error !== null && (
        <ErrorState
          compact
          title="Comments not sent; they are kept."
          error={errorMessage(send.error)}
          onRetry={runSend}
        />
      )}

      {task && inReview && (
        <div className="mt-2 flex flex-col gap-2 rounded-xl border border-border bg-surface p-3">
          <h3 className="text-sm font-semibold">Task review: {task.title}</h3>
          <label htmlFor="pifi-overall-feedback" className="text-xs font-medium text-muted">
            Overall feedback (optional, sent with the comments above)
          </label>
          <TextArea
            id="pifi-overall-feedback"
            minRows={2}
            value={overall}
            onChange={(e) => setOverall(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              icon={<Undo2 className="size-3.5" />}
              disabled={feedback.length === 0}
              busy={requestChanges.busy}
              onClick={() =>
                void requestChanges.run().then((ok) => {
                  if (!ok) return;
                  review.clear();
                  setOverall("");
                })
              }
            >
              Request changes
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Check className="size-3.5" />}
              busy={accept.busy}
              onClick={() => void accept.run(false)}
            >
              Accept task
            </Button>
          </div>
          {feedback.length === 0 && (
            <p className="text-xs text-muted">
              Add a comment or overall feedback to request changes.
            </p>
          )}
          <p className="text-xs text-muted">
            Accepting marks the task Done. It does not merge or push.
          </p>
          {requestChanges.error !== null && (
            <ErrorState
              compact
              title="Could not request changes"
              error={errorMessage(requestChanges.error)}
            />
          )}
          {accept.error !== null &&
            (acceptNeedsConfirm ? (
              <div
                role="alert"
                className="flex flex-col gap-2 rounded-md bg-warning-soft p-2 text-sm"
              >
                <p className="break-words">{errorMessage(accept.error)}</p>
                <Button
                  size="sm"
                  variant="primary"
                  className="self-start"
                  busy={accept.busy}
                  onClick={() => void accept.run(true)}
                >
                  Accept anyway
                </Button>
              </div>
            ) : (
              <ErrorState compact title="Could not accept" error={errorMessage(accept.error)} />
            ))}
        </div>
      )}
      {task?.review.changesRequested && task.state === "review" && (
        <p className="text-xs text-muted">
          Changes requested. The task stays in Review until a new attempt is requested.
        </p>
      )}
    </section>
  );
}

function useCommentCounts(comments: ReviewComment[]) {
  return useMemo(() => {
    const m = new Map<string, number>();
    for (const c of comments) m.set(c.file, (m.get(c.file) ?? 0) + 1);
    return m;
  }, [comments]);
}

export function ChangesUnavailable({ ctx }: { ctx: SessionContext }) {
  if (!ctx.workspace) {
    return (
      <UnsupportedCapability
        capability="Changes"
        reason={`This session is not linked to a PiFi workspace (it runs in ${ctx.session.cwd}).`}
        fallback="Open a session in a project workspace to review changes."
      />
    );
  }
  return (
    <HostUnavailable
      compact
      hostName={ctx.hostName}
      connectivity={ctx.link === "reconnecting" ? "reconnecting" : "unreachable"}
      lastSeenAt={ctx.host?.lastSeenAt}
      detail="Changes are read from the host; they load when it reconnects."
    />
  );
}

function RefreshRow({
  diff,
  label,
  onRefresh,
}: {
  diff: WorkspaceDiff;
  label: string;
  onRefresh: () => void;
}) {
  return (
    // A heading for the files below, not a sentence: what they are compared with, when that was
    // read (on the button), and a mark when the workspace has moved on since.
    <div className="flex min-w-0 items-center gap-2">
      <h3 className="text-xs font-semibold text-subtle min-w-0 flex-1 truncate">{label}</h3>
      {diff.outdated && (
        <span className="shrink-0 rounded-full bg-warning-soft px-2 text-xs leading-5 font-medium text-warning">
          Changed since
        </span>
      )}
      <IconButton
        size="sm"
        label="Refresh"
        title={
          diff.loading
            ? "Refreshing…"
            : diff.fetchedAt
              ? `Refresh · updated ${formatTime(diff.fetchedAt)}`
              : "Refresh"
        }
        disabled={diff.loading}
        icon={<RefreshCw className={cn("size-3.5", diff.loading && "animate-spin")} />}
        onClick={onRefresh}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Desktop inspector tab                                               */
/* ------------------------------------------------------------------ */

export function ChangesTab({ ctx, diff: full }: { ctx: SessionContext; diff: WorkspaceDiff }) {
  const review = useReviewComments(ctx.session.id);
  const counts = useCommentCounts(review.comments);
  const { openDocument } = useCodeContext();
  const active = useActiveDocument(ctx.session.id);
  const { scope, setScope, shown: diff, refresh } = useChangesScope(ctx, full, false);
  const files = diff.result?.files ?? [];
  const selected =
    active?.ref.kind === "diff" && active.ref.scope === scope ? active.ref.path : null;

  if (!ctx.workspace || ctx.link !== "connected") {
    return (
      <div className="flex flex-col gap-3">
        <ChangesUnavailable ctx={ctx} />
        {(review.comments.length > 0 || ctx.task?.state === "review") && (
          <ReviewPanel ctx={ctx} review={review} />
        )}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <SegmentedControl
        label="Changes scope"
        value={scope === "uncommitted" ? "uncommitted" : "all"}
        onChange={setScope}
        options={[
          { value: "all", label: "All changes" },
          {
            value: "uncommitted",
            label: "Uncommitted",
            badge: (
              <CountBadge
                count={ctx.workspace.git.changedFiles}
                label="uncommitted files"
                tone="neutral"
              />
            ),
          },
        ]}
      />
      {diff.result && (
        <RefreshRow diff={diff} label={scopeLabel(scope, diff.result.base)} onRefresh={refresh} />
      )}
      {diff.error !== null && !diff.result ? (
        <ErrorState
          compact
          title="Could not load changes"
          error={diff.error}
          onRetry={diff.refresh}
        />
      ) : !diff.result ? (
        <LoadingState label="Loading changes…" />
      ) : files.length === 0 ? (
        <EmptyState
          icon={<FileDiff className="size-8" />}
          {...emptyScopeText(scope, diff.result.base)}
          className="py-6"
        />
      ) : (
        <>
          {diff.error !== null && (
            <ErrorState
              compact
              title="Refresh failed; showing earlier changes"
              error={diff.error}
              onRetry={diff.refresh}
            />
          )}
          <ChangedFileList
            files={files}
            selected={selected}
            onSelect={(p) => openDocument?.({ kind: "diff", path: p, scope })}
            onPin={(p) => openDocument?.({ kind: "diff", path: p, scope }, { pin: true })}
            commentCounts={counts}
          />
        </>
      )}
      {(review.comments.length > 0 || ctx.task?.state === "review") && (
        <ReviewPanel ctx={ctx} review={review} />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Mobile: file list first, then a full-screen diff                    */
/* ------------------------------------------------------------------ */

export function MobileChanges({ ctx }: { ctx: SessionContext }) {
  const full = useWorkspaceDiff(ctx);
  const { scope, setScope, commits, shown: diff, refresh } = useChangesScope(ctx, full);
  const review = useReviewComments(ctx.session.id);
  const counts = useCommentCounts(review.comments);
  const [open, setOpen] = useState<string | null>(null);
  const pick = (s: DiffScope) => {
    setScope(s);
    setOpen(null);
  };
  const [commentDraft, setCommentDraft] = useState<CommentDraft | null>(null);
  const files = diff.result?.files ?? [];
  const idx = open ? files.findIndex((f) => f.path === open) : -1;

  if (open && idx >= 0) {
    return (
      <FullScreenDiff
        ctx={ctx}
        diff={diff}
        file={files[idx]!}
        index={idx}
        total={files.length}
        comments={review.comments}
        onBack={() => setOpen(null)}
        onPrev={() => setOpen(files[idx - 1]?.path ?? open)}
        onNext={() => setOpen(files[idx + 1]?.path ?? open)}
        commentDraft={commentDraft}
        setCommentDraft={setCommentDraft}
        onRemoveComment={review.remove}
        onSaveComment={(text) => {
          if (commentDraft) review.add({ ...commentDraft, text });
          setCommentDraft(null);
        }}
      />
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 px-3 py-3">
      {!ctx.workspace || ctx.link !== "connected" ? (
        <ChangesUnavailable ctx={ctx} />
      ) : (
        <>
          <ScopePicker
            log={commits.log}
            unsupported={commits.unsupported}
            scope={scope}
            onScope={pick}
            base={full.result?.base ?? null}
            large
          />
          {diff.result && (
            <RefreshRow
              diff={diff}
              label={scopeLabel(scope, diff.result.base)}
              onRefresh={refresh}
            />
          )}
          {diff.error !== null && !diff.result ? (
            <ErrorState title="Could not load changes" error={diff.error} onRetry={diff.refresh} />
          ) : !diff.result ? (
            <LoadingState label="Loading changes…" />
          ) : files.length === 0 ? (
            <EmptyState
              icon={<FileDiff className="size-8" />}
              {...emptyScopeText(scope, diff.result.base)}
            />
          ) : (
            <ChangedFileList
              files={files}
              selected={null}
              onSelect={setOpen}
              commentCounts={counts}
              large
            />
          )}
        </>
      )}
      {(review.comments.length > 0 || ctx.task?.state === "review") && (
        <ReviewPanel ctx={ctx} review={review} />
      )}
    </div>
  );
}

function FullScreenDiff({
  ctx,
  diff,
  file,
  index,
  total,
  comments,
  onBack,
  onPrev,
  onNext,
  commentDraft,
  setCommentDraft,
  onRemoveComment,
  onSaveComment,
}: {
  ctx: SessionContext;
  diff: WorkspaceDiff;
  file: ChangedFile;
  index: number;
  total: number;
  comments: ReviewComment[];
  onBack: () => void;
  onPrev: () => void;
  onNext: () => void;
  commentDraft: CommentDraft | null;
  setCommentDraft: (d: CommentDraft | null) => void;
  onRemoveComment: (id: string) => void;
  onSaveComment: (text: string) => void;
}) {
  const mine = comments.filter((c) => c.file === file.path).length;
  const summary = `File ${index + 1} of ${total} · +${file.added} -${file.deleted}${
    mine > 0 ? ` · ${mine} comment${mine === 1 ? "" : "s"}` : ""
  }`;
  return (
    <section
      aria-label={`Diff of ${file.path}`}
      className="fixed inset-0 z-40 flex min-w-0 flex-col bg-bg"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !commentDraft) {
          e.preventDefault();
          onBack();
        }
      }}
    >
      <Screen
        tabBar="hidden"
        title={
          <span className="font-mono text-footnote" title={file.path}>
            {file.path}
          </span>
        }
        titleText={file.path}
        subtitle={summary}
        subtitleText={summary}
        back={{ label: "Back to changed files", onBack }}
        actions={[
          {
            id: "prev",
            label: "Previous file",
            icon: <ChevronLeft className="size-5" />,
            symbol: "chevron.left",
            disabled: index === 0,
            onPress: onPrev,
          },
          {
            id: "next",
            label: "Next file",
            icon: <ChevronRight className="size-5" />,
            symbol: "chevron.right",
            disabled: index >= total - 1,
            onPress: onNext,
          },
        ]}
      >
        <div className="min-w-0 px-2 pt-2 safe-pb-2">
          <FileDiffView
            ctx={ctx}
            diff={diff}
            path={file.path}
            comments={comments}
            onComment={setCommentDraft}
            onRemoveComment={onRemoveComment}
          />
        </div>
      </Screen>
      <CommentForm
        draft={commentDraft}
        mobile
        onClose={() => setCommentDraft(null)}
        onSave={onSaveComment}
      />
    </section>
  );
}
