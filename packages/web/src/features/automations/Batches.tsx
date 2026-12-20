import type { AutomationBatchSummary } from "@pifi/protocol";
import { Layers } from "lucide-react";
import { useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { ROUTES } from "../../app/routes";
import { useBreakpoint } from "../../app/useBreakpoint";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Screen } from "../../components/ui/Screen";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  UnsupportedCapability,
} from "../../components/ui/states";
import { isUnacknowledgedAttention } from "../../sync/selectors";
import { useSyncStore } from "../../sync/store";
import { StandaloneBatch } from "../attention";
import { BackLink } from "../attention/BatchAttention";
import {
  BatchOverview,
  batchCountsLine,
  batchSessionsLine,
  batchTitle,
  phaseLabel,
} from "./BatchOverview";
import { AutomationsTabs } from "./controls";
import { useBatch, useBatches } from "./useBatches";

export { BatchOverview };

const newestFirst = (a: AutomationBatchSummary, b: AutomationBatchSummary) =>
  b.startedAt.localeCompare(a.startedAt);

/** What started a run, when it was recorded. */
const START_LABEL = { manual: "Started manually", watch: "Found by a poll" } as const;

function BatchLink({ batch }: { batch: AutomationBatchSummary }) {
  const discarded = batch.phase === "discarded";
  // Open requests waiting on you in this run's own tasks, plus its decisions.
  const reviews = useSyncStore((s) => {
    const tasks = new Set(batch.taskIds);
    let n = batch.decisionIds.length;
    for (const a of Object.values(s.attention))
      if (a.taskId && tasks.has(a.taskId) && isUnacknowledgedAttention(a)) n++;
    return n;
  });
  const label = phaseLabel(batch);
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
          <Badge
            tone={
              discarded
                ? "neutral"
                : batch.phase === "finished"
                  ? "success"
                  : label === "Needs you"
                    ? "warning"
                    : "info"
            }
          >
            {label}
          </Badge>
        </span>
        <span className="min-w-0 text-xs break-words text-muted">
          {[batch.projectName, batch.startKind && START_LABEL[batch.startKind]]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <span className="min-w-0 text-sm break-words">{batchCountsLine(batch)}</span>
        {!(batch.changeCount === 0 && batch.phase === "planning") && (
          <span className="min-w-0 text-xs break-words text-muted">{batchSessionsLine(batch)}</span>
        )}
        {reviews > 0 && !discarded && batch.phase !== "finished" && (
          <span data-testid="batch-link-reviews" className="min-w-0 text-xs text-warning">
            {reviews === 1 ? "1 review outstanding" : `${reviews} reviews outstanding`}
          </span>
        )}
      </Link>
    </li>
  );
}

/**
 * `/automations/batches` (shown as Automation runs): every coordinated planning pass, newest first
 * with working ones above finished ones and discarded plans folded away. `?automationId=` shows one automation's.
 */
export function BatchesView() {
  const phone = useBreakpoint() === "mobile";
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
    body = <LoadingState label="Loading runs…" />;
  else if (status === "error")
    body = <ErrorState title="Could not load runs" error={error} onRetry={refresh} />;
  else if (status === "unsupported")
    body = (
      <UnsupportedCapability
        capability="Runs"
        reason="This coordinator does not list automation runs. Each piece of work is still under Activity."
      />
    );
  else if (shown.length === 0)
    body = (
      <EmptyState
        icon={<Layers className="size-8" />}
        title="No runs yet"
        description="When an automation plans several issues together, that run shows up here."
      />
    );
  else
    body = (
      <>
        {active.length > 0 && (
          <section aria-label="Open runs" className="flex min-w-0 flex-col gap-2">
            <h2 className="text-sm font-semibold">In progress</h2>
            <ul className="flex min-w-0 flex-col gap-2">
              {active.map((b) => (
                <BatchLink key={b.id} batch={b} />
              ))}
            </ul>
          </section>
        )}
        {finished.length > 0 && (
          <section aria-label="Finished runs" className="flex min-w-0 flex-col gap-2">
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
    <Screen
      testId="automation-batches"
      title={phone ? "Automations" : "Automation runs"}
      description="Each run of an automation: why it took these issues, how it divided the work and what is waiting."
      subheader={
        <div className="px-screen pb-1 md:px-0 md:pt-4 md:pb-0">
          <AutomationsTabs current="batches" />
        </div>
      }
    >
      <div className="flex w-full min-w-0 flex-col gap-4 px-4 py-4 md:px-6">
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
    </Screen>
  );
}

/**
 * `/automations/batches/:seedId`: one batch as the same full-height workspace as in Attention,
 * with the requests that wait on you answered exactly as there. Discarded plans are read-only.
 */
export function BatchView() {
  const phone = useBreakpoint() === "mobile";
  const { seedId = "" } = useParams();
  const { state, reload } = useBatch(seedId);
  const { batches } = useBatches();
  const cached = batches.find((b) => b.id === seedId);
  const summary = state.status === "done" ? state.batch : cached;

  const back = <BackLink to={ROUTES.batches} label="Runs" />;

  if (summary) {
    const batch = (
      <StandaloneBatch
        summary={summary}
        detail={state}
        back={phone ? null : back}
        onReload={() => {
          reload();
        }}
      />
    );
    if (phone)
      return (
        <Screen
          tabBar="hidden"
          scroll="content"
          testId="automation-batch"
          title="Run"
          back={{ label: "Back to Runs", to: ROUTES.batches }}
        >
          {batch}
        </Screen>
      );
    return (
      <div data-testid="automation-batch" className="absolute inset-0 flex min-w-0 flex-col">
        {batch}
      </div>
    );
  }
  let body: React.ReactNode;
  if (state.status === "error") {
    body = <ErrorState title="Could not load the run" error={state.error} onRetry={reload} />;
  } else if (state.status === "missing" || state.status === "unsupported") {
    body = (
      <EmptyState
        icon={<Layers className="size-8" />}
        title="Run not found"
        description={
          state.status === "unsupported"
            ? "This coordinator does not show automation runs."
            : "It may have been removed. Runs that happened are listed under Runs."
        }
        action={{ label: "All runs", to: ROUTES.batches }}
      />
    );
  } else body = <LoadingState label="Loading the run…" />;

  if (phone)
    return (
      <Screen
        tabBar="hidden"
        testId="automation-batch"
        title="Run"
        back={{ label: "Back to Runs", to: ROUTES.batches }}
      >
        <div className="flex w-full min-w-0 flex-col gap-4 px-4 py-4">{body}</div>
      </Screen>
    );
  return (
    <div
      data-testid="automation-batch"
      className="flex w-full min-w-0 flex-col gap-4 px-4 py-4 md:px-6"
    >
      {back}
      {body}
    </div>
  );
}
