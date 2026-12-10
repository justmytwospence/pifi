import type { Session } from "@pifi/protocol";
import type { SendMode, SendModes } from "../code/model";
import { starterOf } from "./model";

/** Whether the session has a starter or has started live sessions: the Sessions tab's rule. */
export function hasFamily(sessions: Record<string, Session>, sessionId: string): boolean {
  const own = sessions[sessionId];
  if (own && starterOf(own) !== null) return true;
  for (const s of Object.values(sessions)) {
    if (!s.archivedAt && starterOf(s) === sessionId) return true;
  }
  return false;
}

/**
 * What the reply box's two buttons send. Idle: Send is a prompt and there is nothing to queue.
 * Working: Send steers and Queue follows up, as Enter and Alt+Enter do in the composer; a runtime
 * with only one of them has only Send, and one with neither has no buttons.
 */
export function replyModes(modes: SendModes): { send: SendMode | null; queue: SendMode | null } {
  if (modes.prompt) return { send: "prompt", queue: null };
  const send: SendMode | null = modes.steer ? "steer" : modes.followUp ? "followUp" : null;
  return { send, queue: modes.steer && modes.followUp ? "followUp" : null };
}

/** The first `n` lines of a child's latest output, and whether there is more. */
export function peekLines(text: string, n = 4): { head: string; more: boolean } {
  const lines = text.replace(/\s+$/, "").split("\n");
  return { head: lines.slice(0, n).join("\n"), more: lines.length > n };
}
