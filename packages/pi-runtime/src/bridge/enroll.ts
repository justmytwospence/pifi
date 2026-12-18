import { readFileSync } from "node:fs";

/*
 * The meta a held Pi writes beside its holder's socket (`term-*.sock.json`): a Pi `pifi run`
 * started, or the next conversation a `/new`, `/resume` or `/fork` switched a held Pi to. The host
 * agent adopts the holder by it (host-agent `launched-sessions.ts`). The name is historical: it was
 * the meta of an enrolled Pi, which PiFi no longer has.
 */

/** What a held Pi writes next to its holder's socket so the host agent adopts it. */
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

function isEnrollMeta(v: unknown): v is EnrollMeta {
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

/** The meta file beside a holder's socket, or null when missing or invalid. */
export function readEnrollMeta(socketPath: string): EnrollMeta | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(metaPath(socketPath), "utf8"));
    return isEnrollMeta(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
