/**
 * The bridge's own settings, read on the host like a Pi plugin's: `<agentDir>/pifi.json`, then the
 * project's `pifi.json` in its settings directory on top (`<agentDir>/projects/home/<main checkout
 * under ~>/`, or `projects/root/<absolute path>` outside home; linked worktrees share their main
 * checkout's directory). Host-owned: the coordinator neither syncs nor reads these files. An
 * unreadable or invalid file, or a value of the wrong type, is ignored.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface BridgeSettings {
  /**
   * The tools that start, stop and message other sessions (`pifi_start_session`,
   * `pifi_stop_session`, `pifi_send`). Off when another tool in the session does that work, so an
   * agent has one way to do it. Default on.
   */
  orchestration: boolean;
}

const DEFAULTS: BridgeSettings = { orchestration: true };

export function agentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi", "agent");
}

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** The main checkout of the Git work tree holding `cwd`; outside Git, `cwd` itself. */
export function mainCheckout(cwd: string): string {
  const launch = path.resolve(cwd);
  try {
    const [top, common] = execFileSync(
      "git",
      ["-C", launch, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
      { timeout: 2_000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    )
      .split("\n")
      .map((line) => line.trim());
    if (top && common)
      return path.basename(common) === ".git" ? real(path.dirname(common)) : real(top);
  } catch {
    // Not a checkout, or Git did not answer: the directory itself.
  }
  return real(launch);
}

export function projectConfigDir(checkout: string, agent = agentDir(), home = homedir()): string {
  const abs = real(path.resolve(checkout));
  const rel = path.relative(real(home), abs);
  const inside =
    rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  return inside
    ? path.join(agent, "projects", "home", rel)
    : path.join(agent, "projects", "root", abs.slice(path.parse(abs).root.length));
}

export function loadBridgeSettings(
  cwd: string,
  agent = agentDir(),
  home = homedir(),
): BridgeSettings {
  const files = [
    path.join(agent, "pifi.json"),
    path.join(projectConfigDir(mainCheckout(cwd), agent, home), "pifi.json"),
  ];
  const out: BridgeSettings = { ...DEFAULTS };
  for (const file of files) {
    if (!existsSync(file)) continue;
    try {
      const value: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const o = (value as Record<string, unknown>).orchestration;
        if (typeof o === "boolean") out.orchestration = o;
      }
    } catch {
      // Invalid JSON: keep the defaults and earlier files.
    }
  }
  return out;
}
