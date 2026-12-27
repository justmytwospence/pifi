import { useMemo } from "react";
import { CountBadge } from "../components/ui/Badge";
import {
  activityCount,
  batchRefreshKey,
  linkedToAutomation,
  openAttentionCount,
} from "../features/attention/logic";
import { useBatches } from "../features/automations/useBatches";
import { useOpenDecisions } from "../features/decisions/useDecisions";
import { feedAttention } from "../features/feeds/model";
import { useSessionFeeds } from "../features/feeds/store";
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
  kind: "attention" | "activity" | "sessions";
  compact: boolean;
  className?: string;
}) {
  if (kind === "activity") return <ActivityBadge compact={compact} className={className} />;
  if (kind === "attention") return <AttentionBadge compact={compact} className={className} />;
  return <SessionsBadge compact={compact} className={className} />;
}

/** Open items and decisions, and the batches they may fold into. */
function useAttentionFacts() {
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
  return { open, tasks, decisions, batches };
}

/**
 * What the Activity destination counts: one row per item, per coordinated batch with requests,
 * and per decision that sits with neither (its Open tab counts the same way).
 */
export function useAttentionBadgeCount(): number {
  const { open, tasks, decisions, batches } = useAttentionFacts();
  return openAttentionCount(open, decisions, Date.now(), tasks, batches);
}

/** The part of that count the Sessions list has no row for: its one Activity row. */
export function useActivityCount(): number {
  const { open, tasks, decisions, batches } = useAttentionFacts();
  const sessions = useSyncStore((s) => s.sessions);
  return activityCount(open, decisions, sessions, Date.now(), tasks, batches);
}

/** Sessions other runtimes own that wait on you or failed (session feeds): counted once, in the web's badge. */
export function useExternalAttentionCount(): number {
  const feeds = useSessionFeeds();
  const hosts = useSyncStore((s) => s.hosts);
  return useMemo(() => feedAttention(feeds, hosts).length, [feeds, hosts]);
}

function AttentionBadge({ compact, className }: { compact: boolean; className?: string }) {
  const count = useAttentionBadgeCount() + useExternalAttentionCount();
  return <CountBadge count={count} label="need attention" solid={compact} className={className} />;
}

/** Beside the Sessions badge: only what no session row already counts. */
function ActivityBadge({ compact, className }: { compact: boolean; className?: string }) {
  const count = useActivityCount() + useExternalAttentionCount();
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
