import type { AttentionItem, Interaction, Session } from "@pifi/protocol";
import { create } from "zustand";
import {
  isOpenAttention,
  isPendingInteraction,
  sessionsNeedingAttention,
} from "../../sync/selectors";
import { useSyncStore } from "../../sync/store";
import { buildSessionList, navOrderIds, queueOrder } from "../code/model";

/** The sessions the sidebar shows, top to bottom, published by the Navigator. */
export const useSessionOrder = create<{ ids: string[] }>()(() => ({ ids: [] }));

export function publishSessionOrder(ids: string[]): void {
  const cur = useSessionOrder.getState().ids;
  if (cur.length === ids.length && cur.every((id, i) => id === ids[i])) return;
  useSessionOrder.setState({ ids });
}

/** The sidebar's order; before a Navigator has published, the default list. */
export function sidebarOrder(): string[] {
  const published = useSessionOrder.getState().ids;
  if (published.length > 0) return published;
  const s = useSyncStore.getState();
  const list = buildSessionList(
    {
      projects: s.projects,
      workspaces: s.workspaces,
      sessions: s.sessions,
      hosts: s.hosts,
      attention: s.attention,
      interactions: s.interactions,
      issues: s.issues,
    },
    { filter: "active", groupBy: "status", sort: "activity", needsInputFirst: true, query: "" },
  );
  return navOrderIds(list);
}

export interface CycleInput {
  /** The sessions the sidebar shows; nothing else is cycled through. */
  order: string[];
  sessions: Record<string, Session>;
  attention: Record<string, AttentionItem>;
  interactions: Record<string, Interaction>;
  visits: Record<string, number>;
  current: string | null;
}

/**
 * The shown sessions in the order "next that needs you" visits them (herdr's agent-cycle, see
 * `queueOrder`), without the current one. Archived sessions and subagents are skipped.
 */
export function attentionCycle(input: CycleInput): string[] {
  const { sessions, current } = input;
  const ids = input.order.filter((id) => {
    const s = sessions[id];
    return !!s && s.archivedAt === null && !s.parentSessionId;
  });
  return queueOrder(ids, input, input.visits, current).filter((id) => id !== current);
}

/** The next or previous session in a list, wrapping; null when there is nowhere else to go. */
export function nextInList(order: string[], current: string | null, dir: 1 | -1): string | null {
  if (order.length === 0) return null;
  const i = current ? order.indexOf(current) : -1;
  if (i === -1) return dir === 1 ? order[0]! : order[order.length - 1]!;
  if (order.length === 1) return null;
  return order[(i + dir + order.length) % order.length]!;
}
