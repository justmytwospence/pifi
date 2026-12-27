import type { Session } from "@pifi/protocol";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import type { MenuItem } from "../../components/ui/Menu";
import { toast } from "../../components/ui/Toast";
import { appendQuote, useDraft, useReplyNotes } from "../../drafts";
import { cn } from "../../lib/cn";
import { errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { useProvideCommands } from "../keymap/commands";
import { TOGGLE_TERMINAL_EVENT } from "../keymap/events";
import { useContributePalette } from "../palette/registry";
import { codeApi } from "./api";
import { applyPrefill, canNavigate, useOpenBranch } from "./branching";
import type { WorkspaceDiff } from "./Changes";
import { Composer } from "./Composer";
import { useCodeContext } from "./context";
import { DocumentTabs, DocumentView } from "./DocumentView";
import { useRequestDock } from "./dockState";
import { useSessionDocuments } from "./documents";
import { type SessionContext, useElementHeight } from "./hooks";
import { currentSuggestion, isSubagentView, SUBAGENT_READ_ONLY } from "./model";
import { RequestDock } from "./RequestDock";
import type { SessionActions } from "./SessionActions";
import { TreeDialog } from "./SessionCommandDialogs";
import { SessionStatusBar } from "./SessionStatusBar";
import { canUseTerminal, type Surface, useSessionSurface } from "./surface";
import { TerminalView } from "./TerminalView";
import { Transcript } from "./Transcript";

export function interactionReadOnly(ctx: SessionContext): string | null {
  if (ctx.session.readOnly) return `${SUBAGENT_READ_ONLY} Answer in the parent session.`;
  if (ctx.link !== "connected") {
    return `Host ${ctx.hostName} is offline; answers can be sent when it reconnects.`;
  }
  return null;
}

/** A subagent's transcript is re-read from its native file on every open to show progress. */
function useSubagentRefresh(session: Session) {
  const loadTranscript = useSyncStore((s) => s.loadTranscript);
  const subagent = isSubagentView(session);
  useEffect(() => {
    if (subagent) void loadTranscript(session.id, { force: true });
  }, [subagent, session.id, loadTranscript]);
}

function useComposerDraft(sessionId: string) {
  const [draft, setDraft, clearDraft] = useDraft(sessionId);
  const replyNotes = useReplyNotes(sessionId);
  // Read from the store without loading: the transcript component loads it.
  const items = useSyncStore((s) => s.transcripts[sessionId]?.items);
  const suggestion = useMemo(() => currentSuggestion(items ?? []), [items]);
  const onQuote = (q: string) => setDraft(appendQuote(draft, q));
  const onComment = (quote: string, comment: string) => replyNotes.add({ quote, comment });
  return { draft, setDraft, clearDraft, suggestion, replyNotes, onQuote, onComment };
}

function useTreeControls(ctx: SessionContext) {
  const [treeOpen, setTreeOpen] = useState(false);
  const [jumpToEntry, setJumpToEntry] = useState<{ entryId: string; key: number } | null>(null);
  const afterBranch = useOpenBranch(ctx.session);
  const canRewind = canNavigate(ctx.session, ctx.host);
  const onPick = async (entryId: string) => {
    setTreeOpen(false);
    try {
      if (canRewind) {
        if (ctx.session.runtime !== "idle" || ctx.session.compacting) {
          throw new Error("Wait for the reply to finish before rewinding");
        }
        const r = await codeApi.navigate(ctx.session.id, {
          entryId,
          summarize: false,
          instructions: null,
        });
        if (applyPrefill(ctx.session.id, r.prefill) === "kept")
          toast.success("Rewound. Your draft was kept.");
        else toast.success("Rewound.");
        return;
      }
      await afterBranch(await codeApi.branch(ctx.session.id, entryId, false));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const onJump = (entryId: string) => setJumpToEntry({ entryId, key: Date.now() });
  return { treeOpen, setTreeOpen, jumpToEntry, canRewind, onPick, onJump };
}

function useOutputMenu() {
  const [expanded, setExpanded] = useState(false);
  const beforeToggle = useRef<(() => void) | null>(null);
  const item: MenuItem = {
    id: "toggle-output",
    label: expanded ? "Collapse output" : "Expand output",
    onSelect: () => {
      beforeToggle.current?.();
      setExpanded((v) => !v);
    },
  };
  return { expanded, item, beforeToggle };
}

/** What a session's bar and tools change about its conversation. */
export interface ConversationControls {
  /** What shows: the terminal only while this session has one that can be attached. */
  surface: Surface;
  setSurface: (v: Surface) => void;
  terminal: boolean;
  output: { expanded: boolean; item: MenuItem; beforeToggle: RefObject<(() => void) | null> };
  tree: ReturnType<typeof useTreeControls>;
}

export function useConversationControls(ctx: SessionContext): ConversationControls {
  const [stored, setSurface] = useSessionSurface(ctx.session.id);
  const terminal = canUseTerminal(ctx.session, ctx.host);
  const surface = terminal ? stored : "chat";
  useEffect(() => {
    if (!terminal) return;
    const toggle = () => setSurface(surface === "terminal" ? "chat" : "terminal");
    window.addEventListener(TOGGLE_TERMINAL_EVENT, toggle);
    return () => window.removeEventListener(TOGGLE_TERMINAL_EVENT, toggle);
  }, [terminal, surface, setSurface]);
  return { surface, setSurface, terminal, output: useOutputMenu(), tree: useTreeControls(ctx) };
}

/**
 * The conversation itself: one transcript, one request and one message box, or the terminal in
 * their place. Everything but the terminal stays mounted while something covers it, so what was
 * typed, attached and scrolled to is there when it shows again.
 */
export function ConversationBody({
  ctx,
  actions,
  controls,
  focusInteractionId,
  active,
  mobile,
}: {
  ctx: SessionContext;
  actions: SessionActions;
  controls: ConversationControls;
  focusInteractionId: string | null;
  /** On screen: nothing covers it. */
  active: boolean;
  mobile: boolean;
}) {
  const { session } = ctx;
  const { surface, setSurface, terminal, output, tree } = controls;
  const chat = surface === "chat";
  const d = useComposerDraft(session.id);
  const dock = useRequestDock(session.id, focusInteractionId);
  const readOnly = interactionReadOnly(ctx);
  // The full reader covers the pane: its height is never the room the composer needs.
  const [overlay, overlayHeight] = useElementHeight<HTMLDivElement>(dock.full);
  useSubagentRefresh(session);
  useProvideCommands("conversation", {
    "session.rename": () => actions.openRename(),
    "session.stop": () => {
      if (actions.canStop) actions.requestStop();
      else toast.info("Pi is not working");
    },
  });
  useContributePalette("session", [
    ...(actions.canStop
      ? [
          {
            id: "session:stop",
            title: "Stop session",
            group: "Actions" as const,
            run: actions.requestStop,
          },
        ]
      : []),
    ...(terminal
      ? [
          {
            id: "session:surface",
            title: chat ? "Switch to terminal" : "Switch to chat",
            group: "Actions" as const,
            shortcut: "view.toggleTerminal" as const,
            run: () => setSurface(chat ? "terminal" : "chat"),
          },
        ]
      : []),
    {
      id: "session:rename",
      title: "Rename session",
      group: "Actions" as const,
      run: actions.openRename,
    },
  ]);
  return (
    <>
      {/* The composer lies over the end of the transcript, so the conversation scrolls under it. */}
      <div
        data-testid="chat"
        className={cn("relative min-h-0 min-w-0 flex-1 flex-col", chat ? "flex" : "hidden")}
      >
        <Transcript
          sessionId={session.id}
          expandedOutput={output.expanded}
          beforeOutputToggle={output.beforeToggle}
          onQuote={d.onQuote}
          onComment={d.onComment}
          interactionReadOnly={readOnly}
          focusInteractionId={focusInteractionId}
          jumpToEntry={tree.jumpToEntry}
          hidden={dock.full}
          active={active && chat && !dock.full}
          bottomInset={overlayHeight}
          footer={<SessionStatusBar ctx={ctx} actions={actions} />}
        />
        <div
          ref={overlay}
          className={cn("absolute inset-x-0 bottom-0 z-10 flex flex-col", dock.full && "top-0")}
        >
          <RequestDock dock={dock} readOnlyReason={readOnly} mobile={mobile} />
          <div hidden={dock.expanded} className={dock.expanded ? "hidden" : "min-w-0"}>
            <Composer
              ctx={ctx}
              draft={d.draft}
              setDraft={d.setDraft}
              clearDraft={d.clearDraft}
              replyNotes={d.replyNotes}
              mobile={mobile}
              suggestion={d.suggestion}
              stop={{ can: actions.canStop, busy: actions.busy.stop, request: actions.requestStop }}
              {...(terminal ? { onReviewTerminal: () => setSurface("terminal") } : {})}
            />
          </div>
        </div>
      </div>
      {/* The terminal is attached only while it is in front. */}
      {!chat && active && <TerminalView session={session} />}
      {actions.dialogs}
      <TreeDialog
        session={session}
        mode="tree"
        open={tree.treeOpen}
        mobile={mobile}
        canRewind={tree.canRewind}
        onClose={() => tree.setTreeOpen(false)}
        onJump={tree.onJump}
        onPick={(id) => void tree.onPick(id)}
      />
    </>
  );
}

/**
 * A conversation on a page of its own (Ask PiFi), without a session's tools: its header, then the
 * same body. A document opened there takes its place behind a tab.
 */
export function Conversation({
  ctx,
  actions,
  focusInteractionId,
  diff,
  header,
}: {
  ctx: SessionContext;
  actions: SessionActions;
  focusInteractionId: string | null;
  /** The workspace's changes, for an open file or diff. */
  diff: WorkspaceDiff;
  header?: ReactNode;
}) {
  const controls = useConversationControls(ctx);
  const { mobile } = useCodeContext();
  const docs = useSessionDocuments(ctx.session.id);
  const viewing = docs.active !== null;
  return (
    <section
      data-testid="conversation"
      aria-label="Conversation"
      className="pifi-conversation flex h-full min-h-0 min-w-0 flex-col bg-bg"
    >
      {header}
      {docs.docs.length > 0 && <DocumentTabs ctx={ctx} chat={controls.surface} />}
      <div className={viewing ? "hidden" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
        <ConversationBody
          ctx={ctx}
          actions={actions}
          controls={controls}
          focusInteractionId={focusInteractionId}
          active={!viewing}
          mobile={mobile}
        />
      </div>
      {docs.docs.length > 0 && <DocumentView ctx={ctx} diff={diff} hidden={!viewing} />}
    </section>
  );
}
