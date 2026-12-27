import { ArrowDown, ChevronDown, ChevronUp } from "lucide-react";
import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router";
import { useDensity } from "../../app/density";
import { Button } from "../../components/ui/Button";
import { ErrorState, TranscriptLoading } from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { formatTime } from "../../lib/time";
import { useKeyboardDismiss } from "../../lib/useKeyboardDismiss";
import { usePrefs } from "../../prefs";
import { usePendingInteractions, useStreams, useSyncStore, useTranscript } from "../../sync/store";
import { TRANSCRIPT_EVENT, type TranscriptAction } from "../keymap/transcriptKeys";
import { visible } from "../palette/navigation";
import { useCodeContext } from "./context";
import {
  buildTimeline,
  countAfter,
  entrySpacing,
  type FoldedEntry,
  foldTimeline,
  interactionDomId,
  isBusy,
  questionToolCalls,
  transcriptEntries,
  workingSince,
} from "./model";
import { ReplySelectionMenu } from "./ReplySelection";
import { StepsView, type WorkEntry } from "./StepsView";
import {
  ExpandedOutputContext,
  StartingCard,
  TimelineRow,
  WorkingRow,
  WorkRow,
} from "./TranscriptItems";
import { keepViewState, type ReadingPlace, readViewState } from "./viewState";
import { WorkspaceBoundary } from "./WorkspaceBoundary";

function visibleKey(entries: FoldedEntry[], key: string): string | undefined {
  return entries.find(
    (entry) =>
      entry.key === key || (entry.type === "work" && entry.entries.some((e) => e.key === key)),
  )?.key;
}

/** A row's key that survives folding: a run of work goes by its first step. */
function stableKey(entry: FoldedEntry): string {
  return entry.type === "work" ? (entry.entries[0]?.key ?? entry.key) : entry.key;
}

/** The unseen count's baseline by the last step, so a run that grew still counts from there. */
function stableBaseline(entries: FoldedEntry[], baselineKey: string | null): string | null {
  const baseline = entries.find((entry) => entry.key === baselineKey);
  return baseline?.type === "work" ? (baseline.entries.at(-1)?.key ?? null) : baselineKey;
}

const rowsOf = (el: HTMLElement) => el.querySelectorAll<HTMLElement>("[data-transcript-entry]");

/** The first row in view and where it sits. Runs on every scroll, so it searches by halves. */
function readingPlace(
  el: HTMLElement,
  entries: FoldedEntry[],
  baselineKey: string | null,
): ReadingPlace | undefined {
  const rows = rowsOf(el);
  const top = el.getBoundingClientRect().top;
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rows[mid]!.getBoundingClientRect().bottom > top) high = mid;
    else low = mid + 1;
  }
  const row = rows[low];
  const at = row ? entries.findIndex((e) => e.key === row.dataset.transcriptEntry) : -1;
  if (!row || at < 0) return;
  return {
    keys: entries
      .slice(Math.max(0, at - 7), at + 1)
      .reverse()
      .map(stableKey),
    offset: row.getBoundingClientRect().top - top,
    baseline: stableBaseline(entries, baselineKey),
  };
}

/** Put the place's row back where it was; false when none of its rows is loaded. */
function scrollToPlace(el: HTMLElement, entries: FoldedEntry[], place: ReadingPlace): boolean {
  for (const saved of place.keys) {
    const key = visibleKey(entries, saved);
    const row = key && [...rowsOf(el)].find((r) => r.dataset.transcriptEntry === key);
    if (!row) continue;
    el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - place.offset;
    return true;
  }
  return false;
}

/**
 * Center `target` inside `container` by scrolling only the container
 * (scrollIntoView would also scroll overflow-hidden ancestors of the layout).
 */
function scrollWithin(container: HTMLElement, target: HTMLElement, smooth = false): void {
  const c = container.getBoundingClientRect();
  const t = target.getBoundingClientRect();
  const top = container.scrollTop + (t.top - c.top) - Math.max(0, (c.height - t.height) / 2);
  container.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
}

