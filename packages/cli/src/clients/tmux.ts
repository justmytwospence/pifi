import { existsSync } from "node:fs";
import type { Env } from "../paths.js";
import { type ClientDriver, type DriverModule, type OpenRequest, shellCommand } from "./driver.js";
import { type CliRun, cliRun } from "./exec.js";

const defaultRun = cliRun("tmux", 5000);

/** The tmux session this process belongs to: the launcher's, else the current one, else "pifi". */
export async function tmuxSessionName(env: Env = process.env, run: CliRun = defaultRun) {
  if (env.PIFI_TMUX_SESSION) return env.PIFI_TMUX_SESSION;
  if (env.TMUX) {
    try {
      const name = (await run(["display-message", "-p", "#S"])).trim();
      if (name) return name;
    } catch {
      // fall through
    }
  }
  return "pifi";
}

/** A session id (`$3`) targets as is; a name needs the exact-match `=` prefix. */
export function tmuxTarget(session: string): string {
  return session.startsWith("$") ? session : `=${session}`;
}

/**
 * A tmux session as a client: a window per session, opened in the background. The session is
 * targeted by its id (`$3`), so renaming it keeps it; tmux reuses ids after a restart, so the id is
 * checked against the name before each use and looked up again when it names another session.
 */
export class TmuxDriver implements ClientDriver {
  readonly layout = "A window per session";
  private id: string | null = null;

  constructor(
    private readonly name: string,
    private readonly run: CliRun = defaultRun,
  ) {}

  private async target(): Promise<string> {
    if (this.name.startsWith("$")) return this.name;
    if (this.id) {
      try {
        const name = (
          await this.run(["display-message", "-p", "-t", this.id, "#{session_name}"])
        ).trim();
        if (name === this.name) return this.id;
      } catch {
        // gone: look it up by name
      }
      this.id = null;
    }
    try {
      // A pane target: `=name` alone names no pane for display-message.
      const id = (
        await this.run([
          "display-message",
          "-p",
          "-t",
          `${tmuxTarget(this.name)}:`,
          "#{session_id}",
        ])
      ).trim();
      if (id.startsWith("$")) this.id = id;
    } catch {
      // not running yet: the name
    }
    return this.id ?? tmuxTarget(this.name);
  }

  async focus(): Promise<{ attached: boolean; paneId: string | null }> {
    const t = await this.target();
    // A pane target: `=name` alone names no pane here.
    const out = await this.run([
      "display-message",
      "-p",
      "-t",
      t.startsWith("$") ? t : `${t}:`,
      "#{session_attached}\t#{pane_id}",
    ]);
    const [attached, pane] = out.trim().split("\t");
    return { attached: Number(attached) > 0, paneId: pane || null };
  }

  async alive(): Promise<boolean> {
    try {
      await this.run(["has-session", "-t", await this.target()]);
      return true;
    } catch {
      return false;
    }
  }

  async open(req: OpenRequest): Promise<void> {
    const t = await this.target();
    const cwd = req.cwd && existsSync(req.cwd) ? req.cwd : null;
    const wid = (
      await this.run([
        "new-window",
        "-d",
        "-t",
        `${t}:`,
        "-n",
        // tmux expands formats (`#S`, `#{...}`) in names; `##` is a literal `#`.
        req.title.replaceAll("#", "##"),
        ...(cwd ? ["-c", cwd] : []),
        "-P",
        "-F",
        "#{window_id}",
        shellCommand(req.argv),
      ])
    ).trim();
    if (!wid) throw new Error("tmux gave no window id");
    await this.run(["set-option", "-w", "-t", wid, "automatic-rename", "off"]);
  }

  async rename(paneId: string, title: string): Promise<void> {
    const out = await this.run([
      "display-message",
      "-p",
      "-t",
      paneId,
      "#{window_panes}\t#{automatic-rename}\t#{window_name}",
    ]);
    const [panes, automatic, name] = out.replace(/\n$/, "").split("\t");
    // Only a window the view has to itself: a split of yours keeps its name. A window tmux still
    // names by itself was not opened by PiFi (its windows are named): renaming would turn that off.
    if (panes !== "1" || automatic === "1" || name === title) return;
    await this.run(["rename-window", "-t", paneId, title.replaceAll("#", "##")]);
  }

  async notify(text: string): Promise<void> {
    await this.run(["display-message", "-t", await this.target(), `PiFi: ${text}`]);
  }
}

export function createTmuxModule(run: CliRun = defaultRun): DriverModule {
  return {
    kind: "tmux",
    noun: "window",
    defaultSession: "pifi",
    sessionName: (env: Env) => tmuxSessionName(env, run),
    async detect(env) {
      if (!env.TMUX) return null;
      const pane = env.TMUX_PANE?.trim() || null;
      let name = env.PIFI_TMUX_SESSION?.trim() || "";
      if (!name) {
        try {
          name = (await run(["display-message", "-p", ...(pane ? ["-t", pane] : []), "#S"])).trim();
        } catch {
          return null;
        }
      }
      return name ? { name, paneId: pane } : null;
    },
    create(name) {
      return new TmuxDriver(name, run);
    },
    pairHint(session) {
      return [
        "Load the plugin in .tmux.conf: run-shell <repo>/modules/tmux/pifi.tmux",
        `Then start it with: tmux new-session -s ${session}`,
      ];
    },
  };
}

export const tmuxModule = createTmuxModule();
