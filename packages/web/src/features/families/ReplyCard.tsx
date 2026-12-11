import type { SessionOutcomeSnapshot } from "@pifi/protocol";
import { type ReactNode, useEffect, useState } from "react";
import { Markdown } from "../../components/intent/Markdown";
import { TONE_CLASSES } from "../../components/ui/Badge";
import { TextLink } from "../../components/ui/TextLink";
import { cn } from "../../lib/cn";
import { getReturnedReply } from "./api";
import {
  evidenceChips,
  gateSummary,
  outcomeWords,
  type ReplyChip,
  triggerWords,
} from "./replyModel";
import { useFamilies } from "./useFamilies";

/** Replies fetched by id (the ones not among the newest), kept for the page's life. */
const fetched = new Map<string, SessionOutcomeSnapshot>();
/**
 * When each id last failed to load, so a transcript of many notices does not retry each render. It
 * is tried again once `RETRY_AFTER_MS` has passed (the next time a card for it mounts), or at once
 * from the card's Retry.
 */
const failed = new Map<string, number>();
const inFlight = new Map<string, Promise<void>>();
export const RETRY_AFTER_MS = 30_000;

const failedRecently = (outcomeId: string) =>
  Date.now() - (failed.get(outcomeId) ?? Number.NEGATIVE_INFINITY) < RETRY_AFTER_MS;

function fetchReply(outcomeId: string): Promise<void> {
  let p = inFlight.get(outcomeId);
  if (!p) {
    p = getReturnedReply(outcomeId)
      .then((r) => {
        fetched.set(outcomeId, r.snapshot);
        failed.delete(outcomeId);
      })
      .catch(() => {
        failed.set(outcomeId, Date.now());
      })
      .finally(() => inFlight.delete(outcomeId));
    inFlight.set(outcomeId, p);
  }
  return p;
}

/** For tests: forget fetched replies. */
export function resetReplyCacheForTest(): void {
  fetched.clear();
  failed.clear();
  inFlight.clear();
}

interface ReplySnapshot {
  /** Null until one is known. */
  snapshot: SessionOutcomeSnapshot | null;
  /** `snapshot` is the list's shortened copy, not the whole reply. */
  preview: boolean;
  /** Loading the whole reply failed. */
  failed: boolean;
  /** Load it again now. */
  retry: () => void;
}

/**
 * The snapshot of a returned reply: from the shared families when it is whole there, else fetched
 * (the list's preview shows meanwhile, and stays when it cannot be loaded).
 */
