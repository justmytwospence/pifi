import { EyeOff, Search, SearchX } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useBreakpoint } from "../../app/useBreakpoint";
import { Button } from "../../components/ui/Button";
import { ProjectAvatar } from "../../components/ui/ProjectAvatar";
import { sessionRuntimeStatus } from "../../components/ui/StatusChip";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { useFocusTrap, useScrollLock } from "../../components/ui/useFocusTrap";
import { cn } from "../../lib/cn";
import { shell } from "../../native/native";
import { useSyncStore } from "../../sync/store";
import { Hint, KBD, shortAgo } from "./parts";
import { SHARING_NOTE, usePalette } from "./registry";
import { previewText, SESSION_GROUPS, type SessionResult, sessionResults } from "./sessionPreview";
import { paletteNavigationDelta } from "./shortcuts";
import { useGlobalItems } from "./useGlobalItems";
import { usePaletteFocus } from "./usePaletteFocus";

/** The idle sessions' heading stands for them while they are folded. */
const IDLE_ROW = "idle";

/**
 * Go to a session, with what it last said or asks beside the list. Looking is free: it reads only
 * what the page already has, so nothing is opened, visited or marked read until Open.
 */
export function SessionSwitcher() {
  const open = usePalette((s) => s.open && s.mode === "sessions");
  return open ? <Switcher /> : null;
}

function where(r: SessionResult): string {
  return [r.project, r.branch, r.host].filter(Boolean).join(" · ");
}

