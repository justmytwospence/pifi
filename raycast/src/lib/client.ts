/**
 * Minimal fetch-based client for the PiFi coordinator REST API.
 * No @raycast/api imports: this module is unit-tested under plain Node.
 */

export type ApiErrorKind =
  | "unreachable" // network failure, DNS, TLS, timeout
  | "unauthorized" // 401: missing, invalid or revoked credential
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "invalid_response" // 2xx that is not the JSON the API promises (wrong URL, captive portal)
  | "api"; // any other error the coordinator reported

export class PifiApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly kind: ApiErrorKind;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, kind: ApiErrorKind, details?: unknown) {
    super(message);
    this.name = "PifiApiError";
    this.status = status;
    this.code = code;
    this.kind = kind;
    this.details = details;
  }
}

export function isPifiApiError(err: unknown): err is PifiApiError {
  return err instanceof PifiApiError;
}

/** True for errors fixed by signing in (again). */
export function isAuthError(err: unknown): boolean {
  return isPifiApiError(err) && err.kind === "unauthorized";
}

export function isUnreachableError(err: unknown): boolean {
  return isPifiApiError(err) && err.kind === "unreachable";
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type QueryValue = string | number | boolean | null | undefined | readonly string[];

export interface ClientOptions {
  coordinatorUrl: string;
  /** Device credential, sent as `Authorization: Bearer`. Omit for the unauthenticated routes. */
  credential?: string | null;
  fetch?: FetchLike;
  /** Per-request timeout; default 30 s. */
  timeoutMs?: number;
}

export interface RequestOptions {
  query?: Record<string, QueryValue>;
  body?: unknown;
  signal?: AbortSignal;
  /** `text`: return the body as a string (for /healthz). Default `json`. */
  parse?: "json" | "text";
}

/**
 * Normalize what a person types for a coordinator: trims, adds `https://` when no scheme was given,
 * drops query, hash and trailing slashes. Throws on anything that is not an http(s) URL.
 */
export function normalizeCoordinatorUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Coordinator URL is empty");
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`Invalid coordinator URL: ${trimmed}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Coordinator URL must be http or https: ${trimmed}`);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function buildQuery(query: Record<string, QueryValue> | undefined): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      if (value.length > 0) params.set(key, value.join(","));
    } else {
      params.set(key, String(value));
    }
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

function kindForStatus(status: number): ApiErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  return "api";
}

export class PifiClient {
  readonly baseUrl: string;
  private readonly credential: string | null;
  private readonly doFetch: FetchLike;
  private readonly timeoutMs: number;

  constructor(opts: ClientOptions) {
    this.baseUrl = normalizeCoordinatorUrl(opts.coordinatorUrl);
    this.credential = opts.credential ?? null;
    this.doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  get hasCredential(): boolean {
    return this.credential !== null && this.credential !== "";
  }

  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.credential) headers.authorization = `Bearer ${this.credential}`;
    // POST bodies are always JSON: the coordinator rejects an empty body that claims to be JSON.
    const body = opts.body !== undefined ? opts.body : method === "GET" || method === "DELETE" ? undefined : {};
    if (body !== undefined) headers["content-type"] = "application/json";

    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    const url = `${this.baseUrl}${path}${buildQuery(opts.query)}`;

    let res: Response;
    try {
      res = await this.doFetch(url, {
        method,
        headers,
        signal,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      const timedOut = timeout.aborted;
      const reason = timedOut ? `timed out after ${Math.round(this.timeoutMs / 1000)}s` : describeFetchError(err);
      throw new PifiApiError(0, "unreachable", `Cannot reach ${this.baseUrl}: ${reason}`, "unreachable");
    }

    const text = await res.text();
    if (!res.ok) throw errorFromResponse(res.status, res.statusText, text);
    if (opts.parse === "text") return text as T;
    if (text === "") return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new PifiApiError(
        res.status,
        "invalid_response",
        `${method} ${path} did not return JSON. Is ${this.baseUrl} a PiFi coordinator?`,
        "invalid_response",
      );
    }
  }

  get<T>(path: string, query?: Record<string, QueryValue>, signal?: AbortSignal): Promise<T> {
    return this.request<T>("GET", path, { query, signal });
  }

  post<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return this.request<T>("POST", path, { body, signal });
  }

  patch<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return this.request<T>("PATCH", path, { body, signal });
  }

  delete<T>(path: string, signal?: AbortSignal): Promise<T> {
    return this.request<T>("DELETE", path, { signal });
  }
}

function describeFetchError(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message) return cause.message;
    return err.message;
  }
  return String(err);
}

/** Map a non-2xx response to an error, reading the `{error:{code,message,details}}` envelope when present. */
export function errorFromResponse(status: number, statusText: string, text: string): PifiApiError {
  let envelope: { error?: { code?: unknown; message?: unknown; details?: unknown } } | null = null;
  try {
    envelope = text ? JSON.parse(text) : null;
  } catch {
    envelope = null;
  }
  const e = envelope?.error;
  if (e && typeof e === "object") {
    const code = typeof e.code === "string" ? e.code : `http_${status}`;
    const message = typeof e.message === "string" && e.message ? e.message : `HTTP ${status} ${statusText}`.trim();
    return new PifiApiError(status, code, message, kindForStatus(status), e.details);
  }
  return new PifiApiError(status, `http_${status}`, `HTTP ${status} ${statusText}`.trim(), kindForStatus(status));
}

/** A short message for toasts and empty views. */
export function describeError(err: unknown): string {
  if (isPifiApiError(err)) {
    if (err.kind === "unauthorized") return "The coordinator rejected this credential. Sign in again.";
    const issues = (err.details as { issues?: { path?: string; message?: string }[] } | undefined)?.issues;
    if (err.code === "invalid_request" && Array.isArray(issues) && issues.length > 0) {
      const lines = issues.slice(0, 3).map((i) => (i.path ? `${i.path}: ${i.message}` : String(i.message)));
      return `${err.message} (${lines.join("; ")})`;
    }
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}
