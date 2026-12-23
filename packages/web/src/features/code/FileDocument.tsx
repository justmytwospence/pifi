import {
  ChevronRight,
  Copy,
  GitCompareArrows,
  History,
  Link2,
  Pencil,
  RefreshCw,
  WrapText,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { type CodeTarget, CodeView } from "../../components/intent/CodeView";
import { Markdown } from "../../components/intent/Markdown";
import { Button } from "../../components/ui/Button";
import { copyText } from "../../components/ui/Copy";
import { IconButton } from "../../components/ui/IconButton";
import { ConfirmDialog } from "../../components/ui/Overlay";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { langFor, languageName } from "../../lib/highlight";
import { formatRelative } from "../../lib/time";
import { isApiError } from "../../sync/api";
import { codeApi, type FileContent } from "./api";
import { STATUS_LABEL, type WorkspaceDiff } from "./Changes";
import { useCodeContext } from "./context";
import { FileEditor } from "./FileEditor";
import {
  deleteDraftIfRevision,
  type FileKey,
  hasUnsavedFailure,
  keepEdit,
  rememberFile,
  useDrafts,
} from "./fileDrafts";
import {
  Breadcrumbs,
  CHANGE_BADGE,
  extOf,
  formatSize,
  IMAGE_MIME,
  iconFor,
  parentDir,
} from "./fileMeta";
import type { SessionContext } from "./hooks";
import { changeMarks } from "./richDiff";
import { type DiskFile, diskFile } from "./useFileEdit";
import { useWorkspaceGraph } from "./useWorkspaceGraph";
import { useWorkspaceTools } from "./useWorkspaceTools";

const CHECKERBOARD =
  "bg-[conic-gradient(var(--pifi-surface-2)_25%,var(--pifi-surface)_0_50%,var(--pifi-surface-2)_0_75%,var(--pifi-surface)_0)] bg-[length:16px_16px]";

/**
 * One file in the viewer: highlighted source with line numbers and change marks, rendered
 * markdown and SVG, images, and the commits that touch it.
 */
export function FileDocument({
  ctx,
  diff,
  path,
  target,
  onPin,
}: {
  ctx: SessionContext;
  diff: WorkspaceDiff;
  path: string;
  /** The line to show, from a search result or a `file:12` query. */
  target?: CodeTarget | null;
  /** Keep this file's tab: it is being changed. */
  onPin?: () => void;
}) {
  const ws = ctx.workspace!;
  const fileKey = useMemo<FileKey>(
    () => ({ hostId: ws.hostId, workspaceId: ws.id, path }),
    [ws.hostId, ws.id, path],
  );
  const { tools } = useWorkspaceTools(ctx);
  const draft = useDrafts(ws.hostId, ws.id).find((d) => d.path === path) ?? null;
  // An edit that is stored nowhere else goes on at once; a stored draft waits to be resumed.
  const [editing, setEditing] = useState(() => hasUnsavedFailure(fileKey));
  const { openDocument, revealInFiles } = useCodeContext();
  const [content, setContent] = useState<FileContent | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const [wrap, setWrap] = useState(false);
  const [view, setView] = useState<"preview" | "source">(target ? "source" : "preview");
  // A line is in the source, whichever way the file was shown.
  const asked = target?.n;
  useEffect(() => {
    if (asked !== undefined) setView("source");
  }, [asked]);
  const [dims, setDims] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [discarding, setDiscarding] = useState(false);

  const name = path.split("/").pop() ?? path;
  const ext = extOf(path);
  const isMarkdown = ["md", "mdx", "markdown"].includes(ext);
  const isSvg = ext === "svg";
  const imageMime = IMAGE_MIME[ext];
  const Icon = iconFor(name);
  const lang = langFor(path);

  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce retries
  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setError(null);
    setContent(null);
    codeApi
      .file(ws.id, path, ac.signal)
      .then((c) => {
        setContent(c);
        setFetchedAt(new Date().toISOString());
        void rememberFile({ hostId: ws.hostId, workspaceId: ws.id, path });
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e);
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [ws.hostId, ws.id, path, nonce]);

  const stale = !!fetchedAt && ws.updatedAt > fetchedAt;
  const entry = diff.result?.files.find((f) => f.path === path);
  const status = entry?.status;
  const parsed = diff.parsed.get(path);
  const marks = useMemo(() => (parsed ? changeMarks(parsed) : undefined), [parsed]);

  const text = content && !content.binary ? content.text : null;
  const disk = content ? diskFile(content) : null;
  const canEdit = !!disk && content?.editable === true && tools?.edit === true;
  const dropDraft = async () => {
    setDiscarding(false);
    if (draft) await deleteDraftIfRevision(fileKey, draft.revision);
    keepEdit(fileKey, null);
  };
  const saved = (file: DiskFile) => {
    setContent((c) => (c ? { ...c, text: file.text, sha256: file.sha256, size: null } : c));
    setFetchedAt(new Date().toISOString());
    diff.refresh();
  };
  const lines = text === null ? null : text.replace(/\n$/, "").split("\n").length;
  const copy = (value: string) => {
    void copyText(value, "Copied");
  };

  let body: ReactNode;
  // The editor holds on to its own text: a reload or a lost connection must not take it away.
  if (editing && disk)
    body = (
      <FileEditor
        ctx={ctx}
        fileKey={fileKey}
        disk={disk}
        draft={draft}
        onFirstChange={() => onPin?.()}
        onSaved={saved}
        onReload={() => {
          setEditing(false);
          setNonce((n) => n + 1);
        }}
        onDone={() => setEditing(false)}
      />
    );
  else if (loading) body = <LoadingState label="Loading file…" />;
  else if (error !== null) {
    body = isApiError(error, "too_large") ? (
      <EmptyState title="Too large to preview" description="PiFi previews files up to 1 MB." />
    ) : (
      <ErrorState
        compact
        title="Could not read this file"
        error={error}
        onRetry={() => setNonce((n) => n + 1)}
      />
    );
  } else if (content && imageMime && content.base64) {
    body = (
      <div
        className={cn(
          "flex min-h-0 flex-1 items-center justify-center overflow-auto p-4",
          CHECKERBOARD,
        )}
      >
        <img
          alt={name}
          className="max-h-full max-w-full object-contain"
          src={`data:${imageMime};base64,${content.base64}`}
          onLoad={(e) =>
            setDims(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)
          }
        />
      </div>
    );
  } else if (text !== null && isSvg && view === "preview") {
    body = (
      <div
        className={cn(
          "flex min-h-0 flex-1 items-center justify-center overflow-auto p-4",
          CHECKERBOARD,
        )}
      >
        <img
          alt={name}
          className="max-h-full max-w-full object-contain"
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`}
        />
      </div>
    );
  } else if (text !== null && isMarkdown && view === "preview") {
    body = (
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto max-w-3xl px-8 py-6">
          <Markdown text={text} />
        </div>
      </div>
    );
  } else if (text !== null) {
    body = (
      <CodeView
        text={text}
        lang={lang}
        wrap={wrap}
        lineNumbers
        marks={marks}
        target={target}
        className="min-h-0 flex-1"
      />
    );
  } else if (content) {
    body = (
      <EmptyState
        title="Binary file"
        description={`${content.size !== null ? formatSize(content.size) : "Unknown size"} — not shown`}
      />
    );
  }

  const meta = [
    content?.size != null ? formatSize(content.size) : null,
    lines !== null ? `${lines} lines` : null,
    languageName(lang),
    dims,
  ].filter(Boolean);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-1 border-b border-border px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Icon aria-hidden className="size-4 shrink-0 text-muted" />
          <h2 className="min-w-0 truncate text-callout font-semibold" title={path}>
            {name}
          </h2>
          {status && (
            <span
              className={cn(
                "shrink-0 rounded-full bg-surface-2 px-2 text-xs leading-5 font-medium",
                CHANGE_BADGE[status].tone,
              )}
            >
              {STATUS_LABEL[status]}
            </span>
          )}
          {stale && !editing && (
            <>
              <span className="shrink-0 rounded-full bg-warning-soft px-2 text-xs leading-5 font-medium text-warning">
                Changed since
              </span>
              <IconButton
                size="sm"
                label="Reload file"
                icon={<RefreshCw className="size-3.5" />}
                onClick={() => setNonce((n) => n + 1)}
              />
            </>
          )}
          <span className="flex-1" />
          <div className="flex flex-wrap items-center gap-1">
            {canEdit && !editing && !draft && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Pencil className="size-4" />}
                onClick={() => setEditing(true)}
              >
                Edit
              </Button>
            )}
            {(isMarkdown || isSvg) && text !== null && !editing && (
              <SegmentedControl
                label="View"
                value={view}
                onChange={setView}
                options={[
                  { value: "preview", label: "Preview" },
                  { value: "source", label: "Source" },
                ]}
              />
            )}
            {text !== null && (
              <>
                <IconButton
                  size="sm"
                  label={wrap ? "Don't wrap lines" : "Wrap lines"}
                  aria-pressed={wrap}
                  className={cn(wrap && "bg-accent-soft text-accent")}
                  icon={<WrapText className="size-4" />}
                  onClick={() => setWrap((w) => !w)}
                />
                <IconButton
                  size="sm"
                  label="Copy contents"
                  icon={<Copy className="size-4" />}
                  onClick={() => copy(text)}
                />
              </>
            )}
            <IconButton
              size="sm"
              label="Copy path"
              icon={<Link2 className="size-4" />}
              onClick={() => copy(path)}
            />
            <IconButton
              size="sm"
              label="File history"
              aria-pressed={historyOpen}
              className={cn(historyOpen && "bg-accent-soft text-accent")}
              icon={<History className="size-4" />}
              onClick={() => setHistoryOpen((o) => !o)}
            />
            {status && (
              <Button
                size="sm"
                variant="ghost"
                icon={<GitCompareArrows className="size-4" />}
                onClick={() => openDocument?.({ kind: "diff", path, scope: "all" }, { pin: true })}
              >
                Changes
              </Button>
            )}
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0 flex-1">
            <Breadcrumbs
              dir={parentDir(path)}
              root={ws.branch ?? "root"}
              onReveal={(dir) => revealInFiles?.(dir)}
            />
          </div>
          {meta.length > 0 && <p className="shrink-0 text-xs text-muted">{meta.join(" · ")}</p>}
        </div>
      </header>
      {draft && !editing && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-warning-soft px-4 py-2 text-sm">
          <span className="min-w-0 flex-1 phone:basis-full">
            You have an unsaved draft from {formatRelative(new Date(draft.updatedAt).toISOString())}
            {error !== null ? ", but the file could not be read." : "."}
          </span>
          {canEdit && (
            <Button size="sm" variant="primary" onClick={() => setEditing(true)}>
              Resume draft
            </Button>
          )}
          <Button size="sm" onClick={() => void copyText(draft.text, "Draft copied")}>
            Copy draft
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDiscarding(true)}>
            Discard
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={discarding}
        onClose={() => setDiscarding(false)}
        title="Discard your draft?"
        description={`Your unsaved changes to ${path} are deleted from this device.`}
        confirmLabel="Discard draft"
        onConfirm={() => void dropDraft()}
      />
      {body}
      {historyOpen && (
        <FileHistory
          ctx={ctx}
          path={path}
          onOpen={(sha) => openDocument?.({ kind: "diff", path, scope: sha }, { pin: true })}
        />
      )}
    </div>
  );
}

/** The commits on this branch that touch the file, each opening the file's diff in that commit. */
function FileHistory({
  ctx,
  path,
  onOpen,
}: {
  ctx: SessionContext;
  path: string;
  onOpen: (sha: string) => void;
}) {
  const { graph, unsupported, error, refresh } = useWorkspaceGraph(ctx, "branch", 50, true, path);
  return (
    <section
      aria-label="File history"
      className="flex max-h-[40%] shrink-0 flex-col gap-1 overflow-y-auto overscroll-contain border-t border-border bg-surface px-2 py-2"
    >
      {unsupported ? (
        <p className="px-2 text-xs text-muted">Update this host's agent to see a file's history.</p>
      ) : error !== null && !graph ? (
        <ErrorState compact title="Could not load history" error={error} onRetry={refresh} />
      ) : !graph ? (
        <LoadingState label="Loading history…" />
      ) : graph.commits.length === 0 ? (
        <p className="px-2 text-xs text-muted">No commits on this branch touch this file.</p>
      ) : (
        <ul aria-label="Commits touching this file" className="flex min-w-0 flex-col">
          {graph.commits.map((c) => (
            <li key={c.sha} className="min-w-0">
              <button
                type="button"
                onClick={() => onOpen(c.sha)}
                title={`${c.subject}\n${c.author} · ${new Date(c.authoredAt).toLocaleString()}`}
                className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-surface-2"
              >
                <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted" />
                <span className="min-w-0 flex-1 truncate">{c.subject}</span>
                <span className="shrink-0 font-mono text-xs text-subtle">{c.sha.slice(0, 7)}</span>
                <span className="shrink-0 text-xs text-muted">{formatRelative(c.authoredAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {graph?.truncated && <p className="px-2 text-xs text-muted">Showing the latest 50.</p>}
    </section>
  );
}
