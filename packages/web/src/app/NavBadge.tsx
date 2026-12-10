import { CountBadge } from "../components/ui/Badge";
import { attachDecisions, visibleAttention } from "../features/attention/logic";
import { isSnoozed, useOpenDecisions } from "../features/decisions/useDecisions";
import { cn } from "../lib/cn";
import { useNoticeCounts } from "../sync/notices";
import { useAttentionCount, useOpenAttention } from "../sync/store";
import { sessionsBadgeItems } from "./navigation";

/**
 * The count pill(s) on a navigation item: attention items, or waiting and finished sessions.
 * Compact badges sit over an icon (and the bar's active pill), so they are filled, not tinted.
 */
export function NavBadge({
  kind,
  compact,
  className,
}: {
  kind: "attention" | "sessions";
  compact: boolean;
  className?: string;
}) {
  if (kind === "attention") return <AttentionBadge compact={compact} className={className} />;
  return <SessionsBadge compact={compact} className={className} />;
}

function AttentionBadge({ compact, className }: { compact: boolean; className?: string }) {
  // A decision that sits with an open item is that item: only the others add to the count.
  const open = useOpenAttention();
  const { decisions } = useOpenDecisions();
  const now = Date.now();
  const { loose } = attachDecisions(
    visibleAttention(open, "open"),
    decisions.filter((d) => !isSnoozed(d, now)),
  );
  const count = useAttentionCount() + loose.length;
  return <CountBadge count={count} label="need attention" solid={compact} className={className} />;
}

function SessionsBadge({ compact, className }: { compact: boolean; className?: string }) {
  const items = sessionsBadgeItems(useNoticeCounts(), compact);
  if (items.length === 0) return null;
  return (
    <span className={cn("inline-flex gap-1", className)}>
      {items.map((i) => (
        <CountBadge key={i.label} count={i.count} label={i.label} tone={i.tone} solid={compact} />
      ))}
    </span>
  );
}
