import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { EntityLinkContext } from "../../components/intent/entityLinks";
import { Dialog } from "../../components/ui/Overlay";
import { TextInput } from "../../components/ui/TextArea";
import { cn } from "../../lib/cn";
import { sessionsNeedingAttention } from "../../sync/selectors";
import { useSyncStore } from "../../sync/store";
import { statusBucket } from "../code/model";
import { DeskAnswer, useDeskAnswerRows } from "../desk/DeskAnswer";
import { renderEntityLink } from "../desk/EntityChip";
import { askSuggestions } from "../desk/suggestions";
import { useAskPifi } from "../desk/useAsk";
import { useKeymap } from "../keymap/keymap";
import { formatChord, parseChord } from "../keymap/keys";
import { isMac } from "../keymap/platform";
import { askContext, askItems, askQuestion } from "./ask";
import { emptyQueryItems, rankItems } from "./match";
import { type PaletteItem, usePalette } from "./registry";
import { paletteNavigationDelta } from "./shortcuts";
import { useGlobalItems } from "./useGlobalItems";

const RECENT_KEY = "pifi:palette:recent";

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
  // What was last asked of Ask PiFi here; its answer shows under the input.
  const { answer, ask: sendAsk, reset: resetAnswer } = useAskPifi();
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const resultsId = useId();

  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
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
  const rows: { label?: string; item: PaletteItem }[] = useMemo(() => {
    if (!open) return [];
    // `?` asks the Desk, with what this page is about.
    const question = askQuestion(query);
    if (question !== null) {
      const context = askContext(pathname, { sessions, tasks, workspaces, projects });
      return askItems(
        question,
        context,
        (text, q, c) => void ask(text, q, c),
        askSuggestions(pathname, context),
      ).map((item) => ({ item }));
    }
    if (answering) return answerRows.map((item) => ({ item }));
    if (query.trim())
      return rankItems(items, query, loadRecent())
        .slice(0, 50)
        .map((item) => ({ item }));
    const needsYou = sessionsNeedingAttention(attention, interactions);
    const review = new Set(
      Object.values(sessions)
        .filter((s) => statusBucket(s, false) === "review")
        .map((s) => s.id),
    );
    return emptyQueryItems(items, { needsYou, review }).flatMap((sec) =>
      sec.items.map((item, i) => ({ item, label: i === 0 ? sec.label : undefined })),
    );
  }, [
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
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      return;
    }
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
      setActive((a) => Math.max(0, Math.min(rows.length - 1, a + delta)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = rows[active];
      if (r) run(r.item);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title="Command palette"
      initialFocus={input}
      bodyClassName="p-0"
    >
      <EntityLinkContext.Provider value={renderEntityLink}>
        <div className="flex flex-col gap-2">
          <TextInput
            ref={input}
            value={query}
            placeholder={
              answer ? "Ask a follow-up with ?" : "Search sessions, tasks, settings and actions"
            }
            aria-label="Search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={resultsId}
            aria-activedescendant={
              rows.length ? `${resultsId}-${Math.min(active, rows.length - 1)}` : undefined
            }
            onKeyDown={onKeyDown}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
          />
          {/* The answer stays in view while a follow-up is typed. */}
          {answer && (answering || askQuestion(query) !== null) && <DeskAnswer ask={answer} />}
          <div
            ref={results}
            id={resultsId}
            role="listbox"
            aria-label="Results"
            className="max-h-80 overflow-y-auto overscroll-contain"
          >
            {rows.length === 0 && <p className="px-2 py-4 text-sm text-muted">No matches.</p>}
            {rows.map(({ item, label }, i) => (
              <div key={item.id}>
                {label && <p className="px-2 pt-2 pb-1 text-xs font-medium text-muted">{label}</p>}
                <div
                  id={`${resultsId}-${i}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === active}
                  data-testid="palette-item"
                  onMouseMove={() => setActive(i)}
                  onClick={() => run(item)}
                  onKeyDown={() => {}}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm",
                    i === active && "bg-surface-2",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  {item.subtitle && (
                    <span className="hidden truncate text-xs text-muted sm:inline">
                      {item.subtitle}
                    </span>
                  )}
                  <span className="shrink-0 text-xs text-subtle">{item.group}</span>
                  {item.shortcut && hint(item.shortcut) && (
                    <kbd className="shrink-0 text-xs text-muted">{hint(item.shortcut)}</kbd>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </EntityLinkContext.Provider>
    </Dialog>
  );
}
