import { Compass, X } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { create } from "zustand";
import { ASK_LABEL } from "../../app/ask";
import { useNavLayout } from "../../app/navigation";
import { useBreakpoint } from "../../app/useBreakpoint";
import { EntityLinkContext } from "../../components/intent/entityLinks";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { Sheet } from "../../components/ui/Overlay";
import { TextInput } from "../../components/ui/TextArea";
import { useFocusTrap } from "../../components/ui/useFocusTrap";
import { cn } from "../../lib/cn";
import { useStreams, useSyncStore, useTranscript } from "../../sync/store";
import { answerParts } from "./answer";
import { DeskAnswer } from "./DeskAnswer";
import { renderEntityLink } from "./EntityChip";
import { useOverseerState } from "./index";
import { lastExchange } from "./lastExchange";
import { askSuggestions } from "./suggestions";
import { useAskPifi } from "./useAsk";

/** The overview pages that get the corner pill on a wide screen. */
const CORNER_PAGES = /^\/(board|attention|tasks|queue|automations)(\/|$)/;
/** On a phone the bottom bar offers it everywhere but Ask PiFi's own page. */
const ASK_PAGE = /^\/ask(\/|$)/;

/** What the panel shows: the latest exchange, questions to ask, and a one-line composer. */
export function AskPanel({
  sessionId,
  pathname,
  onClose,
}: {
  sessionId: string | null;
  pathname: string;
  onClose: () => void;
}) {
  const { answer, ask } = useAskPifi();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const transcript = useTranscript(sessionId);
  const streams = useStreams(sessionId);
  const runtime = useSyncStore((s) => (sessionId ? s.sessions[sessionId]?.runtime : undefined));
  const shown = useMemo(() => {
    if (answer) return answer;
    const last = lastExchange(transcript.items);
    return sessionId && last
      ? { sessionId, question: last.question, context: null, since: last.since }
      : null;
  }, [answer, transcript.items, sessionId]);
  const busy = useMemo(
    () => (shown ? answerParts(transcript.items, streams, shown.since, runtime).streaming : false),
    [shown, transcript.items, streams, runtime],
  );
  const suggestions = useMemo(() => askSuggestions(pathname, null), [pathname]);
  const send = async (q: string) => {
    const question = q.trim();
    if (!question || sending) return;
    setSending(true);
    const ok = await ask(question, question, null);
    setSending(false);
    if (ok) setText("");
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(text);
  };
  return (
    <EntityLinkContext.Provider value={renderEntityLink}>
      <div className="flex min-h-0 flex-1 flex-col" data-testid="ask-panel" data-ask-pifi>
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
          <Compass aria-hidden className="size-4 text-muted" />
          <span className="text-sm font-semibold">{ASK_LABEL}</span>
          <Link to="/ask" onClick={onClose} className="ml-auto text-xs text-accent hover:underline">
            Open
          </Link>
          <IconButton
            label="Close"
            size="sm"
            icon={<X aria-hidden className="size-4" />}
            onClick={onClose}
          />
        </div>
        <div
          className="min-h-0 flex-1 overflow-y-auto pt-3"
          onClickCapture={(e) => {
            // A chip or link in the answer navigates away: close the panel with it.
            if ((e.target as HTMLElement).closest("a")) onClose();
          }}
        >
          {shown ? (
            <DeskAnswer ask={shown} />
          ) : (
            <p className="px-3 text-sm text-muted">Ask about anything across your projects.</p>
          )}
        </div>
        {!busy && (
          <div className="flex shrink-0 flex-col items-start gap-0.5 border-t border-border px-2 py-2">
            {suggestions.map((s) => (
              <Button key={s} size="sm" variant="ghost" onClick={() => void send(s)}>
                {s}
              </Button>
            ))}
          </div>
        )}
        <form onSubmit={onSubmit} className="shrink-0 border-t border-border p-2">
          <TextInput
            aria-label="Ask a question"
            placeholder="Ask about your work…"
            value={text}
            disabled={sending}
            onChange={(e) => setText(e.target.value)}
          />
        </form>
      </div>
    </EntityLinkContext.Provider>
  );
}

