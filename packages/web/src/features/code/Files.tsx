import type { FileEntry } from "@pifi/protocol";
import { ChevronRight, Folder, FolderOpen, GitCompare, Link2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconButton } from "../../components/ui/IconButton";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import {
  EmptyState,
  ErrorState,
  HostUnavailable,
  LoadingState,
  UnsupportedCapability,
} from "../../components/ui/states";
import { TextInput } from "../../components/ui/TextArea";
import { cn } from "../../lib/cn";
import { usePrefs } from "../../prefs";
import { horizontalNavigationDelta, verticalNavigationDelta } from "../palette/shortcuts";
import { codeApi } from "./api";
import type { WorkspaceDiff } from "./Changes";
import { ContentSearch } from "./ContentSearch";
import { useCodeContext } from "./context";
import { useActiveDocument } from "./documents";
import { useDrafts, useRecentFiles } from "./fileDrafts";
import {
  ancestors,
  type ChangeStatus,
  formatSize,
  iconFor,
  parentDir,
  StatusBadge,
} from "./fileMeta";
import { parseFileQuery, searchFiles } from "./fileSearch";
import type { SessionContext } from "./hooks";
import { useWorkspacePaths } from "./useWorkspacePaths";
import { useWorkspaceTools } from "./useWorkspaceTools";
import { type FilesSearch, keepViewState, readViewState, useKeptState } from "./viewState";

type Listing = FileEntry[] | "loading" | { error: unknown };

const NO_SEARCH: FilesSearch = { mode: "name", filter: "", changedOnly: false };
const NO_FOLDERS = new Set<string>();

function relPath(e: FileEntry, ws: { path: string }, dir: string): string {
  if (e.path) return e.path.startsWith(`${ws.path}/`) ? e.path.slice(ws.path.length + 1) : e.path;
  return dir ? `${dir}/${e.name}` : e.name;
}

/** `text` with the characters at `hits` emphasized (search matches). */
function Highlighted({ text, hits }: { text: string; hits?: number[] }) {
  if (!hits?.length) return <>{text}</>;
  const set = new Set(hits);
  const parts: { s: string; on: boolean; at: number }[] = [];
  for (let i = 0; i < text.length; i++) {
    const on = set.has(i);
    const last = parts.at(-1);
    if (last && last.on === on) last.s += text[i];
    else parts.push({ s: text[i]!, on, at: i });
  }
  return (
    <>
      {parts.map((p) =>
        p.on ? (
          <mark key={p.at} className="bg-transparent font-semibold text-accent">
            {p.s}
          </mark>
        ) : (
          <span key={p.at}>{p.s}</span>
        ),
      )}
    </>
  );
}

/**
 * Workspace browser at every width: a tree with change markers and a filter, with taller rows for
 * touch. A file opens in the reader; `reveal` (a folder in its breadcrumbs) opens the tree there.
 */
