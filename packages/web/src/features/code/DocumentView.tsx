import type { MediaRef } from "@pifi/protocol";
import {
  Columns2,
  FileDiff,
  FolderTree,
  Maximize2,
  MessageSquare,
  Minimize2,
  PanelBottomClose,
  SquareTerminal,
  X,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useState } from "react";
import { IconButton } from "../../components/ui/IconButton";
import { ImageViewer } from "../../components/ui/ImageViewer";
import { hasKeyboardLayer } from "../../components/ui/keyboardLayers";
import { sessionRuntimeStatus } from "../../components/ui/StatusChip";
import { StatusDot } from "../../components/ui/StatusGlyph";
import { HostUnavailable, UnsupportedCapability } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { usePrefs } from "../../prefs";
import { horizontalNavigationDelta } from "../palette/shortcuts";
import type { WorkspaceDiff } from "./Changes";
import { scopeLabel } from "./commits";
import { DiffDocument } from "./DiffDocument";
import {
  docLabels,
  type OpenDoc,
  scopeHint,
  useDocuments,
  useMaximized,
  useSessionDocuments,
} from "./documents";
import { FileDocument } from "./FileDocument";
import { hasUnsavedFailure, useDrafts } from "./fileDrafts";
import { iconFor } from "./fileMeta";
import type { SessionContext } from "./hooks";
import { mediaUrl } from "./media";
import { editorKey, useOpenEditors } from "./useFileEdit";

function editable(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
  );
}

/**
 * The strip over the open files and diffs. Embedded (in the conversation's place) it leads with
 * the chat (or terminal) tab; beside the conversation, that tab returns to the chat, which is in
 * view already, and the strip offers Focus document and Document in main pane.
 */
