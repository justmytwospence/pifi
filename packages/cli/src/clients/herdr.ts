import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Ctx } from "../context.js";
import {
  type HerdrCall,
  herdrCall,
  herdrClientAttached,
  herdrSessionName,
  herdrSocketPath,
  herdrSubscribe,
  nextSeq,
} from "../herdr/client.js";
import type { Env } from "../paths.js";
import {
  type AttachInfo,
  type ClientDriver,
  type DriverModule,
  type OpenRequest,
  shellCommand,
} from "./driver.js";
import { launcherArgv, sessionStateDir } from "./paths.js";

const execFileP = promisify(execFile);

/** The herdr source (and agent name) PiFi reports as. */
export const SOURCE = "pifi";
/** The pane token naming the session a pane shows (display metadata for other herdr plugins). */
export const SESSION_TOKEN = "pifi_session";

/** `ps -axo args=`: every process's command line. */
export async function psLines(): Promise<string[]> {
  const { stdout } = await execFileP("ps", ["-axo", "args="], { maxBuffer: 8 * 1024 * 1024 });
  return stdout.split("\n");
}

/** The API socket of the herdr session `name`. */
export function herdrSocketFor(name: string, env: Env = process.env, home = homedir()): string {
  const given = env.HERDR_SOCKET_PATH;
  if (given && herdrSessionName({ HERDR_SOCKET_PATH: given }) === name) return given;
  const base = join(home, ".config", "herdr");
  return name === "default" ? join(base, "herdr.sock") : join(base, "sessions", name, "herdr.sock");
}

interface HerdrWorkspace {
  workspace_id: string;
  label: string;
  number?: number;
  worktree?: { checkout_path: string; is_linked_worktree: boolean } | null;
}

interface Snapshot {
  workspaces: HerdrWorkspace[];
  tabs: { tab_id: string; workspace_id: string; label: string }[];
  panes: { pane_id: string; tab_id: string; workspace_id: string; cwd?: string | null }[];
  focusedPaneId: string | null;
}

/** A space the driver opened: for what the client mirrors (`spaces`) or for Open in… (`viewSpaces`). */
interface SpaceRecord {
  key: string;
  label: string;
  project?: string | null;
}

interface SpacesFile {
  spaces: Record<string, SpaceRecord>;
  viewSpaces: Record<string, SpaceRecord>;
}

export interface HerdrDeps {
  call?: HerdrCall;
  ps?: () => Promise<string[]>;
  subscribe?: typeof herdrSubscribe;
  /** Canonical path, or null when it does not exist. */
  real?: (p: string) => string | null;
  /** `<state>/<herdr session>`: spaces.json and the fallback directory. */
  stateDir?: string;
}

const defaultReal = (p: string): string | null => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

/** How long `runInPane` waits for a new shell's prompt. */
export const SHELL_READY_MS = 5_000;

/** Type a command into a pane's shell and press Enter. */
export async function runInPane(call: HerdrCall, paneId: string, command: string): Promise<void> {
  // Text typed before a new tab's shell has started is echoed and read again by whatever runs
  // next (the picker's query, or Pi's editor). Wait for the prompt, then type.
  try {
    await call("pane.wait_for_output", {
      pane_id: paneId,
      source: "visible",
      match: { type: "regex", value: "\\S" },
      timeout_ms: SHELL_READY_MS,
    });
  } catch {
    // An older herdr, or a shell that prints nothing: type anyway.
  }
  await call("pane.send_text", { pane_id: paneId, text: command });
  await call("pane.send_keys", { pane_id: paneId, keys: ["enter"] });
}

/**
 * A herdr session as a client: a space per checkout, a tab per session. Worktree spaces join
 * herdr's group under your own space for the repository; the driver never groups under a space it
 * opened, and never makes herdr take over a space you have open at that checkout.
 */
