import type { ReactNode } from "react";
import { EmptyState, ErrorState, PageLoading } from "../../components/ui";
import { cn } from "../../lib/cn";
import type { Resource } from "../../lib/useResource";

/**
 * Loading and error states of one request. Data stays on screen while it refreshes; it is dimmed
 * only while it still belongs to the previous range or scope.
 */
export function Gate<T>({
  res,
  label,
  children,
}: {
  res: Resource<T>;
  label: string;
  children: (data: T) => ReactNode;
}) {
  if (res.data === undefined) {
    if (res.error)
      return (
        <ErrorState title={`Could not load ${label}`} error={res.error} onRetry={res.reload} />
      );
    return <PageLoading label={`Loading ${label}\u2026`} />;
  }
  // The request for what is asked now failed: say so instead of showing the previous answer.
  if (res.stale && res.error) {
    return <ErrorState title={`Could not load ${label}`} error={res.error} onRetry={res.reload} />;
  }
  return (
    <div
      className={cn("flex min-h-0 flex-1 flex-col transition-opacity", res.stale && "opacity-60")}
    >
      {children(res.data)}
    </div>
  );
}

/**
 * A focused project's answer, once it is the answer to what is asked now. Until then the page
 * keeps showing `whole` (all projects), dimmed by its own Gate, never another project's numbers.
 */
export function fresh<T>(one: Resource<T>, whole: T): T {
  return one.data !== undefined && !one.stale && !one.error ? one.data : whole;
}

export function NoHosts() {
  return (
    <EmptyState
      title="No host reports time data yet"
      description="Hosts report after they update to this version. Past sessions are read the first time they do."
    />
  );
}
