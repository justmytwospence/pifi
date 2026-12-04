import type { Host } from "@pifi/protocol";
import type { ActionId } from "./actions";

/** Pi's action ids that the prompt box follows, and the PiFi action each one runs. */
export const PI_ACTION_MAP: Record<string, ActionId> = {
  "app.message.followUp": "composer.followUp",
  "app.message.dequeue": "composer.dequeue",
  "tui.editor.historyPrevious": "composer.historyPrevious",
  "tui.editor.historyNext": "composer.historyNext",
  "app.model.select": "composer.modelPicker",
  "app.thinking.cycle": "composer.cycleThinking",
  "app.thinking.toggle": "transcript.toggleThinking",
  "app.tools.expand": "transcript.toggleTools",
  "tui.altScreen.previousPrompt": "transcript.previousCheckpoint",
  "tui.altScreen.nextPrompt": "transcript.nextCheckpoint",
  "tui.altScreen.top": "transcript.top",
  "tui.altScreen.bottom": "transcript.bottom",
  "tui.altScreen.pageUp": "transcript.pageUp",
  "tui.altScreen.pageDown": "transcript.pageDown",
  "tui.altScreen.halfPageUp": "transcript.halfPageUp",
  "tui.altScreen.halfPageDown": "transcript.halfPageDown",
};

export type PiPlatform = "mac" | "windows" | "other";

/** Pi 1.8's default keys for the mapped actions (`docs/keybindings.md`). */
export function piStockKeys(platform: PiPlatform): Record<string, string[]> {
  const win = platform === "windows";
  return {
    "app.message.followUp": [win ? "ctrl+q" : "alt+enter"],
    "app.message.dequeue": [win ? "alt+q" : "alt+up"],
    "tui.editor.historyPrevious": [],
    "tui.editor.historyNext": [],
    "app.model.select": ["ctrl+l"],
    "app.thinking.cycle": ["shift+tab"],
    "app.thinking.toggle": ["ctrl+t"],
    "app.tools.expand": ["ctrl+o"],
    "tui.altScreen.previousPrompt": [win ? "ctrl+up" : "ctrl+shift+up"],
    "tui.altScreen.nextPrompt": [win ? "ctrl+down" : "ctrl+shift+down"],
    "tui.altScreen.top": ["ctrl+home"],
    "tui.altScreen.bottom": ["ctrl+end"],
    "tui.altScreen.pageUp": ["pageup"],
    "tui.altScreen.pageDown": ["pagedown"],
    "tui.altScreen.halfPageUp": [],
    "tui.altScreen.halfPageDown": [],
  };
}

export interface PiBinding {
  action: ActionId;
  piAction: string;
  keys: string[];
  source: "host" | "pi";
}

/** The prompt box's Pi keys: the host's keybindings.json over Pi's own defaults. */
export function resolvePiBindings(
  host: Pick<Host, "piKeybindings"> | null,
  platform: PiPlatform,
): PiBinding[] {
  const stock = piStockKeys(platform);
  return Object.entries(PI_ACTION_MAP).map(([piAction, action]) => {
    const fromHost = host?.piKeybindings?.[piAction];
    return {
      action,
      piAction,
      keys: fromHost ?? stock[piAction] ?? [],
      source: fromHost !== undefined ? ("host" as const) : ("pi" as const),
    };
  });
}
