import { CountBadge } from "../components/ui/Badge";
import { cn } from "../lib/cn";
import { useNoticeCounts } from "../sync/notices";
import { useAttentionCount } from "../sync/store";
import { sessionsBadgeItems } from "./navigation";

/** The count pill(s) on a navigation item: attention items, or waiting and finished sessions. */
export function NavBadge({
  kind,
  compact,
  className,
}: {
  kind: "attention" | "sessions";
  compact: boolean;
  className?: string;
}) {
  if (kind === "attention") return <AttentionBadge className={className} />;
  return <SessionsBadge compact={compact} className={className} />;
}

function AttentionBadge({ className }: { className?: string }) {
  const count = useAttentionCount();
  return <CountBadge count={count} label="need attention" className={className} />;
}

function SessionsBadge({ compact, className }: { compact: boolean; className?: string }) {
  const items = sessionsBadgeItems(useNoticeCounts(), compact);
  if (items.length === 0) return null;
  return (
    <span className={cn("inline-flex gap-1", className)}>
      {items.map((i) => (
        <CountBadge key={i.label} count={i.count} label={i.label} tone={i.tone} />
      ))}
    </span>
  );
}
