import { X } from "lucide-react";
import { IconButton } from "../../components/ui/IconButton";
import { cn } from "../../lib/cn";
import type { FoldedEntry } from "./model";
import { entrySpacing, formatWorkSummary } from "./model";
import { TimelineRow } from "./TranscriptItems";

export type WorkEntry = Extract<FoldedEntry, { type: "work" }>;

/**
 * The steps of one run, read beside the conversation (docs/spec.md, "Inspect a result"): the same
 * rows the folded line opens to, drawn from the transcript's own data, so nothing is subscribed
 * twice. The transcript keeps that row closed while this shows, so each control exists once.
 */
export function StepsView({
  work,
  sessionId,
  interactionReadOnly,
  highlightInteractionId,
  onClose,
}: {
  work: WorkEntry;
  sessionId: string;
  interactionReadOnly: string | null;
  highlightInteractionId: string | null;
  onClose: () => void;
}) {
  const summary = formatWorkSummary(work.summary);
  return (
    <section
      aria-label="Steps of the run"
      data-testid="steps-view"
      data-keyboard-pane
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          onClose();
        }
      }}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg outline-none"
    >
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--workspace-rule)] pr-1 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
          Steps <span className="font-normal text-muted">· {summary}</span>
        </h2>
        <IconButton
          size="sm"
          label="Close steps"
          icon={<X className="size-4" />}
          onClick={onClose}
        />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">
        <div className="flex min-w-0 flex-col">
          {work.entries.map((e, i) => {
            const spacing = entrySpacing(work.entries[i - 1] ?? null, e);
            return (
              <div
                key={e.key}
                className={cn(
                  "min-w-0",
                  spacing === "tight" ? "mt-0.5" : spacing !== "none" && "mt-2",
                )}
              >
                <TimelineRow
                  entry={e}
                  quiet
                  sessionId={sessionId}
                  interactionReadOnly={interactionReadOnly}
                  highlightInteractionId={highlightInteractionId}
                />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
