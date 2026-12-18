import { existsSync } from "node:fs";
import { SAFE_ID } from "@pifi/protocol";
import type { Env } from "../paths.js";
import { type ClientDriver, type DriverModule, NotAttached, type OpenRequest } from "./driver.js";
import { type CliRun, type CliStream, cliRun, cliStream } from "./exec.js";

/*
 * Zellij as a client: a tab per session. Every call names its session (`zellij --session <name>
 * ...`); bare `zellij` would attach. Zellij opens a tab only while a client is attached, so the
 * daemon opens tabs then, never into a session nobody looks at.
 */

export interface ZellijDeps {
  /** `zellij <args>`. */
  run?: CliRun;
  /** `zellij <args>` as a stream of lines. */
  stream?: CliStream;
}

const defaultRun = cliRun("zellij");
const defaultStream = cliStream("zellij");

/** The events that can change what is focused or which views exist. */
export const ZELLIJ_WATCH_EVENTS = [
  "pane_focused",
  "tab_focused",
  "client_attached",
  "client_detached",
  "pane_closed",
] as const;

/** `terminal_<n>` for a pane id given bare (`3`) or already prefixed. */
export function zellijPaneId(id: string): string {
  return /^\d+$/.test(id) ? `terminal_${id}` : id;
}

interface ZellijPane {
  id: number;
  is_plugin: boolean;
  tab_id: number;
  /** A pane resurrected after a restart that waits for Enter before running its command. */
  is_held?: boolean;
  terminal_command?: string | null;
}

/** Options of `pifi tui` that take a value. */
const TUI_VALUE_OPTIONS = new Set([
  "--client",
  "--workspace",
  "--coordinator",
  "--credential",
  "--data-dir",
]);

/**
 * The session a view's command line shows: the argument after `tui` and its options (after `--`
 * when there is one). Null when it is not a view or names no safe id.
 */
export function viewSessionOf(command: string): string | null {
  const words = command
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/^'(.*)'$/, "$1").replace(/^"(.*)"$/, "$1"));
  const tui = words.indexOf("tui");
  if (tui < 0) return null;
  const rest = words.slice(tui + 1);
  const dashes = rest.indexOf("--");
  let id: string | undefined;
  if (dashes >= 0) id = rest[dashes + 1];
  else {
    for (let i = 0; i < rest.length; i++) {
      const w = rest[i]!;
      if (TUI_VALUE_OPTIONS.has(w)) i++;
      else if (!w.startsWith("-")) {
        id = w;
        break;
      }
    }
  }
  return id && SAFE_ID.test(id) ? id : null;
}

export class ZellijDriver implements ClientDriver {
  readonly layout = "A tab per session";
  private readonly run: CliRun;
  private readonly stream: CliStream;

  constructor(
    private readonly name: string,
    deps: ZellijDeps = {},
  ) {
    this.run = deps.run ?? defaultRun;
    this.stream = deps.stream ?? defaultStream;
  }

  private action(args: string[]): Promise<string> {
    return this.run(["--session", this.name, "action", ...args]);
  }

  async focus(): Promise<{ attached: boolean; paneId: string | null; paneIds: string[] }> {
    // `CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND`, then a row per attached client.
    const rows = (await this.action(["list-clients"]))
      .split("\n")
      .slice(1)
      .map((l) => l.trim().split(/\s+/))
      .filter((r) => r[0]);
    const paneIds = rows.flatMap((r) => (r[1] ? [zellijPaneId(r[1])] : []));
    if (rows.length === 0) return { attached: false, paneId: null, paneIds };
    const pane = rows[0]![1];
    return { attached: true, paneId: pane ? zellijPaneId(pane) : null, paneIds };
  }

  async heldViews(): Promise<string[]> {
    const panes = JSON.parse(await this.action(["list-panes", "--json"])) as ZellijPane[];
    const ids = new Set<string>();
    for (const p of panes) {
      if (p.is_plugin || p.is_held !== true || !p.terminal_command) continue;
      const id = viewSessionOf(p.terminal_command);
      if (id) ids.add(id);
    }
    return [...ids];
  }

  async alive(): Promise<boolean> {
    try {
      await this.action(["list-tabs", "--json"]);
      return true;
    } catch {
      return false;
    }
  }

  async open(req: OpenRequest): Promise<void> {
    // With nobody attached, new-tab prints an id and creates nothing.
    if (!(await this.focus()).attached) throw new NotAttached();
    const cwd = req.cwd && existsSync(req.cwd) ? req.cwd : null;
    await this.action([
      "new-tab",
      // One argument, so a title can never be read as an option.
      `--name=${req.title}`,
      ...(cwd ? ["--cwd", cwd] : []),
      "--no-focus",
      // A view that ends (detached, closed by the daemon) takes its tab with it.
      "--close-on-exit",
      "--",
      ...req.argv,
    ]);
  }

  async rename(paneId: string, title: string): Promise<void> {
    const n = Number(/^terminal_(\d+)$/.exec(paneId)?.[1] ?? Number.NaN);
    if (!Number.isInteger(n)) return;
    const panes = JSON.parse(await this.action(["list-panes", "--json"])) as ZellijPane[];
    const pane = panes.find((p) => p.id === n && !p.is_plugin);
    if (!pane) return;
    // Only a tab the view has to itself: a split of yours keeps its name.
    if (panes.filter((p) => p.tab_id === pane.tab_id && !p.is_plugin).length !== 1) return;
    await this.action(["rename-tab-by-id", String(pane.tab_id), title]);
  }

  watch(onChange: () => void, onEnd: () => void): { close(): void } {
    return this.stream(
      [
        "--session",
        this.name,
        "events",
        "--no-initial-state",
        ...ZELLIJ_WATCH_EVENTS.flatMap((t) => ["-t", t]),
      ],
      () => onChange(),
      onEnd,
    );
  }
}

/** The Zellij pane this process runs in, as PiFi names panes. */
function paneOf(env: Env): string | null {
  const id = env.ZELLIJ_PANE_ID?.trim();
  return id ? zellijPaneId(id) : null;
}

export function createZellijModule(deps: ZellijDeps = {}): DriverModule {
  const run = deps.run ?? defaultRun;
  /** `set-resurrect-command` in the pane's own session (from its environment, no `--session`). */
  const resurrect = async (env: Env, args: string[]) => {
    const pane = paneOf(env);
    if (!pane || !env.ZELLIJ_SESSION_NAME) return;
    await run(["action", "set-resurrect-command", "--pane-id", pane, ...args], { env });
  };
  return {
    kind: "zellij",
    noun: "tab",
    defaultSession: "pifi",
    async sessionName(env) {
      return env.PIFI_ZELLIJ_SESSION?.trim() || env.ZELLIJ_SESSION_NAME?.trim() || "pifi";
    },
    async detect(env) {
      const name = env.ZELLIJ_SESSION_NAME?.trim();
      if (env.ZELLIJ === undefined || !name) return null;
      return { name, paneId: paneOf(env) };
    },
    create(name) {
      return new ZellijDriver(name, deps);
    },
    async onAttach(env, info) {
      // Zellij brings the tab back after a restart running the same view.
      await resurrect(env, ["--cwd", info.cwd, "--", ...info.argv]);
    },
    async onLeave(env) {
      // A shell the view ran in resurrects as a shell again.
      await resurrect(env, ["--clear"]);
    },
    pairHint(session) {
      return [
        "Add the key binding in <repo>/modules/zellij/pifi.kdl to your Zellij config",
        `Then start it with: zellij attach --create ${session}`,
      ];
    },
  };
}

export const zellijModule = createZellijModule();
