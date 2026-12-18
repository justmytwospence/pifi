import { execFile } from "node:child_process";
import type { Env } from "../paths.js";

export class TmuxUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TmuxUnavailable";
  }
}
export class TmuxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TmuxError";
  }
}

/** Run one tmux command, resolving with its stdout. */
export type TmuxRun = (args: string[]) => Promise<string>;

export const tmuxRun: TmuxRun = (args) =>
  new Promise((resolve, reject) => {
    execFile("tmux", args, { timeout: 5000 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return reject(new TmuxUnavailable("tmux is not installed"));
      }
      reject(new TmuxError(stderr.trim() || err.message));
    });
  });

/** The tmux session this process belongs to: the launcher's, else the current one, else "pifi". */
export async function tmuxSessionName(env: Env = process.env, run: TmuxRun = tmuxRun) {
  if (env.PIFI_TMUX_SESSION) return env.PIFI_TMUX_SESSION;
  if (env.TMUX) {
    try {
      const name = (await run(["display-message", "-p", "#S"])).trim();
      if (name) return name;
    } catch {
      // fall through
    }
  }
  return "pifi";
}

/** A session id (`$3`) targets as is; a name needs the exact-match `=` prefix. */
export function tmuxTarget(session: string): string {
  return session.startsWith("$") ? session : `=${session}`;
}
