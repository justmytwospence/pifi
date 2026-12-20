import {
  CircleDot,
  Compass,
  CornerDownLeft,
  FolderGit2,
  ListChecks,
  type LucideIcon,
  MessagesSquare,
  Puzzle,
  Search,
  SearchX,
  Server,
  Settings,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router";
import { ASK_LABEL, ASK_SPEAKER } from "../../app/ask";
import { EntityLinkContext } from "../../components/intent/entityLinks";
import { ProjectAvatar, tileStyle } from "../../components/ui/ProjectAvatar";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { useFocusTrap, useScrollLock } from "../../components/ui/useFocusTrap";
import { cn } from "../../lib/cn";
import { sessionsNeedingAttention } from "../../sync/selectors";
import { useSyncStore } from "../../sync/store";
import { statusBucket } from "../code/model";
import { useOverseerState } from "../desk";
import { DeskAnswer, useDeskAnswerRows } from "../desk/DeskAnswer";
import { renderEntityLink } from "../desk/EntityChip";
import { askSuggestions } from "../desk/suggestions";
import { useAskPifi } from "../desk/useAsk";
import { useKeymap } from "../keymap/keymap";
import { formatChord, parseChord } from "../keymap/keys";
import { isMac } from "../keymap/platform";
import { askContext, askFallbackItem, askItems, askQuestion } from "./ask";
import { emptyQueryItems, groupResults, matchRanges, rankItems } from "./match";
import { type PaletteItem, usePalette } from "./registry";
import { paletteNavigationDelta } from "./shortcuts";
import { useGlobalItems } from "./useGlobalItems";
import { usePaletteFocus } from "./usePaletteFocus";

const RECENT_KEY = "pifi:palette:recent";

const KBD =
  "inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-surface-2 px-1.5 font-mono text-caption leading-none text-muted";

const GROUP_ICON: Record<PaletteItem["group"], LucideIcon> = {
  Sessions: MessagesSquare,
  Issues: CircleDot,
  Tasks: ListChecks,
  Projects: FolderGit2,
  Hosts: Server,
  Settings,
  Actions: Zap,
  Extensions: Puzzle,
};

/** Each kind of row gets its own soft tint, in the same palette as the project letter tiles. */
const GROUP_HUE: Record<PaletteItem["group"], [hue: number, chroma: number]> = {
  Sessions: [255, 0.13],
  Issues: [150, 0.14],
  Tasks: [75, 0.14],
  Projects: [200, 0.12],
  Hosts: [185, 0.11],
  Settings: [260, 0.02],
  Actions: [280, 0.14],
  Extensions: [325, 0.14],
};

/** Ask PiFi's rows wear the accent, like its pill and rail item. */
const ASK_TILE: React.CSSProperties = {
  backgroundColor: "var(--pifi-accent-soft)",
  color: "var(--pifi-accent)",
};

/** The leading tile: the project's letter (with the status on it), or a tinted icon. */
function Tile({ item }: { item: PaletteItem }) {
  const Icon = item.icon ?? GROUP_ICON[item.group];
  const [hue, chroma] = GROUP_HUE[item.group];
  return (
    <span className="relative shrink-0">
      {item.project ? (
        <ProjectAvatar name={item.project} size="lg" />
      ) : (
        <span
          aria-hidden
          className="grid size-8 place-items-center rounded-lg"
          style={item.id.startsWith("ask:") ? ASK_TILE : tileStyle(hue, chroma)}
        >
          <Icon className="size-4" />
        </span>
      )}
      {item.status && (
        <span className="absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full bg-surface">
          <StatusGlyph status={item.status} size="sm" still />
        </span>
      )}
    </span>
  );
}

/** "now", "5m", "3h", "2d", then a date: short enough to sit at the end of a row. */
function shortAgo(iso: string | undefined, now: number): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function Highlighted({ text, ranges }: { text: string; ranges: [number, number][] }) {
  if (ranges.length === 0) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) parts.push(text.slice(at, start));
    parts.push(
      <mark key={start} className="bg-transparent font-semibold text-accent">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

function Hint({ keys, label }: { keys: string[]; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {keys.map((k) => (
        <kbd key={k} className={KBD}>
          {k}
        </kbd>
      ))}
      {label}
    </span>
  );
}

function loadRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export { isMac };

/** Cmd+K: jump to a session, task, project, host or setting, or run an action. */
export function CommandPalette() {
  const open = usePalette((s) => s.open);
  const setOpen = usePalette((s) => s.setOpen);
  const providers = usePalette((s) => s.providers);
  const global = useGlobalItems();
  const keymap = useKeymap();
  const hint = (action: string): string | null => {
    const id = keymap.chordsOf.get(action as never)?.[0];
    const chord = id ? parseChord(id, isMac()) : null;
    return chord ? formatChord(chord, isMac()) : null;
  };
  const sessions = useSyncStore((s) => s.sessions);
  const attention = useSyncStore((s) => s.attention);
  const interactions = useSyncStore((s) => s.interactions);
  const tasks = useSyncStore((s) => s.tasks);
  const workspaces = useSyncStore((s) => s.workspaces);
  const projects = useSyncStore((s) => s.projects);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [fallbackSelectedFor, setFallbackSelectedFor] = useState<string | null>(null);
  // What was last asked of Ask PiFi here; its answer shows under the input.
  const { answer, ask: sendAsk, reset: resetAnswer } = useAskPifi();
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const resultsId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), [setOpen]);
  useFocusTrap(panel, open, close, input);
  useScrollLock(open);
  const { onInputBlur } = usePaletteFocus(open, panel, input, close);
  const { state: overseer } = useOverseerState(open);
  const askAvailable = !!overseer && overseer.settings.enabled && !overseer.unavailableReason;

  // Reset on close, so the next open never shows the last query for a frame.
  useEffect(() => {
    if (!open) {
      setQuery("");
      setActive(0);
      setFallbackSelectedFor(null);
      resetAnswer();
    }
  }, [open, resetAnswer]);

  const go = useCallback(
    (to: string) => {
      setOpen(false);
      navigate(to);
    },
    [setOpen, navigate],
  );
  const followUp = useCallback(() => {
    setQuery("? ");
    setActive(0);
    input.current?.focus();
  }, []);
  const answerRows = useDeskAnswerRows(answer, go, followUp);
  const answering = answer !== null && query.trim() === "";

  /** Send a question to Ask PiFi and show its answer here, where it was asked. */
  // One question at a time: a second Enter while one is sending must not ask it twice.
  const sending = useRef(false);
  const ask = useCallback(
    async (text: string, question: string, context: string | null) => {
      if (sending.current) return;
      sending.current = true;
      try {
        if (await sendAsk(text, question, context)) {
          setQuery("");
          setActive(0);
        }
      } finally {
        sending.current = false;
      }
    },
    [sendAsk],
  );

  const items = useMemo(() => [...global, ...Object.values(providers).flat()], [global, providers]);
  const { rows, noMatches } = useMemo(() => {
    type Row = { label?: string; item: PaletteItem };
    const flat = (sections: { label: string; items: PaletteItem[] }[]): Row[] =>
      sections.flatMap((sec) =>
        sec.items.map((item, i) => ({ item, label: i === 0 ? sec.label : undefined })),
      );
    const only = (list: PaletteItem[]): { rows: Row[]; noMatches: boolean } => ({
      rows: list.map((item) => ({ item })),
      noMatches: false,
    });
    if (!open) return { rows: [] as Row[], noMatches: false };
    // `?` asks the Desk, with what this page is about.
    const question = askQuestion(query);
    if (question !== null) {
      const context = askContext(pathname, { sessions, tasks, workspaces, projects });
      return only(
        askItems(
          question,
          context,
          (text, q, c) => void ask(text, q, c),
          askSuggestions(pathname, context),
        ),
      );
    }
    if (answering) return only(answerRows);
    if (query.trim()) {
      const ranked = rankItems(items, query, loadRecent()).slice(0, 50);
      const sections = groupResults(ranked);
      if (askAvailable) {
        const context = askContext(pathname, { sessions, tasks, workspaces, projects });
        sections.push({
          label: ASK_LABEL,
          items: [askFallbackItem(query, context, (t, q, c) => void ask(t, q, c))],
        });
      }
      return { rows: flat(sections), noMatches: ranked.length === 0 };
    }
    const needsYou = sessionsNeedingAttention(attention, interactions);
    const review = new Set(
      Object.values(sessions)
        .filter((s) => statusBucket(s, false) === "review")
        .map((s) => s.id),
    );
    return { rows: flat(emptyQueryItems(items, { needsYou, review })), noMatches: false };
  }, [
    askAvailable,
    open,
    query,
    items,
    attention,
    interactions,
    sessions,
    tasks,
    workspaces,
    projects,
    pathname,
    ask,
    answering,
    answerRows,
  ]);

  const effectiveActive = noMatches && fallbackSelectedFor !== query ? -1 : active;

  useEffect(
    () => setActive((index) => Math.max(0, Math.min(index, rows.length - 1))),
    [rows.length],
  );
  useEffect(() => {
    if (!open || !rows.length || effectiveActive < 0) return;
    const frame = requestAnimationFrame(() => {
      results.current
        ?.querySelector<HTMLElement>(
          `#${CSS.escape(`${resultsId}-${Math.min(effectiveActive, rows.length - 1)}`)}`,
        )
        ?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, effectiveActive, rows.length, resultsId]);

  const run = (item: PaletteItem) => {
    try {
      localStorage.setItem(
        RECENT_KEY,
        JSON.stringify([item.id, ...loadRecent().filter((i) => i !== item.id)].slice(0, 20)),
      );
    } catch {
      // ignore
    }
    if (!item.keepOpen) setOpen(false);
    item.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    // In an answer: Cmd/Ctrl+Enter continues in Ask PiFi, Tab asks a follow-up.
    if (answer && query.trim() === "" && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      go("/ask");
      return;
    }
    if (answer && e.key === "Tab" && !e.shiftKey && query === "") {
      e.preventDefault();
      followUp();
      return;
    }
    const delta = paletteNavigationDelta(e);
    if (delta) {
      e.preventDefault();
      e.stopPropagation();
      if (effectiveActive < 0) {
        setFallbackSelectedFor(query);
        setActive(delta > 0 ? 0 : Math.max(0, rows.length - 1));
      } else {
        setActive((a) => Math.max(0, Math.min(rows.length - 1, a + delta)));
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = rows[effectiveActive];
      if (r) run(r.item);
    }
  };

  const asking = askQuestion(query) !== null;
  const searching = !asking && !answering && query.trim() !== "";
  if (!open) return null;
  const now = Date.now();
  const mod = isMac() ? "\u2318" : "Ctrl";
  const placeholder = answer
    ? "Ask a follow-up with ?"
    : asking
      ? `Ask ${ASK_SPEAKER} anything`
      : askAvailable
        ? `Search, or type ? to ask ${ASK_SPEAKER}`
        : "Search sessions, tasks, settings and actions";
  const ModeIcon = asking || answering ? Compass : Search;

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
        aria-label="Command palette"
        tabIndex={-1}
        className="pifi-pop-in relative flex max-h-[min(80dvh,640px)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface text-text shadow-2xl shadow-black/20 ring-1 ring-black/5 outline-none sm:max-h-[min(72dvh,640px)]"
      >
        <EntityLinkContext.Provider value={renderEntityLink}>
          <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4">
            <ModeIcon
              className={cn("size-5 shrink-0", asking || answering ? "text-accent" : "text-muted")}
              aria-hidden
            />
            <input
              ref={input}
              value={query}
              placeholder={placeholder}
              aria-label="Search"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={open}
              aria-controls={resultsId}
              aria-activedescendant={
                rows.length && effectiveActive >= 0
                  ? `${resultsId}-${Math.min(effectiveActive, rows.length - 1)}`
                  : undefined
              }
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
                setActive(0);
                setFallbackSelectedFor(null);
              }}
              className="h-full min-w-0 flex-1 bg-transparent text-callout text-text outline-none placeholder:text-subtle"
            />
            <kbd className={cn(KBD, "hidden sm:inline-flex")} aria-hidden>
              esc
            </kbd>
            <button type="button" className="text-sm text-accent sm:hidden" onClick={close}>
              Cancel
            </button>
          </div>
          {/* The answer stays in view while a follow-up is typed. */}
          {answer && (answering || asking) && (
            <div className="max-h-[min(32dvh,256px)] shrink-0 overflow-y-auto overscroll-contain pt-3 sm:max-h-[min(28.8dvh,256px)]">
              <DeskAnswer ask={answer} />
            </div>
          )}
          <div
            ref={results}
            id={resultsId}
            role="listbox"
            aria-label="Results"
            className={cn(
              "min-h-0 flex-1 overflow-y-auto overscroll-contain p-2",
              rows.length === 0 && !noMatches && "hidden",
            )}
          >
            {noMatches && (
              <div className="flex flex-col items-center gap-1 px-4 py-8 text-center">
                <SearchX className="size-6 text-subtle" aria-hidden />
                <p className="text-sm text-text">No matches.</p>
                <p className="text-xs text-muted">Try fewer or different words.</p>
              </div>
            )}
            {rows.map(({ item, label }, i) => {
              const isActive = i === effectiveActive;
              const shortcut = item.shortcut ? hint(item.shortcut) : null;
              const ago = shortAgo(item.activityAt, now);
              return (
                <div key={item.id} role="presentation">
                  {label && (
                    <p
                      className={cn(
                        "px-2.5 pb-1.5 text-caption font-semibold tracking-wider text-subtle uppercase",
                        i === 0 ? "pt-1.5" : "pt-4",
                      )}
                    >
                      {label}
                    </p>
                  )}
                  <div
                    id={`${resultsId}-${i}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={isActive}
                    data-testid="palette-item"
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => {
                      if (!noMatches || fallbackSelectedFor === query) setActive(i);
                    }}
                    onClick={() => run(item)}
                    onKeyDown={() => {}}
                    className={cn(
                      "relative flex min-h-12 cursor-pointer items-center gap-3 rounded-xl px-2.5 py-1.5 select-none",
                      "transition-colors duration-100",
                      isActive && "bg-surface-2 shadow-[inset_0_0_0_1px_var(--pifi-border)]",
                    )}
                  >
                    <Tile item={item} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm leading-5 font-medium text-text">
                        {searching ? (
                          <Highlighted text={item.title} ranges={matchRanges(query, item.title)} />
                        ) : (
                          item.title
                        )}
                      </span>
                      {item.subtitle && (
                        <span className="truncate text-xs leading-4 text-muted">
                          {item.subtitle}
                        </span>
                      )}
                    </span>
                    {shortcut && <kbd className={cn(KBD, "hidden sm:inline-flex")}>{shortcut}</kbd>}
                    {isActive ? (
                      <kbd className={cn(KBD, "hidden sm:inline-flex")} aria-hidden>
                        <CornerDownLeft className="size-3" />
                      </kbd>
                    ) : (
                      ago && (
                        <span className="shrink-0 text-xs text-subtle tabular-nums">{ago}</span>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="hidden h-10 shrink-0 items-center gap-4 border-t border-border bg-surface-2/50 px-4 text-xs text-muted sm:flex">
            {answering ? (
              <>
                <Hint keys={["\u21b5"]} label="Open" />
                <Hint keys={["Tab"]} label="Follow-up" />
                <Hint keys={[mod, "\u21b5"]} label={`Continue in ${ASK_LABEL}`} />
              </>
            ) : asking ? (
              <Hint keys={["\u21b5"]} label="Ask" />
            ) : (
              <>
                <Hint keys={["\u2191", "\u2193"]} label="Navigate" />
                <Hint keys={["\u21b5"]} label="Open" />
                {askAvailable && <Hint keys={["?"]} label={`Ask ${ASK_SPEAKER}`} />}
              </>
            )}
            <span className="ml-auto">
              <Hint keys={["esc"]} label="Close" />
            </span>
          </div>
        </EntityLinkContext.Provider>
      </div>
    </div>,
    document.body,
  );
}
