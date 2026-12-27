import {
  ArrowUp,
  Camera,
  Copy,
  ImagePlus,
  Mic,
  Paperclip,
  Slash,
  Sparkles,
  Square,
  SquareTerminal,
  Terminal,
  X,
} from "lucide-react";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { Menu, type MenuItem } from "../../components/ui/Menu";
import { Dialog, Sheet } from "../../components/ui/Overlay";
import { Spinner } from "../../components/ui/Spinner";
import { TextArea } from "../../components/ui/TextArea";
import { TextLink } from "../../components/ui/TextLink";
import { cn } from "../../lib/cn";
import { formatDuration } from "../../lib/time";
import { errorMessage } from "../../sync/api";
import { ProviderSignInDialog } from "../settings/ProviderSignIn";
import { AdapterCommandDialog } from "./AdapterCommandDialog";
import { ComposerActivity } from "./AdapterSlots";
import { CommandViewDrawer } from "./CommandViewDrawer";
import { ImageEditor } from "./ImageEditor";
import { hasMcp, McpChip } from "./Mcp";
import { modelSummary } from "./model";
import { ContextRing, EffortControl, MobileModelEffortControl, ModelControl } from "./PiControls";
import { ResumeDialog, TreeDialog } from "./SessionCommandDialogs";
import { SessionInfoDialog } from "./SessionInfoDialog";
import { SlashCompletions, SlashPicker } from "./SlashPicker";
import { type ComposerProps, useComposerController } from "./useComposerController";

export type { ComposerProps } from "./useComposerController";

const SEND_LABEL = { prompt: "Send", followUp: "Queue message", steer: "Steer" } as const;
const ROUND =
  "tap inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-full transition-colors disabled:pointer-events-none disabled:opacity-55";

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
 * One card: attachments, the text and one Send button. Desktop: Enter sends, Shift+Enter is a
 * newline (configurable). Mobile: Return is a newline and Send is explicit. While Pi works, the
 * card names what Send does (Steer or Queue) and Stop is its own button. When nothing can be
 * sent, a line says why and offers what can be done. Behaviour is in `useComposerController`.
 */
