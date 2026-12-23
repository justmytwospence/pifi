import { Copy, Save, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CodeView } from "../../components/intent/CodeView";
import { Button } from "../../components/ui/Button";
import { copyText } from "../../components/ui/Copy";
import { ConfirmDialog } from "../../components/ui/Overlay";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { langFor } from "../../lib/highlight";
import { useSyncStore } from "../../sync/store";
import { isMac } from "../keymap/platform";
import { setCloseGuard } from "./documents";
import { type FileDraft, type FileKey, hasUnsavedFailure } from "./fileDrafts";
import type { SessionContext } from "./hooks";
import { isBusy } from "./model";
import { type DiskFile, type StoreState, useFileEdit } from "./useFileEdit";

const STORED: Record<StoreState, string | null> = {
  clean: null,
  saving: "Saving draft…",
  saved: "Draft saved on this device",
  failed: "Draft not saved — keep this tab open",
};

// A file whose edit could not be stored keeps its tab until the edit is copied or discarded.
setCloseGuard((sessionId, doc) => {
  if (doc.ref.kind !== "file") return true;
  const { sessions, workspaces } = useSyncStore.getState();
  const wsId = sessions[sessionId]?.workspaceId;
  const hostId = wsId ? workspaces[wsId]?.hostId : undefined;
  if (!wsId || !hostId) return true;
  if (!hasUnsavedFailure({ hostId, workspaceId: wsId, path: doc.ref.path })) return true;
  toast.error(`The edit of ${doc.ref.path} is not stored on this device: copy or discard it first`);
  return false;
});

/**
 * A plain text editor for one file. Nothing reaches the file until Save, which refuses to write
 * over a version it did not start from; until then the edit is a draft on this device.
 */
