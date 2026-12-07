import { useEffect, useMemo, useRef } from "react";
import { ASK_SPEAKER } from "../../app/ask";
import { Markdown } from "../../components/intent/Markdown";
import { Spinner } from "../../components/ui/Spinner";
import { useViewingOver } from "../../presence";
import { pendingInteractionsFor } from "../../sync/selectors";
import { useStreams, useSyncStore, useTranscript } from "../../sync/store";
import type { PaletteItem } from "../palette/registry";
import { answerParts, answerRows, type DeskAsk } from "./answer";

/** The rows under an answer; empty when nothing was asked. */
export function useDeskAnswerRows(
  ask: DeskAsk | null,
  go: (to: string) => void,
  followUp: () => void,
): PaletteItem[] {
  const sessionId = ask?.sessionId ?? null;
  const transcript = useTranscript(sessionId);
  const streams = useStreams(sessionId);
  const runtime = useSyncStore((s) => (sessionId ? s.sessions[sessionId]?.runtime : undefined));
  const interactions = useSyncStore((s) => s.interactions);
  return useMemo(() => {
    if (!ask) return [];
    const parts = answerParts(transcript.items, streams, ask.since, runtime);
    const pending = pendingInteractionsFor(interactions, ask.sessionId);
    return answerRows(parts, pending, go, followUp);
  }, [ask, transcript.items, streams, runtime, interactions, go, followUp]);
}

/** Ask PiFi's reply to a palette question, streaming under the question. */
export function DeskAnswer({ ask }: { ask: DeskAsk }) {
  useViewingOver(ask.sessionId);
  const transcript = useTranscript(ask.sessionId);
  const streams = useStreams(ask.sessionId);
  const runtime = useSyncStore((s) => s.sessions[ask.sessionId]?.runtime);
  const parts = useMemo(
    () => answerParts(transcript.items, streams, ask.since, runtime),
    [transcript.items, streams, ask.since, runtime],
  );
  const scroller = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the text as it grows
  useEffect(() => {
    const el = scroller.current;
    if (el && parts.streaming) el.scrollTop = el.scrollHeight;
  }, [parts.text, parts.streaming]);
  return (
    <div className="flex flex-col gap-2 border-b border-border px-3 pb-3" data-testid="desk-answer">
      <div className="flex items-center gap-2 text-sm">
        <span className="min-w-0 flex-1 truncate font-medium">{ask.question}</span>
        {ask.context && (
          <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-xs text-accent">
            about: {ask.context}
          </span>
        )}
      </div>
      <div className="flex items-center gap-1.5 text-xs tracking-wide text-subtle uppercase">
        {parts.streaming && <span className="size-1.5 animate-pulse rounded-full bg-accent" />}
        {ASK_SPEAKER}
        {parts.streaming ? " · answering" : ""}
      </div>
      {parts.tools.length > 0 && (
        <p className="font-mono text-xs text-subtle">{parts.tools.join(" · ")}</p>
      )}
      <div ref={scroller} className="max-h-72 min-w-0 overflow-y-auto">
        {parts.text ? (
          <Markdown text={parts.text} variant="ui" />
        ) : (
          <span className="inline-flex items-center gap-2 text-sm text-muted">
            <Spinner /> Waiting for {ASK_SPEAKER}…
          </span>
        )}
      </div>
    </div>
  );
}
