import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { defaultStateDir } from "./state-dir.js";

/*
 * Enrolment: an interactive Pi the user started themselves (not by PiFi) offers itself to
 * the local host agent through a socket in the agent's runtime directory; see
 * docs/terminal-sessions.md#sessions-you-start-yourself.
 */

type Env = Record<string, string | undefined>;

/** The tmux session this process runs in (`TMUX`), or null. */
function tmuxSessionName(env: Env): string | null {
  if (!env.TMUX) return null;
  try {
    const pane = env.TMUX_PANE ? ["-t", env.TMUX_PANE] : [];
    const name = execFileSync("tmux", ["display-message", "-p", ...pane, "#S"], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return name || null;
  } catch {
    return null;
  }
}

const EXPLICIT_CLIENT_ID = /^[a-z][a-z0-9-]{0,31}:[^\s@]+(?:@[^\s@]+)?$/;

/**
 * The terminal this Pi runs in, as PiFi names clients (`<kind>:<session>@<machine>`), or
 * null. Generic `PIFI_CLIENT_ID` (set by any client module) wins; native `HERDR_*`, `ZELLIJ*`
 * and `TMUX*` probes remain as fallback for user-opened panes in herdr, Zellij and tmux. Rex has
 * no probe: its client name is the session label, which needs a `rex` call.
 */
export function clientId(
  env: Env,
  host: string = hostname(),
  tmuxName: (env: Env) => string | null = tmuxSessionName,
): string | null {
  const explicit = env.PIFI_CLIENT_ID?.trim();
  if (explicit && EXPLICIT_CLIENT_ID.test(explicit)) {
    return explicit.includes("@") ? explicit : `${explicit}@${host}`;
  }
  if (env.HERDR_ENV === "1") {
    const fromSocket = /\/sessions\/([^/]+)\/herdr\.sock$/.exec(env.HERDR_SOCKET_PATH ?? "")?.[1];
    const name = fromSocket || env.HERDR_SESSION?.trim() || "default";
    return `herdr:${name}@${host}`;
  }
  const zellij = zellijSession(env);
  if (zellij) return `zellij:${zellij}@${host}`;
  const tmux = tmuxName(env);
  return tmux ? `tmux:${tmux}@${host}` : null;
}

/** The Zellij session this process runs in (`ZELLIJ` and `ZELLIJ_SESSION_NAME`), or null. */
function zellijSession(env: Env): string | null {
  if (env.ZELLIJ === undefined) return null;
  const name = env.ZELLIJ_SESSION_NAME?.trim();
  return name && /^[^\s@]+$/.test(name) ? name : null;
}

/**
 * The pane this Pi runs in (`PIFI_PANE_ID`, else `HERDR_PANE_ID`, `terminal_<ZELLIJ_PANE_ID>` or
 * `TMUX_PANE`), or null.
 */
export function paneId(env: Env): string | null {
  const explicit = env.PIFI_PANE_ID?.trim();
  if (explicit) return explicit;
  if (env.HERDR_ENV === "1") return env.HERDR_PANE_ID?.trim() || null;
  if (zellijSession(env)) {
    const id = env.ZELLIJ_PANE_ID?.trim();
    return id ? (/^\d+$/.test(id) ? `terminal_${id}` : id) : null;
  }
  return env.TMUX ? env.TMUX_PANE?.trim() || null : null;
}

/**
 * The runtime directory to enrol in, or null when this Pi must not enrol: PiFi started it,
 * the user opted out (`PIFI_ENROLL=0`), it has no terminal, or no host agent runs here.
 */
export function enrollRuntimeDir(env: Env, tty: boolean): string | null {
  if (env.PIFI_CONTROL_SOCKET || env.PIFI_BRIDGE_SOCKET) return null;
  if (env.PIFI_ENROLL === "0" || !tty) return null;
  const stateDir = env.PIFI_ENROLL_STATE_DIR?.trim() || defaultStateDir(env);
  const dir = join(stateDir, "runtime");
  return existsSync(dir) ? dir : null;
}

/** What an enrolled Pi writes next to its socket for the host agent. */
export interface EnrollMeta {
  pid: number;
  cwd: string;
  client: string | null;
  /** The pane in `client` (absent from older extensions). */
  pane?: string | null;
  sessionId: string;
  sessionFile: string;
  startedAt: string;
}

export function metaPath(socketPath: string): string {
  return `${socketPath}.json`;
}

export function isEnrollMeta(v: unknown): v is EnrollMeta {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.pid === "number" &&
    Number.isInteger(m.pid) &&
    m.pid > 0 &&
    typeof m.cwd === "string" &&
    m.cwd.startsWith("/") &&
    (m.client === null || typeof m.client === "string") &&
    (m.pane === undefined || m.pane === null || typeof m.pane === "string") &&
    typeof m.sessionId === "string" &&
    m.sessionId.length > 0 &&
    typeof m.sessionFile === "string" &&
    m.sessionFile.length > 0 &&
    typeof m.startedAt === "string"
  );
}

/** The meta file of an enrolment socket, or null when missing or invalid. */
export function readEnrollMeta(socketPath: string): EnrollMeta | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(metaPath(socketPath), "utf8"));
    return isEnrollMeta(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
