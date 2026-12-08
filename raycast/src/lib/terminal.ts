/**
 * Building the command that opens `pifi tui <sessionId>` in the user's terminal.
 * Pure: returns argv for `execFile`, never runs anything.
 */
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type TerminalKind = "ghostty" | "terminal" | "iterm";

export interface AppRef {
  name?: string;
  path?: string;
  bundleId?: string;
}

export function detectTerminal(app: AppRef | undefined | null): TerminalKind | null {
  const id = (app?.bundleId ?? "").toLowerCase();
  const name = (app?.name ?? "").toLowerCase();
  if (id === "com.mitchellh.ghostty" || name === "ghostty") return "ghostty";
  if (id === "com.apple.terminal" || name === "terminal") return "terminal";
  if (id === "com.googlecode.iterm2" || name === "iterm" || name === "iterm2") return "iterm";
  return null;
}

/** Quote one word for POSIX sh. */
export function shellQuote(word: string): string {
  if (word !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

export const shellJoin = (argv: readonly string[]): string => argv.map(shellQuote).join(" ");

/** Quote a string for an AppleScript literal. */
export function appleScriptString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Where `pifi` is looked for when the preference is empty. */
export function pifiCandidates(home = homedir()): string[] {
  return [
    "/opt/homebrew/bin/pifi",
    "/usr/local/bin/pifi",
    join(home, ".local", "bin", "pifi"),
    join(home, ".npm-global", "bin", "pifi"),
    join(home, ".volta", "bin", "pifi"),
  ];
}

export function resolvePifiPath(
  pref: string | undefined,
  exists: (path: string) => boolean,
  home = homedir(),
): string | null {
  const wanted = (pref ?? "").trim();
  if (wanted) {
    const expanded = wanted === "~" ? home : wanted.startsWith("~/") ? join(home, wanted.slice(2)) : wanted;
    return exists(expanded) ? expanded : null;
  }
  return pifiCandidates(home).find(exists) ?? null;
}

export interface TuiOptions {
  /** Pin the coordinator `pifi tui` talks to (PIFI_URL); it then uses client.json only when that file is for it. */
  coordinatorUrl?: string;
  /** A client.json other than ~/.config/pifi/client.json (PIFI_CLIENT_CONFIG). */
  clientConfigPath?: string;
}

/**
 * argv that runs `pifi tui <id>` with a usable PATH. GUI apps start with launchd's minimal PATH,
 * and pifi is a node script, so a login shell adds the usual locations before exec.
 * No credential is ever placed on the command line: pifi reads its own client.json.
 */
export function buildTuiArgv(pifiPath: string, sessionId: string, opts: TuiOptions = {}): string[] {
  const env: string[] = [];
  if (opts.coordinatorUrl) env.push(`PIFI_URL=${opts.coordinatorUrl}`);
  if (opts.clientConfigPath) env.push(`PIFI_CLIENT_CONFIG=${opts.clientConfigPath}`);
  return [
    "/bin/zsh",
    "-l",
    "-c",
    'PATH="$1:$PATH"; shift; exec "$@"',
    "pifi-tui",
    dirname(pifiPath),
    "/usr/bin/env",
    ...env,
    pifiPath,
    "tui",
    sessionId,
  ];
}

export interface LaunchPlan {
  command: string;
  args: string[];
}

/**
 * How to start `argv` in a new window of a terminal.
 * Ghostty: open -na <app> --args --quit-after-last-window-closed=true -e <argv...>. On macOS Ghostty cannot
 * be exec'd directly; -e takes the rest of the command line as the command (verified with Ghostty 1.4: argv is
 * exec'd as is, no shell). -n starts a separate instance, which would linger without a window, so it quits
 * with its last window.
 * Terminal and iTerm: AppleScript with the command quoted for the shell.
 */
export function planTerminalLaunch(kind: TerminalKind, appPathOrName: string, argv: readonly string[]): LaunchPlan {
  switch (kind) {
    case "ghostty":
      return {
        command: "/usr/bin/open",
        args: ["-na", appPathOrName, "--args", "--quit-after-last-window-closed=true", "-e", ...argv],
      };
    case "terminal":
      return {
        command: "/usr/bin/osascript",
        args: [
          "-e",
          'tell application "Terminal"',
          "-e",
          "activate",
          "-e",
          `do script ${appleScriptString(`exec ${shellJoin(argv)}`)}`,
          "-e",
          "end tell",
        ],
      };
    case "iterm":
      return {
        command: "/usr/bin/osascript",
        args: [
          "-e",
          'tell application "iTerm"',
          "-e",
          "activate",
          "-e",
          `create window with default profile command ${appleScriptString(shellJoin(argv))}`,
          "-e",
          "end tell",
        ],
      };
  }
}