export function FilesTab({
  ctx,
  diff,
  reveal,
}: {
  ctx: SessionContext;
  diff: WorkspaceDiff;
  reveal?: { dir: string; nonce: number } | null;
}) {
  const ws = ctx.workspace;
  const connected = ctx.link === "connected";
  const [listings, setListings] = useState<Map<string, Listing>>(new Map());
  const [expanded, setExpanded] = useKeptState(ctx.session.id, "folders", NO_FOLDERS);
  const [search, setSearch] = useKeptState(ctx.session.id, "files", NO_SEARCH);
  const { mode, filter, changedOnly } = search;
  const [focused, setFocused] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { openDocument } = useCodeContext();
  const active = useActiveDocument(ctx.session.id);
  const activePath = active?.ref.kind === "file" ? active.ref.path : null;

  const changed = useMemo(
    () => new Map<string, ChangeStatus>(diff.result?.files.map((f) => [f.path, f.status]) ?? []),
    [diff.result],
  );
  const changedDirs = useMemo(() => {
    const s = new Set<string>();
    for (const p of changed.keys()) for (const a of ancestors(p)) s.add(a);
    return s;
  }, [changed]);

  const wsId = ws?.id;
  /** The latest read of each folder. */
  const reads = useRef(new Map<string, symbol>());
  const load = useCallback(
    (dir: string, force = false) => {
      if (!wsId) return;
      setListings((prev) => {
        const cur = prev.get(dir);
        if (cur && !force && (cur === "loading" || Array.isArray(cur))) return prev;
        return new Map(prev).set(dir, "loading");
      });
      // A listing of another workspace, or one overtaken by a later read, is dropped.
      const read = Symbol(dir);
      reads.current.set(dir, read);
      const keep = (listing: Listing) => {
        if (reads.current.get(dir) !== read) return;
        setListings((prev) => new Map(prev).set(dir, listing));
      };
      codeApi.files(wsId, dir).then(keep, (error: unknown) => keep({ error }));
    },
    [wsId],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload on workspace or reconnect
  useEffect(() => {
    if (!wsId || !connected) return;
    setListings(new Map());
    reads.current.clear();
    load("", true);
    for (const d of expanded) load(d, true);
  }, [wsId, connected]);

  // The file shown in the viewer is found in the tree.
  useEffect(() => {
    if (!activePath) return;
    const dirs = ancestors(activePath);
    setExpanded((prev) => (dirs.every((d) => prev.has(d)) ? prev : new Set([...prev, ...dirs])));
    for (const d of dirs) load(d);
  }, [activePath, load, setExpanded]);

  const { tools, recheck } = useWorkspaceTools(ctx);
  // The empty name field offers the files opened last while it has the focus.
  const [searching, setSearching] = useState(false);
  const q = filter.trim().toLowerCase();
  const { terms, line } = parseFileQuery(q);
  const wantRecent = searching && q === "" && !changedOnly;
  const index = useWorkspacePaths(ctx, (q !== "" && !changedOnly) || wantRecent);
  const remembered = useRecentFiles(ws?.hostId ?? "", ws?.id ?? "");
  const drafts = useDrafts(ws?.hostId ?? "", ws?.id ?? "");

  /** Open the tree at `dir` (from the viewer's breadcrumbs). */
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per request
  useEffect(() => {
    if (!reveal) return;
    // A new mount sees the last request again: the tree opens, the search since then stays.
    if (readViewState(ctx.session.id).revealed !== reveal.nonce) {
      keepViewState(ctx.session.id, { revealed: reveal.nonce });
      setSearch(NO_SEARCH);
    }
    const dirs = reveal.dir ? ancestors(`${reveal.dir}/x`) : [];
    setExpanded((prev) => new Set([...prev, ...dirs]));
    for (const d of dirs) load(d);
    setFocused(reveal.dir || null);
  }, [reveal?.nonce]);

  const toggle = (dir: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else {
        next.add(dir);
        load(dir);
      }
      return next;
    });
  };

  if (!ws) {
    return (
      <UnsupportedCapability
        capability="File browsing"
        reason={`This session is not linked to a PiFi workspace (it runs in ${ctx.session.cwd}).`}
      />
    );
  }
  if (!connected) {
    return (
      <HostUnavailable
        compact
        hostName={ctx.hostName}
        connectivity={ctx.link === "reconnecting" ? "reconnecting" : "unreachable"}
        lastSeenAt={ctx.host?.lastSeenAt}
        detail="Files are read from the host; browsing resumes when it reconnects."
      />
    );
  }

  // Visible rows of the tree.
  type Row = { entry: FileEntry; rel: string; depth: number; hits?: number[] };
  const fileRow = (rel: string, hits?: number[]): Row => ({
    entry: { name: rel.split("/").pop() ?? rel, path: rel, kind: "file", size: null },
    rel,
    depth: 0,
    hits,
  });
  const rows: Row[] = [];
  const extra: { dir: string; depth: number; state: "loading" | { error: unknown } }[] = [];
  const walk = (dir: string, depth: number) => {
    const l = listings.get(dir);
    if (l === undefined || l === "loading") {
      if (dir !== "" || l === "loading") extra.push({ dir, depth, state: "loading" });
      return;
    }
    if (!Array.isArray(l)) {
      extra.push({ dir, depth, state: l });
      return;
    }
    for (const entry of l) {
      const rel = relPath(entry, ws, dir);
      rows.push({ entry, rel, depth });
      if (entry.kind === "dir" && expanded.has(rel)) walk(rel, depth + 1);
    }
  };
  walk("", 0);

  const flat = q !== "" || changedOnly;
  let matches: Row[] = [];
  if (changedOnly) {
    const paths = [...changed.keys()].sort();
    matches = q
      ? searchFiles(paths, q).map((m) => fileRow(m.path, m.hits))
      : paths.map((p) => fileRow(p));
  } else if (q && index.paths) {
    matches = searchFiles(index.paths, q).map((m) => fileRow(m.path, m.hits));
  } else if (q) {
    for (const [dir, l] of listings) {
      if (!Array.isArray(l)) continue;
      for (const entry of l) {
        const rel = relPath(entry, ws, dir);
        const lower = rel.toLowerCase();
        if (entry.kind !== "dir" && terms.every((t) => lower.includes(t))) {
          matches.push({ entry, rel, depth: 0 });
        }
      }
    }
    matches.sort((a, b) => a.rel.localeCompare(b.rel));
  }

  const root = listings.get("");
  const visible = flat ? matches.slice(0, 200) : rows;
  const tabbable = focused && visible.some((r) => r.rel === focused) ? focused : visible[0]?.rel;

  // A complete index says which of them are still there; without one they are offered as they are.
  const known = index.paths && !index.truncated ? new Set(index.paths) : null;
  const recent = wantRecent ? remembered.filter((p) => !known || known.has(p)) : [];
  const openFile = (rel: string, pin = false) =>
    openDocument?.({ kind: "file", path: rel, ...(line ? { line } : {}) }, pin ? { pin } : {});

  const move = (from: HTMLElement, delta: number) => {
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? [])];
    items[items.indexOf(from) + delta]?.focus();
  };

  const byName = (
    <>
      {drafts.length > 0 && (
        <section aria-label="Unsaved drafts" className="min-w-0 border-b border-border pb-2">
          <h3 className="px-2 pb-1 text-xs font-medium text-muted">Unsaved drafts</h3>
          {drafts.map((d) => (
            <button
              key={d.path}
              type="button"
              title={d.path}
              onClick={() => openDocument?.({ kind: "file", path: d.path }, { pin: true })}
              className="flex h-8 w-full min-w-0 items-center gap-2 rounded px-2 text-left font-mono text-xs hover:bg-surface-2 pointer-coarse:h-11"
            >
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
              <span className="min-w-0 truncate">{d.path}</span>
            </button>
          ))}
        </section>
      )}
      <div className="flex min-w-0 items-center gap-1">
        <TextInput
          type="search"
          aria-label="Filter files"
          data-keyboard-search
          placeholder={changedOnly ? "Search changed files" : "Go to file"}
          value={filter}
          onChange={(e) => setSearch((s) => ({ ...s, filter: e.target.value }))}
          onFocus={() => setSearching(true)}
          onBlur={() => setSearching(false)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const first = flat ? visible[0]?.rel : recent[0];
            if (e.key === "Enter" && first) {
              e.preventDefault();
              openFile(first, true);
            } else if (e.key === "ArrowDown" && flat) {
              e.preventDefault();
              listRef.current?.querySelector<HTMLElement>("[role=treeitem]")?.focus();
            }
          }}
          className="h-9 min-w-0 flex-1 rounded-lg border-transparent bg-surface"
        />
        <IconButton
          size="sm"
          label="Changed files only"
          aria-pressed={changedOnly}
          className={cn(changedOnly && "bg-accent-soft text-accent")}
          icon={<GitCompare className="size-4" />}
          onClick={() => setSearch((s) => ({ ...s, changedOnly: !s.changedOnly }))}
        />
      </div>
      {recent.length > 0 && (
        <section aria-label="Recent files" className="min-w-0 border-b border-border pb-2">
          <h3 className="px-2 pb-1 text-xs font-medium text-muted">Recent files</h3>
          {recent.map((rel) => (
            <button
              key={rel}
              type="button"
              // Taking the press here keeps the field's focus, and with it this list, for the click.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => openFile(rel)}
              onDoubleClick={() => openFile(rel, true)}
              className="flex h-8 w-full min-w-0 items-center rounded px-2 text-left font-mono text-xs hover:bg-surface-2 pointer-coarse:h-11"
            >
              <span className="min-w-0 truncate">{rel}</span>
            </button>
          ))}
        </section>
      )}
      {root && !Array.isArray(root) && root !== "loading" ? (
        <ErrorState
          compact
          title="Could not list this folder"
          error={root.error}
          onRetry={() => load("", true)}
        />
      ) : root === undefined || root === "loading" ? (
        <LoadingState label="Loading folder…" />
      ) : q && !changedOnly && !index.paths && index.loading ? (
        <LoadingState label="Indexing files…" />
      ) : flat && matches.length === 0 ? (
        <EmptyState
          title={changedOnly && !q ? "No changed files" : "No matching files"}
          className="py-6"
        />
      ) : !flat && rows.length === 0 ? (
        <EmptyState title="Empty folder" className="py-6" />
      ) : (
        <div
          ref={listRef}
          role="tree"
          data-keyboard-scope
          tabIndex={-1}
          aria-label="Workspace files"
          onKeyDown={(ev) => {
            if (
              ev.target === ev.currentTarget &&
              usePrefs.getState().vimNavigation &&
              !ev.ctrlKey &&
              !ev.altKey &&
              !ev.metaKey &&
              !ev.shiftKey &&
              !ev.nativeEvent.isComposing &&
              (ev.key === "h" || ev.key === "l")
            ) {
              ev.stopPropagation();
            }
          }}
          className="flex min-w-0 flex-col"
        >
          {visible.map(({ entry: e, rel, depth, hits }) => {
            const isDir = e.kind === "dir";
            const open = isDir && expanded.has(rel);
            const Icon = isDir
              ? open
                ? FolderOpen
                : Folder
              : e.kind === "symlink"
                ? Link2
                : iconFor(e.name);
            const status = changed.get(rel);
            return (
              <div key={rel} role="none" className="min-w-0">
                <button
                  type="button"
                  role="treeitem"
                  data-keyboard-item
                  aria-selected={!isDir && rel === activePath}
                  aria-expanded={isDir ? open : undefined}
                  tabIndex={rel === tabbable ? 0 : -1}
                  onFocus={() => setFocused(rel)}
                  style={{ paddingLeft: 8 + depth * 14 }}
                  className={cn(
                    "flex h-8 w-full min-w-0 items-center gap-1.5 rounded pr-2 text-left text-subhead hover:bg-surface-2 pointer-coarse:h-11",
                    !isDir &&
                      rel === activePath &&
                      "bg-accent-soft text-accent hover:bg-accent-soft",
                  )}
                  onClick={() => (isDir ? toggle(rel) : openFile(rel))}
                  onDoubleClick={() => !isDir && openFile(rel, true)}
                  onKeyDown={(ev) => {
                    const vim =
                      usePrefs.getState().vimNavigation &&
                      !ev.ctrlKey &&
                      !ev.altKey &&
                      !ev.metaKey &&
                      !ev.shiftKey &&
                      !ev.nativeEvent.isComposing;
                    const vertical = verticalNavigationDelta(ev.key, vim);
                    const horizontal = horizontalNavigationDelta(ev.key, vim);
                    if (vertical === 1) {
                      ev.preventDefault();
                      ev.stopPropagation();
                      move(ev.currentTarget, 1);
                    } else if (vertical === -1) {
                      ev.preventDefault();
                      ev.stopPropagation();
                      move(ev.currentTarget, -1);
                    } else if (horizontal === 1) {
                      if (isDir && !open) {
                        ev.preventDefault();
                        toggle(rel);
                      }
                      if (vim && ev.key === "l") {
                        ev.preventDefault();
                        ev.stopPropagation();
                      }
                    } else if (horizontal === -1) {
                      ev.preventDefault();
                      ev.stopPropagation();
                      if (isDir && open) toggle(rel);
                      else if (rel.includes("/")) {
                        const parent = parentDir(rel);
                        listRef.current
                          ?.querySelector<HTMLElement>(`[data-path="${CSS.escape(parent)}"]`)
                          ?.focus();
                      }
                    }
                  }}
                  data-path={rel}
                >
                  {flat ? null : isDir ? (
                    <ChevronRight
                      aria-hidden
                      className={cn(
                        "size-4 shrink-0 text-muted transition-transform",
                        open && "rotate-90",
                      )}
                    />
                  ) : (
                    <span className="size-4 shrink-0" />
                  )}
                  <Icon aria-hidden className="size-4 shrink-0 text-muted" />
                  <span className={cn("min-w-0 flex-1 truncate", flat && "font-mono text-xs")}>
                    {flat ? <Highlighted text={rel} hits={hits} /> : e.name}
                    <span className="sr-only"> {isDir ? "folder" : "file"}</span>
                  </span>
                  {isDir && changedDirs.has(rel) && (
                    <span
                      title="Contains changes"
                      className="size-1.5 shrink-0 rounded-full bg-warning"
                    />
                  )}
                  {!isDir && <StatusBadge status={status} />}
                  {!isDir && e.size !== null && (
                    <span className="shrink-0 text-xs text-subtle tabular-nums">
                      {formatSize(e.size)}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
          {!flat &&
            extra.map((x) => (
              <div key={`x-${x.dir}`} role="none" style={{ paddingLeft: 8 + x.depth * 14 }}>
                {x.state === "loading" ? (
                  <span className="flex h-8 items-center text-xs text-muted">Loading…</span>
                ) : (
                  <ErrorState
                    compact
                    title="Could not list this folder"
                    error={x.state.error}
                    onRetry={() => load(x.dir, true)}
                  />
                )}
              </div>
            ))}
        </div>
      )}
      {q && !changedOnly && (
        <p className="text-xs text-muted">
          {index.paths
            ? `${matches.length >= 200 ? "200+" : matches.length} of ${index.paths.length}${index.truncated ? "+" : ""} files`
            : index.unsupported
              ? "Searches folders you have opened. Update this host's agent to search every file."
              : "Searches folders you have opened."}
        </p>
      )}
    </>
  );

  // Both stay mounted, so a look at the other keeps what was typed and found.
  return (
    <div className="flex min-w-0 flex-col gap-2 px-2 py-2">
      <SegmentedControl
        label="Search files by"
        value={mode}
        onChange={(mode) => setSearch((s) => ({ ...s, mode }))}
        block
        options={[
          { value: "name", label: "Name" },
          { value: "contents", label: "Contents" },
        ]}
      />
      <div hidden={mode !== "contents"}>
        <ContentSearch
          sessionId={ctx.session.id}
          workspaceId={ws.id}
          supported={tools?.search ?? null}
          onOpen={(path, at, pin) => openDocument?.({ kind: "file", path, line: at }, { pin })}
          onUnsupported={recheck}
        />
      </div>
      <div className={mode === "name" ? "contents" : "hidden"}>{byName}</div>
    </div>
  );
}
