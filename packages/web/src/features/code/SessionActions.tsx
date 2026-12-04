import {
  type AttentionItem,
  isInputAttentionReason,
  primarySession,
  type TrackedIssue,
} from "@pifi/protocol";
import { type ReactNode, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { Button } from "../../components/ui/Button";
import { Field } from "../../components/ui/Field";
import { ConfirmDialog, Dialog } from "../../components/ui/Overlay";
import { ErrorState } from "../../components/ui/states";
import { TextInput } from "../../components/ui/TextArea";
import { toast } from "../../components/ui/Toast";
import { appendDraft } from "../../drafts";
import { apiDelete, apiPost, errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { recordArchived } from "../keymap/navState";
import { unlinkIssue } from "../workboard/api";
import { LinkIssueDialog, useIssueLink } from "../workboard/LinkIssue";
import { codeApi } from "./api";
import type { SessionContext } from "./hooks";
import { useMutation } from "./hooks";
import { isBusy, isLive } from "./model";
import { SessionInfoDialog } from "./SessionInfoDialog";

/** What Continue sends after a turn was cut off (Pi restarts with its conversation intact). */
export const CONTINUE_PROMPT =
  "Your last turn was cut off before it finished. Check what state things are in, then continue from where you left off.";

export interface SessionActions {
  canTakeover: boolean;
  canReturn: boolean;
  canStop: boolean;
  canResume: boolean;
  /** Why archive is unavailable, or null. */
  archiveBlocked: string | null;
  takeover: () => void;
  returnToAutomation: () => void;
  requestStop: () => void;
  resume: () => void;
  /** Restart Pi after a turn was cut off and tell it to carry on. */
  continueTurn: () => void;
  openRename: () => void;
  requestArchive: () => void;
  openInfo: () => void;
  toggleCacheAlert: () => void;
  unarchive: () => void;
  /** Clear this session's "Needs input" flag (its open input attention), or null when it has none. */
  dismissAttention: (() => void) | null;
  /** Pin the session to a scope, or unpin it. */
  setPinned: (scopeId: string, pinned: boolean) => void;
  /** This session is its branch's primary session. */
  isPrimary: boolean;
  setPrimary: (primary: boolean) => void;
  /** Start another session in this session's workspace, or null when it has none. */
  newInBranch: (() => void) | null;
  /** Link this worktree's branch to an issue, or undo it; null without a worktree. */
  issueLink: {
    linked: TrackedIssue | null;
    candidates: TrackedIssue[];
    canUnlink: boolean;
    open: () => void;
    unlink: () => void;
  } | null;
  busy: {
    takeover: boolean;
    ret: boolean;
    stop: boolean;
    resume: boolean;
    continueTurn: boolean;
    unarchive: boolean;
  };
  /** Confirmation and form dialogs; render once in the view. */
  dialogs: ReactNode;
}

/** Session control and menu actions with confirmation dialogs (no optimistic success). */
export function useSessionActions(ctx: SessionContext): SessionActions {
  const { session, run, control } = ctx;
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<null | "stop" | "rename" | "archive" | "info" | "link">(
    null,
  );
  const [title, setTitle] = useState(session.title);
  const link = useIssueLink(session.provenance === "subagent" ? null : ctx.workspace);
  const attention = useSyncStore((st) => st.attention);
  const inputAttention = useMemo(
    () =>
      Object.values(attention).filter(
        (a) => a.sessionId === session.id && !a.resolvedAt && isInputAttentionReason(a.reason),
      ),
    [attention, session.id],
  );
  const isPrimary = useSyncStore((st) => {
    if (session.provenance === "subagent" || session.archivedAt) return false;
    const peers = Object.values(st.sessions).filter(
      (x) =>
        x.archivedAt === null &&
        x.provenance !== "subagent" &&
        (session.workspaceId
          ? x.workspaceId === session.workspaceId
          : x.workspaceId === null && x.hostId === session.hostId && x.cwd === session.cwd),
    );
    return primarySession(peers)?.id === session.id;
  });

  const takeover = useMutation(() => codeApi.takeover(session.id), {
    success: "You have control. Automatic continuations are paused.",
    errorToast: true,
  });
  const ret = useMutation(() => codeApi.returnToAutomation(session.id), {
    success: "Returned to automation.",
    errorToast: true,
  });
  const stop = useMutation(() => codeApi.stop(session.id), { success: "Session stopped." });
  // An ordinary session stops at once: the turn is aborted and what was queued for after it
  // comes back to the composer instead of being thrown away.
  const interrupt = useMutation(
    async () => {
      let queued: string[] = [];
      try {
        const q = await codeApi.clearQueue(session.id);
        queued = [...q.steering, ...q.followUp].filter((t) => t.trim() !== "");
      } catch {
        // Stopping clears the queue anyway; only the hand-back is lost.
      }
      await codeApi.stop(session.id);
      if (queued.length > 0) appendDraft(session.id, queued.join("\n\n"));
      return queued.length;
    },
    {
      success: (n) =>
        n > 0
          ? `Interrupted. ${n === 1 ? "Your queued message is" : `Your ${n} queued messages are`} back in the composer.`
          : null,
      errorToast: true,
    },
  );
  const continueTurn = useMutation(
    () =>
      codeApi.prompt(session.id, {
        text: CONTINUE_PROMPT,
        mode: "prompt",
        images: [],
        clientMessageId: `cm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      }),
    { errorToast: true },
  );
  const resume = useMutation(() => codeApi.resume(session.id), {
    success: "Session resumed.",
    errorToast: true,
  });
  const rename = useMutation((t: string) => codeApi.rename(session.id, t), {
    success: "Session renamed.",
  });
  const cacheAlert = useMutation(() => codeApi.cacheAlert(session.id, !session.cacheAlert), {
    errorToast: true,
  });
  const archive = useMutation(
    () =>
      codeApi.archive(session.id).then((archived) => {
        recordArchived(session.id);
        return archived;
      }),
    { success: "Session archived." },
  );
  const unarchive = useMutation(() => codeApi.unarchive(session.id), {
    success: "Session unarchived.",
    errorToast: true,
  });

  const connected = ctx.link === "connected";
  const close = () => {
    setDialog(null);
    stop.reset();
    rename.reset();
    archive.reset();
  };

  const archiveBlocked = isBusy(session) ? "Stop the session before archiving it" : null;

  const dialogs = (
    <>
      <ConfirmDialog
        open={dialog === "stop"}
        onClose={close}
        title="Stop this session?"
        description="Stops the current execution and clears queued messages."
        confirmLabel="Stop session"
        busy={stop.busy}
        error={stop.error}
        errorTitle="Could not stop"
        onConfirm={() => void stop.run().then((ok) => ok && setDialog(null))}
      >
        <p className="text-sm text-muted">
          {run
            ? "The task keeps its run, marked interrupted and blocked (Stopped by user). Automation settings are unchanged."
            : "Pi stays available; you can send a new message afterwards."}
        </p>
      </ConfirmDialog>

      <Dialog
        open={dialog === "rename"}
        onClose={close}
        title="Rename session"
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button
              variant="primary"
              type="submit"
              form="pifi-rename-form"
              busy={rename.busy}
              disabled={!title.trim()}
            >
              Save
            </Button>
          </>
        }
      >
        <form
          id="pifi-rename-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) return;
            void rename.run(title.trim()).then((ok) => ok && setDialog(null));
          }}
          className="flex flex-col gap-2"
        >
          <Field id="pifi-rename-input" label="Title">
            <TextInput
              id="pifi-rename-input"
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>
          {rename.error !== null && (
            <ErrorState compact title="Could not rename" error={errorMessage(rename.error)} />
          )}
        </form>
      </Dialog>

      <ConfirmDialog
        open={dialog === "archive"}
        onClose={close}
        title="Archive this session?"
        description="It leaves the navigator. The Pi session file stays on the host."
        danger={false}
        confirmLabel="Archive"
        busy={archive.busy}
        error={archive.error}
        errorTitle="Could not archive"
        onConfirm={() =>
          void archive.run().then((ok) => {
            if (!ok) return;
            setDialog(null);
            navigate("/code");
          })
        }
      >
        {session.runtime === "idle" && (
          <p className="text-sm text-muted">The idle Pi process is stopped first.</p>
        )}
      </ConfirmDialog>

      {ctx.workspace && (
        <LinkIssueDialog
          open={dialog === "link"}
          onClose={close}
          workspace={ctx.workspace}
          candidates={link.candidates}
        />
      )}

      <SessionInfoDialog
        session={session}
        hostLabel={`${ctx.hostName} (${ctx.link})`}
        open={dialog === "info"}
        onClose={close}
      />
    </>
  );

  return {
    canTakeover: control === "automation",
    canReturn: control === "human",
    canStop: isBusy(session) && connected,
    canResume: !isLive(session) && !!session.nativeHandle && !session.readOnly && connected,
    archiveBlocked,
    takeover: () => void takeover.run(),
    returnToAutomation: () => void ret.run(),
    // Stopping an automation run also blocks its task, so that one still asks first.
    requestStop: () => (run ? setDialog("stop") : void interrupt.run()),
    resume: () => void resume.run(),
    continueTurn: () => void continueTurn.run(),
    openRename: () => {
      setTitle(session.title);
      setDialog("rename");
    },
    requestArchive: () => {
      if (archiveBlocked) toast.info(archiveBlocked);
      else setDialog("archive");
    },
    openInfo: () => setDialog("info"),
    toggleCacheAlert: () => void cacheAlert.run(),
    unarchive: () => void unarchive.run(),
    dismissAttention:
      inputAttention.length > 0
        ? () => {
            void Promise.all(inputAttention.map(dismissAttentionItem))
              .then(() => toast.success("Cleared. A question Pi is still waiting on stays."))
              .catch((e) => toast.error(errorMessage(e)));
          }
        : null,
    setPinned: (scopeId, pinned) => {
      const path = `/api/scopes/${encodeURIComponent(scopeId)}/sessions/${encodeURIComponent(session.id)}`;
      void (pinned ? apiPost(path) : apiDelete(path)).catch((e) => toast.error(errorMessage(e)));
    },
    isPrimary,
    setPrimary: (primary) => {
      void codeApi.setPrimary(session.id, primary).catch((e) => toast.error(errorMessage(e)));
    },
    newInBranch:
      session.projectId && session.workspaceId
        ? () => {
            void codeApi
              .createSession({
                projectId: session.projectId!,
                workspace: { existingId: session.workspaceId! },
                prompt: "",
              })
              .then((s) => {
                useSyncStore.getState().upsertSessionIfMissing(s);
                navigate(`/code/${encodeURIComponent(s.id)}`);
              })
              .catch((e) => toast.error(errorMessage(e)));
          }
        : null,
    issueLink:
      ctx.workspace && session.provenance !== "subagent"
        ? {
            ...link,
            open: () => setDialog("link"),
            unlink: () => {
              const i = link.linked;
              if (!i) return;
              void unlinkIssue(i.id)
                .then(() => toast.success(`Unlinked from #${i.number}`))
                .catch((e) => toast.error(errorMessage(e)));
            },
          }
        : null,
    busy: {
      takeover: takeover.busy,
      ret: ret.busy,
      stop: stop.busy || interrupt.busy,
      resume: resume.busy,
      continueTurn: continueTurn.busy,
      unarchive: unarchive.busy,
    },
    dialogs,
  };
}

/** Resolve one attention item by hand and store the result. */
export async function dismissAttentionItem(item: AttentionItem): Promise<AttentionItem> {
  const res = await apiPost<AttentionItem>(`/api/attention/${encodeURIComponent(item.id)}/dismiss`);
  const next =
    res && typeof res === "object" && "id" in res
      ? res
      : { ...item, resolvedAt: new Date().toISOString() };
  useSyncStore.setState((st) =>
    st.attention[item.id] ? { attention: { ...st.attention, [item.id]: next } } : {},
  );
  return next;
}
