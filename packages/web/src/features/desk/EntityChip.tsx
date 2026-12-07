import { Archive } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { EntityLinkRenderer } from "../../components/intent/entityLinks";
import { StatusChip } from "../../components/ui/StatusChip";
import { cn } from "../../lib/cn";
import { sessionsNeedingAttention } from "../../sync/selectors";
import { useSyncStore } from "../../sync/store";

/** `/code/<id>` or `/tasks/<id>`: the entity a Desk link names, or null for any other link. */
export function entityOf(href: string): { kind: "session" | "task"; id: string } | null {
  const session = /^\/code\/([^/?#]+)$/.exec(href);
  if (session) return { kind: "session", id: decodeURIComponent(session[1]!) };
  const task = /^\/tasks\/([^/?#]+)$/.exec(href);
  if (task) return { kind: "task", id: decodeURIComponent(task[1]!) };
  return null;
}

/**
 * A link to a session or task with its live state, read from PiFi's own store, not from the text
 * around it: when the Desk says "done" and the chip says "Failed", the chip is right.
 */
export function EntityChip({
  kind,
  id,
  label,
}: {
  kind: "session" | "task";
  id: string;
  label: ReactNode;
}) {
  const session = useSyncStore((s) => (kind === "session" ? s.sessions[id] : undefined));
  const task = useSyncStore((s) => (kind === "task" ? s.tasks[id] : undefined));
  const waiting = useSyncStore((s) =>
    kind === "session" ? sessionsNeedingAttention(s.attention, s.interactions).has(id) : false,
  );
  const to =
    kind === "session" ? `/code/${encodeURIComponent(id)}` : `/tasks/${encodeURIComponent(id)}`;
  let status: ReactNode = null;
  if (session) {
    status = session.archivedAt ? (
      <StatusChip
        kind="custom"
        size="sm"
        status={{ label: "Archived", icon: Archive, tone: "neutral" }}
      />
    ) : (
      <StatusChip kind="runtime" size="sm" value={waiting ? "waiting_input" : session.runtime} />
    );
  } else if (task) {
    status = <StatusChip kind="task" size="sm" value={task.state} />;
  }
  return (
    <Link
      to={to}
      data-testid="entity-chip"
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-surface-2 px-1.5 py-0.5 align-middle text-sm no-underline hover:bg-surface-3",
      )}
    >
      <span className="min-w-0 truncate">{label}</span>
      {status ?? <span className="text-xs text-muted">not found</span>}
    </Link>
  );
}

/** Markdown links to sessions and tasks become live chips. */
export const renderEntityLink: EntityLinkRenderer = (href, children) => {
  const entity = entityOf(href);
  return entity ? <EntityChip kind={entity.kind} id={entity.id} label={children} /> : null;
};