export function FileEditor({
  ctx,
  fileKey,
  disk,
  draft,
  onFirstChange,
  onSaved,
  onReload,
  onDone,
}: {
  ctx: SessionContext;
  fileKey: FileKey;
  /** The file as read when editing began. */
  disk: DiskFile;
  /** An unsaved draft to go on with. */
  draft: FileDraft | null;
  onFirstChange: () => void;
  onSaved: (file: DiskFile) => void;
  /** Leave the editor and read the file again. */
  onReload: () => void;
  onDone: () => void;
}) {
  const edit = useFileEdit(fileKey, disk, draft, { firstChange: onFirstChange, saved: onSaved });
  const { phase } = edit;
  const field = useRef<HTMLTextAreaElement>(null);
  const [confirming, setConfirming] = useState<"discard" | "reload" | null>(null);
  const online = ctx.link === "connected";
  const conflict = phase.kind === "conflict";
  const canSave = edit.dirty && online && !conflict && !edit.other && phase.kind !== "saving";
  const saveKeys = isMac() ? "\u2318S" : "Ctrl+S";
  useEffect(() => field.current?.focus({ preventScroll: true }), []);
  const { recheck } = edit;
  const latest = useRef(recheck);
  latest.current = recheck;
  const changedAt = ctx.workspace?.updatedAt;
  const seen = useRef(changedAt);
  useEffect(() => {
    if (!online || changedAt === seen.current) return;
    const timer = setTimeout(() => {
      seen.current = changedAt;
      void latest.current();
    }, 500);
    return () => clearTimeout(timer);
  }, [online, changedAt]);

  const leave = async (then: () => void) => {
    setConfirming(null);
    await edit.discard();
    then();
  };
  const copyDraft = (
    <Button
      size="sm"
      variant="ghost"
      icon={<Copy className="size-4" />}
      onClick={() => void copyText(edit.text, "Draft copied")}
    >
      Copy draft
    </Button>
  );
  // On a phone the words get a line of their own above the buttons.
  const noticeText = "min-w-0 flex-1 phone:basis-full";
  const notice =
    "flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-sm";

  return (
    <section
      aria-label={`Editing ${fileKey.path}`}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if (e.key.toLowerCase() !== "s" || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey))
          return;
        // The browser would offer to save the page.
        e.preventDefault();
        e.stopPropagation();
        if (canSave && !e.repeat) void edit.save();
      }}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-1.5">
        <Button
          size="sm"
          variant="primary"
          icon={<Save className="size-4" />}
          disabled={!canSave}
          busy={phase.kind === "saving"}
          title={`Save (${saveKeys})`}
          onClick={() => void edit.save()}
        >
          Save
        </Button>
        {edit.dirty && (
          <Button
            size="sm"
            variant="ghost"
            icon={<Undo2 className="size-4" />}
            onClick={() => setConfirming("discard")}
          >
            Discard
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onDone}>
          Done
        </Button>
        <span
          role="status"
          className={cn(
            "ml-auto text-xs",
            edit.stored === "failed" ? "font-medium text-danger" : "text-muted",
          )}
        >
          {STORED[edit.stored] ?? (edit.dirty ? "" : "No unsaved changes")}
        </span>
      </div>
      {!online && (
        <p className={cn(notice, "bg-warning-soft")}>
          {ctx.hostName} is not connected. Your draft stays here; save it when the host is back.
        </p>
      )}
      {online && isBusy(ctx.session) && (
        <p className={cn(notice, "text-xs text-muted")}>
          Pi is working in this worktree and may change this file too.
        </p>
      )}
      {edit.stored === "failed" && !edit.other && (
        <div role="alert" className={cn(notice, "bg-danger-soft")}>
          <span className={noticeText}>
            This browser could not store the draft. Save the file, or copy the draft, before you
            leave.
          </span>
          {copyDraft}
        </div>
      )}
      {edit.other && (
        <div role="alert" className={cn(notice, "bg-warning-soft")}>
          <span className={noticeText}>Another tab has its own draft of this file.</span>
          <Button size="sm" onClick={edit.takeOther}>
            Use the other draft
          </Button>
          <Button size="sm" onClick={edit.keepMine}>
            Keep this one
          </Button>
          {copyDraft}
        </div>
      )}
      {phase.kind === "error" && (
        <p role="alert" className={cn(notice, "bg-danger-soft")}>
          {phase.message}
        </p>
      )}
      {phase.kind === "unknown" && (
        <div role="alert" className={cn(notice, "bg-warning-soft")}>
          <span className={noticeText}>
            The host did not answer, so the file may or may not be saved.
          </span>
          <Button size="sm" onClick={() => void edit.check()}>
            Check again
          </Button>
        </div>
      )}
      {conflict && (
        <div role="alert" className={cn(notice, "bg-warning-soft")}>
          <span className={noticeText}>
            <strong className="font-medium">File changed on host.</strong>{" "}
            {phase.disk
              ? "Your draft and the file as it is now are both below. Copy what you need, then reload."
              : "It was removed or replaced. Your draft is kept."}
          </span>
          {copyDraft}
          <Button size="sm" onClick={() => setConfirming("reload")}>
            Reload from disk
          </Button>
        </div>
      )}
      <div className={cn("flex min-h-0 min-w-0 flex-1", conflict && "phone:flex-col")}>
        <textarea
          ref={field}
          aria-label={`Contents of ${fileKey.path}`}
          value={edit.text}
          onChange={(e) => edit.change(e.target.value)}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          autoComplete="off"
          data-1p-ignore
          data-bwignore
          data-lpignore="true"
          wrap="off"
          className="min-h-0 min-w-0 flex-1 resize-none overflow-auto overscroll-contain bg-surface px-4 py-2 font-mono text-xs leading-5 text-text outline-none phone:text-base"
        />
        {conflict && phase.disk && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col border-l border-border phone:border-t phone:border-l-0">
            <p className="shrink-0 border-b border-border px-4 py-1 text-xs text-muted">
              On the host now (read-only)
            </p>
            <CodeView
              text={phase.disk.text}
              lang={langFor(fileKey.path)}
              wrap={false}
              lineNumbers
              className="min-h-0 flex-1"
            />
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        title="Discard your draft?"
        description={`Your unsaved changes to ${fileKey.path} are deleted from this device. The file on the host stays as it is.`}
        confirmLabel="Discard draft"
        onConfirm={() => void leave(confirming === "reload" ? onReload : onDone)}
      />
    </section>
  );
}
