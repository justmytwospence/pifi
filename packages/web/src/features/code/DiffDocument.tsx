import {
  ChevronDown,
  ChevronUp,
  Columns2,
  FileCode,
  FileDiff,
  MessageSquare,
  MessageSquarePlus,
  RefreshCw,
  Rows2,
  Send,
  Trash2,
  WrapText,
} from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import type { DiffLine } from "../../components/intent/diff";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/states";
import { useReviewComments } from "../../drafts";
import { cn } from "../../lib/cn";
import { formatTime } from "../../lib/time";
import { errorMessage } from "../../sync/api";
import {
  type CommentDraft,
  CommentForm,
  STATUS_LABEL,
  useFileDiff,
  useReviewSend,
  useWorkspaceDiff,
  type WorkspaceDiff,
} from "./Changes";
import { type DiffScope, scopeLabel } from "./commits";
import { useCodeContext } from "./context";
import { useDocuments } from "./documents";
import { CHANGE_BADGE, parentDir } from "./fileMeta";
import type { SessionContext } from "./hooks";
import { RichDiff } from "./RichDiffView";
import { diffstatBlocks, sideOf } from "./richDiff";
import { isCommentable, useDiffPresentation } from "./useDiffPresentation";

function editable(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
  );
}

/** One file's changes in the viewer, in one scope: all changes, uncommitted work or one commit. */
export function DiffDocument({
  ctx,
  shared,
  docId,
  path,
  scope,
}: {
  ctx: SessionContext;
  /** The workspace's changes against the base, kept by the layout for every view. */
  shared: WorkspaceDiff;
  docId: string;
  path: string;
  scope: DiffScope;
}) {
  const { openDocument } = useCodeContext();
  const own = useWorkspaceDiff(ctx, scope, scope !== "all");
  const diff = scope === "all" ? shared : own;
  const fd = useFileDiff(ctx, diff, path);
  const files = diff.result?.files ?? [];
  const index = files.findIndex((f) => f.path === path);
  const entry = index >= 0 ? files[index] : undefined;

  const commentable = isCommentable(scope);
  const { ref, canSplit, layout, setLayout, wrap, setWrap, expand } = useDiffPresentation(
    ctx,
    diff,
    path,
    scope,
    commentable && entry?.status !== "deleted" && fd.file?.status !== "binary",
  );
  const review = useReviewComments(ctx.session.id);
  const { send, run: runSend, blocked } = useReviewSend(ctx, review);
  const [draft, setDraft] = useState<CommentDraft | null>(null);
  const mine = review.comments.filter((c) => c.file === path);

  const go = (delta: number) => {
    const next = files[index + delta];
    if (next) {
      useDocuments
        .getState()
        .replace(ctx.session.id, docId, { kind: "diff", path: next.path, scope });
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || editable(e.target)) return;
    if (e.key === "]") {
      e.preventDefault();
      go(1);
    } else if (e.key === "[") {
      e.preventDefault();
      go(-1);
    }
  };
  const refresh = () => {
    diff.refresh();
    if (scope !== "all") shared.refresh();
  };

  const dir = parentDir(path);
  const name = path.split("/").pop() ?? path;
  const blocks = entry ? diffstatBlocks(entry.added, entry.deleted) : [];

  let body: React.ReactNode;
  if (diff.error !== null && !diff.result) {
    body = <ErrorState title="Could not load changes" error={diff.error} onRetry={diff.refresh} />;
  } else if (!diff.result) body = <LoadingState label="Loading diff…" />;
  else if (!entry) {
    body = (
      <EmptyState
        icon={<FileDiff className="size-8" />}
        title="No changes in this file"
        description={`${path} has no changes in this scope now.`}
      />
    );
  } else if (fd.error) {
    body = (
      <ErrorState compact title="Could not load this diff" error={fd.error} onRetry={fd.retry} />
    );
  } else if (fd.loading) body = <LoadingState label="Loading diff…" />;
  else if (!fd.file) body = <EmptyState title="No textual diff for this file" />;
  else {
    body = (
      <RichDiff
        file={fd.file}
        layout={layout}
        wrap={wrap}
        onLineClick={
          commentable
            ? (l: DiffLine) =>
                setDraft({
                  file: path,
                  line: l.newLine ?? l.oldLine,
                  side: sideOf(l),
                  excerpt: l.text,
                })
            : undefined
        }
        comments={mine.filter((c) => c.line !== null)}
        onRemoveComment={commentable ? review.remove : undefined}
        expand={expand}
      />
    );
  }

  return (
    <div
      ref={ref}
      role="none"
      onKeyDown={onKeyDown}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="flex shrink-0 flex-col gap-1 border-b border-border px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <FileDiff
            aria-hidden
            className={cn(
              "size-4 shrink-0",
              entry ? CHANGE_BADGE[entry.status].tone : "text-muted",
            )}
          />
          <h2 className="min-w-0 truncate text-callout" title={path}>
            {entry?.status === "renamed" && entry.oldPath ? (
              <span className="font-semibold">{`${entry.oldPath} → ${path}`}</span>
            ) : (
              <>
                {dir && <span className="text-muted">{dir}/</span>}
                <span className="font-semibold">{name}</span>
              </>
            )}
          </h2>
          {entry && (
            <span
              className={cn(
                "shrink-0 rounded-full bg-surface-2 px-2 text-xs leading-5 font-medium",
                CHANGE_BADGE[entry.status].tone,
              )}
            >
              {STATUS_LABEL[entry.status]}
            </span>
          )}
          {entry && (
            <span className="flex shrink-0 items-center gap-2 font-mono text-xs tabular-nums">
              <span>
                <span className="text-success">
                  +{entry.added}
                  <span className="sr-only"> added</span>
                </span>{" "}
                <span className="text-danger">
                  -{entry.deleted}
                  <span className="sr-only"> deleted</span>
                </span>
              </span>
              <span aria-hidden className="flex gap-0.5">
                {blocks.map((b, i) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: five fixed squares
                    key={i}
                    className={cn(
                      "size-2 rounded-[2px]",
                      b === "add" ? "bg-success" : b === "del" ? "bg-danger" : "bg-surface-3",
                    )}
                  />
                ))}
              </span>
            </span>
          )}
          <span className="flex-1" />
          <div className="flex flex-wrap items-center gap-1">
            {canSplit && (
              <SegmentedControl
                label="Diff layout"
                value={layout}
                onChange={setLayout}
                options={[
                  { value: "unified", label: "Unified", icon: <Rows2 className="size-3.5" /> },
                  { value: "split", label: "Split", icon: <Columns2 className="size-3.5" /> },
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
            {commentable && (
              <IconButton
                size="sm"
                label="Comment on file"
                icon={<MessageSquarePlus className="size-4" />}
                onClick={() => setDraft({ file: path, line: null, excerpt: null })}
              />
            )}
            {entry?.status !== "deleted" && (
              <Button
                size="sm"
                variant="ghost"
                icon={<FileCode className="size-4" />}
                onClick={() => openDocument?.({ kind: "file", path }, { pin: true })}
              >
                Open file
              </Button>
            )}
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
          <span className="min-w-0 truncate">
            {scopeLabel(scope, diff.result?.base ?? null)}
            {index >= 0 && ` · File ${index + 1} of ${files.length}`}
          </span>
          <IconButton
            size="sm"
            label="Previous file"
            icon={<ChevronUp className="size-4" />}
            disabled={index <= 0}
            onClick={() => go(-1)}
          />
          <IconButton
            size="sm"
            label="Next file"
            icon={<ChevronDown className="size-4" />}
            disabled={index < 0 || index >= files.length - 1}
            onClick={() => go(1)}
          />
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
            onClick={refresh}
          />
        </div>
      </header>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
        <div className="flex min-w-0 flex-col gap-3">
          {commentable &&
            mine
              .filter((c) => c.line === null)
              .map((c) => (
                <div
                  key={c.id}
                  className="flex max-w-2xl items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                >
                  <MessageSquare aria-hidden className="mt-0.5 size-4 shrink-0 text-muted" />
                  <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">{c.text}</p>
                  <IconButton
                    size="sm"
                    label="Remove comment"
                    icon={<Trash2 className="size-3.5" />}
                    onClick={() => review.remove(c.id)}
                  />
                </div>
              ))}
          {body}
        </div>
      </div>
      {commentable && review.comments.length > 0 && (
        <footer className="flex shrink-0 flex-col gap-1 border-t border-border bg-surface px-4 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <MessageSquare aria-hidden className="size-4 text-muted" />
            <span className="text-sm font-medium">
              {review.comments.length} review{" "}
              {review.comments.length === 1 ? "comment" : "comments"}
            </span>
            <span className="text-xs text-muted">Sent to Pi together as one message</span>
            <span className="flex-1" />
            <Button size="sm" variant="ghost" onClick={review.clear}>
              Clear all
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Send className="size-3.5" />}
              busy={send.busy}
              disabled={!!blocked}
              onClick={runSend}
            >
              Send as one follow-up
            </Button>
          </div>
          {blocked && <p className="text-xs text-muted">{blocked}</p>}
          {send.error !== null && (
            <ErrorState
              compact
              title="Comments not sent; they are kept."
              error={errorMessage(send.error)}
              onRetry={runSend}
            />
          )}
        </footer>
      )}
      <CommentForm
        draft={draft}
        mobile={false}
        onClose={() => setDraft(null)}
        onSave={(text) => {
          if (draft) review.add({ ...draft, text });
          setDraft(null);
        }}
      />
    </div>
  );
}
