export const RECONNECT_MESSAGE = "Reconnect provider: GitHub credentials are missing or invalid";
export const PERMISSION_HINT = "Accept the updated PiFi App permissions on GitHub";

const GITHUB_API_ORIGIN = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const MAX_AUTO_RETRY_DELAY_MS = 5_000;

export function redactSecrets(input: string): string {
  return (
    input
      // biome-ignore lint/suspicious/noControlCharactersInRegex: Strip terminal escape sequences from untrusted responses.
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: Strip nonprinting controls from diagnostics.
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
      .replace(/(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|Bearer\s+\S+)/gi, "[redacted]")
  );
}

export function sanitizeMessage(error: unknown, fallback = "GitHub operation failed"): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redactSecrets(raw).trim().slice(0, 2000) || fallback;
}

export class GitHubApiError extends Error {
  readonly status: number;
  readonly retryAfter?: string;
  readonly acceptedPermissions?: string;
  readonly responseMessage?: string;

  constructor(
    message: string,
    status: number,
    meta?: { retryAfter?: string; acceptedPermissions?: string; responseMessage?: string },
  ) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
    this.retryAfter = meta?.retryAfter;
    this.acceptedPermissions = meta?.acceptedPermissions;
    this.responseMessage = meta?.responseMessage;
  }
}

export function nextLink(link: string | null, apiOrigin = GITHUB_API_ORIGIN): string | null {
  if (!link) return null;
  const entry = link.split(",").find((part) => /;\s*rel="?next"?/.test(part));
  if (!entry) return null;
  const match = /^\s*<([^>]+)>/.exec(entry);
  if (!match) throw new Error("Invalid GitHub pagination");
  const url = new URL(match[1]!);
  if (url.origin !== apiOrigin) {
    throw new Error("Invalid GitHub pagination origin");
  }
  return url.href;
}

