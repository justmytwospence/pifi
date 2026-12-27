/**
 * The composer's behaviour: the message, send/steer/follow-up, uploads, dictation, draft, slash
 * commands, completion, Vim and command dispatch. `Composer.tsx` only presents it.
 */
import { type CommandView, isLiveRuntime, type Session } from "@pifi/protocol";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { create } from "zustand";
import { useHideBottomNav } from "../../app/chrome";
import { useCoarsePointer, useShortViewport } from "../../app/useBreakpoint";
import { useTypingInComposer } from "../../app/useComposing";
import { copyText } from "../../components/ui/Copy";
import { toast } from "../../components/ui/Toast";
import { applyReplyNotes, type ReplyNotes, readDraft, replaceDraft } from "../../drafts";
import { haptic } from "../../lib/haptics";
import { useVimTextarea } from "../../lib/useVimTextarea";
import { usePrefs } from "../../prefs";
import { errorMessage } from "../../sync/api";
import { useContributions, useSyncStore } from "../../sync/store";
import { useProvideCommands } from "../keymap/commands";
import { useKeymap } from "../keymap/keymap";
import { chordId, eventChord } from "../keymap/keys";
import { isMac } from "../keymap/platform";
import { runAction } from "../keymap/runAction";
import { paletteNavigationDelta } from "../palette/shortcuts";
import type { AdapterCommandRequest } from "./AdapterCommandDialog";
import { isAdapterViewStale } from "./AdapterPanel";
import { useAdapterSlot, useComposerOffer } from "./AdapterSlots";
import { useAdapterActionRunner } from "./adapterActions";
import { adapterCommandError, adapterCommandName } from "./adapterIdentity";
import { codeApi, type PromptMode } from "./api";
import { applyPrefill, canNavigate, useOpenBranch } from "./branching";
import { spliceAtCaret, useDictation } from "./dictation";
import { type SessionContext, useMutation, useNow } from "./hooks";
import {
  activeArgumentHint,
  applyCompletion,
  CLIENT_COMMANDS,
  type CommandEntry,
  clientCommandProblem,
  composerBlockReason,
  filterCommands,
  type ImageAttachment,
  isBusy,
  mergeCommands,
  noQueueReason,
  parseClientCommand,
  piControlsAvailable,
  queuedMessages,
  readImageFile,
  SUBAGENT_READ_ONLY,
  sendModes,
  sendPlan,
} from "./model";
import { cycleThinking } from "./PiControls";
import { rememberInitialPrompt } from "./startingPrompts";
import { canUseTerminal } from "./surface";
import { useAdapterShortcuts } from "./useAdapterShortcuts";
import { useArgumentCompletions } from "./useArgumentCompletions";
import { useSessionCommands } from "./useSessionCommands";

export interface ComposerProps {
  ctx: SessionContext;
  draft: string;
  setDraft: (t: string) => void;
  clearDraft: () => void;
  replyNotes?: ReplyNotes;
  mobile: boolean;
  className?: string;
  /** Pi's suggested next message, offered while the draft is empty. */
  suggestion?: string | null;
  /** Stop the run: its own button while Pi works. */
  stop?: { can: boolean; busy: boolean; request: () => void };
  /** Bring the session's terminal to the front, to review and run a suggested shell command. */
  onReviewTerminal?: () => void;
}

/** What stands where the send buttons would: why nothing can be sent, and what can be done. */
export interface ComposerNotice {
  text: string;
  pending?: boolean;
  action?: { label: string; busy: boolean; run: () => void };
}

const AUTOMATION_WARNING = "Automation is active; take over to stop automatic continuations";
const AUTOMATION_NOTICE = "Automation is running this session. Take over to send.";
/** `!i` and `!!i` hand Pi's terminal to a program: chat has no terminal to hand over. */
const INTERACTIVE_SHELL = /^!!?i(\s|$)/;
const TERMINAL_HANDOFF_PROBLEM = "Interactive shell commands run in Pi's terminal, not in chat";

const NO_ATTACHMENTS: ImageAttachment[] = [];

