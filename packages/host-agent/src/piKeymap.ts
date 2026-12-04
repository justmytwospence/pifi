import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PiKeybindings } from "@pifi/protocol";
import type { CoordinatorLink } from "./link.js";

const KEY_ID = /^[a-zA-Z][\w.]{0,79}$/;
const MAX_ACTIONS = 300;

/** Pi's agent directory (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`). */
export function piAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

/**
 * Read a Pi keybindings.json: action id to keys. Null when the file is missing, unreadable or not
 * an object. Never throws.
 */
export function readPiKeybindings(file: string): PiKeybindings | null {
  try {
    const json: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (json === null || typeof json !== "object" || Array.isArray(json)) return null;
    const out: Record<string, string[]> = {};
    for (const [id, value] of Object.entries(json as Record<string, unknown>)) {
      if (Object.keys(out).length >= MAX_ACTIONS) break;
      if (id === "$schema" || !KEY_ID.test(id)) continue;
      const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : null;
      if (!list) continue;
      out[id] = list
        .filter((k): k is string => typeof k === "string" && k.length > 0)
        .map((k) => k.slice(0, 40))
        .slice(0, 8);
    }
    return PiKeybindings.parse(out);
  } catch {
    return null;
  }
}

function signature(file: string): string {
  try {
    const st = statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "missing";
  }
}

/**
 * Tell the coordinator this host's Pi keybindings, so the web app's prompt box follows them.
 * Sent after each welcome and whenever the file changes.
 */
export function startPiKeymapReports(
  link: Pick<CoordinatorLink, "sendPiKeymap" | "events">,
  file = join(piAgentDir(), "keybindings.json"),
  everyMs = 10_000,
): { stop(): void } {
  let seen: string | null = null;
  const send = () => {
    seen = signature(file);
    link.sendPiKeymap(readPiKeybindings(file));
  };
  const tick = () => {
    if (signature(file) !== seen) send();
  };
  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  link.events.on("welcome", send);
  return {
    stop() {
      clearInterval(timer);
      link.events.off("welcome", send);
    },
  };
}
