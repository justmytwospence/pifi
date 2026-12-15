import type { AutomationBatchSummary } from "@pifi/protocol";
import { ArrowLeft, Layers } from "lucide-react";
import { useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { ROUTES } from "../../app/routes";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  UnsupportedCapability,
} from "../../components/ui/states";
import { cn } from "../../lib/cn";
import { useSyncStore } from "../../sync/store";
import { StandaloneBatch } from "../attention";
import {
  BATCH_PHASE_LABEL,
  BatchOverview,
  batchCountsLine,
  batchSessionsLine,
  batchTitle,
} from "./BatchOverview";
import { AutomationsTabs } from "./controls";
import { useBatch, useBatches } from "./useBatches";

export { BatchOverview };

const newestFirst = (a: AutomationBatchSummary, b: AutomationBatchSummary) =>
  b.startedAt.localeCompare(a.startedAt);

function BatchLink({ batch }: { batch: AutomationBatchSummary }) {
  const discarded = batch.phase === "discarded";
  return (
    <li className="min-w-0">
      <Link
        to={ROUTES.batch(batch.id)}
        data-testid="batch-link"
        data-phase={batch.phase}
        className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-surface p-3 hover:bg-surface-2"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 text-sm font-semibold break-words">
            {batchTitle(batch)}
          </span>
          <Badge tone={discarded ? "neutral" : batch.phase === "finished" ? "success" : "info"}>
            {BATCH_PHASE_LABEL[batch.phase]}
          </Badge>
        </span>
        <span className="min-w-0 text-xs break-words text-muted">{batch.projectName}</span>
        <span className="min-w-0 text-sm break-words">{batchCountsLine(batch)}</span>
        {!(batch.changeCount === 0 && batch.phase === "planning") && (
          <span className="min-w-0 text-xs break-words text-muted">{batchSessionsLine(batch)}</span>
        )}
      </Link>
    </li>
  );
}

/**
 * `/automations/batches`: every coordinated planning pass, newest first with working ones above
 * finished ones and discarded plans folded away. `?automationId=` shows one automation's.
 */
export function BatchesView() {
  const [params, setParams] = useSearchParams();
  const automationId = params.get("automationId");
  const { batches, status, error, refresh } = useBatches();
  const automations = useSyncStore((s) => s.automations);
  const shown = useMemo(
    () => batches.filter((b) => !automationId || b.automationId === automationId),
    [batches, automationId],
  );
  const { active, finished, discarded } = useMemo(
    () => ({
      active: shown
        .filter((b) => b.phase === "planning" || b.phase === "active" || b.phase === "waiting")
        .sort(newestFirst),
      finished: shown.filter((b) => b.phase === "finished").sort(newestFirst),
      discarded: shown.filter((b) => b.phase === "discarded").sort(newestFirst),
    }),
    [shown],
  );
  const name =
    (automationId ? automations?.[automationId]?.name : null) ??
    batches.find((b) => b.automationId === automationId)?.automationName ??
    "this automation";

  let body: React.ReactNode;
  if (status === "idle" || (status === "loading" && batches.length === 0))
    body = <LoadingState label="Loading batches…" />;
  else if (status === "error")
    body = <ErrorState title="Could not load batches" error={error} onRetry={refresh} />;
  else if (status === "unsupported")
    body = (
      <UnsupportedCapability
        capability="Batches"
        reason="This coordinator does not list batches. Each piece of work is still under Activity."
      />
    );
  else if (shown.length === 0)
    body = (
      <EmptyState
        icon={<Layers className="size-8" />}
        title="No batches yet"
        description="When an automation plans several issues together, that planning pass shows up here."
      />
    );
  else
    body = (
      <>
        {active.length > 0 && (
          <section aria-label="Open batches" className="flex min-w-0 flex-col gap-2">
            <h2 className="text-sm font-semibold">In progress</h2>
            <ul className="flex min-w-0 flex-col gap-2">
              {active.map((b) => (
                <BatchLink key={b.id} batch={b} />
              ))}
            </ul>
          </section>
        )}
        {finished.length > 0 && (
          <section aria-label="Finished batches" className="flex min-w-0 flex-col gap-2">
            <h2 className="text-sm font-semibold">Finished</h2>
            <ul className="flex min-w-0 flex-col gap-2">
              {finished.map((b) => (
                <BatchLink key={b.id} batch={b} />
              ))}
            </ul>
          </section>
        )}
        {discarded.length > 0 && (
          <details data-testid="batches-discarded" className="min-w-0">
            <summary className="cursor-pointer text-sm font-semibold">
              Discarded <span className="font-normal text-muted">· {discarded.length}</span>
            </summary>
            <ul className="flex min-w-0 flex-col gap-2 pt-2">
              {discarded.map((b) => (
                <BatchLink key={b.id} batch={b} />
              ))}
            </ul>
          </details>
        )}
      </>
    );

  return (
    <div
      data-testid="automation-batches"
      className="flex w-full min-w-0 flex-col gap-4 px-4 py-4 md:px-6"
    >
      <header className="min-w-0">
        <h1 className="text-lg font-semibold">Batches</h1>
        <p className="text-sm text-muted">
          Each planning pass of an automation: what it decided, what started and what is waiting.
        </p>
      </header>
      <AutomationsTabs current="batches" />
      {automationId && (
        <p
          data-testid="batches-filter"
          className="flex min-w-0 flex-wrap items-center gap-2 text-sm"
        >
          <span className="min-w-0 break-words">Showing {name}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              setParams((p) => {
                const next = new URLSearchParams(p);
                next.delete("automationId");
                return next;
              })
            }
          >
            Show all
          </Button>
        </p>
      )}
      {body}
    </div>
  );
}

/**
 * `/automations/batches/:seedId`: one batch full width, with the requests that wait on you
 * answered exactly as in Attention. Discarded plans are read-only.
 */
export function BatchView() {
  const { seedId = "" } = useParams();
  const { state, reload } = useBatch(seedId);
  const { batches } = useBatches();
  const cached = batches.find((b) => b.id === seedId);
  const summary = state.status === "done" ? state.batch : cached;

  const back = (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
      <Link
        to={ROUTES.batches}
        className="tap inline-flex items-center gap-1 self-start rounded text-sm text-muted hover:text-text"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Batches
      </Link>
      {summary && (
        <Link
          to={ROUTES.automation(summary.automationId)}
          data-testid="batch-automation-link"
          className="min-w-0 text-sm break-words text-accent hover:underline"
        >
          {summary.automationName}
        </Link>
      )}
    </div>
  );

  let body: React.ReactNode;
  if (summary) {
    body = (
      <StandaloneBatch
        summary={summary}
        detail={state}
        onReload={() => {
          reload();
        }}
      />
    );
  } else if (state.status === "error") {
    body = <ErrorState title="Could not load the batch" error={state.error} onRetry={reload} />;
  } else if (state.status === "missing" || state.status === "unsupported") {
    body = (
      <EmptyState
        icon={<Layers className="size-8" />}
        title="Batch not found"
        description={
          state.status === "unsupported"
            ? "This coordinator does not show batches."
            : "It may have been removed. Batches that ran are listed under Batches."
        }
        action={{ label: "All batches", to: ROUTES.batches }}
      />
    );
  } else body = <LoadingState label="Loading the batch…" />;

  return (
    <div
      data-testid="automation-batch"
      className={cn("flex w-full min-w-0 flex-col gap-4 px-4 py-4 md:px-6")}
    >
      {back}
      {body}
    </div>
  );
}
