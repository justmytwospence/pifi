/** `sh '<launcher>' <args...>`, every argument single-quoted. */
export function launcherCommand(launcher: string, args: string[]): string {
  const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  return ["sh", q(launcher), ...args.map(q)].join(" ");
}

/** Read one key in raw mode. */
export function readKey(signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const raw = stdin.isRaw;
    const paused = stdin.isPaused();
    const cleanup = () => {
      stdin.off("data", onData);
      signal?.removeEventListener("abort", onAbort);
      stdin.setRawMode?.(raw);
      if (paused) stdin.pause();
    };
    const onData = (d: Buffer) => {
      cleanup();
      resolve(d.toString("utf8"));
    };
    const onAbort = () => {
      cleanup();
      reject(signal?.reason);
    };
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.once("data", onData);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