function useReplySnapshot(outcomeId: string): ReplySnapshot {
  const { outcomes } = useFamilies();
  const listed = outcomes.find((o) => o.snapshot.outcomeId === outcomeId);
  const known = listed && !listed.replyPreview ? listed.snapshot : null;
  const [loaded, setLoaded] = useState(() => fetched.get(outcomeId) ?? null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks for another try
  useEffect(() => {
    if (known || fetched.has(outcomeId) || failedRecently(outcomeId)) {
      setLoaded(fetched.get(outcomeId) ?? null);
      setError(!known && !fetched.has(outcomeId));
      return;
    }
    let live = true;
    setError(false);
    void fetchReply(outcomeId).then(() => {
      if (!live) return;
      setLoaded(fetched.get(outcomeId) ?? null);
      setError(!fetched.has(outcomeId));
    });
    return () => {
      live = false;
    };
  }, [outcomeId, known, attempt]);
  const retry = () => {
    failed.delete(outcomeId);
    setAttempt((n) => n + 1);
  };
  const snapshot = known ?? loaded ?? listed?.snapshot ?? null;
  const preview = !known && !loaded && !!listed?.replyPreview;
  return { snapshot, preview, failed: error && !known && !loaded, retry };
}

const FOLD_LINES = 8;
const FOLD_CHARS = 600;

function Chip({ chip }: { chip: ReplyChip }) {
  const cls = cn(
    "inline-flex max-w-full items-center rounded-full border px-2 text-xs leading-5 font-medium",
    TONE_CLASSES[chip.tone],
  );
  return chip.href ? (
    <a
      href={chip.href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(cls, "hover:underline")}
    >
      <span className="truncate">{chip.text}</span>
    </a>
  ) : (
    <span className={cls}>
      <span className="truncate">{chip.text}</span>
    </span>
  );
}

/**
 * A session's reply to the session that started it, in place of the notice's raw text: what it
 * said, how it ended and what PiFi saw on its branch. Until the snapshot is known (or when it
 * cannot be loaded) the notice shows as it always did, so nothing is hidden.
 */
export function ReplyCard({
  outcomeId,
  text,
  fallback,
}: {
  outcomeId: string;
  /** The notice's own text. */
  text: string;
  /** The session whose transcript shows the notice. */
  sessionId?: string;
  /** What to show without a snapshot; the notice's text as a plain line by default. */
  fallback?: ReactNode;
}) {
  const { snapshot, preview, failed, retry } = useReplySnapshot(outcomeId);
  if (!snapshot) {
    return (
      fallback ?? (
        <p
          data-testid="notice"
          className="min-w-0 truncate py-0.5 text-xs text-subtle"
          title={text}
        >
          {text}
        </p>
      )
    );
  }
  return <ReplyCardBody snapshot={snapshot} preview={preview ? { failed, retry } : null} />;
}

function ReplyCardBody({
  snapshot,
  preview,
}: {
  snapshot: SessionOutcomeSnapshot;
  /** Only the start of the reply is known: the whole one is loading, or failed to load. */
  preview: { failed: boolean; retry: () => void } | null;
}) {
  const [full, setFull] = useState(false);
  const words = outcomeWords(snapshot);
  const chips = evidenceChips(snapshot.evidence);
  const gate = gateSummary(snapshot.evidence);
  const reply = snapshot.lastReply.trim();
  const long = reply.split("\n").length > FOLD_LINES || reply.length > FOLD_CHARS;
  const href = `/code/${encodeURIComponent(snapshot.sessionId)}`;
  return (
    <article
      data-testid="reply-card"
      data-outcome={snapshot.outcome}
      className="min-w-0 rounded-md border border-border bg-surface p-3"
    >
      <p className="text-sm break-words">
        <TextLink to={href} size="sm">
          {snapshot.title}
        </TextLink>{" "}
        <span className={snapshot.outcome === "failed" ? "text-danger" : "text-text"}>
          {words.text}
        </span>{" "}
        <span className="text-xs text-muted">{triggerWords(snapshot.trigger)}</span>
      </p>
      {words.detail && <p className="mt-0.5 text-xs break-words text-muted">{words.detail}</p>}
      {chips.length > 0 && (
        <ul className="mt-2 flex min-w-0 flex-wrap gap-1.5" aria-label="What PiFi observed">
          {chips.map((c) => (
            <li key={c.key} className="min-w-0">
              <Chip chip={c} />
            </li>
          ))}
        </ul>
      )}
      {gate && gate.failed.length > 0 && (
        <details className="mt-2 text-xs text-muted">
          <summary className="cursor-pointer">Failed checks</summary>
          <ul className="mt-1 space-y-2">
            {gate.failed.map((c) => (
              <li key={c.command} className="min-w-0">
                <code className="font-mono break-all text-text">{c.command}</code>
                {c.outputTail && (
                  <pre className="mt-1 max-h-48 overflow-auto rounded-md border border-border bg-surface-2 p-2 font-mono text-xs whitespace-pre-wrap">
                    {c.outputTail}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {reply && (
        <div className="mt-3 min-w-0 border-t border-border pt-3">
          <div
            data-testid="reply-text"
            className={cn("min-w-0", long && !full && "max-h-[12rem] overflow-hidden")}
          >
            <Markdown text={reply} variant="dense" />
          </div>
          {long && (
            <TextLink size="xs" className="mt-1" onClick={() => setFull((v) => !v)}>
              {full ? "Show less" : "Show more"}
            </TextLink>
          )}
        </div>
      )}
      {preview && (
        <p data-testid="reply-preview" className="mt-2 text-xs text-muted">
          {preview.failed ? (
            <>
              Only the start of this reply is shown: the whole reply did not load.{" "}
              <TextLink size="xs" onClick={preview.retry}>
                Retry
              </TextLink>
            </>
          ) : (
            "Only the start of this reply is shown while the rest loads."
          )}
        </p>
      )}
      {snapshot.lastReplyTruncated && (
        <p className="mt-2 text-xs text-muted">
          Only the end of a long reply is shown.{" "}
          <TextLink to={href} size="xs">
            Open the session
          </TextLink>
        </p>
      )}
    </article>
  );
}