function Switcher() {
  const setOpen = usePalette((s) => s.setOpen);
  const setSharing = usePalette((s) => s.setSharing);
  const items = useGlobalItems();
  const sessions = useSyncStore((s) => s.sessions);
  const projects = useSyncStore((s) => s.projects);
  const workspaces = useSyncStore((s) => s.workspaces);
  const hosts = useSyncStore((s) => s.hosts);
  const attention = useSyncStore((s) => s.attention);
  const interactions = useSyncStore((s) => s.interactions);
  const phone = useBreakpoint() === "mobile";
  const [query, setQuery] = useState("");
  const [idleOpen, setIdleOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const close = useCallback(() => setOpen(false), [setOpen]);
  useFocusTrap(panel, true, close, input);
  useScrollLock(true);
  const { onInputBlur } = usePaletteFocus(true, panel, input, close);

  const results = useMemo(
    () => sessionResults({ sessions, projects, workspaces, hosts, attention, interactions }, query),
    [sessions, projects, workspaces, hosts, attention, interactions, query],
  );
  const byId = useMemo(
    () => new Map(items.flatMap((i) => (i.sessionId ? [[i.sessionId, i] as const] : []))),
    [items],
  );
  const idle = results.filter((r) => r.group === "idle").length;
  const folded = !idleOpen && query.trim() === "" && idle > 0 && idle < results.length;
  const shown = folded ? results.filter((r) => r.group !== "idle") : results;
  const rows: string[] = [...shown.map((r) => r.id), ...(folded ? [IDLE_ROW] : [])];

  // The selection follows its session as the list moves; when that session goes, its place stays.
  const place = useRef(0);
  const found = selected === null ? -1 : rows.indexOf(selected);
  const index = found >= 0 ? found : Math.min(place.current, rows.length - 1);
  const current = rows[index] ?? null;
  useEffect(() => {
    place.current = Math.max(0, index);
    if (current !== selected) setSelected(current);
  }, [index, current, selected]);
  const select = (id: string) => {
    place.current = rows.indexOf(id);
    setSelected(id);
  };
  useEffect(() => {
    if (!current) return;
    list.current
      ?.querySelector<HTMLElement>(`#${CSS.escape(`${listId}-${current}`)}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [current, listId]);

  const go = (id: string | null) => {
    if (id === IDLE_ROW) {
      // The first idle session takes the heading's place.
      setIdleOpen(true);
      setSelected(null);
      return;
    }
    const item = id ? byId.get(id) : undefined;
    if (!item) return;
    setOpen(false);
    item.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const delta = paletteNavigationDelta(e);
    if (delta) {
      e.preventDefault();
      e.stopPropagation();
      const next = rows[Math.max(0, Math.min(rows.length - 1, index + delta))];
      if (next) select(next);
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(current);
    }
  };

  const now = Date.now();
  const active = shown.find((r) => r.id === current) ?? null;
  const native = shell() === "native";
  const preview = active && (
    <section
      aria-label="Preview"
      data-testid="session-preview"
      className={cn(
        "flex min-h-0 min-w-0 flex-col gap-2 bg-surface-2/40 p-4",
        phone ? "max-h-[40%] shrink-0 border-t border-border" : "w-[45%] border-l border-border",
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-sm font-medium">{active.title}</p>
          <p className="truncate text-xs text-muted">{where(active)}</p>
          {active.parent && <p className="truncate text-xs text-muted">Under {active.parent}</p>}
        </div>
        {phone && (
          <Button size="sm" variant="primary" onClick={() => go(active.id)}>
            Open
          </Button>
        )}
      </div>
      <p className="text-xs text-muted">
        {active.reason} · {shortAgo(active.since, now)}
      </p>
      <p className="min-h-0 overflow-y-auto overscroll-contain text-sm break-words whitespace-pre-wrap">
        {previewText(active.session, interactions)}
      </p>
    </section>
  );

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center px-3 pt-3 safe-pt sm:px-4 sm:pt-[12vh]">
      <div
        className="pifi-fade-in absolute inset-0 bg-overlay backdrop-blur-sm"
        aria-hidden
        onClick={close}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Go to session"
        tabIndex={-1}
        className="pifi-pop-in relative flex h-[min(85dvh,640px)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-surface text-text shadow-2xl shadow-black/20 ring-1 ring-black/5 outline-none sm:h-[min(72dvh,640px)]"
      >
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4">
          <Search className="size-5 shrink-0 text-muted" aria-hidden />
          <input
            ref={input}
            value={query}
            placeholder="Go to session: title, project, branch or host"
            aria-label="Search sessions"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={current ? `${listId}-${current}` : undefined}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="go"
            data-1p-ignore
            data-bwignore
            data-lpignore="true"
            data-form-type="other"
            onKeyDown={onKeyDown}
            onBlur={onInputBlur}
            onChange={(e) => {
              setQuery(e.target.value);
              place.current = 0;
              setSelected(null);
            }}
            className="h-full min-w-0 flex-1 bg-transparent text-callout text-text outline-none placeholder:text-subtle"
          />
          {phone ? (
            <button type="button" className="text-sm text-accent" onClick={close}>
              Cancel
            </button>
          ) : (
            <kbd className={KBD} aria-hidden>
              esc
            </kbd>
          )}
        </div>
        <div className={cn("flex min-h-0 flex-1", phone && "flex-col")}>
          <div
            ref={list}
            id={listId}
            role="listbox"
            aria-label="Sessions"
            className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-2"
          >
            {results.length === 0 && (
              <div className="flex flex-col items-center gap-1 px-4 py-8 text-center">
                <SearchX className="size-6 text-subtle" aria-hidden />
                <p className="text-sm">{query.trim() ? "No matches." : "No open sessions."}</p>
              </div>
            )}
            {SESSION_GROUPS.map(({ value, label }) => {
              const group = shown.filter((r) => r.group === value);
              if (group.length === 0) return null;
              return (
                <div key={value} role="presentation">
                  <p className="px-2.5 pt-3 pb-1.5 text-caption font-semibold tracking-wider text-subtle uppercase first:pt-1.5">
                    {label}
                  </p>
                  {group.map((r) => {
                    const outside = byId.get(r.id)?.outside;
                    return (
                      <div
                        key={r.id}
                        id={`${listId}-${r.id}`}
                        role="option"
                        tabIndex={-1}
                        aria-selected={r.id === current}
                        data-testid="session-option"
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseMove={() => {
                          if (!phone && r.id !== current) select(r.id);
                        }}
                        onClick={() => (phone ? select(r.id) : go(r.id))}
                        onKeyDown={() => {}}
                        className={cn(
                          "flex min-h-12 cursor-pointer items-center gap-3 rounded-xl px-2.5 py-1.5 select-none",
                          r.id === current &&
                            "bg-surface-2 shadow-[inset_0_0_0_1px_var(--pifi-border)]",
                        )}
                      >
                        <span className="relative shrink-0">
                          <ProjectAvatar name={r.project ?? r.title} size="lg" />
                          <span className="absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full bg-surface">
                            <StatusGlyph
                              status={byId.get(r.id)?.status ?? sessionRuntimeStatus(r.session)}
                              size="sm"
                              still
                            />
                          </span>
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-sm leading-5 font-medium">{r.title}</span>
                          <span className="truncate text-xs leading-4 text-muted">
                            {[where(r), r.parent && `under ${r.parent}`, outside]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </span>
                        <span className="shrink-0 text-xs text-subtle tabular-nums">
                          {shortAgo(r.since, now)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {folded && (
              <div
                id={`${listId}-${IDLE_ROW}`}
                role="option"
                tabIndex={-1}
                aria-selected={current === IDLE_ROW}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => go(IDLE_ROW)}
                onKeyDown={() => {}}
                className={cn(
                  "mt-2 flex min-h-10 cursor-pointer items-center rounded-xl px-2.5 text-sm text-muted select-none",
                  current === IDLE_ROW &&
                    "bg-surface-2 shadow-[inset_0_0_0_1px_var(--pifi-border)]",
                )}
              >
                Show {idle} idle
              </div>
            )}
          </div>
          {preview}
        </div>
        <div className="flex min-h-10 shrink-0 items-center gap-4 border-t border-border bg-surface-2/50 px-4 py-1 text-xs text-muted">
          <span className="hidden items-center gap-4 sm:flex">
            <Hint keys={["\u2191", "\u2193"]} label="Preview" />
            <Hint keys={["\u21b5"]} label="Open" />
          </span>
          {native ? (
            <span className="ml-auto">Open PiFi in a browser to hide names</span>
          ) : (
            <span className="ml-auto flex min-w-0 items-center gap-3">
              <span className="min-w-0 text-right">{SHARING_NOTE}</span>
              <Button
                size="sm"
                variant="ghost"
                icon={<EyeOff className="size-4" />}
                onClick={() => setSharing(true)}
                className="shrink-0"
              >
                Hide names
              </Button>
            </span>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
