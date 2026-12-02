import { useId, useState } from "react";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button";
import { formatRelative } from "../../lib/time";
import { errorMessage, isApiError } from "../../sync/api";
import type { IssueInventory } from "./useIssueInventory";

export function InventoryStatus({ inventory }: { inventory: IssueInventory }) {
  const { description, kind, loading, partial, error, lastSuccess, readerFailed, refresh } =
    inventory;
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const { sources } = description;
  // The oldest sync is the one that bounds how fresh the whole list is.
  const synced = sources.length
    ? sources.every((s) => s.lastSyncedAt)
      ? sources.map((s) => s.lastSyncedAt as string).sort()[0]
      : null
    : undefined;
  const action = "text-accent hover:underline disabled:opacity-55";
  return (
    <div className="space-y-1 text-xs text-muted">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0">
          {description.summary}
          {synced !== undefined && (
            <span title={synced ?? undefined}>
              {synced ? ` · synced ${formatRelative(synced)}` : " · not synced yet"}
            </span>
          )}
          {kind === "repository" && lastSuccess && (
            <span title={lastSuccess}> · read {formatRelative(lastSuccess)}</span>
          )}
        </span>
        {sources.length > 0 && (
          <button
            type="button"
            className={action}
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? "Hide sources" : "Sources"}
          </button>
        )}
        {refresh && (
          <button type="button" className={action} disabled={loading} onClick={refresh}>
            Refresh
          </button>
        )}
        {description.openIssuesUrl && (
          <a
            className={action}
            href={description.openIssuesUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open on GitHub
          </a>
        )}
      </div>
      {open && (
        <ul id={detailsId} className="space-y-0.5 border-l border-border pl-2">
          {sources.map((source) => (
            <li key={source.id}>
              {source.name}
              {source.description ? `: ${source.description}` : ""}
              <span title={source.lastSyncedAt ?? undefined}>
                {source.lastSyncedAt
                  ? ` · synced ${formatRelative(source.lastSyncedAt)}`
                  : " · no successful sync yet"}
              </span>
            </li>
          ))}
        </ul>
      )}
      {sources.map((source) =>
        source.lastError ? (
          <p key={source.id} role="status" className="text-warning">
            {source.lastSyncedAt
              ? `Showing last-known issues from ${source.name} — sync failed`
              : `${source.name} sync failed`}
            : {source.lastError}
          </p>
        ) : source.paused ? (
          <p key={source.id} role="status" className="text-warning">
            {source.name} sync paused. Its issues are not being updated.
          </p>
        ) : null,
      )}
      {kind === "repository" && (
        <>
          {partial && <p role="status">Searching loaded issues · More issues may be available.</p>}
          {error != null && (
            <p role="status" className="text-warning">
              {lastSuccess
                ? readerFailed === "more"
                  ? "Showing loaded issues — loading more failed"
                  : "Showing cached issues — refresh failed"
                : "Repository issues unavailable"}
              : {errorMessage(error)}
              {isApiError(error, "unsupported_capability") &&
                " Update a checkout’s host agent to browse repository issues here."}
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function InventoryEmpty({
  inventory,
  filtered,
  onNavigate,
}: {
  inventory: IssueInventory;
  filtered: boolean;
  onNavigate?: () => void;
}) {
  if (inventory.loading)
    return (
      <p role="status" className="text-sm text-muted">
        Loading issues…
      </p>
    );
  if (inventory.kind === "repository" && inventory.error != null) return null;
  const empty =
    inventory.kind === "repository" && inventory.partial
      ? {
          title: "No matches in loaded issues",
          description: "Load more issues to continue, or change the filters.",
        }
      : inventory.description.emptyState(
          filtered && (inventory.kind !== "repository" || inventory.allItems.length > 0),
        );
  return (
    <div className="space-y-1 text-sm">
      <p className="font-medium">{empty.title}</p>
      <p className="text-muted">{empty.description}</p>
      {empty.action && (
        <Link className="text-accent hover:underline" to={empty.action.to} onClick={onNavigate}>
          {empty.action.label}
        </Link>
      )}
    </div>
  );
}

export function InventoryMore({ inventory }: { inventory: IssueInventory }) {
  return (
    inventory.loadMore && (
      <Button type="button" size="sm" disabled={inventory.loading} onClick={inventory.loadMore}>
        {inventory.loading ? "Loading issues…" : "Load more"}
      </Button>
    )
  );
}
