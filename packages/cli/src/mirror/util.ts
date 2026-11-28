/** `sh '<launcher>' <args...>`, every argument single-quoted. */
export function launcherCommand(launcher: string, args: string[]): string {
  const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  return ["sh", q(launcher), ...args.map(q)].join(" ");
}

/** Read one key in raw mode. */
export function readKey(): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.once("data", (d: Buffer) => {
      stdin.setRawMode?.(false);
      stdin.pause();
      resolve(d.toString("utf8"));
    });
  });
}
