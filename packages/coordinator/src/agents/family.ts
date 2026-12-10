import type { Session } from "@pifi/protocol";
import { familyStarterIds } from "../policies/launch.js";
import type { Store } from "../store.js";

/** Sessions a session started with `pifi_start_session`, archived ones included. */
export function startedChildren(store: Store, sessionId: string): Session[] {
  return store.sessions.list(
    "json_extract(json, '$.startedBy.kind') = 'session' AND json_extract(json, '$.startedBy.sessionId') = ?",
    [sessionId],
  );
}

/** Every session below this one in its family, at any level (bounded). */
export function familyDescendants(store: Store, sessionId: string): Session[] {
  const out: Session[] = [];
  const seen = new Set([sessionId]);
  let level = [sessionId];
  for (let depth = 0; depth < 4 && level.length; depth++) {
    const next: string[] = [];
    for (const id of level) {
      for (const child of startedChildren(store, id)) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        out.push(child);
        next.push(child.id);
      }
    }
    level = next;
  }
  return out;
}

/** A task run's token and cost budget, shared with the sessions its session started. */
export interface FamilyBudget {
  /** The session whose run carries the budget: this one, or the nearest session above it. */
  ownerSessionId: string;
  maxTokens: number | null;
  maxCostUsd: number | null;
  /** Usage of the owner and every session below it; null when none reported any. */
  tokens: number | null;
  costUsd: number | null;
  /** Whether any session below the owner counts toward it. */
  shared: boolean;
  /** Usage reached a limit. */
  spent: boolean;
}

/**
 * The run budget that binds a session: its own run's token and cost limits, or those of the
 * nearest session above it whose run has them. Usage is the whole family below that session,
 * so starting sessions is not a way around a run's budget. Null when no run budget applies.
 */
export function familyBudget(store: Store, session: Session): FamilyBudget | null {
  const lookup = (id: string) => store.sessions.get(id);
  const chain = [session, ...familyStarterIds(session, lookup).flatMap((id) => lookup(id) ?? [])];
  for (const candidate of chain) {
    const run = candidate.runId ? store.runs.get(candidate.runId) : undefined;
    if (!run?.limits.enabled) continue;
    const { maxTokens, maxCostUsd } = run.limits;
    if (maxTokens === null && maxCostUsd === null) continue;
    const below = familyDescendants(store, candidate.id);
    let tokens: number | null = null;
    let costUsd: number | null = null;
    for (const s of [candidate, ...below]) {
      if (s.stats?.tokens != null) tokens = (tokens ?? 0) + s.stats.tokens;
      if (s.stats?.costUsd != null) costUsd = (costUsd ?? 0) + s.stats.costUsd;
    }
    const spent =
      (maxTokens !== null && tokens !== null && tokens >= maxTokens) ||
      (maxCostUsd !== null && costUsd !== null && costUsd >= maxCostUsd);
    return {
      ownerSessionId: candidate.id,
      maxTokens,
      maxCostUsd,
      tokens,
      costUsd,
      shared: below.length > 0,
      spent,
    };
  }
  return null;
}