export function Composer(props: ComposerProps) {
  const { ctx, replyNotes, mobile, className, stop, onReviewTerminal } = props;
  const { session } = ctx;
  const c = useComposerController(props);
  const {
    hintId,
    textRef,
    dictation,
    vim,
    notice,
    running,
    modes,
    primaryMode,
    shellOffer,
    promptOffer,
    controls,
    completing,
    completions,
    slashOpen,
    shown,
    active,
  } = c;
  const readOnly = session.readOnly;
  const CommandSurface = mobile ? Sheet : Dialog;

  const pills =
    controls && session.model ? (
      mobile ? (
        <MobileModelEffortControl
          session={session}
          enabled={controls}
          open={c.modelPickerOpen}
          onOpenChange={c.setModelPickerOpen}
        />
      ) : (
        <>
          <ModelControl
            session={session}
            enabled={controls}
            mobile={false}
            open={c.modelPickerOpen}
            onOpenChange={c.setModelPickerOpen}
          />
          <EffortControl session={session} enabled={controls} mobile={false} />
        </>
      )
    ) : null;
  const summary = modelSummary(session);
  const hasSettings = !!pills || !!summary || hasMcp(session);

  const addItems: MenuItem[] = [
    {
      id: "images",
      label: mobile ? "Photos" : "Images",
      hint: "Up to 10 MB each",
      icon: <ImagePlus className="size-4" />,
      onSelect: () => c.fileRef.current?.click(),
    },
    ...(mobile
      ? [
          {
            id: "camera",
            label: "Take photo",
            icon: <Camera className="size-4" />,
            onSelect: () => c.cameraRef.current?.click(),
          },
        ]
      : []),
    ...(dictation.supported && !dictation.listening
      ? [
          {
            id: "dictate",
            label: "Dictate",
            icon: <Mic className="size-4" />,
            onSelect: c.startDictation,
          },
        ]
      : []),
    {
      id: "commands",
      label: "Commands",
      icon: <Slash className="size-4" />,
      onSelect: c.openCommands,
    },
    ...c.actionPanels.flatMap((panel): MenuItem[] => {
      const a = panel.node?.t === "actions" ? panel.node.actions[0] : undefined;
      if (!a || !c.canAct) return [];
      return [
        {
          id: `adapter:${panel.adapterId}:${panel.contribution?.id}`,
          label: panel.title,
          disabled: a.disabled === true || (a.takeDraft === true && props.draft.trim() === ""),
          onSelect: () =>
            void c.actionRunner.run(panel, a.id, {
              ...(a.insert !== undefined ? { insert: a.insert } : {}),
              ...(a.takeDraft !== undefined ? { takeDraft: a.takeDraft } : {}),
              ...(a.openPanel !== undefined ? { openPanel: a.openPanel } : {}),
            }),
        },
      ];
    }),
  ];

  // Running without a queue: the reason shows instead of a button that cannot work.
  const showSend = !notice && !(running && !primaryMode);
  const showModes = !notice && running && (modes.steer || modes.followUp);
  const placeholder = !running
    ? "Message Pi… (/ for commands)"
    : primaryMode === "followUp"
      ? "Queue a message for when Pi finishes…"
      : primaryMode === "steer"
        ? "Steer Pi now…"
        : "Pi is working…";
  const sendTitle = !running
    ? c.sendWithEnter
      ? "Send (Enter)"
      : "Send (Ctrl+Enter)"
    : `${SEND_LABEL[primaryMode ?? "prompt"]}${
        c.plan.alternate && !mobile
          ? ` · ${c.sendWithEnter ? "Cmd/Ctrl+Enter" : "Cmd/Ctrl+Shift+Enter"} ${
              c.plan.alternate === "steer" ? "steers now" : "queues it"
            }`
          : ""
      }`;
  const stopButton = running && stop?.can && (
    <button
      type="button"
      aria-label="Stop"
      title="Stop"
      disabled={stop.busy}
      onClick={stop.request}
      className={cn(ROUND, "border border-border-strong bg-surface-2 text-text hover:bg-border")}
    >
      <Square aria-hidden className="size-3.5 fill-current" />
    </button>
  );

  return (
    <section
      data-testid="composer"
      aria-label="Composer"
      className={cn(
        // The conversation fades out under the top edge; everything on the composer stays on a
        // solid ground, so neither it nor the text behind is hard to read.
        "shrink-0 px-[var(--reading-gutter)] pt-4 [background:linear-gradient(to_bottom,transparent,var(--pifi-bg)_14px)] phone:px-3 short:pt-2",
        mobile ? "safe-pb-2" : "pb-2.5 short:pb-1.5",
        className,
      )}
    >
      <div className="pifi-reading flex flex-col gap-2">
        <ComposerActivity
          ctx={ctx}
          open={c.activityOpen || c.modelPickerOpen}
          onOpenChange={(open) => {
            c.setActivityOpen(open);
            if (!open) c.setModelPickerOpen(false);
          }}
          hidden={c.tuck}
          settings={
            hasSettings ? (
              <>
                {pills ? (
                  <div
                    data-testid="session-controls"
                    className="inline-flex max-w-full min-w-0 items-center gap-1"
                  >
                    {pills}
                  </div>
                ) : (
                  summary && (
                    <span
                      className="min-w-0 truncate px-1 text-xs text-muted"
                      title="Profile, model and effort come from the session's Pi profile (Settings › Profiles). They apply when a session starts."
                    >
                      {summary}
                    </span>
                  )
                )}
                {controls && session.model && (
                  <ContextRing session={session} enabled={controls} mobile={mobile} showPercent />
                )}
                <McpChip ctx={ctx} />
              </>
            ) : null
          }
        />

        {c.queue.length > 0 && (
          <div className="flex min-w-0 shrink-0 flex-col gap-1">
            <ul
              aria-label="Queued messages"
              data-testid="queued-messages"
              className="flex min-w-0 flex-col gap-1"
            >
              {(c.queueOpen ? c.queue : c.queue.slice(0, 3)).map((q, i) => (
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
              {c.queue.length > 3 && (
                <TextLink size="xs" onClick={() => c.setQueueOpen((v) => !v)}>
                  {c.queueOpen ? "Show fewer" : `Show ${c.queue.length - 3} more`}
                </TextLink>
              )}
              {ctx.host?.capabilities?.queueEdit === true && c.canAct && (
                <TextLink size="xs" onClick={() => void c.editQueue()}>
                  Edit queue
                </TextLink>
              )}
            </div>
          </div>
        )}

        {shellOffer?.command && (
          <section
            aria-label="Suggested command"
            data-testid="suggestion-command"
            className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-surface p-3"
          >
            <p className="flex min-w-0 items-center gap-2 text-xs text-muted">
              <Terminal aria-hidden className="size-3.5 shrink-0 text-accent" />
              <span className="min-w-0 truncate">Suggested command for {ctx.hostName}</span>
            </p>
            <pre className="max-h-40 overflow-y-auto rounded-md bg-surface-2 px-2.5 py-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
              {shellOffer.command}
            </pre>
            <div className="flex flex-wrap items-center gap-2">
              {c.canReview && (
                <Button
                  size="sm"
                  variant="primary"
                  icon={<SquareTerminal className="size-4" />}
                  onClick={onReviewTerminal}
                >
                  Review command
                </Button>
              )}
              <Button size="sm" icon={<Copy className="size-4" />} onClick={c.copyOffer}>
                Copy
              </Button>
              <Button size="sm" variant="ghost" onClick={c.dismissSuggestion}>
                Dismiss
              </Button>
            </div>
          </section>
        )}

        {!readOnly && (
          <div
            data-testid="composer-card"
            className={cn(
              "flex min-w-0 shrink-0 flex-col rounded-xl border border-border bg-surface transition-colors focus-within:ring-2",
              vim.mode
                ? VIM_MODE[vim.mode].frame
                : "focus-within:border-accent/70 focus-within:ring-accent/15",
            )}
          >
            {c.attachments.map((a) =>
              a.id === c.editing ? (
                <ImageEditor
                  key={a.id}
                  attachment={a}
                  open
                  mobile={mobile}
                  onClose={() => c.setEditing(null)}
                  onDone={(next) => {
                    c.replaceAttachment(a.id, next);
                    c.setEditing(null);
                  }}
                />
              ) : null,
            )}
            {promptOffer && (
              <div className="flex min-w-0 items-center gap-1.5 rounded-t-xl border-b border-border/60 bg-surface-2/45 px-2.5 py-1.5">
                <button
                  type="button"
                  data-testid="suggestion-chip"
                  title={promptOffer.text}
                  onClick={c.acceptSuggestion}
                  className="tap flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1 py-0.5 text-left text-xs text-text transition-colors hover:bg-surface-2"
                >
                  {promptOffer.kind === "command" ? (
                    <Terminal aria-hidden className="size-3.5 shrink-0 text-accent" />
                  ) : (
                    <Sparkles aria-hidden className="size-3.5 shrink-0 text-accent" />
                  )}
                  <span className="sr-only">Use suggested message: </span>
                  <span
                    className={cn(
                      "min-w-0 flex-1 line-clamp-2",
                      promptOffer.kind === "command" && "font-mono",
                    )}
                  >
                    {promptOffer.text}
                  </span>
                  {!mobile && (
                    <kbd className="hidden shrink-0 rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-caption text-muted md:inline-flex">
                      Tab
                    </kbd>
                  )}
                </button>
                {c.canQuickSendSuggestion && (
                  <IconButton
                    size="sm"
                    label="Send suggested message"
                    icon={<ArrowUp className="size-3.5" />}
                    className="shrink-0 rounded-full text-accent hover:bg-accent-soft"
                    onClick={c.sendSuggestion}
                  />
                )}
                <IconButton
                  size="sm"
                  label="Dismiss suggestion"
                  icon={<X className="size-3.5" />}
                  className="shrink-0 rounded-full"
                  onClick={c.dismissSuggestion}
                />
              </div>
            )}
            {(c.hasNotes || c.attachments.length > 0) && (
              <div className="flex min-w-0 flex-col gap-2 px-3 pt-2.5">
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
                {c.attachments.length > 0 && (
                  <ul aria-label="Attachments" className="flex flex-wrap gap-2">
                    {c.attachments.map((a) => (
                      <li
                        key={a.id}
                        className="relative flex items-center gap-2 rounded-md border border-border bg-surface-2 py-1 pr-1 pl-1"
                      >
                        <button
                          type="button"
                          aria-label={`Mark up ${a.name}`}
                          className="tap rounded"
                          onClick={() => c.setEditing(a.id)}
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
                          onClick={() => c.removeAttachment(a.id)}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {showModes && (
              <fieldset
                aria-label="While Pi works"
                data-testid="steer-queue-toggle"
                className="m-0 flex min-w-0 items-center gap-1 border-0 px-2.5 pt-2 pb-0"
              >
                {(
                  [
                    ["steer", "Steer", modes.steer],
                    ["queue", "Queue", modes.followUp],
                  ] as const
                ).map(
                  ([value, label, available]) =>
                    available && (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={primaryMode === (value === "steer" ? "steer" : "followUp")}
                        onClick={() => c.setSendMode(value)}
                        className="tap inline-flex h-7 items-center rounded-full px-2.5 text-xs font-medium text-muted transition-colors hover:bg-surface-2 hover:text-text aria-pressed:bg-accent-soft aria-pressed:text-accent"
                      >
                        {label}
                      </button>
                    ),
                )}
              </fieldset>
            )}

            <div
              data-testid="composer-buttons"
              className="flex min-w-0 items-end gap-1 px-1.5 py-1"
            >
              <input
                ref={c.fileRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  void c.addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <input
                ref={c.cameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                hidden
                onChange={(e) => {
                  void c.addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <div className="mb-0.5 shrink-0">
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
                      icon={<Paperclip className="size-4" />}
                      className="rounded-full"
                    />
                  )}
                />
              </div>

              <div className="relative min-w-0 flex-1">
                {completing && (
                  <SlashCompletions
                    className="absolute bottom-full left-0 z-20 mb-1 w-full rounded-lg border border-border bg-surface p-1 shadow-pop"
                    id={`${hintId}-args`}
                    items={completions.items}
                    active={Math.min(active, completions.items.length - 1)}
                    onPick={c.applyItem}
                    onHover={c.setActive}
                  />
                )}
                {slashOpen && controls && (
                  <SlashPicker
                    className="absolute bottom-full left-0 z-20 mb-1 w-full rounded-lg border border-border bg-surface p-1 shadow-pop"
                    id={`${hintId}-cmds`}
                    entries={shown}
                    active={active}
                    onPick={c.pick}
                    onHover={c.setActive}
                    status={
                      c.cmdLoading && c.commands.length === 0
                        ? "Loading Pi's commands…"
                        : c.cmdError
                          ? `Pi's commands could not be loaded: ${errorMessage(c.cmdError)}`
                          : shown.length === 0
                            ? "No matching command; Enter sends the text to Pi"
                            : null
                    }
                  />
                )}
                {c.argHint && (
                  <p
                    data-testid="command-args-hint"
                    className="absolute bottom-full left-0 z-10 mb-1 rounded-md bg-surface px-2 py-0.5 font-mono text-xs text-muted"
                  >
                    /{c.argHint.name} {c.argHint.hint}
                  </p>
                )}
                {slashOpen && !controls && (
                  <SlashHint
                    className="absolute bottom-full left-0 z-20 mb-1 w-full rounded-lg border border-border bg-surface p-3 shadow-pop"
                    onClose={() => c.setSlashDismissed(true)}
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
                    "px-1.5 py-2 short:placeholder:truncate",
                    // A fixed-width font keeps Vim's block cursor one character wide.
                    c.vimOn && "font-mono",
                    vim.mode && vim.mode !== "insert" && "caret-transparent",
                  )}
                  value={c.shownDraft}
                  minRows={1}
                  maxHeight={c.short ? "25vh" : "33vh"}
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
                  aria-describedby={c.sendReason || notice ? `${hintId}-reason` : undefined}
                  placeholder={placeholder}
                  onChange={(e) => c.onChange(e.target.value)}
                  onFocus={() => {
                    c.setFocused(true);
                    vim.onFocus();
                  }}
                  onBlur={() => c.setFocused(false)}
                  onPaste={(e) => {
                    const files = [...e.clipboardData.files].filter((f) =>
                      f.type.startsWith("image/"),
                    );
                    if (files.length) {
                      e.preventDefault();
                      void c.addFiles(files);
                    }
                  }}
                  enterKeyHint={mobile ? "enter" : "send"}
                  onKeyDown={c.onKeyDown}
                />
              </div>

              <div className="mb-0.5 flex shrink-0 items-center gap-1.5">
                {vim.mode && c.focused && (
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
                {dictation.listening && (
                  <button
                    type="button"
                    aria-label="Stop dictation"
                    aria-pressed
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={dictation.stop}
                    className="tap inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-danger-soft px-2.5 text-xs font-medium text-danger"
                  >
                    <span aria-hidden className="pifi-wave flex h-3.5 items-center gap-0.5">
                      <i className="h-1.5" />
                      <i className="h-3.5" />
                      <i className="h-2" />
                      <i className="h-3" />
                    </span>
                    <span className="tabular-nums">
                      {formatDuration(
                        Math.max(0, c.dictationNow - (dictation.startedAt ?? c.dictationNow)),
                      )}
                    </span>
                    <span>Done</span>
                  </button>
                )}
                {stopButton}
                {showSend && (
                  <button
                    type="button"
                    data-testid="send"
                    aria-label={SEND_LABEL[primaryMode ?? "prompt"]}
                    title={sendTitle}
                    aria-busy={c.busy || undefined}
                    disabled={c.sendDisabled}
                    onClick={() => primaryMode && void c.send(primaryMode)}
                    {...(primaryMode ? c.tapToSend(primaryMode, !c.sendDisabled) : {})}
                    className={cn(
                      ROUND,
                      "bg-accent text-accent-fg hover:bg-accent-hover",
                      running && "px-3 text-xs font-semibold",
                    )}
                  >
                    {c.busy ? (
                      <Spinner className="size-4" />
                    ) : running ? (
                      primaryMode === "steer" ? (
                        "Steer"
                      ) : (
                        "Queue"
                      )
                    ) : (
                      <ArrowUp aria-hidden className="size-4" />
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {notice && (
          <div
            data-testid="composer-notice"
            role="status"
            className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs text-muted"
          >
            {notice.pending && <Spinner className="size-3.5 shrink-0" />}
            <span id={`${hintId}-reason`} className="min-w-0 [overflow-wrap:anywhere]">
              {notice.text}
            </span>
            {notice.action && (
              <Button size="sm" busy={notice.action.busy} onClick={notice.action.run}>
                {notice.action.label}
              </Button>
            )}
            {/* The card has Stop; without a card it is here. */}
            {readOnly && stopButton}
          </div>
        )}
        {dictation.listening && (
          <span className="sr-only" role="status">
            Listening
          </span>
        )}
        {c.sendReason && (
          <p id={`${hintId}-reason`} className="text-xs text-muted">
            {c.sendReason}
          </p>
        )}
      </div>

      <AdapterCommandDialog
        request={c.adapterRequest}
        activeSessionId={session.id}
        onClose={c.closeAdapterRequest}
        onSuccess={c.adapterSucceeded}
      />
      <CommandSurface
        open={c.commandSheet}
        onClose={() => c.setCommandSheet(false)}
        title="Commands"
      >
        {controls ? (
          <SlashPicker
            id={`${hintId}-sheet-cmds`}
            entries={c.entries}
            active={-1}
            status={
              c.cmdLoading && c.commands.length === 0
                ? "Loading Pi's commands…"
                : c.cmdError
                  ? `Pi's commands could not be loaded: ${errorMessage(c.cmdError)}`
                  : null
            }
            onPick={c.pickFromSheet}
          />
        ) : (
          <SlashHint />
        )}
        {props.draft.trim() === "" && (
          <div className="mt-3">
            <Button block variant="primary" onClick={c.startCommand}>
              Start a command
            </Button>
          </div>
        )}
      </CommandSurface>
      <TreeDialog
        session={session}
        mode={c.dialogKind === "fork" ? "fork" : "tree"}
        open={c.dialogKind === "tree" || c.dialogKind === "fork"}
        mobile={mobile}
        onClose={() => c.setDialogKind(null)}
        onPick={(id) => void c.pickBranch(id)}
      />
      <ResumeDialog
        session={session}
        open={c.dialogKind === "resume"}
        mobile={mobile}
        onClose={() => c.setDialogKind(null)}
        onOpen={(id) => {
          c.setDialogKind(null);
          c.openSession(id);
        }}
      />
      <ProviderSignInDialog
        hostId={session.hostId}
        hostName={ctx.hostName}
        providerId={c.login?.provider ?? null}
        open={c.login !== null}
        onClose={() => c.setLogin(null)}
      />
      <SessionInfoDialog
        session={session}
        hostLabel={`${ctx.hostName} (${ctx.link})`}
        open={c.dialogKind === "info"}
        onClose={() => c.setDialogKind(null)}
      />
      <CommandViewDrawer
        view={c.view}
        open={!!c.view}
        busy={c.viewBusy || !c.canAct}
        stale={c.viewStale}
        mobile={mobile}
        onClose={c.closeView}
        onRun={(command) => void c.runViewCommand(command)}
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