/** Attachments outlive the composer (back, rotation, another session), until sent or reload. */
const useAttachments = create<{
  bySession: Record<string, ImageAttachment[]>;
  update: (sessionId: string, fn: (prev: ImageAttachment[]) => ImageAttachment[]) => void;
}>((set) => ({
  bySession: {},
  update: (sessionId, fn) =>
    set((s) => ({
      bySession: { ...s.bySession, [sessionId]: fn(s.bySession[sessionId] ?? NO_ATTACHMENTS) },
    })),
}));

export function useComposerController({
  ctx,
  draft,
  setDraft,
  clearDraft,
  replyNotes,
  mobile,
  suggestion,
  stop,
  onReviewTerminal,
}: ComposerProps) {
  const { session, host } = ctx;
  const sendWithEnter = usePrefs((s) => s.sendWithEnter);
  const attachments = useAttachments((s) => s.bySession[session.id] ?? NO_ATTACHMENTS);
  const updateAttachments = useAttachments((s) => s.update);
  const setAttachments = (fn: (prev: ImageAttachment[]) => ImageAttachment[]) =>
    updateAttachments(session.id, fn);
  const [sending, setSending] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(new Set<string>());
  const busy = sending.has(session.id);
  const [focused, setFocused] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [commandSheet, setCommandSheet] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const actionPanels = useAdapterSlot(session.id, "composer.action").filter(
    (p) => !isAdapterViewStale(p.adapterGeneration, session.adapterGeneration),
  );
  const actionRunner = useAdapterActionRunner(ctx);
  useAdapterShortcuts(ctx, actionRunner);
  useEffect(() => {
    if (actionRunner.error) toast.error(actionRunner.error);
  }, [actionRunner.error]);
  const [sendModeOverride, setSendModeOverride] = useState<"queue" | "steer" | null>(null);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [login, setLogin] = useState<{ provider: string | null } | null>(null);
  const [commandView, setCommandView] = useState<{
    sessionId: string;
    generation: string | undefined;
    view: CommandView;
  } | null>(null);
  const [viewBusy, setViewBusy] = useState(false);
  const [dialogKind, setDialogKind] = useState<null | "tree" | "fork" | "resume" | "info">(null);
  const navigate = useNavigate();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const hintId = useId();

  // What is in the box now, for work that finishes after it has changed.
  const latest = useRef({ sessionId: session.id, draft });
  latest.current = { sessionId: session.id, draft };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const stillShown = (sessionId: string) =>
    mounted.current && latest.current.sessionId === sessionId;

  // Dictated text goes where the caret was when dictation started, and follows itself.
  const dictCaret = useRef<{ start: number; end: number } | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const dictation = useDictation({
    onFinal: (t) => {
      const cur = draftRef.current;
      const pos = dictCaret.current ?? { start: cur.length, end: cur.length };
      const next = spliceAtCaret(cur, pos.start, pos.end, t);
      dictCaret.current = { start: next.caret, end: next.caret };
      draftRef.current = next.text;
      setDraft(next.text);
    },
  });
  const coarse = useCoarsePointer();
  // A phone on its side with the keyboard up has room for a few lines: the rows around the box
  // step aside for them.
  const short = useShortViewport();
  const typing = useTypingInComposer();
  const tuck = short && typing;
  const vimPref = usePrefs((s) => s.vimEditing);
  const editorPanels = useAdapterSlot(session.id, "composer.editor");
  const piVim = editorPanels.some((p) => p.contribution?.editor?.mode === "vim");
  const vimOn =
    (vimPref === "on" || (vimPref === "pi" && piVim)) && !coarse && !mobile && !dictation.listening;
  const keymap = useKeymap();
  const vim = useVimTextarea({ enabled: vimOn, ref: textRef, value: draft, onChange: setDraft });
  const startDictation = () => {
    const el = textRef.current;
    dictCaret.current = {
      start: el?.selectionStart ?? draft.length,
      end: el?.selectionEnd ?? draft.length,
    };
    dictation.start();
  };
  // What is still being recognised shows in the box itself, at the dictation caret.
  const interimShown =
    dictation.listening && dictation.interim.trim()
      ? spliceAtCaret(
          draft,
          dictCaret.current?.start ?? draft.length,
          dictCaret.current?.end ?? draft.length,
          dictation.interim,
        )
      : null;
  const shownDraft = interimShown?.text ?? draft;
  const dictationNow = useNow(dictation.listening);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the interim text
  useLayoutEffect(() => {
    const el = textRef.current;
    if (interimShown && el && document.activeElement === el)
      el.setSelectionRange(interimShown.caret, interimShown.caret);
  }, [shownDraft]);
  useHideBottomNav(mobile && focused);

  // Errors, send-mode overrides and open surfaces belong to one session.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the session changes
  useEffect(() => {
    setSendModeOverride(null);
    setEditing(null);
    setActivityOpen(false);
    setCommandView(null);
    setCommandSheet(false);
    dictation.stop();
  }, [session.id]);

  const block = composerBlockReason({ session, hostLink: ctx.link, hostName: ctx.hostName });
  const automated = ctx.control === "automation";
  /** Nothing may be sent or run from here: the host, the session or another owner says so. */
  const canAct = !block && !automated;
  const modes = sendModes(session, host?.capabilities);
  const running = isBusy(session);
  const text = shownDraft.trim();
  const hasNotes = !!replyNotes && replyNotes.notes.length > 0;
  const notesApply = hasNotes && !text.startsWith("/");
  const noText = !text && !notesApply;
  const slashTyped = !mobile && !slashDismissed && /^\/\S*$/.test(draft) && focused;
  const controls = piControlsAvailable(host, block);
  const {
    commands,
    error: cmdError,
    loading: cmdLoading,
    refresh,
  } = useSessionCommands(
    session.id,
    // Pi's commands can only be read from a live Pi; a stopped session has none to ask.
    controls && isLiveRuntime(session.runtime),
    session.adapterGeneration,
  );
  const contributions = useContributions(session.id);
  const slash = contributions.filter(
    (p) =>
      p.contribution?.placement === "slash.command" &&
      !isAdapterViewStale(p.adapterGeneration, session.adapterGeneration),
  );
  const [adapterRequest, setAdapterRequest] = useState<AdapterCommandRequest | null>(null);
  const adapterEntries: CommandEntry[] = slash.map((p) => ({
    name: adapterCommandName(p),
    description: p.title,
    source: "adapter",
    argumentHint: null,
  }));
  // Pi's terminal-only built-ins cannot run from chat, so they are not listed here.
  const entries = controls
    ? [
        ...mergeCommands(CLIENT_COMMANDS, commands).filter((e) => e.source !== "terminal"),
        ...adapterEntries,
      ]
    : [];
  const [argsDismissed, setArgsDismissed] = useState(false);
  const shown = slashTyped ? filterCommands(entries, draft.slice(1)) : [];
  const clientCmd = controls ? parseClientCommand(text) : null;
  // A terminal-only built-in typed in full has no row: the line under the box says why.
  const slashOpen = slashTyped && !(shown.length === 0 && clientCmd?.kind === "terminal-only");
  const completions = useArgumentCompletions(session.id, draft, controls && focused && !slashOpen);
  const completing = completions.items.length > 0 && !argsDismissed;
  const argHint = controls && !slashOpen && !completing ? activeArgumentHint(draft, entries) : null;
  const applyItem = (v: string) => {
    setDraft(applyCompletion(draft, completions.prefix, v));
    textRef.current?.focus();
  };
  const commandProblem = INTERACTIVE_SHELL.test(text)
    ? TERMINAL_HANDOFF_PROBLEM
    : clientCmd
      ? clientCommandProblem(clientCmd, running, !!session.nativeHandle)
      : null;
  const openSession = (id: string) => navigate(`/code/${encodeURIComponent(id)}`);
  const startNew = async (prompt: string): Promise<Session> => {
    if (!session.projectId || !session.workspaceId) {
      throw new Error("This session has no project workspace");
    }
    const s = await codeApi.createSession({
      projectId: session.projectId,
      workspace: { existingId: session.workspaceId },
      prompt,
    });
    useSyncStore.getState().upsertSessionIfMissing(s);
    if (prompt) rememberInitialPrompt(s.id, prompt);
    return s;
  };
  const afterBranch = useOpenBranch(session);
  const takeover = useMutation(() => codeApi.takeover(session.id), {
    success: "You have control. Automatic continuations are paused.",
    errorToast: true,
  });

  const notice: ComposerNotice | null = session.readOnly
    ? {
        text: SUBAGENT_READ_ONLY,
        ...(session.parentSessionId
          ? {
              action: {
                label: "Open parent session",
                busy: false,
                run: () => openSession(session.parentSessionId!),
              },
            }
          : {}),
      }
    : block
      ? {
          text: block.reason,
          ...(block.pending || session.compacting ? { pending: true } : {}),
          // Ended with nothing to resume: a new session in the same checkout is what is left.
          ...(ctx.link === "connected" &&
          !isLiveRuntime(session.runtime) &&
          !session.nativeHandle &&
          session.projectId &&
          session.workspaceId
            ? {
                action: {
                  label: "New session",
                  busy: false,
                  run: () =>
                    void startNew("").then(
                      (s) => openSession(s.id),
                      (e) => toast.error(errorMessage(e)),
                    ),
                },
              }
            : {}),
        }
      : automated
        ? {
            text: AUTOMATION_NOTICE,
            action: { label: "Take over", busy: takeover.busy, run: () => void takeover.run() },
          }
        : null;

  const view = commandView?.sessionId === session.id ? commandView : null;
  const viewStale = !!view && isAdapterViewStale(view.generation, session.adapterGeneration);
  const showView = (sessionId: string, v: CommandView) => {
    if (!stillShown(sessionId)) return;
    const generation = useSyncStore.getState().sessions[sessionId]?.adapterGeneration;
    setCommandView({ sessionId, generation, view: v });
  };
  const runViewCommand = async (command: string) => {
    if (!canAct || viewStale) return;
    const sessionId = session.id;
    setViewBusy(true);
    try {
      const r = await codeApi.prompt(sessionId, { text: command, mode: "prompt" });
      if (r?.result?.view) showView(sessionId, r.result.view);
      else {
        if (stillShown(sessionId)) setCommandView(null);
        toast.success(`Ran ${command}`);
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setViewBusy(false);
    }
  };
  const pickBranch = async (entryId: string) => {
    const fork = dialogKind === "fork";
    setDialogKind(null);
    try {
      if (!fork && canNavigate(session, host)) {
        if (session.runtime !== "idle" || session.compacting) {
          throw new Error("Wait for the reply to finish before rewinding");
        }
        const r = await codeApi.navigate(session.id, {
          entryId,
          summarize: false,
          instructions: null,
        });
        if (applyPrefill(session.id, r.prefill) === "kept")
          toast.success("Rewound. Your draft was kept.");
        else toast.success("Rewound.");
        return;
      }
      await afterBranch(await codeApi.branch(session.id, entryId, fork));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  /** Take the queued messages back into the draft (Pi can only clear its whole queue). */
  const editQueue = async () => {
    if (!canAct) return;
    const sessionId = session.id;
    try {
      const q = await codeApi.clearQueue(sessionId);
      const texts = [...q.steering, ...q.followUp].filter((t) => t.trim() !== "");
      if (texts.length === 0) return;
      // What was typed while the queue was being cleared stays in front.
      const current = stillShown(sessionId) ? latest.current.draft : readDraft(sessionId);
      const next = [current.trim() === "" ? null : current, ...texts].filter(Boolean).join("\n\n");
      if (stillShown(sessionId)) {
        setDraft(next);
        requestAnimationFrame(() => textRef.current?.focus());
      } else replaceDraft(sessionId, next);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const pick = (e: CommandEntry) => {
    setDraft(`/${e.name} `);
    textRef.current?.focus();
  };
  const pickFromSheet = (e: CommandEntry) => {
    setDraft(draft.trim() === "" || draft.startsWith("/") ? `/${e.name} ` : `/${e.name} ${draft}`);
    setCommandSheet(false);
    requestAnimationFrame(() => textRef.current?.focus());
  };
  const startCommand = () => {
    setDraft("/");
    setCommandSheet(false);
    requestAnimationFrame(() => textRef.current?.focus());
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the highlight as the draft changes
  useEffect(() => {
    setActive(0);
    setArgsDismissed(false);
  }, [draft]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh when the picker opens
  useEffect(() => {
    if (slashOpen || commandSheet) refresh();
  }, [slashOpen, commandSheet]);

  /** Clear what was submitted, and only that: newer typing stays. */
  const clearSubmitted = (sessionId: string, submitted: string) => {
    if (stillShown(sessionId)) {
      if (latest.current.draft !== submitted) return;
      clearDraft();
      vim.clearHistory();
    } else if (readDraft(sessionId) === submitted) replaceDraft(sessionId, "");
  };

  const runClientCommand = async (cmd: NonNullable<typeof clientCmd>) => {
    switch (cmd.kind) {
      case "model-picker":
        setModelPickerOpen(true);
        return;
      case "login":
        setLogin({ provider: cmd.provider });
        return;
      case "model":
        await codeApi.setModel(session.id, cmd.provider, cmd.modelId);
        toast.success(`Model: ${cmd.provider}/${cmd.modelId}`);
        return;
      case "thinking":
        await codeApi.setThinking(session.id, cmd.level);
        toast.success(`Effort: ${cmd.level}`);
        return;
      case "compact":
        await codeApi.compact(session.id, cmd.instructions);
        toast.success("Compacting context");
        return;
      case "name":
        await codeApi.rename(session.id, cmd.title);
        toast.success("Session renamed");
        return;
      case "new":
        openSession((await startNew(cmd.prompt)).id);
        return;
      case "fork":
        setDialogKind("fork");
        return;
      case "tree":
        setDialogKind("tree");
        return;
      case "resume":
        setDialogKind("resume");
        return;
      case "clone":
        await afterBranch(await codeApi.branch(session.id, null, false));
        return;
      case "reload":
        await codeApi.reload(session.id);
        refresh();
        toast.success("Pi and adapters reloaded.");
        return;
      case "export": {
        const f = await codeApi.exportFile(session.id);
        const url = URL.createObjectURL(new Blob([f.content], { type: "application/x-ndjson" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = f.fileName;
        a.click();
        URL.revokeObjectURL(url);
        return;
      }
      case "session":
        setDialogKind("info");
        return;
      case "copy":
        if (session.lastAssistantText) {
          await copyText(session.lastAssistantText, "Copied the last reply");
        } else toast.info("No reply to copy yet");
        return;
      default:
        return;
    }
  };

  const sendText = async (mode: PromptMode, rawText: string, fromDraft: boolean) => {
    const sessionId = session.id;
    const trimmed = rawText.trim();
    const notes = fromDraft && !trimmed.startsWith("/") ? (replyNotes?.notes ?? []) : [];
    if (!canAct || (!trimmed && notes.length === 0) || inFlight.current.has(sessionId)) return;
    if (INTERACTIVE_SHELL.test(trimmed)) return;
    const cmd = controls ? parseClientCommand(trimmed) : null;
    if (cmd && clientCommandProblem(cmd, running, !!session.nativeHandle)) return;
    const typedName = /^\/(\S+)/.exec(trimmed)?.[1];
    const adapterPanel = slash.find((p) => adapterCommandName(p) === typedName);
    if (adapterPanel) {
      const problem = adapterCommandError(trimmed, typedName!, fromDraft ? attachments.length : 0);
      if (problem) {
        toast.error(problem);
        return;
      }
      setAdapterRequest({ panel: adapterPanel, source: "slash", draft: rawText });
      return;
    }
    dictation.abort();
    const submitted = fromDraft ? attachments : NO_ATTACHMENTS;
    inFlight.current.add(sessionId);
    setSending(new Set(inFlight.current));
    try {
      if (cmd) {
        await runClientCommand(cmd);
        if (fromDraft) clearSubmitted(sessionId, rawText);
        setSlashDismissed(false);
        return;
      }
      const res = await codeApi.prompt(sessionId, {
        text: notes.length > 0 ? applyReplyNotes(notes, trimmed) : trimmed,
        mode,
        images: submitted.map((a) => ({ mimeType: a.mimeType, data: a.data })),
        clientMessageId: `cm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      });
      if (fromDraft) {
        clearSubmitted(sessionId, rawText);
        if (submitted.length > 0) {
          const sent = new Set(submitted.map((a) => a.id));
          updateAttachments(sessionId, (prev) => prev.filter((a) => !sent.has(a.id)));
        }
        // Another session's composer holds other notes; touching them from here would mix them.
        if (stillShown(sessionId)) for (const n of notes) replyNotes?.remove(n.id);
      }
      setSlashDismissed(false);
      if (res?.result?.view) showView(sessionId, res.result.view);
      if (res?.automationActive) toast.info(AUTOMATION_WARNING);
    } catch (e) {
      // A toast, not a banner: the layout stays put, it can be dismissed, and the draft is kept.
      toast.error(`Not sent: ${errorMessage(e)}`, {
        label: "Retry",
        onClick: () => {
          if (!stillShown(sessionId)) return;
          void sendTextRef.current(mode, fromDraft ? latest.current.draft : rawText, fromDraft);
        },
      });
    } finally {
      inFlight.current.delete(sessionId);
      setSending(new Set(inFlight.current));
    }
  };
  const sendTextRef = useRef(sendText);
  sendTextRef.current = sendText;

  const send = async (mode: PromptMode) => {
    if (dictation.listening) {
      dictation.abort();
      // Keep what was recognised so far: it is what is being sent.
      if (shownDraft !== draft) {
        setDraft(shownDraft);
        latest.current.draft = shownDraft;
      }
    }
    const sent = await sendText(mode, shownDraft, true);
    if (mobile) haptic("impact");
    return sent;
  };

  const followUpMode = usePrefs((st) => st.followUpMode);
  useEffect(() => {
    if (!running) setSendModeOverride(null);
  }, [running]);
  const plan = sendPlan(modes, sendModeOverride ?? followUpMode);
  const primaryMode: PromptMode | null = plan.primary;

  // Prompt history (Pi's history keys): the session's own earlier prompts, newest first.
  const historyIndex = useRef<number | null>(null);
  const historyBase = useRef("");
  const stepHistory = (dir: 1 | -1) => {
    const items = useSyncStore.getState().transcripts[session.id]?.items ?? [];
    const prompts: string[] = [];
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!;
      if (item.kind !== "user") continue;
      const text = item.data.text;
      if (text && text !== prompts[prompts.length - 1]) prompts.push(text);
    }
    if (prompts.length === 0) return;
    const cur = historyIndex.current;
    if (dir === 1) {
      if (cur === null) return;
      if (cur === 0) {
        historyIndex.current = null;
        setDraft(historyBase.current);
        return;
      }
      historyIndex.current = cur - 1;
      setDraft(prompts[cur - 1]!);
      return;
    }
    if (cur === null) historyBase.current = draft;
    const next = Math.min((cur ?? -1) + 1, prompts.length - 1);
    historyIndex.current = next;
    setDraft(prompts[next]!);
  };

  /** The prompt box's own keys: Pi's (from the host's keybindings) and PiFi's. True when taken. */
  const handleKeymapKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (e.nativeEvent.isComposing || mobile) return false;
    const action = keymap.composer.get(chordId(eventChord(e)));
    if (!action) return false;
    const listOpen = completing || slashOpen;
    switch (action) {
      case "composer.followUp": {
        const mode = running && modes.followUp ? "followUp" : primaryMode;
        if (!mode) return false;
        e.preventDefault();
        void send(mode);
        return true;
      }
      case "composer.dequeue":
        if (!running) return false;
        e.preventDefault();
        void editQueue();
        return true;
      case "composer.historyPrevious":
      case "composer.historyNext":
        if (listOpen) return false;
        e.preventDefault();
        stepHistory(action === "composer.historyPrevious" ? 1 : -1);
        return true;
      case "session.stop": {
        const el = e.currentTarget;
        if (!running || !stop?.can || el.selectionStart !== el.selectionEnd) return false;
        e.preventDefault();
        stop.request();
        return true;
      }
      default: {
        const handled = runAction(action, { navigate, target: e.currentTarget });
        if (handled) e.preventDefault();
        return handled;
      }
    }
  };

  useProvideCommands("composer", {
    "composer.modelPicker": () => setModelPickerOpen(true),
    "composer.cycleThinking": () => void cycleThinking(session),
  });

  const addFiles = async (files: FileList | File[] | null) => {
    if (!files) return;
    const sessionId = session.id;
    for (const f of Array.from(files)) {
      try {
        const a = await readImageFile(f);
        updateAttachments(sessionId, (prev) => [...prev, a]);
      } catch (e) {
        toast.error(errorMessage(e));
      }
    }
  };

  // Why Send does nothing although the session takes messages (a notice says the rest).
  const sendReason = notice
    ? null
    : commandProblem
      ? commandProblem
      : running && !primaryMode
        ? noQueueReason(host?.capabilities, ctx.hostName)
        : noText && attachments.length > 0
          ? "Add a message to send with the images"
          : null;
  const sendDisabled = !canAct || noText || !!commandProblem || !primaryMode || busy;

  // Mobile: send on touchend and suppress the synthetic click. Losing focus first would bring the
  // bottom nav back and move the button from under the finger. Then blur, so the keyboard closes
  // after sending.
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const tapToSend = (mode: PromptMode, enabled: boolean) =>
    mobile
      ? {
          onPointerDown: (e: React.PointerEvent) => e.preventDefault(),
          onTouchStart: (e: React.TouchEvent<HTMLButtonElement>) => {
            const t = e.touches[0];
            touchStart.current = t ? { x: t.screenX, y: t.screenY } : null;
          },
          onTouchEnd: (e: React.TouchEvent<HTMLButtonElement>) => {
            // Compare touch to touch: iOS reports client coordinates relative to the visual
            // viewport while the keyboard is up, so they cannot be compared with the button's rect.
            const start = touchStart.current;
            touchStart.current = null;
            const t = e.changedTouches[0];
            if (!start || !t) return;
            if (Math.hypot(t.screenX - start.x, t.screenY - start.y) > 12) return; // a scroll
            e.preventDefault();
            if (!enabled) return;
            void send(mode);
            textRef.current?.blur();
          },
        }
      : undefined;

  const { offer, dismiss } = useComposerOffer(session, suggestion);
  // A shell command is for a terminal: reviewed in Pi's when this session has one, or copied.
  const shellOffer = offer?.command && !session.readOnly ? offer : null;
  const promptOffer =
    offer && !offer.command && draft.trim() === "" && !session.readOnly ? offer : null;
  const canReview =
    !!shellOffer &&
    !!onReviewTerminal &&
    canUseTerminal(session, host) &&
    ctx.link === "connected" &&
    isLiveRuntime(session.runtime);
  const notifyOffer = (event: "accepted" | "dismissed") => {
    if (!offer?.adapterId || !offer.actionId) return;
    void codeApi
      .adapterAction(session.id, offer.adapterId, offer.actionId, { event, text: offer.text })
      .catch(() => {});
  };
  const acceptSuggestion = () => {
    if (!promptOffer) return;
    setDraft(promptOffer.text);
    notifyOffer("accepted");
    textRef.current?.focus();
  };
  const copyOffer = () => {
    if (!shellOffer?.command) return;
    void navigator.clipboard.writeText(shellOffer.command).then(
      () => {
        toast.success("Command copied. Run it in your terminal.");
        notifyOffer("accepted");
      },
      () => toast.error("Could not copy the command"),
    );
  };
  const dismissSuggestion = () => {
    if (!offer) return;
    dismiss(offer.key);
    notifyOffer("dismissed");
  };
  const canQuickSendSuggestion = !!promptOffer && canAct && !!primaryMode && !busy;
  const sendSuggestion = () => {
    if (!promptOffer || !primaryMode || !canQuickSendSuggestion) return;
    dismiss(promptOffer.key);
    notifyOffer("accepted");
    void sendText(primaryMode, promptOffer.text, false);
  };

  const openCommands = () => {
    if (mobile) {
      setCommandSheet(true);
      return;
    }
    if (draft.trim() === "") {
      setDraft("/");
      setSlashDismissed(false);
      textRef.current?.focus();
      return;
    }
    if (/^\/\S*$/.test(draft)) {
      setSlashDismissed(false);
      textRef.current?.focus();
      return;
    }
    setCommandSheet(true);
  };

  const onChange = (value: string) => {
    if (dictation.listening) dictation.abort();
    historyIndex.current = null;
    setDraft(value);
    if (!value.startsWith("/")) setSlashDismissed(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (handleKeymapKey(e)) return;
    if (vim.mode && vim.mode !== "insert" && vim.handleKeyDown(e)) return;
    const delta =
      e.key === "ArrowDown" ||
      e.key === "ArrowUp" ||
      (usePrefs.getState().vimNavigation && !e.nativeEvent.isComposing)
        ? paletteNavigationDelta(e)
        : 0;
    const choose =
      e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing);
    if (completing) {
      const n = completions.items.length;
      if (delta) {
        e.preventDefault();
        e.stopPropagation();
        setActive((a) => (a + delta + n) % n);
        return;
      }
      if (choose) {
        e.preventDefault();
        applyItem(completions.items[Math.min(active, n - 1)]!.value);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setArgsDismissed(true);
        return;
      }
    }
    if (slashOpen && controls && shown.length > 0) {
      if (delta) {
        e.preventDefault();
        e.stopPropagation();
        const n = shown.length;
        setActive((a) => (a + delta + n) % n);
        return;
      }
      if (choose) {
        e.preventDefault();
        pick(shown[Math.min(active, shown.length - 1)]!);
        return;
      }
    }
    if (e.key === "Escape" && slashOpen) {
      e.preventDefault();
      setSlashDismissed(true);
      return;
    }
    if (!mobile && !completing && !slashOpen && e.key === "Tab" && !e.shiftKey && promptOffer) {
      e.preventDefault();
      acceptSuggestion();
      return;
    }
    if (vim.mode === "insert" && vim.handleKeyDown(e)) return;
    if (e.key !== "Enter" || e.nativeEvent.isComposing || mobile) return;
    const mod = isMac() ? e.metaKey : e.ctrlKey;
    const wantsSend = sendWithEnter ? !e.shiftKey || mod : mod;
    if (!wantsSend) return;
    e.preventDefault();
    // The modifier sends the other way while Pi works (steer instead of queue, or back).
    const other = sendWithEnter ? mod : mod && e.shiftKey;
    const mode = other && plan.alternate ? plan.alternate : primaryMode;
    if (mode) void send(mode);
  };

  return {
    hintId,
    textRef,
    fileRef,
    cameraRef,
    // message
    shownDraft,
    onChange,
    onKeyDown,
    focused,
    setFocused,
    vim,
    vimOn,
    tuck,
    short,
    // attachments
    attachments,
    addFiles,
    editing,
    setEditing,
    removeAttachment: (id: string) => setAttachments((prev) => prev.filter((x) => x.id !== id)),
    replaceAttachment: (id: string, next: ImageAttachment) =>
      setAttachments((prev) => prev.map((x) => (x.id === id ? next : x))),
    hasNotes,
    // dictation
    dictation,
    dictationNow,
    startDictation,
    // sending
    notice,
    canAct,
    running,
    modes,
    plan,
    primaryMode,
    setSendMode: setSendModeOverride,
    send,
    sendWithEnter,
    sendReason,
    sendDisabled,
    busy,
    tapToSend,
    // queue
    queue: queuedMessages(session.queue),
    queueOpen,
    setQueueOpen,
    editQueue,
    // commands
    controls,
    commands,
    cmdError,
    cmdLoading,
    entries,
    shown,
    slashOpen,
    setSlashDismissed,
    completing,
    completions,
    argHint,
    applyItem,
    active,
    setActive,
    pick,
    pickFromSheet,
    startCommand,
    openCommands,
    commandSheet,
    setCommandSheet,
    // suggestions
    shellOffer,
    promptOffer,
    canReview,
    canQuickSendSuggestion,
    acceptSuggestion,
    sendSuggestion,
    copyOffer,
    dismissSuggestion,
    // adapters
    actionPanels,
    actionRunner,
    adapterRequest,
    closeAdapterRequest: () => setAdapterRequest(null),
    adapterSucceeded: (request: AdapterCommandRequest) => {
      if (request.draft !== undefined) clearSubmitted(request.panel.sessionId, request.draft);
    },
    // controls and dialogs
    activityOpen,
    setActivityOpen,
    modelPickerOpen,
    setModelPickerOpen,
    login,
    setLogin,
    view: view?.view ?? null,
    viewStale,
    viewBusy,
    closeView: () => setCommandView(null),
    runViewCommand,
    dialogKind,
    setDialogKind,
    pickBranch,
    openSession,
  };
}