/**
 * Whether the phone's bottom bar should offer Ask PiFi beside its tabs, and whether the panel is
 * open. AskCorner owns availability; the bar only draws the button.
 */
export const useAskDock = create<{
  offered: boolean;
  unread: boolean;
  open: boolean;
  /** Views with their own bottom composer (a plan's reply box) hide the corner pill. */
  covered: number;
}>()(() => ({
  offered: false,
  unread: false,
  open: false,
  covered: 0,
}));

/** While mounted, the desktop corner pill steps aside for a composer at the bottom of the page. */
export function useCoverAskCorner(active = true) {
  useEffect(() => {
    if (!active) return;
    useAskDock.setState((s) => ({ covered: s.covered + 1 }));
    return () => useAskDock.setState((s) => ({ covered: Math.max(0, s.covered - 1) }));
  }, [active]);
}

const setOpen = (open: boolean) => useAskDock.setState({ open });

/**
 * A quiet "Ask PiFi" pill in the corner of the overview pages; it opens a compact panel. On a
 * phone the bottom bar draws the button instead (useAskDock), beside the tabs on every page.
 */
export function AskCorner() {
  const { pathname } = useLocation();
  const mobile = useBreakpoint() === "mobile";
  const onCornerPage = mobile ? !ASK_PAGE.test(pathname) : CORNER_PAGES.test(pathname);
  const { state } = useOverseerState(onCornerPage);
  const open = useAskDock((s) => s.open);
  const covered = useAskDock((s) => s.covered > 0);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);
  // Leaving the page closes the panel: a trap left armed would swallow Tab and every shortcut.
  // biome-ignore lint/correctness/useExhaustiveDependencies: close on every navigation
  useEffect(() => setOpen(false), [pathname]);
  const available = !!state && state.settings.enabled && !state.unavailableReason;
  useFocusTrap(panel, open && !mobile && onCornerPage && available, close);
  const sessionId = state?.sessionId ?? null;
  const unread = useSyncStore((s) => (sessionId ? !!s.sessions[sessionId]?.unreadSince : false));
  const askInBar = useNavLayout().bar.some((d) => d.id === "ask");
  const offered = mobile && onCornerPage && available && !askInBar;
  useEffect(() => {
    useAskDock.setState({ offered, unread });
  }, [offered, unread]);
  useEffect(() => () => useAskDock.setState({ offered: false }), []);
  if (!onCornerPage || !available) return null;
  if (mobile && !open) return null;
  if (covered && !open && !mobile) return null;
  if (open && mobile) {
    return (
      <Sheet open title={ASK_LABEL} onClose={close} flush>
        <div className="flex h-[60dvh] flex-col">
          <AskPanel sessionId={sessionId} pathname={pathname} onClose={close} />
        </div>
      </Sheet>
    );
  }
  if (open) {
    return (
      <div
        ref={panel}
        role="dialog"
        aria-label={ASK_LABEL}
        tabIndex={-1}
        className="fixed right-4 bottom-4 z-40 flex h-[520px] max-h-[calc(100dvh-2rem)] w-[380px] flex-col overflow-hidden rounded-xl border border-border-strong bg-surface shadow-lg"
      >
        <AskPanel sessionId={sessionId} pathname={pathname} onClose={close} />
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      aria-label={unread ? `${ASK_LABEL}, has news` : ASK_LABEL}
      className={cn(
        "fixed right-4 bottom-4 z-40 inline-flex h-10 items-center gap-2 rounded-full border border-border bg-surface px-3 text-sm font-medium shadow-sm hover:bg-surface-2",
      )}
    >
      <Compass aria-hidden className="size-4 text-muted" />
      {ASK_LABEL}
      {unread && <span className="size-2 rounded-full bg-accent" />}
    </button>
  );
}
