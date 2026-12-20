import type { DecisionChoice, DecisionRequest } from "@pifi/protocol";
import { useState } from "react";
import { Link } from "react-router";
import { Button, type ButtonVariant } from "../../components/ui/Button";
import { toast } from "../../components/ui/Toast";
import { formatTime } from "../../lib/time";
import { errorMessage } from "../../sync/api";
import { answerDecision, isSnoozed } from "./useDecisions";

const SNOOZE_OPTIONS = [
  { hours: 1, label: "1 hour" },
  { hours: 4, label: "4 hours" },
  { hours: 24, label: "Tomorrow" },
  { hours: 72, label: "3 days" },
] as const;

/**
 * Evidence link: an absolute http(s) URL opens in a new tab, an in-app path uses the router,
 * and anything else is plain text.
 */
function EvidenceValue({ value, url }: { value: string; url: string | null }) {
  if (!url) return <>{value}</>;
  if (/^https?:\/\//i.test(url)) {
    return (
      <a href={url} target="_blank" rel="noopener noreferrer" className="underline">
        {value}
      </a>
    );
  }
  // An in-app path: one "/", then neither "/" nor "\" (browsers read "/\x" as "//x").
  if (/^\/[^/\\]/.test(url)) {
    return (
      <Link to={url} className="underline">
        {value}
      </Link>
    );
  }
  return <>{value}</>;
}

/**
 * One decision request: its title, what is being asked, the evidence and the choices it offers.
 * It renders the same for every requester and shows nothing but the request's own fields.
 */
export function DecisionCard({
  decision,
  compact,
  helper,
  secondary,
  onAnswered,
}: {
  decision: DecisionRequest;
  /** Omits the title, for places that already show it. */
  compact?: boolean;
  /** What answering does and does not do, under the choices. */
  helper?: string;
  /** A further way out beside the choices, such as writing your own instructions. */
  secondary?: { label: string; expanded?: boolean; onClick: () => void };
  onAnswered?: (d: DecisionRequest) => void;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [snoozing, setSnoozing] = useState<DecisionChoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = pending !== null;
  const primaryId = decision.choices.find((c) => c.kind === "continue" || c.kind === "custom")?.id;
  const variant = (c: DecisionChoice): ButtonVariant =>
    c.id === primaryId ? "primary" : c.kind === "skip" ? "ghost" : "secondary";

  const answer = async (choice: DecisionChoice, hours?: number) => {
    setPending(choice.id);
    setError(null);
    try {
      const updated = await answerDecision(
        decision.id,
        hours === undefined ? { choice: choice.id } : { choice: choice.id, hours },
      );
      setSnoozing(null);
      onAnswered?.(updated);
    } catch (e) {
      // Already answered elsewhere: answerDecision hid it and reloads the list.
      if ((e as { status?: number } | null)?.status !== 409) {
        const message = errorMessage(e);
        setError(message);
        toast.error(message);
      }
    } finally {
      setPending(null);
    }
  };

  return (
    <div
      data-testid={`decision-${decision.id}`}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-surface px-3 py-2.5"
    >
      {!compact && (
        <h3 className="min-w-0 text-callout leading-5 font-semibold break-words pointer-fine:text-sm">
          {decision.title}
        </h3>
      )}
      {decision.body && (
        <p className="min-w-0 text-sm break-words whitespace-pre-line text-muted">
          {decision.body}
        </p>
      )}
      {decision.evidence.length > 0 && (
        <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
          {decision.evidence.map((e, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: labels may repeat
            <div key={`${e.label}:${i}`} className="col-span-2 grid grid-cols-subgrid">
              <dt className="text-subtle">{e.label}</dt>
              <dd className="min-w-0 break-words">
                <EvidenceValue value={e.value} url={e.url} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {isSnoozed(decision) && (
        <p className="text-xs text-subtle">Snoozed until {formatTime(decision.snoozedUntil)}</p>
      )}
      {snoozing ? (
        <fieldset
          aria-label="Snooze for"
          className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0"
        >
          <span className="text-xs text-subtle">Snooze for</span>
          {SNOOZE_OPTIONS.map((o) => (
            <Button
              key={o.hours}
              size="sm"
              data-testid={`decision-snooze-${o.hours}`}
              disabled={busy}
              busy={pending === snoozing.id}
              onClick={() => void answer(snoozing, o.hours)}
            >
              {o.label}
            </Button>
          ))}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSnoozing(null)}>
            Cancel
          </Button>
        </fieldset>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {decision.choices.map((c) => (
            <Button
              key={c.id}
              size="sm"
              variant={variant(c)}
              data-testid={`decision-choice-${c.id}`}
              description={c.description ?? undefined}
              disabled={busy}
              busy={pending === c.id}
              onClick={() => (c.kind === "snooze" ? setSnoozing(c) : void answer(c))}
            >
              {c.label}
            </Button>
          ))}
          {secondary && (
            <Button
              size="sm"
              variant="ghost"
              data-testid="decision-secondary"
              aria-expanded={secondary.expanded}
              disabled={busy}
              onClick={secondary.onClick}
            >
              {secondary.label}
            </Button>
          )}
        </div>
      )}
      {helper && (
        <p data-testid="decision-helper" className="min-w-0 text-xs text-muted">
          {helper}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm break-words text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
