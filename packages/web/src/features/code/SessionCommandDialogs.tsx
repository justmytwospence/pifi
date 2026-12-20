import type { ImportableSession, Session, TreeRow } from "@pifi/protocol";
import { GitBranch, Undo2 } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { IconButton } from "../../components/ui/IconButton";
import { Dialog, Sheet } from "../../components/ui/Overlay";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { ErrorState, ListLoading } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { codeApi } from "./api";
import { buildTreeGraph, type TreeNode } from "./treeGraph";

function Surface({
  mobile,
  ...props
}: {
  mobile: boolean;
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  return mobile ? <Sheet {...props} /> : <Dialog {...props} />;
}

export interface TreeDialogProps {
  session: Session;
  mode: "tree" | "fork";
  open: boolean;
  mobile: boolean;
  onClose: () => void;
  onPick: (entryId: string) => void;
  /** Scroll to an active-branch message in the transcript instead of rewinding/branching. */
  onJump?: (entryId: string) => void;
  /** Whether `onPick` rewinds in place (`true`) or creates a branch (`false`). */
  canRewind?: boolean;
}

/** Last tree per session, shown at once on the next open while a fresh copy loads. */
const treeCache = new Map<string, TreeRow[]>();

/** Browse user prompts or the full Pi conversation tree to jump, rewind, or branch. */
export function TreeDialog({
  session,
  mode,
  open,
  mobile,
  onClose,
  onPick,
  onJump,
  canRewind = false,
}: TreeDialogProps) {
  const [rows, setRows] = useState<TreeRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const canJump = !!onJump;
  const [view, setView] = useState<"prompts" | "tree">(canJump ? "prompts" : "tree");
  // Depend on whether a jump handler exists, not its identity: callers pass a fresh
  // function each render, and refetching on every render made the dialog flicker.
  useEffect(() => {
    if (!open) return;
    setRows(treeCache.get(session.id) ?? null);
    setError(null);
    setView(mode === "tree" && canJump ? "prompts" : "tree");
    let live = true;
    codeApi.tree(session.id).then(
      (r) => {
        treeCache.set(session.id, r.rows);
        if (live) setRows(r.rows);
      },
      (e) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [open, session.id, mode, canJump]);

  const promptRows = useMemo(
    () => (rows ?? []).filter((r) => r.role === "user" && r.activeBranch),
    [rows],
  );
  const graph = useMemo(() => buildTreeGraph(rows ?? []), [rows]);
  const showTree = mode === "tree" && view === "tree";

  // Open at the current message: the latest prompt, or the current leaf in the tree.
  const listRef = useRef<HTMLDivElement>(null);
  const scrolled = useRef<string | null>(null);
  const scrollKey = rows ? `${view}` : null;
  useLayoutEffect(() => {
    if (!open) {
      scrolled.current = null;
      return;
    }
    if (!scrollKey || scrolled.current === scrollKey) return;
    scrolled.current = scrollKey;
    listRef.current
      ?.querySelector<HTMLElement>("[data-current]")
      ?.scrollIntoView?.({ block: "center" });
  }, [open, scrollKey]);

  const pickLabel = canRewind ? "Rewind to here" : "Branch from here";
  const pickIcon = canRewind ? (
    <Undo2 aria-hidden className="size-4" />
  ) : (
    <GitBranch aria-hidden className="size-4" />
  );
  const jump = (id: string) => {
    onJump?.(id);
    onClose();
  };

  let body: React.ReactNode;
  if (rows === null && error !== null) {
    body = (
      <ErrorState compact title="Could not load the conversation" error={errorMessage(error)} />
    );
  } else if (rows === null) {
    body = <ListLoading label="Loading the conversation" rows={5} />;
  } else if (!showTree) {
    const prompts = mode === "fork" ? [...promptRows].reverse() : promptRows;
    body =
      prompts.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted">No prompts yet</p>
      ) : (
        <ol className="flex flex-col">
          {prompts.map((r, idx) => (
            <PromptItem
              key={r.entryId}
              row={r}
              number={mode === "fork" ? prompts.length - idx : idx + 1}
              current={mode !== "fork" && idx === prompts.length - 1}
              onSelect={() => (canJump && mode === "tree" ? jump(r.entryId) : onPick(r.entryId))}
              action={
                canJump && mode === "tree"
                  ? { label: pickLabel, icon: pickIcon, run: () => onPick(r.entryId) }
                  : undefined
              }
            />
          ))}
        </ol>
      );
  } else {
    const lanes = graph.reduce((m, n) => Math.max(m, n.lane), 0) + 1;
    body =
      graph.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted">Nothing to branch from yet</p>
      ) : (
        <ul className="flex flex-col">
          {graph.map((n) => {
            const jumpable = canJump && n.activeBranch;
            return (
              <GraphItem
                key={n.id}
                node={n}
                lanes={lanes}
                selectLabel={
                  jumpable
                    ? "Show in the conversation"
                    : canRewind && canJump
                      ? "Switch to this branch"
                      : pickLabel
                }
                onSelect={() => (jumpable ? jump(n.id) : onPick(n.id))}
                action={
                  jumpable && n.role === "user"
                    ? { label: pickLabel, icon: pickIcon, run: () => onPick(n.id) }
                    : undefined
                }
              />
            );
          })}
        </ul>
      );
  }

  return (
    <Surface
      mobile={mobile}
      open={open}
      onClose={onClose}
      title={
        mode === "fork"
          ? "Fork from a message"
          : onJump
            ? "Conversation tree"
            : "Start a new session from…"
      }
    >
      {mode === "tree" && onJump && (
        <div className="sticky -top-3 z-10 -mx-4 -mt-3 bg-surface px-4 pt-3 pb-2">
          <SegmentedControl<"prompts" | "tree">
            label="View"
            block
            value={view}
            onChange={setView}
            options={[
              {
                value: "prompts",
                label: rows ? `Prompts (${promptRows.length})` : "Prompts",
              },
              { value: "tree", label: "Full tree" },
            ]}
          />
        </div>
      )}
      {/* A steady height, so the sheet does not jump when the list arrives or the view changes. */}
      <div ref={listRef} className={cn("-mx-2", mobile ? "min-h-[55dvh]" : "min-h-72")}>
        {rows !== null && error !== null && (
          <p className="px-2 pb-2 text-xs text-muted">
            Showing the last loaded tree: {errorMessage(error)}
          </p>
        )}
        {body}
      </div>
    </Surface>
  );
}

interface RowAction {
  label: string;
  icon: React.ReactNode;
  run: () => void;
}

function PromptItem({
  row,
  number,
  current,
  onSelect,
  action,
}: {
  row: TreeRow;
  number: number;
  current: boolean;
  onSelect: () => void;
  action?: RowAction;
}) {
  return (
    <li data-current={current || undefined} className="flex min-w-0 items-start gap-1">
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-start gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-surface-2 active:bg-surface-2"
      >
        <span
          className={cn(
            "mt-px flex size-5 shrink-0 items-center justify-center rounded-full text-caption font-medium tabular-nums",
            current ? "bg-accent text-accent-fg" : "bg-surface-2 text-muted",
          )}
        >
          {number}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 text-sm leading-5 break-words text-text">
            {row.text || <span className="text-muted italic">(empty)</span>}
          </span>
          <RowMeta at={row.at} label={row.label} current={current} />
        </span>
      </button>
      {action && <RowActionButton action={action} />}
    </li>
  );
}

function RowMeta({
  at,
  label,
  current,
  extra,
}: {
  at: string | null;
  label: string | null;
  current?: boolean;
  extra?: React.ReactNode;
}) {
  if (!at && !label && !current && !extra) return null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-subtle">
      {current && <span className="font-medium text-accent">Latest</span>}
      {at && <span>{formatRelative(at)}</span>}
      {label && <Badge>{label}</Badge>}
      {extra}
    </span>
  );
}

