import {
  CircleDot,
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
import { ProjectAvatar, tileStyle } from "../../components/ui/ProjectAvatar";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { useFocusTrap, useScrollLock } from "../../components/ui/useFocusTrap";
import { cn } from "../../lib/cn";
import { sessionsNeedingAttention } from "../../sync/selectors";
import { useSyncStore } from "../../sync/store";
import { statusBucket } from "../code/model";
import { useKeymap } from "../keymap/keymap";
import { formatChord, parseChord } from "../keymap/keys";
import { isMac } from "../keymap/platform";
import { emptyQueryItems, groupResults, matchRanges, rankItems } from "./match";
import { Hint, KBD, shortAgo } from "./parts";
import { type PaletteItem, usePalette } from "./registry";
import { SessionSwitcher } from "./SessionSwitcher";
import { paletteNavigationDelta } from "./shortcuts";
import { useGlobalItems } from "./useGlobalItems";
import { usePaletteFocus } from "./usePaletteFocus";

const RECENT_KEY = "[REDACTED]";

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
          style={tileStyle(hue, chroma)}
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

function loadRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export { isMac };

/** The palette's one dialog: every command, or only the sessions with a preview. */
export function CommandPalette() {
  return usePalette((s) => s.mode) === "sessions" ? <SessionSwitcher /> : <Commands />;
}

/** Cmd+K: jump to a session, task, project, host or setting, or run an action. */
function Commands() {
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
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const resultsId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), [setOpen]);
  useFocusTrap(panel, open, close, input);
  useScrollLock(open);
  const { onInputBlur } = usePaletteFocus(open, panel, input, close);
  // Reset on close, so the next open never shows the last query for a frame.
  useEffect(() => {
    if (!open) {
      setQuery("");
      setActive(0);
    }
  }, [open]);

  const items = useMemo(() => [...global, ...Object.values(providers).flat()], [global, providers]);
  const { rows, noMatches } = useMemo(() => {
    type Row = { label?: string; item: PaletteItem };
    const flat = (sections: { label: string; items: PaletteItem[] }[]): Row[] =>
      sections.flatMap((sec) =>
        sec.items.map((item, i) => ({ item, label: i === 0 ? sec.label : undefined })),
      );
    if (!open) return { rows: [] as Row[], noMatches: false };
    if (query.trim()) {
      const ranked = rankItems(items, query, loadRecent()).slice(0, 50);
      return { rows: flat(groupResults(ranked)), noMatches: ranked.length === 0 };
    }
    const needsYou = sessionsNeedingAttention(attention, interactions);
    const review = new Set(
      Object.values(sessions)
        .filter((s) => statusBucket(s, false) === "review")
        .map((s) => s.id),
    );
    return { rows: flat(emptyQueryItems(items, { needsYou, review })), noMatches: false };
  }, [open, query, items, attention, interactions, sessions]);

  useEffect(
    () => setActive((index) => Math.max(0, Math.min(index, rows.length - 1))),
    [rows.length],
  );
  useEffect(() => {
    if (!open || !rows.length) return;
    const frame = requestAnimationFrame(() => {
      results.current
        ?.querySelector<HTMLElement>(
          `#${CSS.escape(`${resultsId}-${Math.min(active, rows.length - 1)}`)}`,
        )
        ?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, active, rows.length, resultsId]);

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
    const delta = paletteNavigationDelta(e);
    if (delta) {
      e.preventDefault();
      e.stopPropagation();
      setActive((a) => Math.max(0, Math.min(rows.length - 1, a + delta)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = rows[active];
      if (r) run(r.item);
    }
  };

  const searching = query.trim() !== "";
  if (!open) return null;
  const now = Date.now();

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
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4">
          <Search className="size-5 shrink-0 text-muted" aria-hidden />
          <input
            ref={input}
            value={query}
            placeholder="Search sessions, tasks, settings and actions"
            aria-label="Search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={resultsId}
            aria-activedescendant={
              rows.length ? `${resultsId}-${Math.min(active, rows.length - 1)}` : undefined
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
              <p className="text-sm text-text">No results</p>
              <p className="text-xs text-muted">Try fewer or different words.</p>
            </div>
          )}
          {rows.map(({ item, label }, i) => {
            const isActive = i === active;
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
                  onMouseMove={() => setActive(i)}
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
                      <span className="truncate text-xs leading-4 text-muted">{item.subtitle}</span>
                    )}
                  </span>
                  {shortcut && <kbd className={cn(KBD, "hidden sm:inline-flex")}>{shortcut}</kbd>}
                  {isActive ? (
                    <kbd className={cn(KBD, "hidden sm:inline-flex")} aria-hidden>
                      <CornerDownLeft className="size-3" />
                    </kbd>
                  ) : (
                    ago && <span className="shrink-0 text-xs text-subtle tabular-nums">{ago}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div className="hidden h-10 shrink-0 items-center gap-4 border-t border-border bg-surface-2/50 px-4 text-xs text-muted sm:flex">
          <Hint keys={["\u2191", "\u2193"]} label="Navigate" />
          <Hint keys={["\u21b5"]} label="Open" />
          <span className="ml-auto">
            <Hint keys={["esc"]} label="Close" />
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
