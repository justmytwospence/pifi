import { type CommandView, isLiveRuntime, type Session } from "@pifi/protocol";
import {
  ArrowUp,
  Camera,
  FileDiff,
  FolderGit2,
  GitBranch,
  ImagePlus,
  MessageSquare,
  Mic,
  Plus,
  Slash,
  Sparkles,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router";
import { useHideBottomNav } from "../../app/chrome";
import { useBreakpoint, useCoarsePointer, useShortViewport } from "../../app/useBreakpoint";
import { useTypingInComposer } from "../../app/useComposing";
import { Button } from "../../components/ui/Button";
import { copyText } from "../../components/ui/Copy";
import { IconButton } from "../../components/ui/IconButton";
import { Menu, type MenuItem } from "../../components/ui/Menu";
import { Dialog, Sheet } from "../../components/ui/Overlay";
import { Spinner } from "../../components/ui/Spinner";
import { TextArea } from "../../components/ui/TextArea";
import { TextLink } from "../../components/ui/TextLink";
import { toast } from "../../components/ui/Toast";
import { applyReplyNotes, type ReplyNotes } from "../../drafts";
import { cn } from "../../lib/cn";
import { haptic } from "../../lib/haptics";
import { formatDuration } from "../../lib/time";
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
import { ProviderSignInDialog } from "../settings/ProviderSignIn";
import { AdapterCommandDialog, type AdapterCommandRequest } from "./AdapterCommandDialog";
import { ComposerTrackerRow, useAdapterSlot, useFooterTrackers } from "./AdapterSlots";
import { useAdapterActionRunner } from "./adapterActions";
import { adapterCommandError, adapterCommandName } from "./adapterIdentity";
import { codeApi, type PromptMode } from "./api";
import { applyPrefill, canNavigate, useOpenBranch } from "./branching";
import { CommandViewDrawer } from "./CommandViewDrawer";
import { useCodeContext } from "./context";
import { spliceAtCaret, useDictation } from "./dictation";
import type { DockSize } from "./dockState";
import { type SessionContext, useNow } from "./hooks";
import { ImageEditor } from "./ImageEditor";
import { hasMcp, McpChip } from "./Mcp";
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
  modelSummary,
  noQueueReason,
  parseClientCommand,
  piControlsAvailable,
  queuedMessages,
  readImageFile,
  SUBAGENT_READ_ONLY,
  sendModes,
  sendPlan,
  workspaceLabel,
} from "./model";
import {
  ContextRing,
  cycleThinking,
  EffortControl,
  MobileModelEffortControl,
  ModelControl,
} from "./PiControls";
import { ResumeDialog, TreeDialog } from "./SessionCommandDialogs";
import { SessionInfoDialog } from "./SessionInfoDialog";
import { SlashCompletions, SlashPicker } from "./SlashPicker";
import { rememberInitialPrompt } from "./startingPrompts";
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
  /** The pending-question dock, above the input. `collapsed`: show only its title. */
  dock?: (state: { collapsed: boolean }) => ReactNode;
  /** Size of the request dock (null without one); `full` lets the dock fill the pane. */
  dockSize?: DockSize | null;
  /** Ids of the pending dialogs the user can answer (joined), or null. */
  answering?: string | null;
  /** The compact row opened the composer: the session view shrinks a full dock. */
  onOpenComposer?: () => void;
  /** Pi's suggested next message, offered while the draft is empty. */
  suggestion?: string | null;
  /** Stop the run: the round button while Pi works with an empty draft. */
  stop?: { can: boolean; busy: boolean; request: () => void };
}

const AUTOMATION_WARNING = "Automation is active; take over to stop automatic continuations";

const SEND_LABEL = { prompt: "Send", followUp: "Queue message", steer: "Steer" } as const;
const ROUND =
  "tap inline-flex size-8 shrink-0 items-center justify-center rounded-full transition-colors disabled:pointer-events-none disabled:opacity-55";

/** Vim's mode, as a coloured pill beside the box and the box's focus colour (like a statusline). */
const VIM_MODE = {
  insert: {
    label: "Insert",
    pill: "bg-success-soft text-success",
    frame: "focus-within:border-success/70 focus-within:ring-success/15",
  },
  normal: {
    label: "Normal",
    pill: "bg-accent text-accent-fg",
    frame: "focus-within:border-accent/70 focus-within:ring-accent/15",
  },
  visual: {
    label: "Visual",
    pill: "bg-warning-soft text-warning",
    frame: "focus-within:border-warning/70 focus-within:ring-warning/15",
  },
  "visual-line": {
    label: "V-Line",
    pill: "bg-warning-soft text-warning",
    frame: "focus-within:border-warning/70 focus-within:ring-warning/15",
  },
} as const;

/**
 * Multiline composer: one card with the draft and one row of controls. Desktop: Enter sends,
 * Shift+Enter is a newline (configurable). Mobile: Return is a newline and Send is explicit.
 * One round button: Send when Pi is idle; while Pi works, Stop with an empty draft, and with a
 * draft Send in the device's mode (queue, or steer where the runtime supports it) with a small
 * Stop beside it. Cmd/Ctrl+Enter and the + menu send the other way. The pending question, the
 * tracker row and the queued messages sit above the card. The draft is cleared only after the
 * coordinator acknowledged.
 */
