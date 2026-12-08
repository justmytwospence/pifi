import { Toast, getApplications, openExtensionPreferences, showToast } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { pifiCliReady } from "../lib/auth.ts";
import { buildTuiArgv, detectTerminal, planTerminalLaunch, resolvePifiPath, type AppRef } from "../lib/terminal.ts";
import { readClientJson, readPreferences } from "./connection.ts";

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 15_000 }, (error, _stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message));
      else resolve();
    });
  });
}

/** The terminal preference, or Ghostty when it is installed, else Terminal. */
async function chooseTerminal(): Promise<AppRef> {
  const preferred = readPreferences().terminalApp;
  if (preferred) return preferred;
  const apps = await getApplications();
  return (
    apps.find((a) => a.bundleId === "com.mitchellh.ghostty") ??
    apps.find((a) => a.bundleId === "com.apple.Terminal") ?? { name: "Terminal" }
  );
}

/**
 * Open `pifi tui <sessionId>` in the configured terminal. The terminal and the pifi CLI do the work;
 * the extension never attaches to the session itself. Returns true when a terminal was launched.
 */
export async function openSessionInTerminal(sessionId: string, coordinatorUrl: string): Promise<boolean> {
  const prefs = readPreferences();
  const pifi = resolvePifiPath(prefs.pifiPath, existsSync);
  if (!pifi) {
    await showToast({
      style: Toast.Style.Failure,
      title: "pifi Not Found",
      message: "Install it with npm install -g @spencerboucher/pifi, or set the pifi Executable preference.",
      primaryAction: { title: "Open Extension Preferences", onAction: () => openExtensionPreferences() },
    });
    return false;
  }

  const clientJson = readClientJson(prefs);
  const ready = pifiCliReady(coordinatorUrl, clientJson.config, clientJson.path);
  if (!ready.ok) {
    await showToast({ style: Toast.Style.Failure, title: "pifi Is Not Signed In", message: ready.message });
    return false;
  }

  const app = await chooseTerminal();
  const kind = detectTerminal(app);
  if (!kind) {
    await showToast({
      style: Toast.Style.Failure,
      title: `${app.name ?? "That app"} Is Not Supported`,
      message: "Choose Ghostty, Terminal or iTerm in the extension preferences.",
      primaryAction: { title: "Open Extension Preferences", onAction: () => openExtensionPreferences() },
    });
    return false;
  }

  const argv = buildTuiArgv(pifi, sessionId, {
    coordinatorUrl,
    clientConfigPath: prefs.clientConfigPath?.trim() ? clientJson.path : undefined,
  });
  const plan = planTerminalLaunch(kind, app.path ?? app.name ?? "Ghostty", argv);
  try {
    await run(plan.command, plan.args);
    return true;
  } catch (error) {
    await showFailureToast(error, { title: "Could Not Open Terminal" });
    return false;
  }
}
