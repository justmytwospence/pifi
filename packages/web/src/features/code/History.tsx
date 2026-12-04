import type { GraphCommit, GraphResult, GraphScope } from "@pifi/protocol";
import {
  ArrowDown,
  ArrowUp,
  Cloud,
  Copy,
  ExternalLink,
  GitBranch,
  RefreshCw,
  Tag,
} from "lucide-react";
import { Fragment, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { DiffView } from "../../components/intent/DiffView";
import { Button } from "../../components/ui/Button";
import { copyText } from "../../components/ui/Copy";
import { IconButton } from "../../components/ui/IconButton";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Splitter } from "../../components/ui/Splitter";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  UnsupportedCapability,
} from "../../components/ui/states";
import { toast } from "../../components/ui/Toast";
import { appendDraft } from "../../drafts";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { useFilter } from "../../prefs";
import {
  ChangedFileList,
  ChangesUnavailable,
  useFileDiff,
  useWorkspaceDiff,
  type WorkspaceDiff,
} from "./Changes";
import {
  cherryPickPrompt,
  commitUrl,
  type RefChip,
  refChips,
  revertPrompt,
  upstreamText,
} from "./commitView";
import { type GraphRow, laneColor, layoutGraph, reachableFrom, uncommittedRow } from "./graph";
import type { SessionContext } from "./hooks";
import { useWorkspaceGraph } from "./useWorkspaceGraph";

const PAGE = 200;
const MAX_LIMIT = 1000;
const ROW_H = 26;
const LANE_W = 14;
const GRAPH_HEIGHT = { min: 120, default: 320, max: 900 };
const UNCOMMITTED = "uncommitted";
const NO_COMMENTS = new Map<string, number>();

/** The lane drawing of one row: edges of both halves, then the commit's node. */
function GraphCell({
  row,
  isHead,
  dashedTop,
  dashedBottom,
  hollow,
}: {
  row: Pick<GraphRow, "col" | "color" | "width" | "edges" | "merge">;
  isHead?: boolean;
  /** A dashed segment from the top edge: uncommitted work above this commit. */
  dashedTop?: boolean;
  /** A dashed segment to the bottom edge: the uncommitted row's link down to HEAD. */
  dashedBottom?: boolean;
  /** The node is an uncommitted-work marker. */
  hollow?: boolean;
}) {
  const lanes = Math.min(row.width, 16);
  const x = (i: number) => LANE_W * Math.min(i, 15) + LANE_W / 2;
  const mid = ROW_H / 2;
  return (
    <svg aria-hidden width={lanes * LANE_W} height={ROW_H} className="shrink-0">
      {row.edges.map((e, i) => {
        const [y1, y2] = e.half === "top" ? [0, mid] : [mid, ROW_H];
        const ym = (y1 + y2) / 2;
        return (
          <path
            // biome-ignore lint/suspicious/noArrayIndexKey: edges have no identity
            key={i}
            d={`M ${x(e.from)} ${y1} C ${x(e.from)} ${ym}, ${x(e.to)} ${ym}, ${x(e.to)} ${y2}`}
            stroke={laneColor(e.color)}
            strokeWidth={1.5}
            fill="none"
          />
        );
      })}
      {dashedTop && (
        <line
          x1={x(row.col)}
          y1={0}
          x2={x(row.col)}
          y2={mid}
          stroke={laneColor(row.color)}
          strokeWidth={1.5}
          strokeDasharray="2 2"
        />
      )}
      {dashedBottom && (
        <line
          x1={x(row.col)}
          y1={mid}
          x2={x(row.col)}
          y2={ROW_H}
          stroke={laneColor(row.color)}
          strokeWidth={1.5}
          strokeDasharray="2 2"
        />
      )}
      {hollow ? (
        <circle
          cx={x(row.col)}
          cy={mid}
          r={3.5}
          fill="var(--color-bg)"
          stroke={laneColor(row.color)}
          strokeWidth={1.5}
          strokeDasharray="2 1.5"
        />
      ) : isHead ? (
        <>
          <circle
            cx={x(row.col)}
            cy={mid}
            r={5}
            fill="var(--color-bg)"
            stroke={laneColor(row.color)}
            strokeWidth={2}
          />
          <circle cx={x(row.col)} cy={mid} r={2.5} fill={laneColor(row.color)} />
        </>
      ) : row.merge ? (
        <circle
          cx={x(row.col)}
          cy={mid}
          r={3}
          fill="var(--color-bg)"
          stroke={laneColor(row.color)}
          strokeWidth={1.5}
        />
      ) : (
        <circle cx={x(row.col)} cy={mid} r={3.5} fill={laneColor(row.color)} />
      )}
    </svg>
  );
}