export class HerdrDriver implements ClientDriver {
  readonly layout = "A space per checkout, a tab per session";
  private readonly call: HerdrCall;
  private readonly real: (p: string) => string | null;

  constructor(
    private readonly name: string,
    private readonly env: Env,
    private readonly deps: HerdrDeps = {},
  ) {
    const socket = herdrSocketFor(name, env);
    this.call = deps.call ?? ((method, params) => herdrCall(method, params, socket));
    this.real = deps.real ?? defaultReal;
  }

  private get stateDir(): string {
    return this.deps.stateDir ?? sessionStateDir("herdr", this.name, this.env);
  }

  private get spacesFile(): string {
    return join(this.stateDir, "spaces.json");
  }

  private load(): SpacesFile {
    try {
      const raw = JSON.parse(readFileSync(this.spacesFile, "utf8"));
      return { spaces: raw.spaces ?? {}, viewSpaces: raw.viewSpaces ?? {} };
    } catch {
      return { spaces: {}, viewSpaces: {} };
    }
  }

  private save(f: SpacesFile): void {
    mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(this.spacesFile, `${JSON.stringify(f, null, 2)}\n`, { mode: 0o600 });
  }

  private async snapshot(): Promise<Snapshot> {
    const s = (await this.call("session.snapshot", {}))?.snapshot ?? {};
    return {
      workspaces: s.workspaces ?? [],
      tabs: s.tabs ?? [],
      panes: s.panes ?? [],
      focusedPaneId: s.focused_pane_id ?? null,
    };
  }

  async focus(): Promise<{ attached: boolean; paneId: string | null }> {
    const attached = herdrClientAttached(await (this.deps.ps ?? psLines)(), this.name);
    const snap = await this.snapshot();
    return { attached, paneId: snap.focusedPaneId };
  }

  async alive(): Promise<boolean> {
    try {
      await this.call("session.snapshot", {});
      return true;
    } catch {
      return false;
    }
  }