export interface GitHubApiClientOptions {
  authority?: string;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface JobLogTail {
  outputTail: string;
  lineCount: number;
  truncated: boolean;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function apiEndpointsFor(authority: string): {
  authority: string;
  apiOrigin: string;
  restPrefix: string;
  graphqlUrl: string;
} {
  const normalized = authority.trim().toLowerCase() || "github.com";
  if (normalized === "github.com") {
    return {
      authority: "github.com",
      apiOrigin: GITHUB_API_ORIGIN,
      restPrefix: "",
      graphqlUrl: `${GITHUB_API_ORIGIN}/graphql`,
    };
  }
  const apiOrigin = `https://${normalized}`;
  return {
    authority: normalized,
    apiOrigin,
    restPrefix: "/api/v3",
    graphqlUrl: `${apiOrigin}/api/graphql`,
  };
}

function resolveApiUrl(path: string, apiOrigin: string, restPrefix: string): URL {
  const isAbsolute = /^https?:\/\//i.test(path);
  const resolved = isAbsolute
    ? path
    : `${apiOrigin}${restPrefix}${path.startsWith("/") ? path : `/${path}`}`;
  const url = new URL(resolved);
  if (url.origin !== apiOrigin) {
    throw new Error("Invalid GitHub API URL");
  }
  return url;
}

function parseRetryDelayMs(response: Response): number | null {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter && /^\d{1,12}$/.test(retryAfter.trim())) {
    return Number(retryAfter.trim()) * 1000;
  }
  const remaining = response.headers.get("x-ratelimit-remaining");
  const reset = response.headers.get("x-ratelimit-reset");
  if (remaining === "0" && reset && /^\d{1,12}$/.test(reset.trim())) {
    const delta = Number(reset.trim()) * 1000 - Date.now();
    return Math.max(0, delta);
  }
  return null;
}

async function readErrorMessage(response: Response): Promise<string | undefined> {
  try {
    const text = await response.text();
    if (!text) return undefined;
    try {
      const parsed = JSON.parse(text) as { message?: unknown };
      if (typeof parsed?.message === "string" && parsed.message.trim()) {
        return redactSecrets(parsed.message).trim().slice(0, 500);
      }
    } catch {
      // Non-JSON body; ignore.
    }
  } catch {
    // Ignore body read failures on error responses.
  }
  return undefined;
}

export async function buildApiError(response: Response): Promise<GitHubApiError> {
  if (response.status === 401) {
    return new GitHubApiError(RECONNECT_MESSAGE, 401);
  }
  const acceptedPermissions = response.headers.get("x-accepted-github-permissions") ?? undefined;
  const rawRetry = response.headers.get("retry-after") ?? response.headers.get("x-ratelimit-reset");
  const retryAfter = rawRetry && /^\d{1,12}$/.test(rawRetry.trim()) ? rawRetry.trim() : undefined;
  const responseMessage = await readErrorMessage(response);
  const retrySuffix = retryAfter ? `; retry: ${retryAfter}` : "";
  if (response.status === 403 && acceptedPermissions !== undefined) {
    return new GitHubApiError(`GitHub API failed (403): ${PERMISSION_HINT}${retrySuffix}`, 403, {
      retryAfter,
      acceptedPermissions,
      responseMessage,
    });
  }
  return new GitHubApiError(
    `GitHub API failed (${response.status})${retrySuffix}`,
    response.status,
    { retryAfter, acceptedPermissions, responseMessage },
  );
}

async function readTailBuffer(
  response: Response,
  maxBytes: number,
): Promise<{ buffer: Buffer; totalBytes: number }> {
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    return {
      buffer: buf.length > maxBytes ? Buffer.from(buf.subarray(buf.length - maxBytes)) : buf,
      totalBytes: buf.length,
    };
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let kept = 0;
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      totalBytes += chunk.length;
      if (chunk.length >= maxBytes) {
        chunks.length = 0;
        chunks.push(Buffer.from(chunk.subarray(chunk.length - maxBytes)));
        kept = maxBytes;
      } else {
        chunks.push(chunk);
        kept += chunk.length;
        while (kept > maxBytes && chunks.length > 1) {
          const overflow = kept - maxBytes;
          if (chunks[0]!.length <= overflow) {
            kept -= chunks[0]!.length;
            chunks.shift();
          } else {
            chunks[0] = Buffer.from(chunks[0]!.subarray(overflow));
            kept = maxBytes;
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  const combined = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
  const buffer =
    combined.length > maxBytes
      ? Buffer.from(combined.subarray(combined.length - maxBytes))
      : combined;
  return { buffer, totalBytes };
}

export function formatLogTail(
  buffer: Buffer,
  totalBytes: number,
  maxBytes = 65536,
  maxLines = 150,
): JobLogTail {
  const sliced = buffer.length > maxBytes ? buffer.subarray(buffer.length - maxBytes) : buffer;
  let start = 0;
  while (start < sliced.length && (sliced[start]! & 0xc0) === 0x80) start++;
  const normalized = sliced.subarray(start).toString("utf8").replace(/\r\n/g, "\n");
  const lines = normalized ? normalized.split("\n") : [];
  if (lines[lines.length - 1] === "") lines.pop();
  const selected = lines.slice(-maxLines);
  const outputTail = selected.length
    ? selected.join("\n") + (normalized.endsWith("\n") ? "\n" : "")
    : "";
  return {
    outputTail,
    lineCount: selected.length,
    truncated: totalBytes > maxBytes || lines.length > maxLines,
  };
}

/** Direct GitHub REST + GraphQL client restricted to the configured GitHub authority API. */
export class GitHubApiClient {
  readonly authority: string;
  readonly apiOrigin: string;
  private readonly restPrefix: string;
  private readonly graphqlUrl: string;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly token: string,
    private readonly request: typeof fetch = fetch,
    options: GitHubApiClientOptions = {},
  ) {
    const endpoints = apiEndpointsFor(options.authority ?? "github.com");
    this.authority = endpoints.authority;
    this.apiOrigin = endpoints.apiOrigin;
    this.restPrefix = endpoints.restPrefix;
    this.graphqlUrl = endpoints.graphqlUrl;
    this.maxRetries = options.maxRetries ?? 1;
    this.sleep = options.sleep ?? defaultSleep;
  }

  private headers(init: RequestInit): Record<string, string> {
    const extra: Record<string, string> = {};
    if (init.headers) {
      const h = new Headers(init.headers);
      h.forEach((value, key) => {
        if (key.toLowerCase() !== "authorization") extra[key] = value;
      });
    }
    return {
      ...extra,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      Authorization: `Bearer ${this.token}`,
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    };
  }

  /** Issue an authenticated api.github.com request without throwing on HTTP status (except 401). */
  async restRaw(
    path: string,
    init: RequestInit = {},
    opts: { retryRateLimit?: boolean } = {},
  ): Promise<Response> {
    const url = resolveApiUrl(path, this.apiOrigin, this.restPrefix);
    const method = (init.method ?? "GET").toUpperCase();
    const canRetry =
      (opts.retryRateLimit ?? (method === "GET" || method === "HEAD")) && this.maxRetries > 0;
    const redirect = init.redirect ?? "error";

    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.request(url, {
          ...init,
          method,
          redirect,
          headers: this.headers(init),
        });
      } catch {
        throw new Error("GitHub API unavailable");
      }
      if (response.status === 401) {
        throw new GitHubApiError(RECONNECT_MESSAGE, 401);
      }
      const isRateLimited =
        response.status === 429 ||
        (response.status === 403 &&
          response.headers.get("x-accepted-github-permissions") === null &&
          (response.headers.get("retry-after") !== null ||
            response.headers.get("x-ratelimit-remaining") === "0"));
      if (canRetry && isRateLimited && attempt < this.maxRetries) {
        const delayMs = parseRetryDelayMs(response);
        if (delayMs !== null && delayMs <= MAX_AUTO_RETRY_DELAY_MS) {
          await this.sleep(delayMs);
          continue;
        }
      }
      return response;
    }
  }

  /** Issue an authenticated api.github.com request and throw GitHubApiError on non-2xx responses. */
  async rest(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await this.restRaw(path, { ...init, redirect: "error" });
    if (!response.ok) {
      throw await buildApiError(response);
    }
    return response;
  }

  async json<T = any>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.rest(path, init);
    try {
      return (await response.json()) as T;
    } catch {
      throw new Error("Invalid GitHub API JSON response");
    }
  }

