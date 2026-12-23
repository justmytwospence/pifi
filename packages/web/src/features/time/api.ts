import type {
  LedgerSessions,
  LedgerSettingsView,
  LedgerSummary,
  LedgerTimeline,
  LedgerWaiting,
  QuotaForecast,
} from "@pifi/protocol";
import { useEffect } from "react";
import { prefetchResource, useApiResource, useResource } from "../../lib/useResource";
import { apiGet } from "../../sync/api";
import type { TimeState } from "./useTime";

const REFRESH_MS = 60_000;
/** Answers are kept by request, so going back to a view (or a range) shows it at once. */
const CACHED = { refreshMs: REFRESH_MS, cache: true } as const;
const iso = (d: Date) => d.toISOString();
const boundsParam = (b: Date[]) => b.map(iso).join(",");

interface Request<T> {
  key: string;
  fetch: (signal: AbortSignal) => Promise<T>;
}

function summaryRequest(
  bounds: Date[],
  scope: string | null,
  project: string | null,
): Request<LedgerSummary> {
  const b = boundsParam(bounds);
  return {
    key: `summary|${b}|${scope}|${project}`,
    fetch: (signal) =>
      apiGet<LedgerSummary>("/api/ledger/summary", { bounds: b, scope, project }, signal),
  };
}

function waitingRequest(
  bounds: Date[],
  scope: string | null,
  project: string | null,
): Request<LedgerWaiting> {
  const b = boundsParam(bounds);
  return {
    key: `waiting|${b}|${scope}|${project}`,
    fetch: (signal) =>
      apiGet<LedgerWaiting>("/api/ledger/waiting", { bounds: b, scope, project }, signal),
  };
}

function timelineRequest(from: Date, to: Date, scope: string | null): Request<LedgerTimeline> {
  return {
    key: `timeline|${from.getTime()}|${to.getTime()}|${scope}`,
    fetch: (signal) =>
      apiGet<LedgerTimeline>(
        "/api/ledger/timeline",
        { from: iso(from), to: iso(to), scope },
        signal,
      ),
  };
}

export function useSummary(
  bounds: Date[],
  scope: string | null,
  project: string | null = null,
  enabled = true,
) {
  const r = summaryRequest(bounds, scope, project);
  return useResource<LedgerSummary>(enabled ? r.key : null, r.fetch, CACHED);
}

export function useWaiting(bounds: Date[], scope: string | null, project: string | null = null) {
  const r = waitingRequest(bounds, scope, project);
  return useResource<LedgerWaiting>(r.key, r.fetch, CACHED);
}

export function useTimeline(from: Date, to: Date, scope: string | null) {
  const r = timelineRequest(from, to, scope);
  return useResource<LedgerTimeline>(r.key, r.fetch, CACHED);
}

function sessionsRequest(
  from: Date,
  to: Date,
  scope: string | null,
  project: string | null,
): Request<LedgerSessions> {
  return {
    key: `sessions|${from.getTime()}|${to.getTime()}|${scope}|${project ?? "*"}`,
    fetch: (signal) =>
      apiGet<LedgerSessions>(
        "/api/ledger/sessions",
        { from: iso(from), to: iso(to), scope, project },
        signal,
      ),
  };
}

/** One project's Pi sessions; nothing without a project. */
export function useLedgerSessions(
  from: Date,
  to: Date,
  scope: string | null,
  project: string | null,
) {
  const r = sessionsRequest(from, to, scope, project);
  return useResource<LedgerSessions>(project ? r.key : null, r.fetch, CACHED);
}

/** Every project's Pi sessions (the most recent 500), for the Overview's map. */
export function useRangeSessions(from: Date, to: Date, scope: string | null) {
  const r = sessionsRequest(from, to, scope, null);
  return useResource<LedgerSessions>(r.key, r.fetch, CACHED);
}

/** Every subscription's limits, whatever range, scope or project the page shows. */
export function useQuotas() {
  return useResource<QuotaForecast>(
    "quotas",
    (signal) => apiGet<QuotaForecast>("/api/ledger/quotas", undefined, signal),
    CACHED,
  );
}

export function useLedgerSettings() {
  return useApiResource<LedgerSettingsView>("/api/settings/ledger");
}

/**
 * Ask for what the other Time views need while the current one is on screen, so switching views
 * never waits on the network. The requests match the views' own, key for key.
 */
export function usePrefetchTime(time: TimeState): void {
  const { bounds, scopeId, project, strip } = time;
  useEffect(() => {
    const t = setTimeout(() => {
      const all = [
        summaryRequest(bounds, scopeId, null),
        waitingRequest(bounds, scopeId, null),
        sessionsRequest(bounds[0]!, bounds[bounds.length - 1]!, scopeId, null),
        ...(project
          ? [summaryRequest(bounds, scopeId, project), waitingRequest(bounds, scopeId, project)]
          : []),
      ];
      for (const r of all) prefetchResource(r.key, r.fetch as (s: AbortSignal) => Promise<unknown>);
      const tl = timelineRequest(strip[0]!, strip[7]!, scopeId);
      prefetchResource(tl.key, tl.fetch);
    }, 150);
    return () => clearTimeout(t);
  }, [bounds, scopeId, project, strip]);
}
