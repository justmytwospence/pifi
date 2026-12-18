import { existsSync } from "node:fs";
import type { Env } from "../paths.js";
import { type TmuxRun, tmuxRun, tmuxSessionName, tmuxTarget } from "../tmux/client.js";
import { type ClientDriver, type DriverModule, type OpenRequest, shellCommand } from "./driver.js";

/**
 * A tmux session as a client: a window per session, opened in the background. The session is
 * targeted by its id (`$3`), so renaming it keeps it.
 */
export class TmuxDriver implements ClientDriver {
  readonly layout = "A window per session";
  private id: string | null = null;

  constructor(
    private readonly name: string,
    private readonly run: TmuxRun = tmuxRun,
  ) {}

  private async target(): Promise<string> {
    if (this.id) return this.id;
    try {
      // A pane target: `=name` alone names no pane for display-message.
      const t = this.name.startsWith("$") ? this.name : `${tmuxTarget(this.name)}:`;
      const id = (await this.run(["display-message", "-p", "-t", t, "#{session_id}"])).trim();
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
      "#{window_panes}\t#{window_name}",
    ]);
    const [panes, name] = out.replace(/\n$/, "").split("\t");
    // Only a window the view has to itself: a split of yours keeps its name.
    if (panes !== "1" || name === title) return;
    await this.run(["rename-window", "-t", paneId, title.replaceAll("#", "##")]);
  }

  async notify(text: string): Promise<void> {
    await this.run(["display-message", "-t", await this.target(), `PiFi: ${text}`]);
  }
}

export function createTmuxModule(run: TmuxRun = tmuxRun): DriverModule {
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
