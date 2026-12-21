/**
 * The session feeds (`GET /api/session-feeds`), polled while something on the page shows them: one shared,
 * reference-counted, single-flight poll, every 10 s while feeds exist and every 60 s while none do. Memory only;
 * sign-out, a lost connection and a hidden page stop it, and a late reply from before is dropped. A failure never
 * marks PiFi offline: the rows age out after 35 s without a good reply.
 */
import { type HostFeed, SESSION_FEED_TTL_MS, SessionFeedsResponse } from "@pifi/protocol";
import { useEffect } from "react";
import { create } from "zustand";
import { apiGet } from "../../sync/api";
import { useSyncStore } from "../../sync/store";

/** The web API level that serves `/api/session-feeds`. */
export const FEEDS_API_LEVEL = 28;
export const FEEDS_POLL_MS = 10_000;
export const FEEDS_IDLE_POLL_MS = 60_000;

interface FeedsState {
  feeds: HostFeed[];
  /** When the last good reply arrived (ms), or null. */
  fetchedAt: number | null;
}

export const useFeedsStore = create<FeedsState>(() => ({ feeds: [], fetchedAt: null }));

const NO_FEEDS: HostFeed[] = [];
let subscribers = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let inflight: AbortController | null = null;
let generation = 0;

function clearTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

/** Stop polling and forget what was read (sign-out, nothing shows them). */
export function resetFeeds(): void {
  generation++;
  clearTimer();
  inflight?.abort();
  inflight = null;
  useFeedsStore.setState({ feeds: NO_FEEDS, fetchedAt: null });
}

function canPoll(): boolean {
  const s = useSyncStore.getState();
  return (
    subscribers > 0 &&
    s.connection.state === "live" &&
    (s.serverApiLevel ?? 0) >= FEEDS_API_LEVEL &&
    (typeof document === "undefined" || document.visibilityState !== "hidden")
  );
}

function expire(now = Date.now()) {
  const { fetchedAt, feeds } = useFeedsStore.getState();
  if (feeds.length > 0 && (fetchedAt === null || now - fetchedAt > SESSION_FEED_TTL_MS))
    useFeedsStore.setState({ feeds: NO_FEEDS });
}

function schedule(ms: number) {
  clearTimer();
  if (subscribers > 0) timer = setTimeout(() => void poll(), ms);
}

/** One read (never two at once); schedules the next. */
export async function poll(): Promise<void> {
  if (inflight) return;
  if (!canPoll()) {
    clearTimer();
    expire();
    return;
  }
  const gen = generation;
  const ctl = new AbortController();
  inflight = ctl;
  try {
    const res = SessionFeedsResponse.parse(
      await apiGet<unknown>("/api/session-feeds", undefined, ctl.signal),
    );
    if (gen !== generation) return;
    useFeedsStore.setState({ feeds: res.feeds, fetchedAt: Date.now() });
  } catch {
    if (gen !== generation) return;
    expire();
  } finally {
    if (inflight === ctl) inflight = null;
  }
  if (gen === generation)
    schedule(useFeedsStore.getState().feeds.length > 0 ? FEEDS_POLL_MS : FEEDS_IDLE_POLL_MS);
}

function wake() {
  if (canPoll()) void poll();
  else {
    clearTimer();
    inflight?.abort();
    inflight = null;
    expire();
  }
}

let listening = false;
function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  document.addEventListener("visibilitychange", wake);
  useSyncStore.subscribe((s, prev) => {
    // Sign-out resets the sync store: the feeds go with it.
    if (prev.hydrated && !s.hydrated) resetFeeds();
    if (s.connection.state !== prev.connection.state || s.serverApiLevel !== prev.serverApiLevel)
      wake();
  });
}

/** The feeds, polled while this is mounted (and anything else that asks). */
export function useSessionFeeds(): HostFeed[] {
  useEffect(() => {
    listen();
    subscribers++;
    if (subscribers === 1) wake();
    return () => {
      subscribers--;
      if (subscribers === 0) {
        clearTimer();
        inflight?.abort();
        inflight = null;
      }
    };
  }, []);
  return useFeedsStore((s) => s.feeds);
}
