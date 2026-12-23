import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";
import { delimiter, isAbsolute } from "node:path";
import {
  PiFiError,
  SEARCH_EXCERPT_MAX,
  SEARCH_MAX_LINES,
  WorkspaceSearchLine,
  WorkspaceSearchQuery,
  type WorkspaceSearchResult,
} from "@pifi/protocol";

/** Searches this host runs at once; another is refused, so none waits behind a slow disk. */
const MAX_SEARCHES = 2;
/** Most of the result, as JSON, in bytes. */
const MAX_RESPONSE_BYTES = 256 * 1024;
/** Most of ripgrep's output read, in bytes. */
const MAX_STREAM_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 5000;

/** `text`, or base64 `bytes` for what is not UTF-8. */
type RgData = { text?: string; bytes?: string };
type RgMessage = {
  type: string;
  data: {
    path?: RgData;
    lines?: RgData;
    line_number?: number;
    binary_offset?: number | null;
    submatches?: { start: number; end: number }[];
  };
};

let searching = 0;

/**
 * Find literal text in the worktree at `root` with ripgrep, which honours ignore files and skips
 * hidden files and symlinks. Every limit ends the search and returns what it has, as truncated.
 */
export async function searchWorkspace(
  root: string,
  q: { query: string; caseSensitive: boolean },
  opts: { rg?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<WorkspaceSearchResult> {
  if (!WorkspaceSearchQuery.safeParse(q.query).success) {
    throw new PiFiError("invalid_request", "Search for one line of text");
  }
  // Taken before the first await, or two callers could both see the last slot.
  if (searching >= MAX_SEARCHES) {
    throw new PiFiError("rate_limited", "Too many searches on this host; try again");
  }
  searching++;
  try {
    let cwd: string;
    try {
      cwd = await realpath(root);
    } catch {
      throw new PiFiError("not_found", "Workspace not found");
    }
    return await ripgrep(cwd, q, opts);
  } finally {
    searching--;
  }
}

/** The host's environment, without the PATH entries that would find an `rg` in the worktree. */
function searchEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const path = (env.PATH ?? "").split(delimiter).filter(isAbsolute).join(delimiter);
  return { ...env, PATH: path || "/usr/bin:/bin" };
}

function ripgrep(
  cwd: string,
  q: { query: string; caseSensitive: boolean },
  opts: { rg?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<WorkspaceSearchResult> {
  const args = [
    "--no-config",
    "--json",
    "--fixed-strings",
    "--max-filesize",
    "1M",
    "--threads",
    "1",
    "--glob",
    "!.git",
    "--glob",
    "!.worktrees",
    q.caseSensitive ? "--case-sensitive" : "--ignore-case",
    "-e",
    q.query,
    "--",
    ".",
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(opts.rg ?? "rg", args, {
      cwd,
      env: searchEnv(opts.env ?? process.env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const lines: WorkspaceSearchLine[] = [];
    let size = Buffer.byteLength(JSON.stringify({ lines, truncated: false }));
    /** Where the current file's lines begin, in case it turns out to be binary. */
    let file = { count: 0, size };
    let read = 0;
    let pending: Buffer[] = [];
    let summarized = false;
    let settled = false;

    const settle = (truncated: boolean, error?: PiFiError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Destroying the pipes too: nothing that inherited them may keep this search open.
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
      if (error) reject(error);
      else resolve({ lines, truncated });
    };
    const timer = setTimeout(() => settle(true), opts.timeoutMs ?? TIMEOUT_MS);

    const take = (json: string) => {
      let message: RgMessage;
      try {
        message = JSON.parse(json) as RgMessage;
      } catch {
        return settle(false, new PiFiError("internal", "Search failed on this host"));
      }
      if (message.type === "summary") summarized = true;
      else if (message.type === "begin") file = { count: lines.length, size };
      else if (message.type === "end" && message.data.binary_offset != null) {
        // ripgrep reports matches before it reaches the NUL that marks a file as binary.
        lines.length = file.count;
        size = file.size;
      } else if (message.type === "match") {
        const line = searchLine(message.data);
        if (!line) return;
        const bytes = Buffer.byteLength(JSON.stringify(line)) + 1;
        if (lines.length >= SEARCH_MAX_LINES || size + bytes > MAX_RESPONSE_BYTES) {
          return settle(true);
        }
        lines.push(line);
        size += bytes;
      }
    };

    child.stdout.on("data", (chunk: Buffer) => {
      let rest = chunk.subarray(0, MAX_STREAM_BYTES - read);
      const over = rest.length < chunk.length;
      read += rest.length;
      let newline = rest.indexOf(10);
      while (newline >= 0 && !settled) {
        pending.push(rest.subarray(0, newline));
        take(Buffer.concat(pending).toString("utf8"));
        pending = [];
        rest = rest.subarray(newline + 1);
        newline = rest.indexOf(10);
      }
      pending.push(rest);
      if (over) settle(true);
    });
    // Drained and dropped: it names files of the worktree.
    child.stderr.resume();
    child.on("error", (error: NodeJS.ErrnoException) => {
      settle(
        false,
        error.code === "ENOENT"
          ? new PiFiError("unsupported_capability", "Install ripgrep on this host")
          : new PiFiError("internal", "Search failed on this host"),
      );
    });
    child.on("close", (code) => {
      // 1 is no match. After a summary, another code means some files could not be read.
      if (code === 0 || code === 1) settle(false);
      else if (summarized) settle(true);
      else settle(false, new PiFiError("internal", "Search failed on this host"));
    });
  });
}

/** One `match` message as a result line; null when its path cannot be named. */
function searchLine(data: RgMessage["data"]): WorkspaceSearchLine | null {
  const path = data.path?.text?.replace(/^\.\//, "");
  if (path === undefined) return null;
  const raw =
    data.lines?.text !== undefined
      ? Buffer.from(data.lines.text, "utf8")
      : Buffer.from(data.lines?.bytes ?? "", "base64");
  const full = raw.toString("utf8").replace(/\r?\n$/, "");

  // ripgrep counts bytes; the web counts UTF-16 units.
  const matches: [number, number][] = [];
  let byte = 0;
  let unit = 0;
  const unitAt = (offset: number) => {
    unit += raw.toString("utf8", byte, offset).length;
    byte = offset;
    return Math.min(unit, full.length);
  };
  for (const match of data.submatches ?? []) {
    const range: [number, number] = [unitAt(match.start), unitAt(match.end)];
    // Nothing further than an excerpt from the first match can be in it.
    if (matches[0] && range[0] - matches[0][0] > SEARCH_EXCERPT_MAX) break;
    matches.push(range);
    if (matches.length === 100) break;
  }

  const { from, to } = excerptBounds(full, matches[0] ?? [0, 0]);
  const ranges = matches
    .map(([start, end]): [number, number] => [Math.max(0, start - from), Math.min(to, end) - from])
    .filter(([start, end]) => end > start);
  const line = WorkspaceSearchLine.safeParse({
    path,
    line: data.line_number,
    text: full.slice(from, to),
    ranges,
  });
  return line.success ? line.data : null;
}

/** At most `SEARCH_EXCERPT_MAX` units of `text` around the match, never half a surrogate pair. */
function excerptBounds(text: string, [start, end]: [number, number]) {
  if (text.length <= SEARCH_EXCERPT_MAX) return { from: 0, to: text.length };
  const centred = Math.floor((start + end - SEARCH_EXCERPT_MAX) / 2);
  let from = Math.max(0, Math.min(centred, start, text.length - SEARCH_EXCERPT_MAX));
  let to = from + SEARCH_EXCERPT_MAX;
  if (/[\udc00-\udfff]/.test(text.charAt(from))) from++;
  if (/[\ud800-\udbff]/.test(text.charAt(to - 1))) to--;
  return { from, to };
}
