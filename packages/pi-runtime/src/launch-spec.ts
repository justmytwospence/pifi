import { readFileSync, writeFileSync } from "node:fs";

/**
 * How `pifi run` started a Pi: its arguments, directory, environment and Pi binary, written
 * beside the holder's socket (0600) so the host agent can start that session again as it was
 * launched when it wakes from sleep or restarts. The environment is the shell's, without the
 * terminal's resume token and PiFi's per-process launch variables.
 */
export interface LaunchSpec {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  piBin: string;
}

/** Beside a holder's socket: the launch spec of a holder `pifi run` started. */
export function specPath(socketPath: string): string {
  return `${socketPath}.spec.json`;
}

/** Write a launch spec readable by this user only. */
export function writeSpec(path: string, spec: LaunchSpec): void {
  writeFileSync(path, JSON.stringify(spec), { mode: 0o600 });
}

/** A launch spec, or null when the file is missing or not one. */
export function readSpec(path: string): LaunchSpec | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const { argv, cwd, env, piBin } = raw as Record<string, unknown>;
  if (!Array.isArray(argv) || !argv.every((a) => typeof a === "string")) return null;
  if (typeof cwd !== "string" || cwd === "" || typeof piBin !== "string" || piBin === "")
    return null;
  if (!env || typeof env !== "object" || Array.isArray(env)) return null;
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (typeof v === "string") clean[k] = v;
  return { argv: [...argv], cwd, env: clean, piBin };
}

/** Pi flags that configure the session and take a value (`--flag value` or `--flag=value`). */
const VALUE_FLAGS = new Set([
  "--provider",
  "--model",
  "--models",
  "--thinking",
  "--system-prompt",
  "--append-system-prompt",
  "--tools",
  "-t",
  "--exclude-tools",
  "-xt",
  "--extension",
  "-e",
  "--skill",
  "--prompt-template",
  "--theme",
  "--agent-dir",
  "--session-dir",
  "--tui-mode",
]);

/** Pi flags that configure the session and take no value. */
const BOOLEAN_FLAGS = new Set([
  "--no-tools",
  "-nt",
  "--no-builtin-tools",
  "-nbt",
  "--no-extensions",
  "-ne",
  "--no-mcp",
  "--no-skills",
  "-ns",
  "--no-prompt-templates",
  "-np",
  "--no-themes",
  "--no-context-files",
  "-nc",
  "--approve",
  "-a",
  "--no-approve",
  "-na",
  "--offline",
  "--verbose",
]);

/**
 * The arguments of a `pifi run` that still apply when PiFi starts its session again: the flags
 * that configure Pi (model, tools, extensions, skills, prompts, themes, directories), with their
 * values. Everything else is dropped: what chose or named the session (`-c`, `-r`, `--session`,
 * `--name`, ...), prompts and `@file` arguments (they were the first message), unknown flags, and
 * everything after `--`. The session itself is selected by PiFi.
 */
export function wakeArgs(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") break;
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    if (eq > 0) {
      if (VALUE_FLAGS.has(arg.slice(0, eq))) out.push(arg);
      continue;
    }
    if (VALUE_FLAGS.has(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value === "--") break;
      out.push(arg, value);
      i++;
    } else if (BOOLEAN_FLAGS.has(arg)) out.push(arg);
  }
  return out;
}