  private fallbackCwd(): string {
    const dir = join(this.stateDir, "spaces");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  async open(req: OpenRequest): Promise<void> {
    const h = await this.snapshot();
    const mem = this.load();
    // Forget spaces herdr no longer has.
    const present = new Set(h.workspaces.map((w) => w.workspace_id));
    for (const rec of [mem.spaces, mem.viewSpaces])
      for (const id of Object.keys(rec)) if (!present.has(id)) delete rec[id];
    const ours = (id: string) => mem.spaces[id] ?? mem.viewSpaces[id];
    const exists = (p: string | null | undefined) => (p && existsSync(p) ? p : null);
    const cwd = exists(req.cwd) ?? exists(req.group.checkoutPath) ?? this.fallbackCwd();
    const command = `exec ${shellCommand(req.argv)}`;

    let space = h.workspaces.find((w) => ours(w.workspace_id)?.key === req.group.key)?.workspace_id;
    if (!space && !req.auto && req.group.checkoutPath) {
      // Open in…: a space of yours at that checkout takes the tab.
      const path = this.real(req.group.checkoutPath);
      const yours = h.workspaces.filter(
        (w) =>
          !ours(w.workspace_id) &&
          w.worktree &&
          path &&
          this.real(w.worktree.checkout_path) === path,
      );
      if (yours.length === 1) space = yours[0]!.workspace_id;
    }
    if (space) {
      this.save(mem);
      const r = await this.call("tab.create", {
        workspace_id: space,
        label: req.title,
        cwd,
        focus: false,
      });
      const pane: string | undefined = r?.root_pane?.pane_id;
      if (!pane) throw new Error("herdr gave no ids for a new tab");
      await runInPane(this.call, pane, command);
      return;
    }

    const r = await this.call("workspace.create", { cwd, label: req.group.label, focus: false });
    const ws: string | undefined = r?.workspace?.workspace_id;
    const tab: string | undefined = r?.tab?.tab_id;
    const pane: string | undefined = r?.root_pane?.pane_id;
    if (!ws || !tab || !pane) throw new Error("herdr gave no ids for a new space");
    const rec: SpaceRecord = {
      key: req.group.key,
      label: req.group.label,
      project: req.group.project ?? null,
    };
    (req.auto ? mem.spaces : mem.viewSpaces)[ws] = rec;
    this.save(mem);
    await this.call("tab.rename", { tab_id: tab, label: req.title });
    await runInPane(this.call, pane, command);
    if (req.group.repoPath && req.group.checkoutPath) {
      await this.joinWorktreeGroup(h, req.group.repoPath, req.group.checkoutPath, mem);
      return;
    }
    // Next to the project's other spaces.
    if (rec.project) {
      let insertIndex: number | null = null;
      [...h.workspaces]
        .sort((a, b) => (a.number ?? 0) - (b.number ?? 0))
        .forEach((w, i) => {
          if (ours(w.workspace_id)?.project === rec.project) insertIndex = i + 1;
        });
      if (insertIndex !== null) {
        await this.call("workspace.move", { workspace_id: ws, insert_index: insertIndex });
      }
    }
  }

  /**
   * Put a space just opened for a local linked worktree in herdr's group under its repository's
   * space, as herdr's own worktree spaces are. Only under a space of yours for the repository
   * (never one the driver opened, which herdr would then refuse to close), and only when no other
   * space or pane is already at that checkout (herdr would take that one instead).
   */
  private async joinWorktreeGroup(
    h: Snapshot,
    repoPath: string,
    worktreePath: string,
    mem: SpacesFile,
  ): Promise<void> {
    const real = (p: string) => this.real(p) ?? p;
    const root = real(repoPath);
    const path = real(worktreePath);
    const parent = h.workspaces.find(
      (w) =>
        w.worktree &&
        !w.worktree.is_linked_worktree &&
        real(w.worktree.checkout_path) === root &&
        !mem.spaces[w.workspace_id] &&
        !mem.viewSpaces[w.workspace_id],
    );
    if (!parent) return;
    const elsewhere =
      h.workspaces.some((w) => w.worktree && real(w.worktree.checkout_path) === path) ||
      h.panes.some((p) => p.cwd && real(p.cwd) === path);
    if (elsewhere) return;
    try {
      await this.call("worktree.open", {
        workspace_id: parent.workspace_id,
        path: worktreePath,
        focus: false,
      });
    } catch {
      // It stays a plain space.
    }
  }

  async rename(paneId: string, title: string): Promise<void> {
    const h = await this.snapshot();
    const tab = h.panes.find((p) => p.pane_id === paneId)?.tab_id;
    if (!tab) return;
    // Only a tab the view has to itself: a split of yours keeps its label.
    if (h.panes.filter((p) => p.tab_id === tab).length !== 1) return;
    if (h.tabs.find((t) => t.tab_id === tab)?.label === title) return;
    await this.call("tab.rename", { tab_id: tab, label: title });
  }

  async notify(text: string): Promise<void> {
    await this.call("notification.show", { title: "PiFi", body: text, sound: "none" });
  }

  watch(onChange: () => void, onEnd: () => void): { close(): void } {
    const subscribe = this.deps.subscribe ?? herdrSubscribe;
    return subscribe(
      [
        "pane.focused",
        "tab.focused",
        "workspace.focused",
        "pane.closed",
        "tab.closed",
        "workspace.closed",
      ],
      () => onChange(),
      () => onEnd(),
      herdrSocketFor(this.name, this.env),
    );
  }
}

/** The agent state herdr shows for an OSC 7501 state. */
function agentState(state: string | undefined): "idle" | "working" | "blocked" {
  if (state === "working") return "working";
  if (state === "blocked") return "blocked";
  return "idle";
}

export function createHerdrModule(deps: { call?: (env: Env) => HerdrCall } = {}): DriverModule {
  const callFor = (env: Env): HerdrCall =>
    deps.call?.(env) ?? ((method, params) => herdrCall(method, params, herdrSocketPath(env)));
  let lastReport = "";
  const report = async (
    env: Env,
    info: AttachInfo,
    status: { state: string; msg?: string } | null,
  ) => {
    const pane = env.HERDR_PANE_ID?.trim();
    if (!pane) return;
    const state = agentState(status?.state);
    const message = status?.msg ?? null;
    const sig = JSON.stringify([info.sessionId, state, message, info.argv]);
    if (sig === lastReport) return;
    lastReport = sig;
    await callFor(env)("pane.report_agent", {
      pane_id: pane,
      source: SOURCE,
      agent: SOURCE,
      state,
      message,
      agent_session_id: info.sessionId,
      // herdr runs this after a restart, so the tab comes back attached to the same session.
      resume_argv: info.argv,
      seq: nextSeq(),
    }).catch(() => {});
  };
  return {
    kind: "herdr",
    noun: "tab",
    defaultSession: "default",
    async sessionName(env) {
      return herdrSessionName(env);
    },
    async detect(env) {
      if (env.HERDR_ENV !== "1") return null;
      return { name: herdrSessionName(env), paneId: env.HERDR_PANE_ID?.trim() || null };
    },
    create(name, env) {
      return new HerdrDriver(name, env);
    },
    async onAttach(env, info) {
      const pane = env.HERDR_PANE_ID?.trim();
      if (!pane) return;
      lastReport = "";
      await report(env, info, null);
      await callFor(env)("pane.report_metadata", {
        pane_id: pane,
        source: SOURCE,
        display_agent: info.host ? `pi · ${info.host}` : "pi",
        tokens: { [SESSION_TOKEN]: info.sessionId },
        seq: nextSeq(),
      }).catch(() => {});
    },
    async onStatus(env, info, status) {
      await report(env, info, status);
    },
    async onLeave(env) {
      const pane = env.HERDR_PANE_ID?.trim();
      if (!pane) return;
      lastReport = "";
      const call = callFor(env);
      await call("pane.report_metadata", {
        pane_id: pane,
        source: SOURCE,
        tokens: { [SESSION_TOKEN]: null },
        clear_display_agent: true,
        seq: nextSeq(),
      }).catch(() => {});
      await call("pane.release_agent", {
        pane_id: pane,
        source: SOURCE,
        agent: SOURCE,
        seq: nextSeq(),
      }).catch(() => {});
    },
    pairHint(session) {
      return [`Start it with: ${session === "default" ? "herdr" : `herdr --session ${session}`}`];
    },
  };
}

export const herdrModule = createHerdrModule();

/**
 * The herdr `new` action: a new focused tab in the focused space, running the picker there and
 * offering that space's workspace first.
 */
export async function herdrNewHere(ctx: Ctx, call?: HerdrCall): Promise<void> {
  const env = ctx.env;
  const c: HerdrCall =
    call ?? ((method, params) => herdrCall(method, params, herdrSocketPath(env)));
  const snap = (await c("session.snapshot", {}))?.snapshot ?? {};
  const ws: string | undefined = snap.focused_workspace_id;
  let key: string | null = null;
  try {
    const raw = JSON.parse(
      readFileSync(
        join(sessionStateDir("herdr", herdrSessionName(env), env), "spaces.json"),
        "utf8",
      ),
    );
    key = ws ? (raw.spaces?.[ws]?.key ?? raw.viewSpaces?.[ws]?.key ?? null) : null;
  } catch {
    key = null;
  }
  const r = await c("tab.create", { ...(ws ? { workspace_id: ws } : {}), focus: true });
  const paneId = r?.root_pane?.pane_id;
  if (!paneId) throw new Error("herdr did not open a tab");
  const args = key && !key.startsWith("cwd:") ? ["tui", "--workspace", key] : ["tui"];
  await runInPane(c, paneId, shellCommand([...launcherArgv("herdr", env), ...args]));
}