/** Within this distance of the bottom the view sticks to new content. */
export const STICK_THRESHOLD_PX = 48;
const LOAD_OLDER_THRESHOLD_PX = 160;
/** A scroller shorter than this (a dock fills the pane) hides its floating buttons. */
const CRAMPED_PX = 160;
const HIGHLIGHT_MS = 4000;
/** A round floating control over the transcript. */
const FLOAT =
  "tap inline-flex size-10 items-center justify-center rounded-full border border-border-strong bg-surface-2/90 text-muted shadow-pop backdrop-blur-xs transition-colors hover:text-text pifi-glass phone:border-transparent";
/**
 * Every row sits in one centered column so the left edge stays aligned. Prose keeps a reading
 * measure; a row with code or a diff runs on to the pane's right edge.
 */
const ROW = cn(
  "pifi-reading [&_.pifi-prose>:is(p,ul,ol,blockquote,h1,h2,h3,h4,h5,h6)]:max-w-[76ch]",
  "has-[:is(pre,table)]:mr-0! has-[:is(pre,table)]:max-w-[calc(50%+var(--reading-width)/2-var(--reading-gutter))]!",
);
/** Space above a row: tool lines sit close together, a new turn stands apart. */
export const SPACING = {
  compact: { none: "", tight: "mt-0.5", normal: "mt-1.5", turn: "mt-3" },
  standard: { none: "", tight: "mt-1", normal: "mt-2", turn: "mt-4" },
  comfortable: { none: "", tight: "mt-1", normal: "mt-3", turn: "mt-6" },
} as const;

export interface TranscriptProps {
  sessionId: string;
  /** Answer controls hidden with this reason (read-only view, host offline). */
  interactionReadOnly: string | null;
  /** `?interaction=<id>` deep link: scroll to and highlight it once. */
  focusInteractionId: string | null;
  className?: string;
  /** Rendered as the transcript's last row (the session status marker). */
  footer?: ReactNode;
  /** False while the transcript is hidden (mobile tabs); restores the scroll position when shown. */
  active?: boolean;
  /** Quote or comment on selected reply text. */
  onQuote?: (text: string) => void;
  onComment?: (quote: string, comment: string) => void;
  /** Scroll to and highlight a Pi entry id (from the Conversation Tree / Prompts sheet). */
  jumpToEntry?: { entryId: string; key: number } | null;
  /** Hidden behind the request dock's full reader. */
  hidden?: boolean;
  /** Height of the composer lying over the transcript's end; the last row clears it. */
  bottomInset?: number;
  expandedOutput?: boolean;
  /** Capture the reading position before the session menu changes the output layout. */
  beforeOutputToggle?: Ref<() => void>;
}

/**
 * Session transcript with scroll anchoring: it follows new content only when
 * the reader is already at the bottom; otherwise "Jump to latest (N)" shows
 * the unseen count and the viewport stays put. Loading older pages keeps the
 * reading position, and so does mounting again for the same session.
 */