function Chip({ chip }: { chip: RefChip }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-40 shrink-0 items-center gap-1 rounded-full border px-1.5 text-xs leading-5",
        chip.kind === "head" && "border-transparent bg-accent-soft font-medium text-accent",
        chip.kind === "branch" && "border-border",
        chip.kind === "remote" && "border-border text-muted",
        chip.kind === "tag" && "border-transparent bg-warning-soft text-warning",
      )}
    >
      {(chip.kind === "head" || chip.kind === "branch") && (
        <GitBranch aria-hidden className="size-3 shrink-0" />
      )}
      {chip.kind === "remote" && <Cloud aria-hidden className="size-3 shrink-0" />}
      {chip.kind === "tag" && <Tag aria-hidden className="size-3 shrink-0" />}
      <span className="truncate">{chip.label}</span>
      {chip.synced && (
        <Cloud aria-label="also on the remote" className="size-3 shrink-0 text-muted" />
      )}
    </span>
  );
}

/** Files of one commit (or the uncommitted work) and the read-only diff of the chosen one. */
function FilesOfScope({ ctx, scope }: { ctx: SessionContext; scope: string }) {
  const diff: WorkspaceDiff = useWorkspaceDiff(ctx, scope, true);
  const [open, setOpen] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new commit starts closed
  useEffect(() => setOpen(null), [scope]);
  const files = diff.result?.files ?? [];
  if (diff.error !== null && !diff.result) {
    return (
      <ErrorState compact title="Could not load files" error={diff.error} onRetry={diff.refresh} />
    );
  }
  if (!diff.result) return <LoadingState label="Loading files…" />;
  if (files.length === 0) {
    return (
      <p className="text-sm text-muted">
        {scope === UNCOMMITTED
          ? "Nothing uncommitted."
          : "This commit changes no files against its first parent."}
      </p>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ChangedFileList
        files={files}
        selected={open}
        onSelect={(p) => setOpen((cur) => (cur === p ? null : p))}
        commentCounts={NO_COMMENTS}
      />
      {open && <ReadOnlyDiff ctx={ctx} diff={diff} path={open} />}
    </div>
  );
}

/** One file's read-only diff in one commit (against its first parent). */
export function CommitFileDiff({
  ctx,
  sha,
  path,
}: {
  ctx: SessionContext;
  sha: string;
  path: string;
}) {
  const diff = useWorkspaceDiff(ctx, sha, true);
  if (diff.error !== null && !diff.result) {
    return (
      <ErrorState
        compact
        title="Could not load this diff"
        error={diff.error}
        onRetry={diff.refresh}
      />
    );
  }
  if (!diff.result) return <LoadingState label="Loading diff…" />;
  return <ReadOnlyDiff ctx={ctx} diff={diff} path={path} />;
}

function ReadOnlyDiff({
  ctx,
  diff,
  path,
}: {
  ctx: SessionContext;
  diff: WorkspaceDiff;
  path: string;
}) {
  const fd = useFileDiff(ctx, diff, path);
  if (fd.error) {
    return (
      <ErrorState compact title="Could not load this diff" error={fd.error} onRetry={fd.retry} />
    );
  }
  if (fd.loading) return <LoadingState label="Loading diff…" />;
  if (!fd.file) return <p className="text-sm text-muted">No textual diff for this file.</p>;
  return <DiffView files={[fd.file]} />;
}

function CommitDetail({
  ctx,
  graph,
  commit,
  onSelect,
  onHead,
  remoteReachable,
  listed,
}: {
  ctx: SessionContext;
  graph: GraphResult;
  commit: GraphCommit;
  onSelect: (sha: string) => void;
  onHead: boolean;
  remoteReachable: boolean;
  listed: Set<string>;
}) {
  const chips = refChips(commit.sha, graph);
  const link = remoteReachable ? commitUrl(ctx.project?.repoIdentity, commit.sha) : null;
  const ask = (text: string) => {
    appendDraft(ctx.session.id, text);
    toast.success("Added to your message. Review it, then send.");
  };
  return (
    <section aria-label="Commit details" className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-medium break-words">{commit.subject}</h3>
      {commit.body && (
        <p className="text-sm break-words whitespace-pre-wrap text-muted">{commit.body}</p>
      )}
      <p className="text-xs text-muted">
        {commit.author} ·{" "}
        <span title={formatRelative(commit.authoredAt)}>
          {new Date(commit.authoredAt).toLocaleString()}
        </span>
      </p>
      <p className="font-mono text-xs break-all select-all">{commit.sha}</p>
      {commit.parents.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {commit.parents.map((p) => (
            <Button
              key={p}
              size="sm"
              variant="ghost"
              disabled={!listed.has(p)}
              onClick={() => onSelect(p)}
            >
              Parent {p.slice(0, 7)}
            </Button>
          ))}
        </div>
      )}
      {chips.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {chips.map((c) => (
            <Chip key={`${c.kind}:${c.label}`} chip={c} />
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          icon={<Copy className="size-3.5" />}
          onClick={() => void copyText(commit.sha, "SHA copied")}
        >
          Copy SHA
        </Button>
        {link && (
          <a
            href={link.url}
            target="_blank"
            rel="noreferrer"
            className="tap inline-flex items-center gap-1.5 rounded-md border border-border px-2 text-sm hover:bg-surface-2"
          >
            <ExternalLink aria-hidden className="size-3.5" />
            Open on {link.authority}
          </a>
        )}
        <Button
          size="sm"
          onClick={() => ask(onHead ? revertPrompt(commit) : cherryPickPrompt(commit))}
        >
          {onHead ? "Ask Pi to revert" : "Ask Pi to cherry-pick"}
        </Button>
      </div>
      <FilesOfScope ctx={ctx} scope={commit.sha} />
    </section>
  );
}

export function HistoryTab({ ctx, active }: { ctx: SessionContext; active: boolean }) {
  const [scope, setScope] = useFilter<GraphScope>("historyScope", "branch");
  const [height, setHeight] = useFilter<number>("historyGraphHeight", GRAPH_HEIGHT.default);
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState<string | null>(null);
  const wsId = ctx.workspace?.id ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: start over for another workspace or scope
  useEffect(() => {
    setLimit(PAGE);
    setSelected(null);
  }, [wsId, scope]);
  const { graph, loading, unsupported, error, refresh } = useWorkspaceGraph(
    ctx,
    scope,
    limit,
    active,
  );
  const rows = useMemo(() => (graph ? layoutGraph(graph.commits) : []), [graph]);
  const listed = useMemo(() => new Set(graph?.commits.map((c) => c.sha) ?? []), [graph]);
  const fromHead = useMemo(
    () => (graph ? reachableFrom([graph.head.sha], graph.commits) : new Set<string>()),
    [graph],
  );
  const onRemote = useMemo(
    () =>
      graph
        ? reachableFrom(
            graph.refs.filter((r) => r.kind === "remote").map((r) => r.sha),
            graph.commits,
          )
        : new Set<string>(),
    [graph],
  );
  const listRef = useRef<HTMLUListElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: drop a selection that left the graph
  useEffect(() => {
    if (graph && selected && selected !== UNCOMMITTED && !listed.has(selected)) setSelected(null);
  }, [graph, listed]);

  if (!ctx.workspace || ctx.link !== "connected") return <ChangesUnavailable ctx={ctx} />;
  if (unsupported) {
    return (
      <UnsupportedCapability
        capability="Commit graph"
        reason="This host's agent is too old."
        fallback="Update this host's agent to see the commit graph."
      />
    );
  }
  if (!graph) {
    return error !== null ? (
      <ErrorState compact title="Could not load history" error={error} onRetry={refresh} />
    ) : (
      <LoadingState label="Loading history…" />
    );
  }
  if (graph.commits.length === 0) {
    return (
      <EmptyState
        title="No commits yet"
        description="This repository has no commits to show."
        className="py-6"
      />
    );
  }

  const headRow = rows.find((r) => r.sha === graph.head.sha);
  const showUncommitted = graph.uncommitted > 0;
  const order = graph.commits.flatMap((c) =>
    showUncommitted && headRow && c.sha === headRow.sha ? [UNCOMMITTED, c.sha] : [c.sha],
  );
  const move = (e: KeyboardEvent<HTMLUListElement>) => {
    const i = selected ? order.indexOf(selected) : -1;
    let next = -1;
    if (e.key === "ArrowDown") next = Math.min(order.length - 1, i + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, i - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = order.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const sha = order[next]!;
    setSelected(sha);
    requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>(`[data-sha="${sha}"]`)?.focus(),
    );
  };
  const chosen = graph.commits.find((c) => c.sha === selected) ?? null;
  const rowClass = (on: boolean) =>
    cn(
      "flex w-full min-w-0 items-center gap-1.5 rounded-md pr-2 text-left text-sm hover:bg-surface-2",
      on && "bg-surface-2",
    );

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <GitBranch aria-hidden className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 truncate text-sm font-medium">
          {graph.head.branch ??
            (graph.head.sha ? `Detached at ${graph.head.sha.slice(0, 7)}` : "No branch")}
        </span>
        <span className="inline-flex items-center gap-1 text-xs text-muted">
          {upstreamText(graph.upstream)}
          {graph.upstream && graph.upstream.ahead > 0 && <ArrowUp aria-hidden className="size-3" />}
          {graph.upstream && graph.upstream.behind > 0 && (
            <ArrowDown aria-hidden className="size-3" />
          )}
        </span>
        <span className="flex-1" />
        <SegmentedControl
          label="History scope"
          value={scope}
          onChange={setScope}
          options={[
            { value: "branch", label: "This branch" },
            { value: "all", label: "All branches" },
          ]}
        />
        <IconButton
          size="sm"
          label="Refresh"
          disabled={loading}
          icon={<RefreshCw className={cn("size-3.5", loading && "animate-spin")} />}
          onClick={refresh}
        />
      </div>
      <ul
        ref={listRef}
        aria-label="Commit graph"
        onKeyDown={move}
        className="flex min-w-0 flex-col overflow-y-auto overscroll-contain"
        style={{ maxHeight: height }}
      >
        {graph.commits.map((c, i) => {
          const row = rows[i]!;
          const chips = refChips(c.sha, graph);
          const on = selected === c.sha;
          const isHead = c.sha === graph.head.sha;
          return (
            <Fragment key={c.sha}>
              {showUncommitted && isHead && (
                <li className="min-w-0">
                  <button
                    type="button"
                    data-sha={UNCOMMITTED}
                    aria-current={selected === UNCOMMITTED ? "true" : undefined}
                    onClick={() => setSelected(UNCOMMITTED)}
                    className={rowClass(selected === UNCOMMITTED)}
                    style={{ height: ROW_H }}
                  >
                    <GraphCell row={uncommittedRow(row)} hollow dashedBottom />
                    <span className="min-w-0 flex-1 truncate">Uncommitted changes</span>
                    <span className="shrink-0 text-xs text-muted">
                      {graph.uncommitted} {graph.uncommitted === 1 ? "file" : "files"}
                    </span>
                  </button>
                </li>
              )}
              <li className="min-w-0">
                <button
                  type="button"
                  data-sha={c.sha}
                  aria-current={on ? "true" : undefined}
                  onClick={() => setSelected(c.sha)}
                  className={rowClass(on)}
                  style={{ height: ROW_H }}
                  title={`${c.subject}\n${c.author} · ${new Date(c.authoredAt).toLocaleString()}`}
                >
                  <GraphCell
                    row={row}
                    isHead={c.sha === graph.head.sha}
                    dashedTop={showUncommitted && isHead}
                  />
                  {chips.slice(0, 3).map((chip) => (
                    <Chip key={`${chip.kind}:${chip.label}`} chip={chip} />
                  ))}
                  {chips.length > 3 && (
                    <span className="shrink-0 text-xs text-muted">+{chips.length - 3}</span>
                  )}
                  <span
                    className={cn("min-w-0 flex-1 truncate", !fromHead.has(c.sha) && "text-muted")}
                  >
                    {c.subject}
                  </span>
                  <span className="shrink-0 font-mono text-xs text-subtle">
                    {c.sha.slice(0, 7)}
                  </span>
                  <span className="shrink-0 text-xs text-muted">
                    {formatRelative(c.authoredAt)}
                  </span>
                </button>
              </li>
            </Fragment>
          );
        })}
      </ul>
      {graph.truncated && limit < MAX_LIMIT && (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          onClick={() => setLimit((n) => Math.min(MAX_LIMIT, n + PAGE))}
        >
          Load {PAGE} more
        </Button>
      )}
      <Splitter
        orientation="horizontal"
        label="Resize commit graph"
        value={height}
        min={GRAPH_HEIGHT.min}
        max={GRAPH_HEIGHT.max}
        onChange={setHeight}
        onReset={() => setHeight(GRAPH_HEIGHT.default)}
        className="my-1"
      />
      {selected === UNCOMMITTED && (
        <section aria-label="Commit details" className="flex min-w-0 flex-col gap-2">
          <h3 className="text-sm font-medium">Uncommitted changes</h3>
          <FilesOfScope ctx={ctx} scope={UNCOMMITTED} />
        </section>
      )}
      {chosen && (
        <CommitDetail
          key={chosen.sha}
          ctx={ctx}
          graph={graph}
          commit={chosen}
          onSelect={setSelected}
          onHead={fromHead.has(chosen.sha)}
          remoteReachable={onRemote.has(chosen.sha)}
          listed={listed}
        />
      )}
    </div>
  );
}
