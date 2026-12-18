import { readdirSync, rmSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { type EnrollMeta, metaPath, readEnrollMeta, socketDirs } from "@pifi/pi-runtime";
import type { Logger } from "./logger.js";
import type { SessionSupervisor } from "./supervisor.js";

const SOCKET = /^ext-[0-9a-f]{8}\.sock$/;
/** A terminal holder (`shortSocketPath(dir, "term")`); one `pifi run` started has a meta file. */
export const LAUNCHED = /^term-[0-9a-f]{8}\.sock$/;
/** A socket without readable meta this long is a leftover. */
const STALE_MS = 60_000;

/**
 * Whether anything listens on `path`. Only a refused or missing socket counts as dead: a live Pi
 * that is slow to accept is never removed.
 */
export function listening(path: string, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createConnection(path);
    const done = (alive: boolean) => {
      clearTimeout(timer);
      s.destroy();
      resolve(alive);
    };
    const timer = setTimeout(() => done(true), timeoutMs);
    s.once("connect", () => done(true));
    s.once("error", (err: NodeJS.ErrnoException) =>
      done(!["ECONNREFUSED", "ENOENT", "ENOTSOCK"].includes(err.code ?? "")),
    );
  });
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists, under another user.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Holder sockets in `dirs` whose Pi, started with `pifi run`, wrote its meta and still runs. */
export function launchedHolders(dirs: string[]): string[] {
  const out: string[] = [];
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!LAUNCHED.test(name)) continue;
      const path = join(dir, name);
      const meta = readEnrollMeta(path);
      if (meta && processAlive(meta.pid)) out.push(path);
    }
  }
  return out;
}

/**
 * Finds Pi processes the user started that enrolled through an `ext-*.sock` in this agent's
 * runtime directory, and has the supervisor adopt each one once.
 */
export class ExternalSessionWatcher {
  private timer: NodeJS.Timeout | null = null;
  private scanning = false;
  private readonly reported = new Set<string>();

  constructor(
    private readonly opts: {
      supervisor: Pick<SessionSupervisor, "usesSocket" | "adoptExternal">;
      runtimeDir: string;
      log: Logger;
      intervalMs?: number;
      /** Whether something listens on an enrolment socket (tests replace the real probe). */
      listening?: (path: string) => Promise<boolean>;
    },
  ) {}

  start(): void {
    void this.scan();
    this.timer = setInterval(() => void this.scan(), this.opts.intervalMs ?? 5000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async scan(now = Date.now()): Promise<void> {
    if (this.scanning) return;
    this.scanning = true;
    try {
      for (const dir of socketDirs(this.opts.runtimeDir)) {
        let names: string[];
        try {
          names = readdirSync(dir);
        } catch {
          continue;
        }
        for (const name of names) {
          if (!SOCKET.test(name)) continue;
          const path = join(dir, name);
          if (this.opts.supervisor.usesSocket(path)) continue;
          await this.offer(path, now);
        }
      }
    } finally {
      this.scanning = false;
    }
  }

  private remove(path: string): void {
    rmSync(path, { force: true });
    rmSync(metaPath(path), { force: true });
    this.reported.delete(path);
  }

  private async offer(path: string, now: number): Promise<void> {
    const meta: EnrollMeta | null = readEnrollMeta(path);
    if (!meta) {
      try {
        if (now - statSync(path).mtimeMs > STALE_MS) this.remove(path);
      } catch {
        // gone already
      }
      return;
    }
    try {
      process.kill(meta.pid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ESRCH") {
        this.remove(path);
        return;
      }
    }
    // A live Pi can leave an old socket behind (one that predates a reload or a session switch):
    // nothing listens on it, so adopting it would only fail again on every scan.
    if (!(await (this.opts.listening ?? listening)(path))) {
      this.opts.log.info({ socketPath: path, pid: meta.pid }, "removed a dead enrolment socket");
      this.remove(path);
      return;
    }
    try {
      const result = await this.opts.supervisor.adoptExternal(path, meta);
      if (result === "adopted") {
        this.reported.delete(path);
        this.opts.log.info({ socketPath: path, pid: meta.pid }, "adopted a Pi from your terminal");
      }
    } catch (err) {
      if (!this.reported.has(path)) {
        this.reported.add(path);
        this.opts.log.warn({ socketPath: path, err: (err as Error).message }, "could not adopt Pi");
      }
    }
  }
}
