import { CliError } from "../config.js";
import type { Ctx } from "../context.js";
import type { Env } from "../paths.js";

/*
 * The client kit: one generic daemon (`daemon.ts`) and a small driver per terminal multiplexer.
 * A driver only lays out and focuses: what a pane shows is a view (`pifi tui`), registered in the
 * local views directory (`views.ts`), and closing a view only detaches.
 */

/** Where a view opens: the command, its title, and the checkout it belongs to. */
export interface OpenRequest {
  /** The command the new tab or window runs (`<launcher> tui <id> [--auto]`). */
  argv: string[];
  title: string;
  /** Its working directory on this machine; null for a session on another machine. */
  cwd: string | null;
  group: {
    /** The PiFi space key (a workspace id, or `cwd:<host>:<path>`). */
    key: string;
    label: string;
    /** The checkout on this machine; null for another machine's session. */
    checkoutPath: string | null;
    /** When `checkoutPath` is a linked worktree: its repository's main checkout. */
    repoPath?: string | null;
    /** The PiFi project, to keep a project's spaces together. */
    project?: string | null;
  };
  /** Opened by the daemon for what the client mirrors (not a one-time Open in… view). */
  auto?: boolean;
}

export interface ClientDriver {
  /** Shown in Open in…, at most 200 characters. */
  readonly layout: string;
  /**
   * Whether someone is attached to the multiplexer session, and the pane they focus. With several
   * attached clients, `paneIds` names every one's focused pane (the daemon never closes those).
   */
  focus(): Promise<{ attached: boolean; paneId: string | null; paneIds?: string[] }>;
  /**
   * Whether the multiplexer session answers (default: `focus()` resolves). Views that vanish while
   * it does not were not closed by you.
   */
  alive?(): Promise<boolean>;
  /** A new tab or window, never focused. Throws `NotAttached` when it cannot open one now. */
  open(req: OpenRequest): Promise<void>;
  rename?(paneId: string, title: string): Promise<void>;
  /**
   * Session ids of views the multiplexer restored (after a restart) but has not started yet: they
   * count as present, so the daemon does not open them a second time.
   */
  heldViews?(): Promise<string[]>;
  /** Focus and layout changes; `onEnd` when the stream ends (the daemon watches again). */
  watch?(onChange: () => void, onEnd: () => void): { close(): void };
}

/** `open()` cannot run now (no client attached): try again later. */
export class NotAttached extends Error {
  constructor(message = "No client is attached") {
    super(message);
    this.name = "NotAttached";
  }
}

/** What a view reports to its pane when it attaches. */
export interface AttachInfo {
  sessionId: string;
  title: string;
  /** The command that brings this view back after a multiplexer restart. */
  argv: string[];
  cwd: string;
  /** The PiFi host the session runs on, when known. */
  host?: string | null;
}

/** A pane of this multiplexer that the current process runs in. */
export interface DetectedPane {
  name: string;
  paneId: string | null;
}

export interface DriverModule {
  /** The client kind (`herdr`, `tmux`): the first part of its client id. */
  kind: string;
  noun: "tab" | "window";
  /** The session `pair` names when none is given. */
  defaultSession: string;
  /** The multiplexer session a daemon serves when no `--session` is given. */
  sessionName(env: Env): Promise<string>;
  /** The multiplexer session and pane this process runs in, or null outside it. */
  detect(env: Env): Promise<DetectedPane | null>;
  create(name: string, env: Env): ClientDriver;
  onAttach?(env: Env, info: AttachInfo): Promise<void>;
  onStatus?(
    env: Env,
    info: AttachInfo,
    status: { state: string; msg?: string } | null,
  ): Promise<void>;
  onLeave?(env: Env): Promise<void>;
  /** What `pair` prints after writing the env file. */
  pairHint?(session: string): string[];
  /**
   * `pifi <kind> new --here`: open a tab where the user is and start the picker in it (for a
   * multiplexer action that runs outside any pane). Absent: `new` runs the picker in place.
   */
  newHere?(ctx: Ctx): Promise<void>;
}

/**
 * A shell command line running `argv`: each argument single-quoted unless it is plain. Refuses
 * control characters, which no quoting keeps from the terminal or the multiplexer.
 */
export function shellCommand(argv: string[]): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused here.
  if (argv.some((a) => /[\x00-\x1f\x7f]/.test(a)))
    throw new CliError("Refusing a command with control characters");
  return argv
    .map((a) => (/^[A-Za-z0-9_./:=@%+-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`))
    .join(" ");
}
