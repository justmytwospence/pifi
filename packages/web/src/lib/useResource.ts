import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet } from "../sync/api";

/** Thrown when a response does not have the expected shape (render FatalError). */
export class UnexpectedResponseError extends Error {
  constructor(path: string) {
    super(`Unexpected response from ${path}. The coordinator and this app may be out of sync.`);
    this.name = "UnexpectedResponseError";
  }
}

export interface Resource<T> {
  data: T | undefined;
  /** The last error; kept until the next result arrives. */
  error: unknown;
  /** True while a request is in flight (initial fetch, reload or refresh). */
  loading: boolean;
  /** True when the response had an unexpected shape (irrecoverable). */
  fatal: boolean;
  /** Refetch; keeps the last data while loading. */
  reload: () => void;
  /** Replace the data locally (e.g. with a mutation response). */
  setData: (data: T) => void;
  /** True while `data` still belongs to the previous key (the new key has not answered yet). */
  stale: boolean;
}

export interface ResourceOptions {
  /** Refetch on this interval while the page is visible. */
  refreshMs?: number;
  /** Validates the response shape; a failure makes the resource `fatal`. */
  check?: (data: unknown) => boolean;
  /**
   * Keep answers in memory by key: a view that mounts again shows its last answer at once and
   * refreshes behind it, and skips the request when the answer is younger than `freshMs`.
   */
  cache?: boolean;
  /** With `cache`: how long an answer counts as current (default 15 s). */
  freshMs?: number;
}

const CACHE_MAX = 60;
const answers = new Map<string, { data: unknown; at: number }>();
const inflight = new Map<string, Promise<unknown>>();

function remember(key: string, data: unknown): void {
  answers.delete(key);
  answers.set(key, { data, at: Date.now() });
  if (answers.size > CACHE_MAX) answers.delete(answers.keys().next().value as string);
}

/** One request per key at a time, shared by views and prefetches; the answer is kept. */
function shared<T>(key: string, fetcher: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const p = fetcher(new AbortController().signal)
    .then((d) => {
      remember(key, d);
      return d;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Fetch a cached resource before the view that shows it mounts. Does nothing while it is current. */
export function prefetchResource<T>(
  key: string,
  fetcher: (signal: AbortSignal) => Promise<T>,
  freshMs = 15_000,
): void {
  const hit = answers.get(key);
  if (hit && Date.now() - hit.at < freshMs) return;
  void shared(key, fetcher).catch(() => {});
}

/** Forget cached answers (tests, sign-out). */
export function clearResourceCache(): void {
  answers.clear();
  inflight.clear();
}

/**
 * Fetch a resource. `key` changes trigger a refetch; null skips fetching. Errors
 * keep the last good data so views can show last-known state.
 */
export function useResource<T>(
  key: string | null,
  fetcher: (signal: AbortSignal) => Promise<T>,
  opts: ResourceOptions = {},
): Resource<T> {
  const cached = opts.cache && key !== null ? answers.get(key) : undefined;
  const [data, setDataState] = useState<T | undefined>(cached?.data as T | undefined);
  // The key `data` answers; with it a view can tell fresh data from the previous key's.
  const [dataKey, setDataKey] = useState<string | null>(cached ? key : null);
  const [error, setError] = useState<unknown>(null);
  const [fatal, setFatal] = useState(false);
  const [loading, setLoading] = useState(key !== null && !cached);
  const [nonce, setNonce] = useState(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const checkRef = useRef(opts.check);
  checkRef.current = opts.check;
  const cache = opts.cache === true;
  const freshMs = opts.freshMs ?? 15_000;
  const lastNonce = useRef(0);

  useEffect(() => {
    if (key === null) {
      setLoading(false);
      return;
    }
    const forced = nonce !== lastNonce.current;
    lastNonce.current = nonce;
    if (cache && !forced) {
      const hit = answers.get(key);
      if (hit && Date.now() - hit.at < freshMs) {
        setDataState(hit.data as T);
        setDataKey(key);
        setError(null);
        setLoading(false);
        return;
      }
    }
    const ctrl = new AbortController();
    setLoading(true);
    const request = cache
      ? shared(key, (signal) => fetcherRef.current(signal))
      : fetcherRef.current(ctrl.signal);
    request
      .then((d) => {
        if (ctrl.signal.aborted) return;
        const check = checkRef.current;
        if (check && !check(d)) {
          setError(new UnexpectedResponseError(key));
          setFatal(true);
          return;
        }
        setDataState(d);
        setDataKey(key);
        setError(null);
        setFatal(false);
      })
      .catch((e) => {
        if (ctrl.signal.aborted || (e instanceof DOMException && e.name === "AbortError")) return;
        setError(e);
        setFatal(false);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [key, nonce, cache, freshMs]);

  useEffect(() => {
    if (!opts.refreshMs || key === null) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") setNonce((n) => n + 1);
    }, opts.refreshMs);
    return () => clearInterval(t);
  }, [opts.refreshMs, key]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const setData = useCallback(
    (d: T) => {
      setDataState(d);
      setDataKey(key);
      if (cache && key !== null) remember(key, d);
      setError(null);
      setFatal(false);
      setLoading(false);
    },
    [key, cache],
  );
  // A key that changed since `data` arrived: show its cached answer at once when there is one.
  const jump = cache && key !== null && dataKey !== key ? answers.get(key) : undefined;
  const shown = jump ? (jump.data as T) : data;
  const stale = key !== null && shown !== undefined && !jump && dataKey !== null && dataKey !== key;
  return { data: shown, error, loading, fatal, reload, setData, stale };
}

/** GET an API path as a resource. `check` validates the response shape. */
export function useApiResource<T>(
  path: string | null,
  check?: (data: unknown) => boolean,
): Resource<T> {
  return useResource<T>(
    path,
    (signal) => apiGet<T>(path as string, undefined, signal),
    check ? { check } : undefined,
  );
}

/** True for a plain JSON object. */
export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