export function DocumentTabs({
  ctx,
  chat,
  placement = "embedded",
  focusDocument,
  onFocusDocument,
}: {
  ctx: SessionContext;
  chat: "chat" | "terminal";
  /** `panel`: a phone's Files panel, where the first tab is the list the files came from. */
  placement?: "embedded" | "beside" | "panel";
  /** The inspector under the document is hidden (beside only). */
  focusDocument?: boolean;
  onFocusDocument?: (v: boolean) => void;
}) {
  const sessionId = ctx.session.id;
  const beside = placement === "beside";
  const { docs, active } = useSessionDocuments(sessionId);
  const maximized = useMaximized(sessionId);
  const inMain = useDocuments((s) => !!s.inMain[sessionId]);
  const setInMain = useDocuments((s) => s.setInMain);
  const activate = useDocuments((s) => s.activate);
  const close = useDocuments((s) => s.close);
  const pin = useDocuments((s) => s.pin);
  const setMaximized = useDocuments((s) => s.setMaximized);
  const labels = useMemo(() => docLabels(docs), [docs]);
  const ws = ctx.workspace;
  const drafts = useDrafts(ws?.hostId ?? "", ws?.id ?? "");
  const unsaved = (d: OpenDoc) =>
    d.ref.kind === "file" &&
    !!ws &&
    (drafts.some((f) => f.path === d.ref.path) ||
      hasUnsavedFailure({ hostId: ws.hostId, workspaceId: ws.id, path: d.ref.path }));
  const ids: (string | null)[] = [null, ...docs.map((d) => d.id)];

  // The tab shown stays in view when the strip scrolls.
  useEffect(() => {
    document
      .querySelector<HTMLElement>(`[data-doc-tab="${CSS.escape(active ?? "")}"]`)
      ?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [active]);

  const move = (to: string | null) => {
    activate(sessionId, to);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-doc-tab="${CSS.escape(to ?? "")}"]`)?.focus(),
    );
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const vim =
      usePrefs.getState().vimNavigation &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing;
    const delta = horizontalNavigationDelta(e.key, vim);
    const at = ids.indexOf(active);
    let next: string | null | undefined;
    if (delta) next = ids[(at + delta + ids.length) % ids.length];
    else if (e.key === "Home") next = ids[0];
    else if (e.key === "End") next = ids[ids.length - 1];
    else return;
    e.preventDefault();
    e.stopPropagation();
    move(next ?? null);
  };

  const panel = placement === "panel";
  const ChatIcon = panel ? FolderTree : chat === "terminal" ? SquareTerminal : MessageSquare;
  const chatName = panel ? "Files" : chat === "terminal" ? "Terminal" : "Chat";
  return (
    <div className="flex h-9 shrink-0 border-b border-border bg-surface">
      <div
        role="tablist"
        aria-label="Open files"
        onKeyDown={onKeyDown}
        className="flex min-w-0 flex-1 items-stretch overflow-x-auto overflow-y-hidden [scrollbar-width:none]"
      >
        <div
          role="presentation"
          className={cn(
            "relative flex shrink-0 items-center border-r border-border",
            active === null ? "bg-bg text-text" : "text-muted hover:bg-surface-2 hover:text-text",
          )}
        >
          {active === null && (
            <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-accent" />
          )}
          <button
            type="button"
            role="tab"
            data-doc-tab=""
            aria-selected={active === null}
            aria-label={chatName}
            tabIndex={active === null ? 0 : -1}
            onClick={() => {
              activate(sessionId, null);
              // Beside, the chat is in view already: the tab hands it the focus.
              if (beside)
                requestAnimationFrame(() =>
                  document.querySelector<HTMLElement>('[data-testid="composer"] textarea')?.focus(),
                );
            }}
            className="flex h-full items-center gap-1.5 px-3 text-sm"
          >
            <ChatIcon aria-hidden className="size-4" />
            <span aria-hidden>{chatName}</span>
            {!panel && (
              <span aria-hidden>
                <StatusDot status={sessionRuntimeStatus(ctx.session)} />
              </span>
            )}
          </button>
        </div>
        {docs.map((d) => {
          const selected = d.id === active;
          const label = labels.get(d.id)!;
          const diff = d.ref.kind === "diff";
          const Icon = diff ? FileDiff : iconFor(label.name);
          const hint = [label.hint, d.ref.kind === "diff" ? scopeHint(d.ref.scope) : null]
            .filter(Boolean)
            .join(" · ");
          return (
            <div
              key={d.id}
              role="presentation"
              className={cn(
                "group relative flex max-w-56 min-w-0 shrink-0 items-center border-r border-border",
                selected ? "bg-bg text-text" : "text-muted hover:bg-surface-2 hover:text-text",
              )}
            >
              {selected && (
                <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-accent" />
              )}
              <button
                type="button"
                role="tab"
                data-doc-tab={d.id}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                title={
                  d.ref.kind === "diff"
                    ? `${d.ref.path} · ${scopeLabel(d.ref.scope, null) || "All changes"}`
                    : d.ref.path
                }
                onClick={() => activate(sessionId, d.id)}
                onDoubleClick={() => pin(sessionId, d.id)}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    close(sessionId, d.id);
                  }
                }}
                onKeyDown={(e) => {
                  if ((e.key === "Delete" || e.key === "Backspace") && !editable(e.target)) {
                    e.preventDefault();
                    close(sessionId, d.id);
                  }
                }}
                className="flex h-full min-w-0 items-center gap-1.5 pr-1 pl-3 text-sm"
              >
                <Icon
                  aria-hidden
                  className={cn("size-4 shrink-0", diff ? "text-warning" : "text-muted")}
                />
                <span className={cn("truncate", !d.pinned && "italic")}>{label.name}</span>
                {diff && <span className="sr-only"> (changes)</span>}
                {unsaved(d) && (
                  <span title="Unsaved draft" className="size-1.5 shrink-0 rounded-full bg-warning">
                    <span className="sr-only"> (unsaved draft)</span>
                  </span>
                )}
                {hint && <span className="shrink-0 text-xs text-subtle">{hint}</span>}
              </button>
              <button
                type="button"
                tabIndex={-1}
                aria-label={`Close ${label.name}${diff ? " (changes)" : ""}`}
                title="Close (Alt+W)"
                onClick={() => close(sessionId, d.id)}
                className={cn(
                  "mr-1.5 flex size-5 shrink-0 items-center justify-center rounded text-muted hover:bg-surface-3 hover:text-text",
                  !selected && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                )}
              >
                <X aria-hidden className="size-3.5" />
              </button>
            </div>
          );
        })}
      </div>
      {active !== null && beside && onFocusDocument && (
        <IconButton
          size="sm"
          label="Focus document"
          aria-pressed={!!focusDocument}
          className="ml-1 self-center"
          icon={<PanelBottomClose className="size-4" />}
          onClick={() => onFocusDocument(!focusDocument)}
        />
      )}
      {active !== null && !panel && (beside || inMain) && (
        <IconButton
          size="sm"
          label={beside ? "Document in main pane" : "Show beside the chat"}
          aria-pressed={inMain}
          className="ml-1 self-center"
          icon={<Columns2 className="size-4" />}
          onClick={() => setInMain(sessionId, !inMain)}
        />
      )}
      {active !== null && !panel && (
        <IconButton
          size="sm"
          label={maximized ? "Restore panes" : "Maximize viewer"}
          aria-pressed={maximized}
          className="mx-1 self-center"
          icon={maximized ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          onClick={() => setMaximized(sessionId, !maximized)}
        />
      )}
    </div>
  );
}

/** The center pane's viewer: every open file and diff, the shown one visible. */
export function DocumentView({
  ctx,
  diff,
  hidden,
}: {
  ctx: SessionContext;
  diff: WorkspaceDiff;
  hidden: boolean;
}) {
  const { docs, active } = useSessionDocuments(ctx.session.id);
  const activate = useDocuments((s) => s.activate);
  const pin = useDocuments((s) => s.pin);
  const editors = useOpenEditors((s) => s.keys);
  const ws = ctx.workspace;
  /** Being edited: what was typed stays in view whatever happens to the host. */
  const edited = (path: string) =>
    !!ws && editorKey({ hostId: ws.hostId, workspaceId: ws.id, path }) in editors;

  const gate: React.ReactNode = !ctx.workspace ? (
    <div className="p-4">
      <UnsupportedCapability
        capability="Files and changes"
        reason={`This session is not linked to a PiFi workspace (it runs in ${ctx.session.cwd}).`}
      />
    </div>
  ) : ctx.link !== "connected" ? (
    <div className="p-4">
      <HostUnavailable
        compact
        hostName={ctx.hostName}
        connectivity={ctx.link === "reconnecting" ? "reconnecting" : "unreachable"}
        lastSeenAt={ctx.host?.lastSeenAt}
        detail="Files and changes are read from the host; they load when it reconnects."
      />
    </div>
  ) : null;
  // Images come from the coordinator, so they show whatever the workspace or host is doing.
  const content = docs.map((d) => (
    <div
      key={d.id}
      hidden={d.id !== active}
      className={cn("min-h-0 min-w-0 flex-1 flex-col", d.id === active ? "flex" : "hidden")}
    >
      {d.ref.kind === "media" ? (
        <MediaDocument sessionId={ctx.session.id} media={d.ref.media} name={d.ref.path} />
      ) : (
        ((d.ref.kind === "file" && edited(d.ref.path) ? null : gate) ??
        (d.ref.kind === "file" ? (
          <FileDocument
            ctx={ctx}
            diff={diff}
            path={d.ref.path}
            target={d.reveal}
            onPin={() => pin(ctx.session.id, d.id)}
          />
        ) : (
          <DiffDocument
            ctx={ctx}
            shared={diff}
            docId={d.id}
            path={d.ref.path}
            scope={d.ref.scope}
          />
        )))
      )}
    </div>
  ));

  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled region around the open document
    <div
      role="region"
      aria-label="Viewer"
      data-testid="document-view"
      data-keyboard-pane
      tabIndex={-1}
      hidden={hidden}
      onKeyDown={(e) => {
        if (
          e.key !== "Escape" ||
          e.defaultPrevented ||
          hasKeyboardLayer() ||
          !e.currentTarget.contains(e.target as Node) ||
          editable(e.target)
        ) {
          return;
        }
        e.preventDefault();
        activate(ctx.session.id, null);
      }}
      className={cn(
        "min-h-0 min-w-0 flex-1 flex-col bg-bg outline-none",
        hidden ? "hidden" : "flex",
      )}
    >
      {content}
    </div>
  );
}

function MediaDocument({
  sessionId,
  media,
  name,
}: {
  sessionId: string;
  media: MediaRef;
  name: string;
}) {
  const [retry, setRetry] = useState(0);
  return (
    <ImageViewer
      className="min-h-0 flex-1"
      src={mediaUrl(sessionId, media.sha256, retry)}
      alt={name}
      width={media.width}
      height={media.height}
      mimeType={media.mimeType}
      downloadName={name}
      onRetry={() => setRetry((n) => n + 1)}
    />
  );
}
