import type { Session } from "@pifi/protocol";
import { useMemo } from "react";
import { Link } from "react-router";
import { cn } from "../../lib/cn";
import { useSyncStore } from "../../sync/store";
import { startedBySession } from "../desk/provenance";
import { familyPills } from "../families/attentionFamily";
import { useFamilies } from "../families/useFamilies";

const PILL = "min-w-0 max-w-full truncate rounded-full px-2 py-0.5 text-xs phone:text-footnote";
const QUIET = cn(PILL, "border border-border text-muted");

/**
 * The phone's counterpart of the conversation header's family pills (the header's row has no room
 * for them): who started this session, whom it waits on and which session it started needs you.
 * Wraps to more lines instead of cutting a pill off at the screen's edge; nothing renders when
 * the session has no family.
 */
export function MobileFamilyPills({ session }: { session: Session }) {
  const parentId = startedBySession(session);
  const parentTitle = useSyncStore((st) =>
    parentId ? (st.sessions[parentId]?.title ?? null) : null,
  );
  const sessions = useSyncStore((st) => st.sessions);
  const attention = useSyncStore((st) => st.attention);
  const families = useFamilies(session.lastActivityAt);
  const { waitingOn, childNeedsInput } = useMemo(
    () => familyPills(session, sessions, families, attention),
    [session, sessions, families, attention],
  );
  if (!parentId && !waitingOn && !childNeedsInput) return null;
  return (
    <div data-testid="family-pills" className="flex min-w-0 flex-wrap gap-1.5 px-screen pb-1.5">
      {parentId && (
        <Link
          to={`/code/${encodeURIComponent(parentId)}`}
          data-testid="started-by-session"
          title={`Started by ${parentTitle ?? "another session"}`}
          className={cn(QUIET, "hover:text-text")}
        >
          Started by {parentTitle ?? "another session"}
        </Link>
      )}
      {waitingOn &&
        (waitingOn.to ? (
          <Link
            to={waitingOn.to}
            data-testid="waiting-on"
            title={waitingOn.title}
            className={cn(QUIET, "hover:text-text")}
          >
            {waitingOn.label}
          </Link>
        ) : (
          <span data-testid="waiting-on" title={waitingOn.title} className={QUIET}>
            {waitingOn.label}
          </span>
        ))}
      {childNeedsInput && (
        <Link
          to={childNeedsInput.to}
          data-testid="child-needs-input"
          title={childNeedsInput.title}
          className={cn(PILL, "bg-warning-soft font-medium text-warning hover:underline")}
        >
          {childNeedsInput.label}
        </Link>
      )}
    </div>
  );
}
