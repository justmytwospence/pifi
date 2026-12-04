import {
  type AttentionItem,
  type Interaction,
  isInputAttentionReason,
  type Session,
} from "@pifi/protocol";
import { create } from "zustand";
import {
  isOpenAttention,
  isPendingInteraction,
  sessionsNeedingAttention,
} from "../../sync/selectors";
import { useSyncStore } from "../../sync/store";
import { buildSessionList, navOrderIds } from "../code/model";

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
  order: string[];
  sessions: Record<string, Session>;
  attention: Record<string, AttentionItem>;
  interactions: Record<string, Interaction>;
  visits: Record<string, number>;
  current: string | null;
}

/**
 * Sessions in the order "next that needs you" visits them (herdr's agent-cycle): needs input and
 * not seen since, then finished or failed and unread, then needs input already seen, then the rest
 * least recently visited first. The current session is left out.
 */
export function attentionCycle(input: CycleInput): string[] {
  const { order, sessions, attention, interactions, visits, current } = input;
  const needing = sessionsNeedingAttention(attention, interactions);
  const universe = new Set<string>(order);
  for (const id of needing) universe.add(id);
  for (const s of Object.values(sessions)) if (s.unreadSince) universe.add(s.id);

  const needsSince = new Map<string, number>();
  const note = (id: string, at: string) => {
    const t = Date.parse(at);
    if (Number.isFinite(t)) needsSince.set(id, Math.min(needsSince.get(id) ?? t, t));
  };
  for (const a of Object.values(attention)) {
    if (a.sessionId && isOpenAttention(a) && isInputAttentionReason(a.reason))
      note(a.sessionId, a.createdAt);
  }
  for (const i of Object.values(interactions)) {
    if (isPendingInteraction(i)) note(i.sessionId, i.createdAt);
  }

  const rows: { id: string; tier: number; key: number; at: number }[] = [];
  universe.forEach((id) => {
    const s = sessions[id];
    if (!s || id === current || s.archivedAt !== null || s.parentSessionId) return;
    const needs = needing.has(id);
    const since = needsSince.get(id) ?? Date.parse(s.lastActivityAt);
    const visited = visits[id] ?? 0;
    let tier: number;
    let key: number;
    if (needs && visited < since) {
      tier = 0;
      key = since;
    } else if (s.unreadSince) {
      tier = 1;
      key = Date.parse(s.unreadSince);
    } else if (needs) {
      tier = 2;
      key = since;
    } else {
      tier = 3;
      key = visited;
    }
    const at = order.indexOf(id);
    rows.push({ id, tier, key: Number.isFinite(key) ? key : 0, at: at < 0 ? 1e9 : at });
  });
  rows.sort((a, b) => a.tier - b.tier || a.key - b.key || a.at - b.at || a.id.localeCompare(b.id));
  return rows.map((r) => r.id);
}

/** The next or previous session in a list, wrapping; null when there is nowhere else to go. */
export function nextInList(order: string[], current: string | null, dir: 1 | -1): string | null {
  if (order.length === 0) return null;
  const i = current ? order.indexOf(current) : -1;
  if (i === -1) return dir === 1 ? order[0]! : order[order.length - 1]!;
  if (order.length === 1) return null;
  return order[(i + dir + order.length) % order.length]!;
}