function RowActionButton({ action }: { action: RowAction }) {
  return (
    <IconButton
      label={action.label}
      icon={action.icon}
      onClick={action.run}
      className="mt-1 opacity-70 hover:opacity-100"
    />
  );
}

/** Horizontal step between lanes, and the y of a row's dot (the middle of its first line). */
const LANE_PX = 14;
const DOT_Y = 18;

function GraphItem({
  node: n,
  lanes,
  selectLabel,
  onSelect,
  action,
}: {
  node: TreeNode;
  lanes: number;
  selectLabel: string;
  onSelect: () => void;
  action?: RowAction;
}) {
  const x = (lane: number) => lane * LANE_PX + LANE_PX / 2;
  const own = n.activeBranch ? "bg-accent/45" : "bg-border-strong";
  const user = n.role === "user";
  return (
    <li data-current={n.leaf || undefined} className="flex min-w-0 items-stretch">
      <span aria-hidden className="relative shrink-0" style={{ width: lanes * LANE_PX + 4 }}>
        {n.forkStart && (
          <span
            className={cn(
              "absolute top-0 rounded-bl-lg border-b border-l",
              n.activeBranch ? "border-accent/45" : "border-border-strong",
            )}
            style={{ left: x(n.lane - 1), width: LANE_PX / 2, height: DOT_Y + 0.5 }}
          />
        )}
        {n.through.map((t) => (
          <span
            key={t.lane}
            className={cn(
              "absolute inset-y-0 w-px",
              t.active ? "bg-accent/45" : "bg-border-strong",
            )}
            style={{ left: x(t.lane) }}
          />
        ))}
        {n.up && (
          <span
            className={cn("absolute top-0 w-px", own)}
            style={{ left: x(n.lane), height: DOT_Y }}
          />
        )}
        {n.down && (
          <span
            className={cn("absolute bottom-0 w-px", own)}
            style={{ left: x(n.lane), top: DOT_Y }}
          />
        )}
        <span
          className={cn(
            "absolute -translate-1/2 rounded-full",
            n.leaf
              ? "size-3 bg-accent ring-4 ring-accent/25"
              : user
                ? n.activeBranch
                  ? "size-2.5 bg-accent"
                  : "size-2.5 border border-border-strong bg-surface"
                : n.activeBranch
                  ? "size-1.5 bg-accent"
                  : "size-1.5 bg-border-strong",
          )}
          style={{ left: x(n.lane) + 0.5, top: DOT_Y }}
        />
      </span>
      <button
        type="button"
        onClick={onSelect}
        aria-label={`${selectLabel}: ${n.text || (user ? "empty prompt" : "tool calls")}`}
        className={cn(
          "flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg px-2 py-2 text-left hover:bg-surface-2 active:bg-surface-2",
          !n.activeBranch && "opacity-60",
        )}
      >
        {user ? (
          <span className="line-clamp-2 text-sm leading-5 break-words text-text">
            {n.text || <span className="text-muted italic">(empty)</span>}
          </span>
        ) : (
          <span className="line-clamp-1 text-subhead leading-5 break-words text-muted">
            {n.text ? n.text : <span className="italic">Worked</span>}
          </span>
        )}
        <RowMeta
          at={user ? n.at : null}
          label={n.label}
          extra={
            <>
              {!user && n.steps > 1 && <span>{n.steps} steps</span>}
              {n.branches > 1 && (
                <span className="inline-flex items-center gap-1">
                  <GitBranch aria-hidden className="size-3" />
                  {n.branches} branches
                </span>
              )}
              {n.leaf && <span className="font-medium text-accent">You are here</span>}
              {!n.activeBranch && n.forkStart && <span>Other branch</span>}
            </>
          }
        />
      </button>
      {action && <RowActionButton action={action} />}
    </li>
  );
}

