import { ReturnedReply, SessionFamilies } from "@pifi/protocol";
import { apiGet } from "../../sync/api";

/** Who waits on whom, and the newest replies that came back. */
export async function getFamilies(signal?: AbortSignal) {
  return SessionFamilies.parse(await apiGet("/api/session-families", undefined, signal));
}

/** One returned reply by its id (the `out_…` in a "[PiFi session reply …]" notice). */
export async function getReturnedReply(outcomeId: string, signal?: AbortSignal) {
  return ReturnedReply.parse(
    await apiGet(`/api/session-outcomes/${encodeURIComponent(outcomeId)}`, undefined, signal),
  );
}