export function Transcript({
  sessionId,
  interactionReadOnly,
  focusInteractionId,
  className,
  footer,
  active = true,
  onQuote,
  onComment,
  jumpToEntry,
  hidden,
  bottomInset = 0,
  expandedOutput = false,
  beforeOutputToggle,
}: TranscriptProps) {
  const t = useTranscript(sessionId);
  const streams = useStreams(sessionId);
  const pending = usePendingInteractions(sessionId);
  const session = useSyncStore((s) => s.sessions[sessionId]);
  const starting = session?.runtime === "starting";
  const conn = useSyncStore((s) => s.connection.state);
  const loadOlder = useSyncStore((s) => s.loadOlderTranscript);
  const loadTranscript = useSyncStore((s) => s.loadTranscript);
  const preferredLevel = usePrefs((s) => s.transcriptDetail);
  const level = expandedOutput ? "detailed" : preferredLevel;
  const density = useDensity();
  const busy = session ? isBusy(session) : false;
  const interactions = useSyncStore((s) => s.interactions);
  const answeredByQuestion = useMemo(
    () => questionToolCalls(Object.values(interactions), sessionId),
    [interactions, sessionId],
  );
  const entries = useMemo(
    () =>
      foldTimeline(
        transcriptEntries(buildTimeline(t.items, streams, pending), answeredByQuestion),
        busy,
        level,
      ),
    [t.items, streams, pending, level, busy, answeredByQuestion],
  );
  // The steps reader (the workspace's, beside the conversation) shows one folded run of these.
  const { showSteps, stepsKey, stepsTarget, closeSteps } = useCodeContext();
  const stepsWork = stepsKey
    ? (entries.find((e) => e.type === "work" && e.key === stepsKey) as WorkEntry | undefined)
    : undefined;
  // A run that is no longer folded (a reset, another detail level, a page that went) closes its
  // reader, and the focus comes back to the transcript.
  useEffect(() => {
    if (!stepsKey || stepsWork || !t.loaded) return;
    closeSteps?.();
    scrollRef.current?.focus({ preventScroll: true });
  }, [stepsKey, stepsWork, t.loaded, closeSteps]);
  // The Working line ends the transcript unless a folded running turn already says it.
  const working =
    session?.runtime === "running" && !entries.some((e) => e.type === "work" && e.live);

  const scrollRef = useRef<HTMLDivElement>(null);
  useKeyboardDismiss(scrollRef);
  const atBottomRef = useRef(true);
  const savedTop = useRef(0);
  const [atBottom, setAtBottom] = useState(true);
  const [cramped, setCramped] = useState(false);
  // Previous and next prompt show while the reader scrolls back, then fade.
  const [scrolling, setScrolling] = useState(false);
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showControls = () => {
    setScrolling(true);
    if (scrollTimer.current) clearTimeout(scrollTimer.current);
    scrollTimer.current = setTimeout(() => setScrolling(false), 2000);
  };
  useEffect(
    () => () => {
      if (scrollTimer.current) clearTimeout(scrollTimer.current);
    },
    [],
  );
  const [baselineKey, setBaselineKey] = useState<string | null>(null);
  const prependHeight = useRef<number | null>(null);
  /** A kept place still to go back to. */
  const returning = useRef<ReadingPlace | null>(null);
  const returnAttempts = useRef(0);
  /** The place gone back to, to hold it while the composer's height arrives. */
  const restored = useRef<{ place: ReadingPlace; top: number } | null>(null);
  const shownSession = useRef<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [highlightItemId, setHighlightItemId] = useState<string | null>(null);

  const lastKey = entries.length ? entries[entries.length - 1]!.key : null;
  const firstKey = entries.length ? entries[0]!.key : null;
  const outputSnapshot = useRef<{
    expanded: boolean;
    preceding: string[];
    offset: number;
    baseline: string | null;
  } | null>(null);
  useImperativeHandle(
    beforeOutputToggle,
    () => () => {
      outputSnapshot.current = null;
      const el = scrollRef.current;
      if (!el?.clientHeight || atBottomRef.current) return;
      const top = el.getBoundingClientRect().top;
      const rows = [...el.querySelectorAll<HTMLElement>("[data-transcript-entry]")];
      let i = rows.findIndex((row) => row.getBoundingClientRect().bottom > top);
      if (i === -1) i = rows.length - 1;
      const row = rows[i];
      if (!row) return;
      outputSnapshot.current = {
        expanded: expandedOutput,
        preceding: entries
          .slice(0, i + 1)
          .reverse()
          .map(stableKey),
        offset: row.getBoundingClientRect().top - top,
        baseline: stableBaseline(entries, baselineKey),
      };
    },
    [entries, expandedOutput, baselineKey],
  );
  const streamSize = streams.reduce(
    (n, s) => n + s.text.length + s.thinking.length + s.toolArgs.length + s.toolOutput.length,
    0,
  );

  // Per session: follow the bottom, or go back to where this reader was. Before the effects below,
  // and once per session: showing a kept screen again must not forget where it stands.
  useLayoutEffect(() => {
    if (shownSession.current === sessionId) return;
    shownSession.current = sessionId;
    const place = readViewState(sessionId).place ?? null;
    returning.current = place;
    returnAttempts.current = 0;
    restored.current = null;
    atBottomRef.current = !place;
    setAtBottom(!place);
    setBaselineKey(null);
    prependHeight.current = null;
    setHighlightItemId(null);
  }, [sessionId]);

  const requestOlder = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !t.hasMore || t.loading) return;
    prependHeight.current = el.scrollHeight;
    void loadOlder(sessionId);
  }, [t.hasMore, t.loading, loadOlder, sessionId]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (el.clientHeight === 0) return; // hidden tab
    if (returning.current) return; // not there yet
    const top = el.scrollTop;
    savedTop.current = top;
    const dist = el.scrollHeight - top - el.clientHeight;
    const at = dist <= STICK_THRESHOLD_PX;
    if (at !== atBottomRef.current) {
      atBottomRef.current = at;
      setAtBottom(at);
      setBaselineKey(at ? null : lastKey);
    }
    if (!at) showControls();
    // Sign-out empties the store: nothing is kept from a transcript that is no longer there.
    if (useSyncStore.getState().transcripts[sessionId]?.loaded) {
      // Leaving the bottom counts from the last row; `baselineKey` has not caught up yet.
      const baseline = baselineKey ?? lastKey;
      keepViewState(sessionId, { place: at ? undefined : readingPlace(el, entries, baseline) });
    }
    if (top < LOAD_OLDER_THRESHOLD_PX) requestOlder();
  };

  // Stick to the bottom when already there; keep the reading position when older items load.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when content changes size
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const snapshot = outputSnapshot.current;
    const toggled = snapshot && snapshot.expanded !== expandedOutput;
    if (toggled) {
      outputSnapshot.current = null;
      if (snapshot.baseline !== null) {
        setBaselineKey(visibleKey(entries, snapshot.baseline) ?? snapshot.baseline);
      }
    }
    if (prependHeight.current !== null) {
      const delta = el.scrollHeight - prependHeight.current;
      prependHeight.current = null;
      if (!atBottomRef.current && delta > 0) {
        el.scrollTop += delta;
        return;
      }
    }
    if (toggled && !atBottomRef.current) {
      let key: string | undefined;
      for (const preceding of snapshot.preceding) {
        key = visibleKey(entries, preceding);
        if (key) break;
      }
      const row =
        key && el.querySelector<HTMLElement>(`[data-transcript-entry="${CSS.escape(key)}"]`);
      if (row) {
        el.scrollTop +=
          row.getBoundingClientRect().top - el.getBoundingClientRect().top - snapshot.offset;
        savedTop.current = el.scrollTop;
      }
    }
    if (atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [entries.length, lastKey, firstKey, streamSize, t.loaded, working, expandedOutput]);

  // Keep the bottom in view when the scroller changes height (the dock appears, the phone keyboard
  // opens).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      setCramped(el.clientHeight > 0 && el.clientHeight < CRAMPED_PX);
      if (atBottomRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The composer grew or shrank over the end of the transcript: keep the bottom in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the inset only
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (atBottomRef.current) el.scrollTop = el.scrollHeight;
    // Untouched since it was restored: the shorter scroller can now reach the place exactly.
    else if (restored.current && el.scrollTop === restored.current.top) {
      scrollToPlace(el, entries, restored.current.place);
      restored.current.top = savedTop.current = el.scrollTop;
    }
  }, [bottomInset]);

  // Showing the Chat tab again: back to the bottom, or to where the reader was.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!active || !el) return;
    el.scrollTop = atBottomRef.current ? el.scrollHeight : savedTop.current;
  }, [active]);

  // Back to the kept place, once its row is rendered. After the effect above, which would put a
  // new scroller at the top.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const place = returning.current;
    if (!place || !active || !el || !t.loaded) return;
    const found = scrollToPlace(el, entries, place);
    if (!found) {
      // It may be in an older page: load a few pages back.
      if (t.loading) return;
      if (t.hasMore && !t.error && returnAttempts.current < 5) {
        returnAttempts.current++;
        requestOlder();
        return;
      }
    }
    returning.current = null;
    // Gone, or it all fits now: follow the bottom again.
    if (!found || (el.clientHeight > 0 && el.scrollHeight <= el.clientHeight)) {
      keepViewState(sessionId, { place: undefined });
      atBottomRef.current = true;
      setAtBottom(true);
      el.scrollTop = el.scrollHeight;
      return;
    }
    savedTop.current = el.scrollTop;
    restored.current = { place, top: el.scrollTop };
    setBaselineKey(place.baseline && (visibleKey(entries, place.baseline) ?? place.baseline));
  });

  // Deep link: scroll to and highlight the interaction once it is rendered. Once per arrival: a
  // new mount of the same history entry keeps the reader's place instead.
  const { key: arrival } = useLocation();
  const handled = useRef<string | null>(null);
  const olderAttempts = useRef(0);
  useLayoutEffect(() => {
    if (!focusInteractionId || handled.current === focusInteractionId || !t.loaded) return;
    const link = `${arrival}:${focusInteractionId}`;
    if (readViewState(sessionId).focused === link) return;
    const target = document.getElementById(interactionDomId(focusInteractionId));
    if (!target) {
      // It may be in an older page: load a few pages back.
      if (t.hasMore && !t.loading && olderAttempts.current < 5) {
        olderAttempts.current++;
        requestOlder();
      }
      return;
    }
    handled.current = focusInteractionId;
    olderAttempts.current = 0;
    keepViewState(sessionId, { focused: link });
    // A pending question is answered in the dock: the transcript stays where it is.
    if (pending.some((i) => i.id === focusInteractionId)) return;
    if (!scrollRef.current?.contains(target)) return;
    returning.current = restored.current = null;
    atBottomRef.current = false;
    setAtBottom(false);
    setBaselineKey(lastKey);
    if (scrollRef.current) scrollWithin(scrollRef.current, target);
    setHighlight(focusInteractionId);
  });
  useEffect(() => {
    if (!highlight) return;
    const timer = setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlight]);

  useEffect(() => {
    if (!highlightItemId) return;
    const timer = setTimeout(() => setHighlightItemId(null), 2500);
    return () => clearTimeout(timer);
  }, [highlightItemId]);

  // Jump to an entry chosen from the Conversation Tree / Prompts sheet.
  const handledJump = useRef<number | null>(null);
  const jumpAttempts = useRef(0);
  useLayoutEffect(() => {
    if (!jumpToEntry || handledJump.current === jumpToEntry.key || !t.loaded) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const esc =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(jumpToEntry.entryId)
        : jumpToEntry.entryId.replace(/["\\]/g, "\\$&");
    const target = scroller.querySelector<HTMLElement>(`[data-entry-id="${esc}"]`);
    if (!target) {
      if (t.hasMore && !t.loading && jumpAttempts.current < 5) {
        jumpAttempts.current++;
        requestOlder();
      }
      return;
    }
    handledJump.current = jumpToEntry.key;
    jumpAttempts.current = 0;
    returning.current = restored.current = null;
    atBottomRef.current = false;
    setAtBottom(false);
    setBaselineKey(lastKey);
    scrollWithin(scroller, target, true);
    const itemId = target.getAttribute("data-user-message");
    if (itemId) setHighlightItemId(itemId);
  });

  const jumpToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    returning.current = restored.current = null;
    keepViewState(sessionId, { place: undefined });
    atBottomRef.current = true;
    setAtBottom(true);
    setBaselineKey(null);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  const userMessageCount = useMemo(
    () => entries.filter((e) => e.type === "item" && e.item.kind === "user").length,
    [entries],
  );

  const jumpPrompt = (dir: -1 | 1) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    returning.current = restored.current = null;
    const nodes = [...scroller.querySelectorAll<HTMLElement>("[data-user-message]")];
    if (nodes.length === 0) return;
    const top = scroller.scrollTop;
    let target: HTMLElement | undefined;
    if (dir === -1) {
      for (let i = nodes.length - 1; i >= 0; i--) {
        if (nodes[i]!.offsetTop < top - 4) {
          target = nodes[i];
          break;
        }
      }
      if (!target && t.hasMore) {
        requestOlder();
        return;
      }
    } else {
      target = nodes.find((n) => n.offsetTop > top + 24);
      if (!target) {
        jumpToLatest();
        return;
      }
    }
    if (!target) return;
    atBottomRef.current = false;
    setAtBottom(false);
    setBaselineKey(lastKey);
    scroller.scrollTo({ top: Math.max(0, target.offsetTop - 12), behavior: "smooth" });
    const itemId = target.getAttribute("data-user-message");
    if (itemId) setHighlightItemId(itemId);
    showControls();
  };

  // The keyboard's transcript keys (prompt jumps, top, bottom, pages).
  const keyAction = (action: TranscriptAction) => {
    const scroller = scrollRef.current;
    if (!scroller?.isConnected || !visible(scroller)) return;
    returning.current = restored.current = null;
    const page = scroller.clientHeight;
    switch (action) {
      case "previousCheckpoint":
        return jumpPrompt(-1);
      case "nextCheckpoint":
        return jumpPrompt(1);
      case "bottom":
        return jumpToLatest();
      case "top":
        scroller.scrollTo({ top: 0 });
        if (t.hasMore) requestOlder();
        return;
      case "pageUp":
        return scroller.scrollBy({ top: -page * 0.9, behavior: "instant" });
      case "pageDown":
        return scroller.scrollBy({ top: page * 0.9, behavior: "instant" });
      case "halfPageUp":
        return scroller.scrollBy({ top: -page / 2, behavior: "instant" });
      case "halfPageDown":
        return scroller.scrollBy({ top: page / 2, behavior: "instant" });
    }
  };
  const keyActionRef = useRef(keyAction);
  keyActionRef.current = keyAction;
  useEffect(() => {
    const on = (e: Event) =>
      keyActionRef.current((e as CustomEvent<{ action: TranscriptAction }>).detail.action);
    window.addEventListener(TRANSCRIPT_EVENT, on);
    return () => window.removeEventListener(TRANSCRIPT_EVENT, on);
  }, []);

  const unseen = atBottom ? 0 : countAfter(entries, baselineKey);

  const jumpButton = !atBottom && (
    <button
      type="button"
      data-testid="jump-to-latest"
      aria-label={unseen > 0 ? `Jump to latest, ${unseen} new` : "Jump to latest"}
      title="Jump to latest"
      onClick={jumpToLatest}
      className={cn(FLOAT, "pointer-events-auto relative text-text")}
    >
      <ArrowDown aria-hidden className="size-4" />
      {unseen > 0 && (
        <span
          data-testid="jump-count"
          aria-hidden
          className="absolute -top-1.5 -right-1.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-1 text-caption font-bold text-accent-fg tabular-nums"
        >
          {unseen > 99 ? "99+" : unseen}
        </span>
      )}
    </button>
  );

  return (
    <div hidden={hidden} className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col", className)}>
      <div className="group/transcript relative flex min-h-0 min-w-0 flex-1 flex-col">
        {onQuote && onComment && (
          <ReplySelectionMenu containerRef={scrollRef} onQuote={onQuote} onComment={onComment} />
        )}
        {stepsWork &&
          stepsTarget &&
          createPortal(
            <WorkspaceBoundary
              identity={`${sessionId}:steps:${stepsWork.key}`}
              onClose={() => closeSteps?.()}
            >
              <StepsView
                work={stepsWork}
                sessionId={sessionId}
                interactionReadOnly={interactionReadOnly}
                highlightInteractionId={highlight}
                onClose={() => closeSteps?.()}
              />
            </WorkspaceBoundary>,
            stepsTarget,
          )}
        <div
          ref={scrollRef}
          data-testid="transcript"
          data-keyboard-pane
          data-keyboard-scroll="transcript"
          tabIndex={-1}
          role="log"
          aria-live="off"
          aria-label="Transcript"
          onScroll={onScroll}
          // The scroller stops at the composer's top, so its scrollbar never runs under it; a sticky
          // fade at the end keeps text dissolving into the composer's edge.
          style={{ marginBottom: bottomInset, scrollPaddingBottom: 16 }}
          className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-[var(--reading-gutter)] pt-3 phone:px-screen max-md:touch-pan-y [overflow-anchor:none] focus-visible:outline-offset-[-2px]"
        >
          <div className="flex w-full min-w-0 flex-col gap-3 pb-4">
            {t.loaded && t.hasMore && (
              <div className="flex justify-center">
                <Button size="sm" variant="ghost" busy={t.loading} onClick={requestOlder}>
                  Load earlier messages
                </Button>
              </div>
            )}
            {t.error && t.loaded && (
              <ErrorState
                compact
                title="Could not load more of the transcript"
                error={t.error}
                onRetry={requestOlder}
              />
            )}
            {!t.loaded && t.error ? (
              <ErrorState
                title="Could not load the transcript"
                error={t.error}
                onRetry={() => void loadTranscript(sessionId, { force: true })}
              />
            ) : !t.loaded && entries.length === 0 ? (
              <TranscriptLoading label="Loading transcript…" />
            ) : entries.length === 0 && !starting ? (
              <p className="py-10 text-center text-sm text-muted">
                No messages yet. Write a prompt below to start.
              </p>
            ) : (
              <ExpandedOutputContext.Provider value={expandedOutput}>
                <div className="flex w-full min-w-0 flex-col">
                  {entries.map((entry, i) => (
                    <div
                      key={entry.key}
                      data-transcript-entry={entry.key}
                      tabIndex={-1}
                      className={cn(
                        ROW,
                        SPACING[density][entrySpacing(entries[i - 1] ?? null, entry)],
                        "rounded-lg outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent",
                      )}
                    >
                      {entry.type === "work" ? (
                        <WorkRow
                          entries={entry.entries}
                          summary={entry.summary}
                          live={
                            entry.live &&
                            pending.length === 0 &&
                            session?.runtime !== "waiting_input"
                          }
                          startAt={entry.startAt}
                          sessionId={sessionId}
                          interactionReadOnly={interactionReadOnly}
                          highlightInteractionId={highlight}
                          onInspect={showSteps ? () => showSteps(entry.key) : undefined}
                          inspecting={stepsWork?.key === entry.key}
                        />
                      ) : (
                        <TimelineRow
                          entry={entry}
                          sessionId={sessionId}
                          interactionReadOnly={interactionReadOnly}
                          highlightInteractionId={highlight}
                          highlightItemId={highlightItemId}
                        />
                      )}
                    </div>
                  ))}
                  {working && (
                    <div className={cn(ROW, entries.length > 0 && "mt-3")}>
                      <WorkingRow since={workingSince(entries)} />
                    </div>
                  )}
                </div>
              </ExpandedOutputContext.Provider>
            )}
            {starting && (
              <div className={ROW}>
                <StartingCard
                  sessionId={sessionId}
                  detail={session?.runtimeDetail ?? null}
                  showPrompt={entries.length === 0}
                />
              </div>
            )}
            {footer}
            {t.cachedAt && conn !== "live" && (
              <p role="status" className="text-center text-xs text-muted">
                Showing what was saved at {formatTime(t.cachedAt)}
              </p>
            )}
            {t.stale && t.loaded && !t.cachedAt && (
              <p role="status" className="text-center text-xs text-muted">
                Refreshing transcript…
              </p>
            )}
          </div>
          <div
            aria-hidden
            className="pointer-events-none sticky bottom-0 -mt-4 h-4 bg-linear-to-b from-transparent to-bg"
          />
        </div>
        {!cramped && (
          <div
            className="pointer-events-none absolute right-3 z-20 flex flex-col items-center gap-2"
            style={{ bottom: bottomInset + 12 }}
          >
            {/* Jump to latest comes and goes above the arrows, so they never move under a thumb. */}
            {jumpButton}
            {(userMessageCount >= 2 || (userMessageCount >= 1 && t.hasMore)) && (
              <div
                data-testid="prompt-jump"
                className={cn(
                  "flex flex-col gap-2 transition-opacity duration-200 pointer-fine:group-hover/transcript:pointer-events-auto pointer-fine:group-hover/transcript:opacity-100",
                  scrolling ? "pointer-events-auto opacity-100" : "opacity-0",
                )}
              >
                <button
                  type="button"
                  aria-label="Previous user message"
                  title="Previous user message"
                  onClick={() => jumpPrompt(-1)}
                  className={FLOAT}
                >
                  <ChevronUp aria-hidden className="size-4" />
                </button>
                <button
                  type="button"
                  aria-label="Next user message"
                  title="Next user message"
                  onClick={() => jumpPrompt(1)}
                  className={FLOAT}
                >
                  <ChevronDown aria-hidden className="size-4" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