export interface ResumeDialogProps {
  session: Session;
  open: boolean;
  mobile: boolean;
  onClose: () => void;
  onOpen: (sessionId: string) => void;
}

type Row = ImportableSession & { importedSessionId: string | null };

/** Open another Pi session from this folder, importing it when needed. */
export function ResumeDialog({ session, open, mobile, onClose, onOpen }: ResumeDialogProps) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setRows(null);
    setError(null);
    let live = true;
    codeApi.importable(session.hostId).then(
      (r) => live && setRows(r),
      (e) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [open, session.hostId]);
  const list = (rows ?? [])
    .filter((r) => r.cwd === session.cwd && r.sessionFile !== session.nativeHandle?.sessionFile)
    .sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
  const choose = async (r: Row) => {
    try {
      if (r.importedSessionId) {
        onOpen(r.importedSessionId);
        return;
      }
      setBusy(true);
      const s = await codeApi.importSession(session.hostId, r.sessionFile, session.projectId);
      useSyncStore.getState().upsertSessionIfMissing(s);
      onOpen(s.id);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Surface mobile={mobile} open={open} onClose={onClose} title="Open another Pi session">
      {error !== null ? (
        <ErrorState compact title="Could not open it" error={errorMessage(error)} />
      ) : rows === null ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : list.length === 0 ? (
        <p className="text-sm text-muted">No other Pi sessions in this folder</p>
      ) : (
        <ul className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto overscroll-contain">
          {list.map((r) => {
            const usable = r.importedSessionId !== null || r.inactive;
            return (
              <li key={r.sessionFile}>
                <button
                  type="button"
                  disabled={!usable || busy}
                  onClick={() => void choose(r)}
                  className="flex w-full min-w-0 flex-col rounded-md px-2 py-1.5 text-left text-sm hover:bg-surface-2 disabled:opacity-60"
                >
                  <span className="truncate">{r.name ?? r.sessionId}</span>
                  <span className="text-xs text-muted">
                    {formatRelative(r.mtime)}
                    {!usable && " · Open in Pi; close it there to import"}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Surface>
  );
}
