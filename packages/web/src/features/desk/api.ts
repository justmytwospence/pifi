import { OverseerState, type UpdateOverseerSettings } from "@pifi/protocol";
import { apiGet, apiPost, apiPut } from "../../sync/api";

export async function getOverseer() {
  return OverseerState.parse(await apiGet("/api/overseer"));
}

export async function updateOverseerSettings(patch: UpdateOverseerSettings) {
  return OverseerState.parse(await apiPut("/api/settings/overseer", patch));
}

/** The Desk's current session, started when needed. */
export async function ensureDeskSession(): Promise<string> {
  return (await apiPost<{ sessionId: string }>("/api/overseer/session")).sessionId;
}

/** Stop the current Desk session and start a fresh one; the old one stays as a chapter. */
export async function newConversation(): Promise<string> {
  return (await apiPost<{ sessionId: string }>("/api/overseer/chapters")).sessionId;
}
