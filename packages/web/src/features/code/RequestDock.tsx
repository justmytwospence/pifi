import { ChevronDown, MessageCircleQuestion } from "lucide-react";
import {
  byLabel,
  InteractionCard,
  InteractionDraftsContext,
  isDocumentPresentation,
  splitFormPresentation,
} from "../../components/intent/InteractionCard";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { type DockController, dockDrafts } from "./dockState";

/**
 * The session's pending questions, approvals and plan answers, directly above the composer: one
 * at a time, with a chooser when several wait. Expanded it stands in for the composer, and a
 * plan or long request for the transcript too; minimized it is one Respond strip.
 */
export function RequestDock({
  dock,
  readOnlyReason,
  mobile,
}: {
  dock: DockController;
  /** Answer controls hidden with this reason (read-only view, host offline). */
  readOnlyReason: string | null;
  /** Phone: keep clear of the bottom safe area while there is no composer below. */
  mobile: boolean;
}) {
  const { pending, current, index, expanded, full, stale } = dock;
  if (!current && !stale) return null;
  // The composer's own gutters, so the dock stands on the same edges.
  const frame = cn(
    "shrink-0 bg-bg px-[var(--reading-gutter)] pt-2 phone:px-3",
    expanded && (mobile ? "safe-pb-2" : "pb-2.5 short:pb-1.5"),
    full && "flex min-h-0 flex-1 flex-col",
  );
  const count = pending.length > 1 ? `${index + 1} of ${pending.length}` : null;

  if (stale) {
    const resolution = stale.interaction?.resolution;
    return (
      <section data-testid="request-dock" data-state="stale" aria-label="Request" className={frame}>
        <div
          role="status"
          className="pifi-reading flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2"
        >
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-medium">This request is no longer waiting</p>
            {stale.interaction && resolution && (
              <p className="break-words text-muted">
                {stale.interaction.title} · {resolution.summary} · by {byLabel(resolution.by)}
              </p>
            )}
          </div>
          {pending[0] && (
            <Button size="sm" variant="primary" onClick={() => dock.select(pending[0]!.id)}>
              View current request
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={dock.dismiss}>
            Dismiss
          </Button>
        </div>
      </section>
    );
  }
  if (!current) return null;

  if (!expanded) {
    return (
      <section
        data-testid="request-dock"
        data-state="minimized"
        aria-label="Needs input"
        className={frame}
      >
        <div className="pifi-reading flex min-w-0 items-center gap-2 rounded-lg border border-border-strong bg-surface px-3 py-1.5">
          <MessageCircleQuestion aria-hidden className="size-4 shrink-0 text-warning" />
          <span className="min-w-0 flex-1 truncate text-sm" title={current.title}>
            {current.title}
          </span>
          {count && <span className="shrink-0 text-xs text-muted tabular-nums">{count}</span>}
          <Button size="sm" variant="primary" onClick={() => dock.select(current.id)}>
            Respond
          </Button>
        </div>
      </section>
    );
  }

  const doc = isDocumentPresentation(current.presentation);
  // A form scrolls its own question and keeps its buttons below; anything else scrolls here.
  const fits =
    !doc &&
    current.state === "pending" &&
    (current as { devicePrompt?: boolean }).devicePrompt !== true &&
    splitFormPresentation(current.presentation) !== null;
  return (
    <section
      data-testid="request-dock"
      data-state={full ? "full" : "inline"}
      aria-label="Needs input"
      className={frame}
    >
      <div
        className={cn(
          "pifi-dock relative flex min-w-0 flex-col overflow-clip rounded-lg border border-border-strong bg-bg phone:border-transparent phone:bg-surface",
          full ? "min-h-0 flex-1" : "pifi-reading",
        )}
      >
        <header className="flex min-w-0 shrink-0 items-center gap-2 px-3 py-1.5">
          <MessageCircleQuestion aria-hidden className="size-4 shrink-0 text-warning" />
          <span className="shrink-0 text-xs font-medium text-muted phone:text-footnote phone:font-semibold phone:text-warning">
            Needs input
          </span>
          {count && (
            <Menu
              label="Choose a request"
              align="start"
              side="top"
              items={pending.map((p, i) => ({
                id: p.id,
                label: `${i + 1}. ${p.title}`,
                onSelect: () => dock.select(p.id),
              }))}
              trigger={(p) => (
                <Button {...p} size="sm" variant="ghost" className="shrink-0 tabular-nums">
                  {count}
                  <ChevronDown aria-hidden className="size-3.5" />
                </Button>
              )}
            />
          )}
          <Button size="sm" variant="ghost" className="ml-auto shrink-0" onClick={dock.minimize}>
            View conversation
          </Button>
        </header>
        <div
          className={cn(
            "relative min-w-0",
            fits ? "flex flex-col" : "overflow-y-auto overscroll-contain",
            full ? "min-h-0 flex-1" : "max-h-[50dvh]",
            // A plan fills the reader edge to edge, with its own header and answer bar.
            !doc && "px-3 pb-3",
          )}
        >
          <InteractionDraftsContext.Provider value={dockDrafts}>
            {/* Keyed: a successor gets new buttons, never the focus of the ones it replaces. */}
            <div
              key={`${current.id}:${current.revision}`}
              data-testid="interaction-card"
              data-interaction-id={current.id}
              data-state={current.state}
              className={fits ? cn("flex min-h-0 min-w-0 flex-col", full && "flex-1") : undefined}
            >
              <InteractionCard
                mode={doc ? "card" : "dock"}
                dense={!full}
                reader={full}
                flush={doc}
                interaction={current}
                readOnlyReason={readOnlyReason}
              />
            </div>
          </InteractionDraftsContext.Provider>
        </div>
      </div>
    </section>
  );
}
