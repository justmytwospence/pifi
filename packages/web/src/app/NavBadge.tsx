import { useMemo } from "react";
import { CountBadge } from "../components/ui/Badge";
import {
  batchRefreshKey,
  linkedToAutomation,
  openAttentionCount,
} from "../features/attention/logic";
import { useBatches } from "../features/automations/useBatches";
import { useOpenDecisions } from "../features/decisions/useDecisions";
import { cn } from "../lib/cn";
import { useNoticeCounts } from "../sync/notices";
import { useOpenAttention, useSyncStore } from "../sync/store";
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

/**
 * What the Attention destination counts: one row per item, per coordinated batch with requests,
 * and per decision that sits with neither (the Attention page's Open tab counts the same way).
 */
export function useAttentionBadgeCount(): number {
  const open = useOpenAttention();
  const tasks = useSyncStore((s) => s.tasks);
  const { decisions } = useOpenDecisions();
  const linked = useMemo(
    () => linkedToAutomation(open, tasks, decisions),
    [open, tasks, decisions],
  );
  const refreshKey = useMemo(
    () => batchRefreshKey(open, decisions, tasks),
    [open, decisions, tasks],
  );
  const { batches } = useBatches({ enabled: linked, refreshKey });
  return openAttentionCount(open, decisions, Date.now(), tasks, batches);
}

function AttentionBadge({ compact, className }: { compact: boolean; className?: string }) {
  const count = useAttentionBadgeCount();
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
