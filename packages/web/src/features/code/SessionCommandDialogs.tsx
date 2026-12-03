import type { ImportableSession, Session, TreeRow } from "@pifi/protocol";
import { useEffect, useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Dialog, Sheet } from "../../components/ui/Overlay";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { ErrorState } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { codeApi } from "./api";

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
    setRows(null);
    setError(null);
    setView(mode === "tree" && canJump ? "prompts" : "tree");
    let live = true;
    codeApi.tree(session.id).then(
      (r) => live && setRows(r.rows),
      (e) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [open, session.id, mode, canJump]);
  const indents = rows ? branchIndents(rows) : new Map<string, number>();
  const promptRows = rows ? rows.filter((r) => r.role === "user" && r.activeBranch) : [];
  const shown =
    rows === null
      ? []
      : mode === "fork"
        ? [...promptRows].reverse()
        : view === "prompts"
          ? promptRows
          : rows;
  const pickLabel = canRewind ? "Rewind" : "Branch";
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
        <div className="mb-3">
          <SegmentedControl<"prompts" | "tree">
            label="View"
            block
            value={view}
            onChange={setView}
            options={[
              { value: "prompts", label: `Prompts (${promptRows.length})` },
              { value: "tree", label: "Full tree" },
            ]}
          />
        </div>
      )}
      {error !== null ? (
        <ErrorState compact title="Could not load the conversation" error={errorMessage(error)} />
      ) : rows === null ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted">
          {view === "prompts" ? "No prompts yet" : "Nothing to branch from yet"}
        </p>
      ) : (
        <ul className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto overscroll-contain">
          {shown.map((r, idx) => {
            const canJumpRow = mode === "tree" && !!onJump && r.activeBranch;
            return (
              <li
                key={r.entryId}
                style={
                  view === "tree"
                    ? { paddingLeft: `${Math.min(indents.get(r.entryId) ?? 0, 6) * 16}px` }
                    : undefined
                }
                className="flex min-w-0 items-center gap-1"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (canJumpRow) {
                      onJump(r.entryId);
                      onClose();
                    } else {
                      onPick(r.entryId);
                    }
                  }}
                  className={cn(
                    "flex min-w-0 flex-1 items-start gap-2 rounded-md border-l-2 px-2 py-1.5 text-left text-sm hover:bg-surface-2",
                    r.activeBranch ? "border-accent" : "border-transparent text-muted",
                  )}
                >
                  <span className="w-8 shrink-0 text-xs text-muted tabular-nums">
                    {view === "prompts" ? `#${idx + 1}` : r.role === "user" ? "You" : "Pi"}
                  </span>
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      (!r.text || r.text === "(tool calls)") && "text-muted italic",
                    )}
                  >
                    {r.text || "(empty)"}
                  </span>
                  {r.label && <Badge>{r.label}</Badge>}
                  {r.leaf && <Badge>current</Badge>}
                </button>
                {canJumpRow && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="shrink-0 text-xs text-muted"
                    onClick={() => onPick(r.entryId)}
                  >
                    {pickLabel}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Surface>
  );
}

/**
 * Indent level per row, rising only where the conversation forks (a parent with
 * several children), like Pi's own /tree. Rows arrive in depth-first order, so a
 * parent is always seen before its children.
 */
export function branchIndents(rows: TreeRow[]): Map<string, number> {
  const children = new Map<string | null, number>();
  for (const r of rows) children.set(r.parentId, (children.get(r.parentId) ?? 0) + 1);
  const indent = new Map<string, number>();
  for (const r of rows) {
    const parent = r.parentId === null ? 0 : (indent.get(r.parentId) ?? 0);
    indent.set(r.entryId, parent + ((children.get(r.parentId) ?? 0) > 1 ? 1 : 0));
  }
  return indent;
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
