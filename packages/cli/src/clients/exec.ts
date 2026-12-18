import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Env } from "../paths.js";

/** Run one multiplexer CLI command (`args` after the program), resolving with its stdout. */
export type CliRun = (args: string[], opts?: { env?: Env }) => Promise<string>;

/** Follow a command's output line by line; `onEnd` once when it exits or cannot start. */
export type CliStream = (
  args: string[],
  onLine: (line: string) => void,
  onEnd: () => void,
) => { close(): void };

/** `program args...` with a timeout; rejects with its stderr (or why it could not run). */
export function cliRun(program: string, timeout = 10_000): CliRun {
  return (args, opts = {}) =>
    new Promise((resolve, reject) => {
      execFile(
        program,
        args,
        { timeout, maxBuffer: 8 * 1024 * 1024, ...(opts.env ? { env: opts.env } : {}) },
        (err, stdout, stderr) => {
          if (!err) return resolve(stdout);
          if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            return reject(new Error(`${program} is not installed`));
          }
          reject(new Error(String(stderr).trim() || err.message));
        },
      );
    });
}

/** `program args...` as a stream of stdout lines, killed by `close()`. */
export function cliStream(program: string): CliStream {
  return (args, onLine, onEnd) => {
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      onEnd();
    };
    const child = spawn(program, args, { stdio: ["ignore", "pipe", "ignore"] });
    child.on("error", end);
    child.on("exit", end);
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (l) => {
      if (!ended) onLine(l);
    });
    return {
      close() {
        ended = true;
        lines.close();
        child.kill("SIGTERM");
      },
    };
  };
}
