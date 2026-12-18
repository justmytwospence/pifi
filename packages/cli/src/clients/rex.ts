import { existsSync } from "node:fs";
import type { Env } from "../paths.js";
import type { ClientDriver, DriverModule, OpenRequest } from "./driver.js";
import { type CliRun, type CliStream, cliRun, cliStream } from "./exec.js";

/*
 * Rex as a client: a tab (a Rex window) per session. Every call passes `--autostart=false`, so
 * PiFi never starts a Rex server. Rex reads OSC 7501 (status) and OSC 7577 (resume) from `pifi
 * tui` itself, so the module has no attach hooks.
 */

export interface RexDeps {
  /** `rex <args>`. */
  run?: CliRun;
  /** `rex <args>` as a stream of lines. */
  stream?: CliStream;
}

const defaultRun = cliRun("rex");
const defaultStream = cliStream("rex");
const NO_AUTOSTART = "--autostart=false";

/** Session events that can change what is focused or which views exist. */
export const REX_WATCH_EVENTS = new Set([
  "active_window_changed",
  "window_closed",
  "block_closed",
  "block_owner_changed",
]);

/** A Rex session label as a client name: no whitespace, `@` or `/`. */
export function rexName(label: string): string {
  return label.trim().replace(/[\s@/]+/g, "-");
}

interface RexBlock {
  block_id: string;
}
interface RexWindow {
  window_id: string;
  label?: string;
  focused_block_id?: string | null;
  layers?: { blocks?: RexBlock[] }[];
}
export interface RexSession {
  session_id: string;
  label: string;
  active_window_id?: string | null;
  windows?: RexWindow[];
  clients?: { info?: { kind?: string }; connection_state?: string }[];
}

const blocksOf = (w: RexWindow): RexBlock[] => (w.layers ?? []).flatMap((l) => l.blocks ?? []);

async function inspect(run: CliRun, session: string): Promise<RexSession> {
  return JSON.parse(await run([NO_AUTOSTART, "session", "inspect", session, "--json"]));
}

export class RexDriver implements ClientDriver {
  readonly layout = "A tab per session";
  private readonly run: CliRun;
  private readonly stream: CliStream;
  private id: string | null = null;

  constructor(
    private readonly name: string,
    deps: RexDeps = {},
  ) {
    this.run = deps.run ?? defaultRun;
    this.stream = deps.stream ?? defaultStream;
  }

  /** The session's id: labels may hold spaces the client name does not. */
  private async target(): Promise<string> {
    if (this.name.startsWith("session:")) return this.name;
    if (this.id) return this.id;
    try {
      const { sessions } = JSON.parse(await this.run([NO_AUTOSTART, "ls", "--json"])) as {
        sessions?: { session_id: string; label: string }[];
      };
      const s =
        sessions?.find((x) => x.label === this.name) ??
        sessions?.find((x) => rexName(x.label) === this.name);
      if (s) this.id = s.session_id;
    } catch {
      // no server, or no such session yet: the name
    }
    return this.id ?? this.name;
  }

  private async session(): Promise<RexSession> {
    return inspect(this.run, await this.target());
  }

  async focus(): Promise<{ attached: boolean; paneId: string | null }> {
    const s = await this.session();
    // Every `rex` call connects as a CLI client: only an app counts as someone looking.
    const attached = (s.clients ?? []).some(
      (c) => c.info?.kind !== "cli" && c.connection_state === "connected",
    );
    const active = s.windows?.find((w) => w.window_id === s.active_window_id);
    return { attached, paneId: active?.focused_block_id ?? null };
  }

  async alive(): Promise<boolean> {
    try {
      await this.session();
      return true;
    } catch {
      return false;
    }
  }

  async open(req: OpenRequest): Promise<void> {
    const cwd = req.cwd && existsSync(req.cwd) ? req.cwd : null;
    const out = await this.run([
      NO_AUTOSTART,
      "window",
      "new",
      "-s",
      await this.target(),
      req.title,
      ...(cwd ? ["-c", cwd] : []),
      "--focus=false",
      "--json",
      "--",
      ...req.argv,
    ]);
    if (!(JSON.parse(out) as { window_id?: string }).window_id) {
      throw new Error("rex gave no window id");
    }
  }

  async rename(paneId: string, title: string): Promise<void> {
    const s = await this.session();
    const w = s.windows?.find((x) => blocksOf(x).some((b) => b.block_id === paneId));
    // Only a window the view has to itself: a split of yours keeps its label.
    if (!w || blocksOf(w).length !== 1 || w.label === title) return;
    await this.run([NO_AUTOSTART, "window", "rename", "-s", s.session_id, w.window_id, title]);
  }

  watch(onChange: () => void, onEnd: () => void): { close(): void } {
    let closed = false;
    let sub: { close(): void } | null = null;
    void this.target().then((t) => {
      if (closed) return;
      sub = this.stream(
        [NO_AUTOSTART, "events", "-s", t, "--json"],
        (line) => {
          let type: unknown;
          try {
            type = JSON.parse(line)?.payload?.event?.type;
          } catch {
            return;
          }
          // Each rex call (ours too) connects and disconnects a client: not a change.
          if (typeof type === "string" && REX_WATCH_EVENTS.has(type)) onChange();
        },
        onEnd,
      );
    });
    return {
      close() {
        closed = true;
        sub?.close();
      },
    };
  }
}

export function createRexModule(deps: RexDeps = {}): DriverModule {
  const run = deps.run ?? defaultRun;
  /** The client name of the Rex session `id` (`REX_SESSION`), or null. */
  const nameOf = async (id: string): Promise<string | null> => {
    try {
      const name = rexName((await inspect(run, id)).label ?? "");
      return name || null;
    } catch {
      return null;
    }
  };
  return {
    kind: "rex",
    noun: "tab",
    defaultSession: "pifi",
    async sessionName(env: Env) {
      const given = env.PIFI_REX_SESSION?.trim();
      if (given) return given;
      const id = env.REX_SESSION?.trim();
      return (id && (await nameOf(id))) || "pifi";
    },
    async detect(env) {
      const id = env.REX_SESSION?.trim();
      const block = env.REX_BLOCK?.trim();
      if (!id || !block) return null;
      const name = env.PIFI_REX_SESSION?.trim() || (await nameOf(id));
      return name ? { name, paneId: block } : null;
    },
    create(name) {
      return new RexDriver(name, deps);
    },
    pairHint(session) {
      return [`Start it with: rex new ${session}`];
    },
  };
}

export const rexModule = createRexModule();
