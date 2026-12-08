/**
 * Credential resolution. Order of precedence:
 *   1. Extension preferences (coordinator URL + device credential)
 *   2. A credential from this extension's own Sign In (kept in Raycast's LocalStorage)
 *   3. ~/.config/pifi/client.json, written by `pifi login`
 *
 * When the Coordinator URL preference is set it selects the coordinator for every source (like
 * PIFI_URL in the CLI): a stored credential or client.json for another coordinator is not used.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isAuthError, normalizeCoordinatorUrl } from "./client.ts";
import type { TerminalLoginClaim, TerminalLoginStart } from "./types.ts";

export type CredentialSource = "preferences" | "raycast" | "client.json";

export const CREDENTIAL_SOURCE_LABEL: Record<CredentialSource, string> = {
  preferences: "Extension preferences",
  raycast: "Raycast sign-in",
  "client.json": "pifi login (client.json)",
};

export interface StoredCredential {
  coordinatorUrl: string;
  credential: string;
  deviceId?: string;
}

export interface ClientConfig {
  coordinatorUrl: string;
  credential: string;
  deviceId?: string;
}

export interface Connection {
  coordinatorUrl: string;
  credential: string;
  source: CredentialSource;
  deviceId?: string;
}

export interface ResolveInput {
  prefs: { coordinatorUrl?: string; token?: string };
  stored?: StoredCredential | null;
  clientJson?: ClientConfig | null;
}

export type Resolution =
  | { ok: true; connection: Connection }
  | {
      ok: false;
      reason: "not-configured" | "missing-url" | "invalid-url";
      /** The coordinator a sign-in should target, when one is known. */
      coordinatorUrl?: string;
      message: string;
    };

function sameCoordinator(a: string, b: string): boolean {
  try {
    return normalizeCoordinatorUrl(a).toLowerCase() === normalizeCoordinatorUrl(b).toLowerCase();
  } catch {
    return false;
  }
}

function clean(value: string | undefined | null): string {
  return (value ?? "").trim();
}

export function resolveConnection(input: ResolveInput): Resolution {
  const prefUrlRaw = clean(input.prefs.coordinatorUrl);
  const prefToken = clean(input.prefs.token);
  let prefUrl: string | null = null;
  if (prefUrlRaw) {
    try {
      prefUrl = normalizeCoordinatorUrl(prefUrlRaw);
    } catch (err) {
      return { ok: false, reason: "invalid-url", message: (err as Error).message };
    }
  }

  const stored =
    input.stored && clean(input.stored.credential) && clean(input.stored.coordinatorUrl) ? input.stored : null;
  const clientJson =
    input.clientJson && clean(input.clientJson.credential) && clean(input.clientJson.coordinatorUrl)
      ? input.clientJson
      : null;

  if (prefToken) {
    // A token without a URL can only mean "the coordinator I am otherwise signed in to".
    const url =
      prefUrl ??
      (stored ? safeNormalize(stored.coordinatorUrl) : null) ??
      (clientJson ? safeNormalize(clientJson.coordinatorUrl) : null);
    if (!url) {
      return {
        ok: false,
        reason: "missing-url",
        message: "A device credential is set in preferences, but no Coordinator URL.",
      };
    }
    return { ok: true, connection: { coordinatorUrl: url, credential: prefToken, source: "preferences" } };
  }

  if (stored && (!prefUrl || sameCoordinator(stored.coordinatorUrl, prefUrl))) {
    return {
      ok: true,
      connection: {
        coordinatorUrl: normalizeCoordinatorUrl(stored.coordinatorUrl),
        credential: clean(stored.credential),
        source: "raycast",
        deviceId: stored.deviceId,
      },
    };
  }

  if (clientJson && (!prefUrl || sameCoordinator(clientJson.coordinatorUrl, prefUrl))) {
    const url = safeNormalize(clientJson.coordinatorUrl);
    if (url) {
      return {
        ok: true,
        connection: {
          coordinatorUrl: url,
          credential: clean(clientJson.credential),
          source: "client.json",
          deviceId: clientJson.deviceId,
        },
      };
    }
  }

  const target = prefUrl ?? (clientJson ? safeNormalize(clientJson.coordinatorUrl) : null) ?? undefined;
  return {
    ok: false,
    reason: "not-configured",
    coordinatorUrl: target ?? undefined,
    message: target
      ? `Not signed in to ${target}.`
      : "Not signed in. Set a Coordinator URL in preferences, then run Sign In (or run `pifi login`).",
  };
}

function safeNormalize(url: string): string | null {
  try {
    return normalizeCoordinatorUrl(url);
  } catch {
    return null;
  }
}

export function expandHome(path: string, home = homedir()): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return join(home, path.slice(2));
  return path;
}

/** `pifiClientConfigPath`: the preference, else $XDG_CONFIG_HOME/pifi/client.json, else ~/.config/pifi/client.json. */
export function clientConfigPath(
  pref: string | undefined,
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
): string {
  const fromPref = clean(pref);
  if (fromPref) return resolve(expandHome(fromPref, home));
  const fromEnv = clean(env.PIFI_CLIENT_CONFIG);
  if (fromEnv) return resolve(expandHome(fromEnv, home));
  const xdg = clean(env.XDG_CONFIG_HOME);
  return join(xdg || join(home, ".config"), "pifi", "client.json");
}