  /** Execute a GitHub GraphQL query or mutation. Only queries are eligible for rate-limit retry. */
  async graphql<T = any>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const cleanVariables: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(variables)) {
      if (value !== undefined) cleanVariables[key] = value;
    }
    const isQuery = /^\s*query\b/.test(query);
    const response = await this.restRaw(
      this.graphqlUrl,
      {
        method: "POST",
        redirect: "error",
        body: JSON.stringify({ query, variables: cleanVariables }),
      },
      { retryRateLimit: isQuery },
    );
    if (!response.ok) {
      throw await buildApiError(response);
    }
    let payload: any;
    try {
      payload = await response.json();
    } catch {
      throw new Error("Invalid GitHub GraphQL JSON response");
    }
    if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
      const first = payload.errors[0];
      const msg = redactSecrets(String(first?.message ?? "GitHub GraphQL error")).trim();
      if (
        first?.type === "FORBIDDEN" ||
        /resource not accessible by integration|not accessible by personal access token/i.test(msg)
      ) {
        throw new GitHubApiError(`${msg || "Forbidden"} (${PERMISSION_HINT})`, 403, {
          responseMessage: msg,
        });
      }
      throw new Error(msg || "GitHub GraphQL error");
    }
    return payload?.data as T;
  }

  /**
   * Download the tail of an Actions job log. Issues redirect: "manual" to api.github.com,
   * validates that the 302 Location is https:, and fetches the signed blob URL WITHOUT
   * sending any Authorization header.
   */
  async downloadJobLogTail(url: string, maxBytes = 65536, maxLines = 150): Promise<JobLogTail> {
    const apiUrl = resolveApiUrl(url, this.apiOrigin, this.restPrefix);
    let response: Response;
    try {
      response = await this.request(apiUrl, {
        method: "GET",
        redirect: "manual",
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": GITHUB_API_VERSION,
          Authorization: `Bearer ${this.token}`,
        },
      });
    } catch {
      throw new Error("GitHub API unavailable");
    }
    if (response.status === 401) {
      throw new GitHubApiError(RECONNECT_MESSAGE, 401);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error("Invalid GitHub job log redirect");
      }
      let blobUrl: URL;
      try {
        blobUrl = new URL(location);
      } catch {
        throw new Error("Invalid GitHub job log redirect URL");
      }
      if (blobUrl.protocol !== "https:" || blobUrl.username || blobUrl.password) {
        throw new Error("Invalid GitHub job log redirect URL");
      }
      let blobResponse: Response;
      try {
        blobResponse = await this.request(blobUrl, {
          method: "GET",
          redirect: "error",
        });
      } catch {
        throw new Error("GitHub job log download unavailable");
      }
      if (!blobResponse.ok) {
        throw new GitHubApiError(
          `GitHub job log download failed (${blobResponse.status})`,
          blobResponse.status,
        );
      }
      const { buffer, totalBytes } = await readTailBuffer(blobResponse, maxBytes);
      return formatLogTail(buffer, totalBytes, maxBytes, maxLines);
    }
    if (!response.ok) {
      throw await buildApiError(response);
    }
    const { buffer, totalBytes } = await readTailBuffer(response, maxBytes);
    return formatLogTail(buffer, totalBytes, maxBytes, maxLines);
  }
}
