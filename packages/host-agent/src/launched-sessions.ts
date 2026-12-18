import { existsSync, readdirSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import {
  type EnrollMeta,
  readEnrollMeta,
  readLaunchPid,
  redirectPath,
  socketDirs,
} from "@pifi/pi-runtime";
import type { Logger } from "./logger.js";
import type { SessionSupervisor } from "./supervisor.js";

/** A terminal holder (`shortSocketPath(dir, "term")`); one `pifi run` started has a meta file. */
export const LAUNCHED = /^term-[0-9a-f]{8}\.sock$/;
/** A Pi the supervisor skipped or could not adopt is offered again after this, or once its meta changes. */
const RETRY_MS = 30_000;

/**
 * Whether anything listens on `path`. Only a refused or missing socket counts as dead: a live
 * holder that is slow to accept is not passed over.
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

/**
 * Holder sockets in `dirs` that `pifi run` started and that still run: Pi wrote its meta and
 * still runs, or (before Pi gets that far) the holder in the launch marker does.
 */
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
      const holder = readLaunchPid(path);
      if ((meta && processAlive(meta.pid)) || (holder !== null && processAlive(holder)))
        out.push(path);
    }
  }
  return out;
}

/**
 * Finds holders `pifi run` started (a `term-*.sock` with a meta file) in this agent's runtime
 * directories, and holders whose Pi switched to another conversation, and has the supervisor adopt
 * each one once.
 */
export class LaunchedSessionWatcher {
  private timer: NodeJS.Timeout | null = null;
  private scanning = false;
  private readonly reported = new Set<string>();
  private readonly retry = new Map<string, { key: string; at: number }>();

  constructor(
    private readonly opts: {
      supervisor: Pick<SessionSupervisor, "usesSocket" | "adoptLaunched" | "switchedHolder">;
      runtimeDir: string;
      log: Logger;
      intervalMs?: number;
      /** Whether something listens on a socket (tests replace the real probe). */
      listening?: (path: string) => Promise<boolean>;
    },
  ) {}

  start(): void {
    void this.scan();
    this.timer = setInterval(() => void this.scan(), this.opts.intervalMs ?? 1000);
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
          if (!LAUNCHED.test(name)) continue;
          const path = join(dir, name);
          if (this.opts.supervisor.usesSocket(path)) continue;
          await this.offerLaunched(path, now);
        }
      }
    } finally {
      this.scanning = false;
    }
  }

  /**
   * A holder `pifi run` started, once its Pi has written the meta (a holder without one is left
   * alone: the startup sweep owns it), while the holder in its launch marker runs and listens; or
   * a holder PiFi started whose Pi switched sessions (it has no launch marker: the supervisor
   * knows it). A holder already told to attach elsewhere (its redirect file) is not offered
   * again. Never removed here: the holder owns its socket.
   */
  private async offerLaunched(path: string, now: number): Promise<void> {
    const meta = readEnrollMeta(path);
    if (!meta || !processAlive(meta.pid) || !this.due(path, meta, now)) return;
    const holder = readLaunchPid(path);
    if (existsSync(redirectPath(path))) return;
    if (holder === null ? !this.opts.supervisor.switchedHolder(path) : !processAlive(holder))
      return;
    if (!(await (this.opts.listening ?? listening)(path))) return;
    try {
      const result = await this.opts.supervisor.adoptLaunched(path, meta);
      if (result === "adopted") {
        this.reported.delete(path);
        this.retry.delete(path);
        this.opts.log.info(
          { socketPath: path, pid: meta.pid },
          "adopted a Pi started with pifi run",
        );
      } else this.defer(path, meta, now);
    } catch (err) {
      this.defer(path, meta, now);
      if (!this.reported.has(path)) {
        this.reported.add(path);
        this.opts.log.warn(
          { socketPath: path, err: (err as Error).message },
          "could not adopt a Pi started with pifi run",
        );
      }
    }
  }

  /** Whether to offer `path` now: not deferred, or deferred for a meta that changed since. */
  private due(path: string, meta: EnrollMeta, now: number): boolean {
    const r = this.retry.get(path);
    return !r || r.key !== `${meta.pid}\0${meta.sessionFile}` || now >= r.at;
  }

  private defer(path: string, meta: EnrollMeta, now: number): void {
    this.retry.set(path, { key: `${meta.pid}\0${meta.sessionFile}`, at: now + RETRY_MS });
  }
}