export function parseClientConfig(raw: unknown): ClientConfig {
  const v = raw as Partial<ClientConfig> | null;
  if (!v || typeof v !== "object") throw new Error("expected an object");
  if (typeof v.coordinatorUrl !== "string" || !v.coordinatorUrl) throw new Error("coordinatorUrl is missing");
  if (typeof v.credential !== "string" || !v.credential) throw new Error("credential is missing");
  const out: ClientConfig = { coordinatorUrl: v.coordinatorUrl, credential: v.credential };
  if (typeof v.deviceId === "string") out.deviceId = v.deviceId;
  return out;
}

/** Read client.json read-only. Returns null when it does not exist; throws a readable error when it is invalid. */
export function readClientConfig(path: string): ClientConfig | null {
  if (!existsSync(path)) return null;
  try {
    return parseClientConfig(JSON.parse(readFileSync(path, "utf8")));
  } catch (err) {
    throw new Error(`Invalid PiFi client config ${path}: ${(err as Error).message}`);
  }
}

// ---- terminal approval sign-in -----------------------------------------------------------------

export interface LoginApi {
  start(name: string): Promise<TerminalLoginStart>;
  claim(userCode: string, pollToken: string): Promise<TerminalLoginClaim>;
}

export type LoginOutcome =
  | { status: "done"; deviceId: string; credential: string }
  | { status: "denied" }
  | { status: "expired" }
  | { status: "cancelled" };

export interface PollOptions {
  signal?: AbortSignal;
  /** Injectable for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  /** Called after each pending poll. */
  onPending?: () => void;
  /** Poll at least this far apart even if the coordinator asks for less. Default 1 s. */
  minIntervalMs?: number;
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolveSleep) => {
    if (signal?.aborted) return resolveSleep();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolveSleep();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Poll `claim` until the browser approval completes, is denied, the request expires or the caller
 * aborts. The credential only ever flows back through the return value.
 */
export async function pollTerminalLogin(
  api: Pick<LoginApi, "claim">,
  login: Pick<TerminalLoginStart, "userCode" | "pollToken" | "expiresAt" | "intervalMs">,
  opts: PollOptions = {},
): Promise<LoginOutcome> {
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const expiresAt = Date.parse(login.expiresAt);
  const interval = Math.max(login.intervalMs || 2000, opts.minIntervalMs ?? 1000);
  let failures = 0;
  for (;;) {
    if (opts.signal?.aborted) return { status: "cancelled" };
    if (Number.isFinite(expiresAt) && now() > expiresAt + interval) return { status: "expired" };
    let res: TerminalLoginClaim;
    try {
      res = await api.claim(login.userCode, login.pollToken);
      failures = 0;
    } catch (err) {
      if (opts.signal?.aborted) return { status: "cancelled" };
      // The coordinator answers 401 once the request expired or was already claimed.
      if (isAuthError(err)) return { status: "expired" };
      // Tolerate a few network blips while the person is in their browser.
      if (++failures >= 5) throw err;
      await sleep(interval, opts.signal);
      continue;
    }
    if (res.status === "done") return { status: "done", deviceId: res.deviceId, credential: res.credential };
    if (res.status === "denied") return { status: "denied" };
    opts.onPending?.();
    await sleep(interval, opts.signal);
  }
}

/** The device name shown on the approval page: `Raycast on <hostname>`, within the API's 80 characters. */
export function loginDeviceName(hostname: string): string {
  const host = hostname.replace(/\.local$/i, "").trim() || "Mac";
  return `Raycast on ${host}`.slice(0, 80);
}

// ---- problems --------------------------------------------------------------------------------

/** Thrown when no credential could be resolved. */
export class NotSignedInError extends Error {
  readonly resolution: Extract<Resolution, { ok: false }>;
  constructor(resolution: Extract<Resolution, { ok: false }>) {
    super(resolution.message);
    this.name = "NotSignedInError";
    this.resolution = resolution;
  }
}

export type ProblemKind = "not-signed-in" | "unauthorized" | "offline" | "error";

export interface Problem {
  kind: ProblemKind;
  title: string;
  message: string;
}

/** What an empty view should say about a failed load. */
export function classifyProblem(err: unknown): Problem {
  if (err instanceof NotSignedInError) {
    return { kind: "not-signed-in", title: "Not Signed In", message: err.message };
  }
  if (isAuthError(err)) {
    return {
      kind: "unauthorized",
      title: "Sign-In Rejected",
      message: "The coordinator did not accept this credential. It may have been revoked. Sign in again.",
    };
  }
  if (err instanceof Error && err.name === "PifiApiError" && (err as { kind?: string }).kind === "unreachable") {
    return { kind: "offline", title: "Cannot Reach PiFi", message: err.message };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { kind: "error", title: "Something Went Wrong", message };
}

/**
 * `pifi tui` signs in with its own client.json, never with credentials from this extension. Check it
 * would find one for the coordinator we are talking to, so a terminal does not open on an error.
 */
export function pifiCliReady(
  coordinatorUrl: string,
  clientJson: ClientConfig | null,
  path: string,
): { ok: true } | { ok: false; message: string } {
  if (!clientJson) {
    return {
      ok: false,
      message: `The pifi CLI is not signed in (no ${path}). Run: pifi login --coordinator ${coordinatorUrl}`,
    };
  }
  if (!sameCoordinator(clientJson.coordinatorUrl, coordinatorUrl)) {
    return {
      ok: false,
      message: `The pifi CLI is signed in to ${clientJson.coordinatorUrl}, not ${coordinatorUrl}. Run: pifi login --coordinator ${coordinatorUrl}`,
    };
  }
  return { ok: true };
}