export function Composer({
  ctx,
  draft,
  setDraft,
  clearDraft,
  replyNotes,
  mobile,
  className,
  dock,
  dockSize,
  answering,
  onOpenComposer,
  suggestion,
  stop,
}: ComposerProps) {
  const { session, host } = ctx;
  const full = dockSize === "full";
  const sendWithEnter = usePrefs((s) => s.sendWithEnter);
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const [busy, setBusy] = useState<PromptMode | null>(null);
  const [focused, setFocused] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [commandSheet, setCommandSheet] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const pillPanels = useAdapterSlot(session.id, "composer.pill");
  const {
    activity: activityTrackers,
    controls: controlTrackers,
    metrics: metricTrackers,
  } = useFooterTrackers(session.id);
  const suggestionPanels = useAdapterSlot(session.id, "composer.suggestion");
  const actionPanels = useAdapterSlot(session.id, "composer.action");
  const actionRunner = useAdapterActionRunner(ctx);
  useAdapterShortcuts(ctx, actionRunner);
  useEffect(() => {
    if (actionRunner.error) toast.error(actionRunner.error);
  }, [actionRunner.error]);
  const [dismissedSuggestionKey, setDismissedSuggestionKey] = useState<string | null>(null);
  const [sendModeOverride, setSendModeOverride] = useState<"queue" | "steer" | null>(null);
  const CommandSurface = mobile ? Sheet : Dialog;
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [login, setLogin] = useState<{ provider: string | null } | null>(null);
  const [view, setView] = useState<CommandView | null>(null);
  const [viewBusy, setViewBusy] = useState(false);
  const [dialogKind, setDialogKind] = useState<null | "tree" | "fork" | "resume" | "info">(null);
  const navigate = useNavigate();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const hintId = useId();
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
  // A phone on its side: what plugins report scrolls on one row, as on a phone. While the keyboard
  // is up for this box it leaves room for only a few lines, so the rows around the box step aside
  // for them (not for a search inside one of their popovers, which would lose its focus).
  const short = useShortViewport();
  const breakpoint = useBreakpoint();
  const integrated = !mobile && !short && breakpoint === "desktop";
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

  // Attachments, errors, dismissed suggestions and send-mode overrides belong to one session.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the session changes
  useEffect(() => {
    setAttachments([]);
    setDismissedSuggestionKey(null);
    setSendModeOverride(null);
    dictation.stop();
  }, [session.id]);

  // A new question, or another session, starts compact again; a blur does not.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when these change
  useEffect(() => setComposerOpen(false), [answering, session.id]);

  const block = composerBlockReason({ session, hostLink: ctx.link, hostName: ctx.hostName });
  const modes = sendModes(session, host?.capabilities);
  const running = isBusy(session);
  const text = shownDraft.trim();
  const notesApply = !!replyNotes && replyNotes.notes.length > 0 && !text.startsWith("/");
  const noText = !text && !notesApply;
  const slashOpen = !mobile && !slashDismissed && /^\/\S*$/.test(draft) && focused;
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
  const slash = contributions.filter((p) => p.contribution?.placement === "slash.command");
  const [adapterRequest, setAdapterRequest] = useState<AdapterCommandRequest | null>(null);
  const adapterEntries: CommandEntry[] = slash.map((p) => ({
    name: adapterCommandName(p),
    description: p.title,
    source: "adapter",
    argumentHint: null,
  }));
  const entries = controls ? [...mergeCommands(CLIENT_COMMANDS, commands), ...adapterEntries] : [];
  const [argsDismissed, setArgsDismissed] = useState(false);
  const completions = useArgumentCompletions(session.id, draft, controls && focused && !slashOpen);
  const completing = completions.items.length > 0 && !argsDismissed;
  const argHint = controls && !slashOpen && !completing ? activeArgumentHint(draft, entries) : null;
  const applyItem = (v: string) => {
    setDraft(applyCompletion(draft, completions.prefix, v));
    textRef.current?.focus();
  };
  const shown = slashOpen ? filterCommands(entries, draft.slice(1)) : [];
  const clientCmd = controls ? parseClientCommand(text) : null;
  const commandProblem = clientCmd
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
  const runViewCommand = async (command: string) => {
    setViewBusy(true);
    try {
      const r = await codeApi.prompt(session.id, { text: command, mode: "prompt" });
      if (r?.result?.view) setView(r.result.view);
      else {
        setView(null);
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
    try {
      const q = await codeApi.clearQueue(session.id);
      const texts = [...q.steering, ...q.followUp].filter((t) => t.trim() !== "");
      if (texts.length === 0) return;
      setDraft([draft.trim() === "" ? null : draft, ...texts].filter(Boolean).join("\n\n"));
      requestAnimationFrame(() => textRef.current?.focus());
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const pick = (e: CommandEntry) => {
    setDraft(`/${e.name} `);
    textRef.current?.focus();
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

  const sendText = async (mode: PromptMode, rawText: string, fromDraft: boolean) => {
    const trimmed = rawText.trim();
    const useNotes =
      fromDraft && !!replyNotes && replyNotes.notes.length > 0 && !trimmed.startsWith("/");
    if (block || (!trimmed && !useNotes) || busy) return;
    const cmd = controls ? parseClientCommand(trimmed) : null;
    const cmdProb = cmd ? clientCommandProblem(cmd, running, !!session.nativeHandle) : null;
    if (cmdProb) return;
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
    setBusy(mode);
    try {
      if (cmd) {
        await runClientCommand(cmd);
        if (fromDraft && textRef.current?.value === rawText) {
          clearDraft();
          vim.clearHistory();
        }
        setSlashDismissed(false);
        return;
      }
      const res = await codeApi.prompt(session.id, {
        text: useNotes && replyNotes ? applyReplyNotes(replyNotes.notes, trimmed) : trimmed,
        mode,
        images: fromDraft ? attachments.map((a) => ({ mimeType: a.mimeType, data: a.data })) : [],
        clientMessageId: `cm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      });
      // Keep anything typed while sending.
      if (fromDraft && textRef.current?.value === rawText) {
        clearDraft();
        vim.clearHistory();
      }
      setComposerOpen(false);
      if (fromDraft) {
        setAttachments([]);
        if (useNotes) replyNotes?.clear();
      }
      setSlashDismissed(false);
      if (res?.result?.view) setView(res.result.view);
      if (res?.automationActive) toast.info(AUTOMATION_WARNING);
    } catch (e) {
      // A toast, not a banner: the layout stays put, it can be dismissed, and the draft is kept.
      toast.error(`Not sent: ${errorMessage(e)}`, {
        label: "Retry",
        onClick: () =>
          void sendTextRef.current(
            mode,
            fromDraft ? (textRef.current?.value ?? rawText) : rawText,
            fromDraft,
          ),
      });
    } finally {
      setBusy(null);
    }
  };

  const sendTextRef = useRef(sendText);
  sendTextRef.current = sendText;

  const send = async (mode: PromptMode) => {
    if (dictation.listening) dictation.abort();
    const sent = await sendText(mode, shownDraft, true);
    if (mobile) haptic("impact");
    return sent;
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
    for (const f of Array.from(files)) {
      try {
        const a = await readImageFile(f);
        setAttachments((prev) => [...prev, a]);
      } catch (e) {
        toast.error(errorMessage(e));
      }
    }
  };

  const sendReason = block
    ? block.reason
    : commandProblem
      ? commandProblem
      : running && !primaryMode
        ? noQueueReason(host?.capabilities, ctx.hostName)
        : noText && attachments.length > 0
          ? "Add a message to send with the images"
          : null;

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

  const pills =
    controls && session.model ? (
      mobile ? (
        <MobileModelEffortControl
          session={session}
          enabled={controls}
          open={modelPickerOpen}
          onOpenChange={setModelPickerOpen}
        />
      ) : (
        <>
          <ModelControl
            session={session}
            enabled={controls}
            mobile={false}
            open={modelPickerOpen}
            onOpenChange={setModelPickerOpen}
          />
          <EffortControl session={session} enabled={controls} mobile={false} />
        </>
      )
    ) : null;
  const hasContent = !noText || attachments.length > 0;
  const showStop = running && !hasContent && !!stop?.can;
  const queue = queuedMessages(session.queue);
  const hasNotes = !!replyNotes && replyNotes.notes.length > 0;
  const adapterSuggestionPanel = suggestionPanels.find((p) => p.contribution?.suggestion?.text);
  const activeSuggestion = adapterSuggestionPanel?.contribution?.suggestion
    ? {
        key: `${adapterSuggestionPanel.adapterId}:${adapterSuggestionPanel.contribution.id}:${adapterSuggestionPanel.updatedAt}:${adapterSuggestionPanel.contribution.suggestion.text}`,
        text: adapterSuggestionPanel.contribution.suggestion.text,
        kind: adapterSuggestionPanel.contribution.suggestion.kind ?? ("prompt" as const),
        adapterId: adapterSuggestionPanel.adapterId,
        actionId: adapterSuggestionPanel.contribution.actionId,
      }
    : suggestion
      ? {
          key: `legacy:${suggestion}`,
          text: suggestion,
          kind:
            suggestion.startsWith("/") || suggestion.startsWith("!i ")
              ? ("command" as const)
              : ("prompt" as const),
          adapterId: undefined,
          actionId: undefined,
        }
      : null;
  const showSuggestion =
    !!activeSuggestion &&
    activeSuggestion.key !== dismissedSuggestionKey &&
    draft.trim() === "" &&
    !session.readOnly;
  const notifySuggestion = (event: "accepted" | "dismissed") => {
    if (!activeSuggestion?.adapterId || !activeSuggestion.actionId) return;
    void codeApi
      .adapterAction(session.id, activeSuggestion.adapterId, activeSuggestion.actionId, {
        event,
        text: activeSuggestion.text,
      })
      .catch(() => {});
  };
  // A shell command is for the user's own terminal: PiFi has none to run it in, so it is copied.
  const copiesCommand =
    activeSuggestion?.kind === "command" && !activeSuggestion.text.startsWith("/");
  const acceptSuggestion = () => {
    if (!activeSuggestion) return;
    if (copiesCommand) {
      const command = activeSuggestion.text.replace(/^!i /, "");
      void navigator.clipboard.writeText(command).then(
        () => {
          toast.success("Command copied. Run it in your terminal.");
          notifySuggestion("accepted");
        },
        () => toast.error("Could not copy the command"),
      );
      return;
    }
    setDraft(activeSuggestion.text);
    notifySuggestion("accepted");
    textRef.current?.focus();
  };
  const dismissSuggestion = () => {
    if (!activeSuggestion) return;
    setDismissedSuggestionKey(activeSuggestion.key);
    notifySuggestion("dismissed");
  };
  const canQuickSendSuggestion =
    showSuggestion &&
    !!activeSuggestion &&
    !block &&
    !!primaryMode &&
    busy === null &&
    !activeSuggestion.text.startsWith("!i ");
  const sendSuggestion = () => {
    if (!activeSuggestion || !primaryMode || !canQuickSendSuggestion) return;
    setDismissedSuggestionKey(activeSuggestion.key);
    notifySuggestion("accepted");
    void sendText(primaryMode, activeSuggestion.text, false);
  };
  const changed = ctx.workspace?.git.changedFiles ?? 0;
  const placeholder = session.readOnly
    ? SUBAGENT_READ_ONLY
    : !running
      ? "Message Pi… (/ for commands)"
      : primaryMode === "followUp"
        ? "Queue a message for when Pi finishes…"
        : primaryMode === "steer"
          ? "Steer Pi now…"
          : "Pi is working…";
  const sendTitle = !running
    ? sendWithEnter
      ? "Send (Enter)"
      : "Send (Ctrl+Enter)"
    : `${SEND_LABEL[primaryMode ?? "prompt"]}${
        plan.alternate && !mobile
          ? ` · ${sendWithEnter ? "Cmd/Ctrl+Enter" : "Cmd/Ctrl+Shift+Enter"} ${
              plan.alternate === "steer" ? "steers now" : "queues it"
            }`
          : ""
      }`;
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
  const alternate = plan.alternate;
  const addItems: MenuItem[] = [
    {
      id: "images",
      label: mobile ? "Photos" : "Images",
      hint: "Up to 10 MB each",
      icon: <ImagePlus className="size-4" />,
      onSelect: () => fileRef.current?.click(),
    },
    ...(mobile
      ? [
          {
            id: "camera",
            label: "Take photo",
            icon: <Camera className="size-4" />,
            onSelect: () => cameraRef.current?.click(),
          },
        ]
      : []),
    {
      id: "commands",
      label: "Commands",
      icon: <Slash className="size-4" />,
      onSelect: openCommands,
    },
    ...actionPanels.flatMap((panel): MenuItem[] => {
      const a = panel.node?.t === "actions" ? panel.node.actions[0] : undefined;
      if (!a) return [];
      return [
        {
          id: `adapter:${panel.adapterId}:${panel.contribution?.id}`,
          label: panel.title,
          disabled:
            session.readOnly ||
            a.disabled === true ||
            (a.takeDraft === true && draft.trim() === ""),
          onSelect: () =>
            void actionRunner.run(panel, a.id, {
              ...(a.insert !== undefined ? { insert: a.insert } : {}),
              ...(a.takeDraft !== undefined ? { takeDraft: a.takeDraft } : {}),
              ...(a.openPanel !== undefined ? { openPanel: a.openPanel } : {}),
            }),
        },
      ];
    }),
    ...(alternate && !noText
      ? [
          {
            id: "alternate",
            label: alternate === "steer" ? "Steer now" : "Queue for later",
            icon: <ArrowUp className="size-4" />,
            onSelect: () => void send(alternate),
          },
        ]
      : []),
  ];

  // While a question waits: one "Message Pi" row on a phone, and wherever the dock is full.
  const compact =
    answering != null &&
    (mobile || full) &&
    !composerOpen &&
    !focused &&
    draft.trim() === "" &&
    attachments.length === 0 &&
    !hasNotes;
  const openComposer = () => {
    flushSync(() => {
      setComposerOpen(true);
      onOpenComposer?.();
    });
    textRef.current?.focus();
  };

  const desktopFooter = (
    <div
      data-testid="status-footer"
      className={cn(
        "flex min-w-0 shrink-0 flex-col gap-0.5",
        integrated ? "mx-2 border-t border-border/60 py-1" : "px-0.5",
        tuck && "hidden",
      )}
    >
      {
        // A phone on its side keeps it to one row that scrolls sideways; its popovers are
        // fixed to the viewport there (Popover), so the scroller does not clip them.
        <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 short:flex-nowrap short:overflow-x-auto short:overscroll-x-contain short:[scrollbar-width:none] short:*:shrink-0">
          {pills ? (
            <div
              data-testid="session-controls"
              className="inline-flex max-w-full min-w-0 items-center gap-1"
            >
              {pills}
            </div>
          ) : (
            <span
              className="min-w-0 truncate px-1 text-xs text-muted"
              title="Profile, model and effort come from the session's Pi profile (Settings › Profiles). They apply when a session starts."
            >
              {modelSummary(session)}
            </span>
          )}
          {controls && session.model && (
            <ContextRing
              session={session}
              enabled={controls}
              mobile={mobile}
              showPercent
              bar={integrated}
            />
          )}
          <McpChip ctx={ctx} />
          <PlaceChips ctx={ctx} className="ml-auto" changed={changed} />
        </div>
      }
    </div>
  );

  return (
    <section
      data-testid="composer"
      aria-label="Composer"
      className={cn(
        // The conversation fades out under the top edge; everything on the composer stays on a
        // solid ground, so neither it nor the text behind is hard to read.
        "shrink-0 px-3 pt-4 md:px-6 short:pt-2",
        full ? "bg-bg" : "[background:linear-gradient(to_bottom,transparent,var(--pifi-bg)_14px)]",
        mobile ? "safe-pb-2" : "pb-2.5 short:pb-1.5",
        full && "flex min-h-0 flex-1 flex-col",
        className,
      )}
    >
      <div
        className={cn(
          "mx-auto flex w-full min-w-0 flex-col gap-2",
          full ? "min-h-0 max-w-none flex-1" : "max-w-[80ch]",
        )}
      >
        {dock?.({ collapsed: mobile && focused })}

        {compact && (
          <div data-testid="composer-compact" className="flex min-w-0 shrink-0 items-center gap-2">
            <button
              type="button"
              aria-label="Message Pi"
              onClick={openComposer}
              className="tap flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-full border border-border bg-surface px-3.5 text-left text-sm text-muted hover:bg-surface-2"
            >
              <MessageSquare aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">Message Pi…</span>
              {queue.length > 0 && (
                <span className="shrink-0 text-xs tabular-nums">{queue.length} queued</span>
              )}
            </button>
            {running && stop?.can && (
              <button
                type="button"
                aria-label="Stop"
                title="Stop"
                disabled={stop.busy}
                onClick={stop.request}
                className={cn(
                  ROUND,
                  "border border-border-strong bg-surface-2 text-text hover:bg-border",
                )}
              >
                <Square aria-hidden className="size-3.5 fill-current" />
              </button>
            )}
          </div>
        )}

        <div className={compact ? "hidden" : "contents"}>
          {/* Everything plugins report sits here, above the box; the line under it is PiFi's own. */}
          {activityTrackers.length +
            controlTrackers.length +
            metricTrackers.length +
            pillPanels.length >
            0 && (
            <div
              data-testid="tracker-bar"
              className={cn(
                "flex min-w-0 shrink-0 items-center gap-1.5",
                tuck && "hidden",
                // No fading mask on a phone on its side: a mask also clips the panels that open
                // from the row (fixed to the viewport there).
                mobile
                  ? "pifi-scroll-x [mask-image:linear-gradient(to_right,black_calc(100%-20px),transparent)] pr-4"
                  : short
                    ? "pifi-scroll-x"
                    : "flex-wrap",
              )}
            >
              <ComposerTrackerRow sessionId={session.id} />
            </div>
          )}

          {queue.length > 0 && (
            <div className="flex min-w-0 shrink-0 flex-col gap-1">
              <ul
                aria-label="Queued messages"
                data-testid="queued-messages"
                className="flex min-w-0 flex-col gap-1"
              >
                {(queueOpen ? queue : queue.slice(0, 3)).map((q, i) => (
                  <li
                    // biome-ignore lint/suspicious/noArrayIndexKey: queued messages are positional
                    key={i}
                    className="flex min-w-0 items-baseline gap-2 rounded-md bg-surface-2 px-2.5 py-1 text-xs"
                  >
                    <span className="shrink-0 text-subtle">{q.kind}</span>
                    <span className="min-w-0 truncate" title={q.text}>
                      {q.text}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="flex min-w-0 items-center gap-3">
                {queue.length > 3 && (
                  <TextLink size="xs" onClick={() => setQueueOpen((v) => !v)}>
                    {queueOpen ? "Show fewer" : `Show ${queue.length - 3} more`}
                  </TextLink>
                )}
                {host?.capabilities?.queueEdit === true && !session.readOnly && !block && (
                  <TextLink size="xs" onClick={() => void editQueue()}>
                    Edit queue
                  </TextLink>
                )}
              </div>
            </div>
          )}

          <div
            data-testid="composer-card"
            className={cn(
              // Never squeezed by a full-height dock above it (shrink-0). A phone on its side has
              // the buttons beside the text instead of on a row of their own.
              "flex min-w-0 shrink-0 flex-col rounded-xl border border-border bg-surface transition-colors focus-within:ring-2 short:flex-row short:flex-wrap short:items-end",
              vim.mode
                ? VIM_MODE[vim.mode].frame
                : "focus-within:border-accent/70 focus-within:ring-accent/15",
            )}
          >
            {attachments.map((a) =>
              a.id === editing ? (
                <ImageEditor
                  key={a.id}
                  attachment={a}
                  open
                  mobile={mobile}
                  onClose={() => setEditing(null)}
                  onDone={(next) => {
                    setAttachments((p) => p.map((x) => (x.id === a.id ? next : x)));
                    setEditing(null);
                  }}
                />
              ) : null,
            )}
            {showSuggestion && activeSuggestion && (
              <div className="flex min-w-0 items-center gap-1.5 rounded-t-xl border-b border-border/60 bg-surface-2/45 px-2.5 py-1.5 short:basis-full">
                <button
                  type="button"
                  data-testid="suggestion-chip"
                  title={activeSuggestion.text}
                  onClick={acceptSuggestion}
                  className="tap flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1 py-0.5 text-left text-xs text-text transition-colors hover:bg-surface-2"
                >
                  {activeSuggestion.kind === "command" ? (
                    <Terminal aria-hidden className="size-3.5 shrink-0 text-accent" />
                  ) : (
                    <Sparkles aria-hidden className="size-3.5 shrink-0 text-accent" />
                  )}
                  <span className="sr-only">
                    {copiesCommand ? "Copy suggested command: " : "Use suggested message: "}
                  </span>
                  <span
                    className={cn(
                      "min-w-0 flex-1 line-clamp-2",
                      activeSuggestion.kind === "command" && "font-mono",
                    )}
                  >
                    {activeSuggestion.text}
                  </span>
                  {!mobile && (
                    <kbd className="hidden shrink-0 rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-caption text-muted md:inline-flex">
                      Tab
                    </kbd>
                  )}
                </button>
                {canQuickSendSuggestion && (
                  <IconButton
                    size="sm"
                    label="Send suggested message"
                    icon={<ArrowUp className="size-3.5" />}
                    className="shrink-0 rounded-full text-accent hover:bg-accent-soft"
                    onClick={sendSuggestion}
                  />
                )}
                <IconButton
                  size="sm"
                  label="Dismiss suggestion"
                  icon={<X className="size-3.5" />}
                  className="shrink-0 rounded-full"
                  onClick={dismissSuggestion}
                />
              </div>
            )}
            {(hasNotes || attachments.length > 0) && (
              <div className="flex min-w-0 flex-col gap-2 px-3 pt-2.5 short:basis-full">
                {replyNotes && replyNotes.notes.length > 0 && (
                  <ul aria-label="Comments on the reply" className="flex flex-wrap gap-2">
                    {replyNotes.notes.map((n) => (
                      <li
                        key={n.id}
                        className="flex max-w-full items-center gap-1 rounded-md border border-border bg-surface-2 py-1 pr-1 pl-2 text-xs"
                      >
                        <span className="min-w-0 truncate">
                          <span className="text-muted">
                            &ldquo;{n.quote.trim().slice(0, 40)}&rdquo;
                          </span>{" "}
                          {n.comment.trim().slice(0, 40)}
                        </span>
                        <IconButton
                          size="sm"
                          label="Remove comment"
                          icon={<X className="size-3.5" />}
                          onClick={() => replyNotes.remove(n.id)}
                        />
                      </li>
                    ))}
                  </ul>
                )}
                {attachments.length > 0 && (
                  <ul aria-label="Attachments" className="flex flex-wrap gap-2">
                    {attachments.map((a) => (
                      <li
                        key={a.id}
                        className="relative flex items-center gap-2 rounded-md border border-border bg-surface-2 py-1 pr-1 pl-1"
                      >
                        <button
                          type="button"
                          aria-label={`Mark up ${a.name}`}
                          className="tap rounded"
                          onClick={() => setEditing(a.id)}
                        >
                          <img
                            src={`data:${a.mimeType};base64,${a.data}`}
                            alt=""
                            className="size-9 rounded object-cover"
                          />
                        </button>
                        <span className="max-w-32 truncate text-xs">{a.name}</span>
                        <IconButton
                          size="sm"
                          label={`Remove ${a.name}`}
                          icon={<X className="size-3.5" />}
                          onClick={() =>
                            setAttachments((prev) => prev.filter((x) => x.id !== a.id))
                          }
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="relative min-w-0 short:flex-1">
              {completing && (
                <SlashCompletions
                  className="absolute bottom-full left-0 z-20 mb-1 w-full rounded-lg border border-border bg-surface p-1 shadow-pop"
                  id={`${hintId}-args`}
                  items={completions.items}
                  active={Math.min(active, completions.items.length - 1)}
                  onPick={applyItem}
                  onHover={setActive}
                />
              )}
              {slashOpen && controls && (
                <SlashPicker
                  className="absolute bottom-full left-0 z-20 mb-1 w-full rounded-lg border border-border bg-surface p-1 shadow-pop"
                  id={`${hintId}-cmds`}
                  entries={shown}
                  active={active}
                  onPick={pick}
                  onHover={setActive}
                  status={
                    cmdLoading && commands.length === 0
                      ? "Loading Pi's commands…"
                      : cmdError
                        ? `Pi's commands could not be loaded: ${errorMessage(cmdError)}`
                        : shown.length === 0
                          ? "No matching command; Enter sends the text to Pi"
                          : null
                  }
                />
              )}
              {argHint && (
                <p
                  data-testid="command-args-hint"
                  className="absolute bottom-full left-0 z-10 mb-1 rounded-md bg-surface px-2 py-0.5 font-mono text-xs text-muted"
                >
                  /{argHint.name} {argHint.hint}
                </p>
              )}
              {slashOpen && !controls && (
                <SlashHint
                  className="absolute bottom-full left-0 z-20 mb-1 w-full rounded-lg border border-border bg-surface p-3 shadow-pop"
                  onClose={() => setSlashDismissed(true)}
                />
              )}
              <label htmlFor={`${hintId}-input`} className="sr-only">
                Message to Pi
              </label>
              {vim.emptyBlock && (
                <span
                  aria-hidden
                  data-testid="vim-block-cursor"
                  className="pointer-events-none absolute bg-text/60 font-mono md:text-sm"
                  style={vim.emptyBlock}
                />
              )}
              <TextArea
                id={`${hintId}-input`}
                data-keyboard-composer={session.id}
                data-keyboard-list-open={
                  completing || (slashOpen && shown.length > 0) ? "" : undefined
                }
                ref={textRef}
                bare
                className={cn(
                  // Beside the buttons, a long placeholder would take a second line.
                  "px-3 pt-2.5 pb-1 short:py-3 short:placeholder:truncate",
                  // A fixed-width font keeps Vim's block cursor one character wide.
                  vimOn && "font-mono",
                  vim.mode && vim.mode !== "insert" && "caret-transparent",
                )}
                value={shownDraft}
                minRows={1}
                maxHeight={short ? "25vh" : "33vh"}
                disabled={session.readOnly}
                {...(slashOpen && controls
                  ? {
                      role: "combobox" as const,
                      "aria-autocomplete": "list" as const,
                      "aria-expanded": true,
                      "aria-controls": `${hintId}-cmds`,
                      "aria-activedescendant": shown.length
                        ? `${hintId}-cmds-${active}`
                        : undefined,
                    }
                  : {})}
                aria-describedby={sendReason ? `${hintId}-reason` : undefined}
                placeholder={placeholder}
                onChange={(e) => {
                  if (dictation.listening) dictation.abort();
                  historyIndex.current = null;
                  setDraft(e.target.value);
                  if (!e.target.value.startsWith("/")) setSlashDismissed(false);
                }}
                onFocus={() => {
                  setFocused(true);
                  vim.onFocus();
                }}
                onBlur={() => setFocused(false)}
                onPaste={(e) => {
                  const files = [...e.clipboardData.files].filter((f) =>
                    f.type.startsWith("image/"),
                  );
                  if (files.length) {
                    e.preventDefault();
                    void addFiles(files);
                  }
                }}
                enterKeyHint={mobile ? "enter" : "send"}
                onKeyDown={(e) => {
                  if (handleKeymapKey(e)) return;
                  if (vim.mode && vim.mode !== "insert" && vim.handleKeyDown(e)) return;
                  const delta =
                    e.key === "ArrowDown" ||
                    e.key === "ArrowUp" ||
                    (usePrefs.getState().vimNavigation && !e.nativeEvent.isComposing)
                      ? paletteNavigationDelta(e)
                      : 0;
                  if (completing) {
                    const n = completions.items.length;
                    if (delta) {
                      e.preventDefault();
                      e.stopPropagation();
                      setActive((a) => (a + delta + n) % n);
                      return;
                    }
                    if (
                      e.key === "Tab" ||
                      (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing)
                    ) {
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
                    if (
                      e.key === "Tab" ||
                      (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing)
                    ) {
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
                  if (
                    !mobile &&
                    !completing &&
                    !slashOpen &&
                    e.key === "Tab" &&
                    !e.shiftKey &&
                    showSuggestion
                  ) {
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
                }}
              />
            </div>

            <div
              data-testid="composer-buttons"
              className="flex min-w-0 items-center justify-between gap-2 px-1.5 pb-1.5 short:shrink-0 short:py-0.5 short:pl-0"
            >
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  void addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <input
                ref={cameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                hidden
                onChange={(e) => {
                  void addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <div className="flex min-w-0 items-center gap-1">
                {vim.mode && focused && (
                  <span
                    className={cn(
                      "rounded-md px-1.5 py-0.5 text-caption leading-4 font-semibold tracking-wide uppercase",
                      VIM_MODE[vim.mode].pill,
                    )}
                    aria-live="polite"
                    data-testid="vim-mode"
                  >
                    <span className="sr-only">Vim mode: </span>
                    {VIM_MODE[vim.mode].label}
                  </span>
                )}
                <Menu
                  side="top"
                  align="start"
                  label="Add"
                  items={addItems}
                  trigger={(p) => (
                    <IconButton
                      {...p}
                      size="sm"
                      label="Add"
                      icon={<Plus className="size-4" />}
                      className="rounded-full"
                      disabled={session.readOnly}
                    />
                  )}
                />
                {mobile && !session.readOnly && (
                  <IconButton
                    size="sm"
                    label="Commands"
                    icon={<Slash className="size-4" />}
                    className="rounded-full"
                    onClick={openCommands}
                  />
                )}
                {dictation.supported &&
                  (dictation.listening ? (
                    <button
                      type="button"
                      aria-label="Stop dictation"
                      aria-pressed
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={dictation.stop}
                      className="tap inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-danger-soft px-2.5 text-xs font-medium text-danger"
                    >
                      <span aria-hidden className="pifi-wave flex h-3.5 items-center gap-0.5">
                        <i className="h-1.5" />
                        <i className="h-3.5" />
                        <i className="h-2" />
                        <i className="h-3" />
                      </span>
                      <span className="tabular-nums">
                        {formatDuration(
                          Math.max(0, dictationNow - (dictation.startedAt ?? dictationNow)),
                        )}
                      </span>
                      <span>Done</span>
                    </button>
                  ) : (
                    <IconButton
                      size="sm"
                      label="Dictate"
                      icon={<Mic className="size-4" />}
                      className="rounded-full"
                      disabled={session.readOnly}
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={startDictation}
                    />
                  ))}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {running &&
                  hasContent &&
                  modes.steer &&
                  modes.followUp &&
                  !session.readOnly &&
                  !block && (
                    <button
                      type="button"
                      data-testid="steer-queue-toggle"
                      aria-label={
                        primaryMode === "steer"
                          ? "Send mode: Steer. Switch to Queue"
                          : "Send mode: Queue. Switch to Steer"
                      }
                      title={
                        primaryMode === "steer"
                          ? "Steering now — tap to switch to Queue"
                          : "Queueing for later — tap to switch to Steer"
                      }
                      onClick={() =>
                        setSendModeOverride(primaryMode === "steer" ? "queue" : "steer")
                      }
                      className={cn(
                        "tap inline-flex h-7 shrink-0 items-center rounded-full px-2 text-xs font-medium transition-colors hover:bg-surface-2",
                        primaryMode === "steer" ? "text-accent" : "text-muted hover:text-text",
                      )}
                    >
                      {primaryMode === "steer" ? "Steer" : "Queue"}
                    </button>
                  )}
                {running && hasContent && stop?.can && (
                  <IconButton
                    size="sm"
                    label="Stop"
                    disabled={stop.busy}
                    onClick={stop.request}
                    icon={<Square className="size-3.5 fill-current" />}
                  />
                )}
                {showStop && stop ? (
                  <button
                    type="button"
                    aria-label="Stop"
                    title="Stop"
                    disabled={stop.busy}
                    onClick={stop.request}
                    className={cn(
                      ROUND,
                      "border border-border-strong bg-surface-2 text-text hover:bg-border",
                    )}
                  >
                    <Square aria-hidden className="size-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="send"
                    aria-label={SEND_LABEL[primaryMode ?? "prompt"]}
                    title={sendTitle}
                    aria-busy={busy !== null || undefined}
                    disabled={
                      !!block || noText || !!commandProblem || !primaryMode || busy !== null
                    }
                    onClick={() => primaryMode && void send(primaryMode)}
                    {...(primaryMode
                      ? tapToSend(
                          primaryMode,
                          !block && !noText && !commandProblem && busy === null,
                        )
                      : {})}
                    className={cn(ROUND, "bg-accent text-accent-fg hover:bg-accent-hover")}
                  >
                    {busy !== null ? (
                      <Spinner className="size-4" />
                    ) : (
                      <ArrowUp aria-hidden className="size-4" />
                    )}
                  </button>
                )}
              </div>
            </div>
            {integrated && desktopFooter}
          </div>

          {/* Desktop always has this line: it also says which project and branch Pi works in. */}
          {(!mobile ||
            pills ||
            hasMcp(session) ||
            (controls && session.model) ||
            (!pills && modelSummary(session))) &&
            (mobile ? (
              <div
                data-testid="status-footer"
                className="pifi-scroll-x flex min-w-0 shrink-0 items-center gap-1.5 px-0.5 [mask-image:linear-gradient(to_right,black_calc(100%-20px),transparent)]"
              >
                {pills ? (
                  <div
                    data-testid="session-controls"
                    className="inline-flex shrink-0 items-center gap-1"
                  >
                    {pills}
                  </div>
                ) : (
                  modelSummary(session) && (
                    <span
                      className="shrink-0 px-1 text-xs whitespace-nowrap text-muted"
                      title="Profile, model and effort come from the session's Pi profile (Settings › Profiles). They apply when a session starts."
                    >
                      {modelSummary(session)}
                    </span>
                  )
                )}
                {controls && session.model && (
                  <span className="shrink-0">
                    <ContextRing session={session} enabled={controls} mobile showPercent />
                  </span>
                )}
                <McpChip ctx={ctx} />
                <PlaceChips ctx={ctx} className="shrink-0" changed={0} />
                <span aria-hidden className="w-4 shrink-0" />
              </div>
            ) : (
              !integrated && desktopFooter
            ))}
          {dictation.listening && (
            <span className="sr-only" role="status">
              Listening
            </span>
          )}
          {sendReason && !block && (
            <p id={`${hintId}-reason`} className="text-xs text-muted">
              {sendReason}
            </p>
          )}
          {block && (
            <p id={`${hintId}-reason`} className="sr-only">
              Sending is unavailable: {block.reason}
            </p>
          )}
        </div>
      </div>

      <AdapterCommandDialog
        request={adapterRequest}
        activeSessionId={session.id}
        onClose={() => setAdapterRequest(null)}
        onSuccess={(request) => {
          if (textRef.current?.value === request.draft) clearDraft();
        }}
      />
      <CommandSurface open={commandSheet} onClose={() => setCommandSheet(false)} title="Commands">
        {controls ? (
          <SlashPicker
            id={`${hintId}-sheet-cmds`}
            entries={entries}
            active={-1}
            status={
              cmdLoading && commands.length === 0
                ? "Loading Pi's commands…"
                : cmdError
                  ? `Pi's commands could not be loaded: ${errorMessage(cmdError)}`
                  : null
            }
            onPick={(e) => {
              setDraft(
                draft.trim() === "" || draft.startsWith("/")
                  ? `/${e.name} `
                  : `/${e.name} ${draft}`,
              );
              setCommandSheet(false);
              requestAnimationFrame(() => textRef.current?.focus());
            }}
          />
        ) : (
          <SlashHint />
        )}
        {draft.trim() === "" && (
          <div className="mt-3">
            <Button
              block
              variant="primary"
              onClick={() => {
                setDraft("/");
                setCommandSheet(false);
                requestAnimationFrame(() => textRef.current?.focus());
              }}
            >
              Start a command
            </Button>
          </div>
        )}
      </CommandSurface>
      <TreeDialog
        session={session}
        mode={dialogKind === "fork" ? "fork" : "tree"}
        open={dialogKind === "tree" || dialogKind === "fork"}
        mobile={mobile}
        onClose={() => setDialogKind(null)}
        onPick={(id) => void pickBranch(id)}
      />
      <ResumeDialog
        session={session}
        open={dialogKind === "resume"}
        mobile={mobile}
        onClose={() => setDialogKind(null)}
        onOpen={(id) => {
          setDialogKind(null);
          openSession(id);
        }}
      />
      <ProviderSignInDialog
        hostId={session.hostId}
        hostName={ctx.hostName}
        providerId={login?.provider ?? null}
        open={login !== null}
        onClose={() => setLogin(null)}
      />
      <SessionInfoDialog
        session={session}
        hostLabel={`${ctx.hostName} (${ctx.link})`}
        open={dialogKind === "info"}
        onClose={() => setDialogKind(null)}
      />
      <CommandViewDrawer
        view={view}
        open={!!view}
        busy={viewBusy}
        mobile={mobile}
        onClose={() => setView(null)}
        onRun={(c) => void runViewCommand(c)}
      />
    </section>
  );
}

function SlashHint({ onClose, className }: { onClose?: () => void; className?: string }) {
  return (
    <div role="note" aria-label="Slash commands" className={className}>
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 text-sm">
          Text starting with <code className="font-mono">/</code> is sent to Pi as a command
          (extension commands and prompt templates). PiFi does not list Pi&apos;s commands; type the
          command name.
        </p>
        {onClose && (
          <IconButton
            size="sm"
            label="Close command hint"
            icon={<X className="size-3.5" />}
            onClick={onClose}
          />
        )}
      </div>
    </div>
  );
}

const PLACE_PILL =
  "tap inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold text-muted transition-colors hover:bg-surface-2 hover:text-text";

/**
 * Where Pi works: the project and the branch, under the conversation where a terminal shows
 * them. They are controls like the model beside them: the project opens its files, the branch
 * its changes.
 */
function PlaceChips({
  ctx,
  className,
  changed,
}: {
  ctx: SessionContext;
  className?: string;
  /** Uncommitted files at the last refresh, shown beside the branch (a phone has it in its header). */
  changed: number;
}) {
  const { project, workspace } = ctx;
  const { openInspector } = useCodeContext();
  // Without a workspace there is no branch: the folder name is not one (Ask PiFi works in a plain
  // directory).
  const branch = workspace ? workspaceLabel(workspace) : null;
  return (
    <span data-testid="session-place" className={cn("inline-flex min-w-0 items-center", className)}>
      {project && (
        <button
          type="button"
          aria-label={`Project: ${project.name}. Open files`}
          title={`Project: ${project.name}`}
          onClick={() => openInspector?.("files")}
          className={PLACE_PILL}
        >
          <FolderGit2 aria-hidden className="size-3.5 shrink-0" />
          <span className="max-w-40 truncate text-text">{project.name}</span>
        </button>
      )}
      {branch && (
        <button
          type="button"
          aria-label={`Branch: ${branch}. Open changes`}
          title={`Branch: ${branch}`}
          onClick={() => openInspector?.("changes")}
          className={PLACE_PILL}
        >
          <GitBranch aria-hidden className="size-3.5 shrink-0" />
          <span className="max-w-56 truncate font-mono text-text">{branch}</span>
        </button>
      )}
      {changed > 0 && (
        <button
          type="button"
          data-testid="changes-pill"
          aria-label={`${changed} changed ${changed === 1 ? "file" : "files"}. Open changes`}
          title={`${changed} changed ${changed === 1 ? "file" : "files"}`}
          onClick={() => openInspector?.("changes")}
          className={PLACE_PILL}
        >
          <FileDiff aria-hidden className="size-3.5 shrink-0" />
          <span className="text-text tabular-nums">{changed}</span>
        </button>
      )}
    </span>
  );
}
