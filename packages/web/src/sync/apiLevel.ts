import { WEB_API_LEVEL } from "@switchyard/protocol";

export type ApiMismatch = "web_too_old" | "backend_too_old" | null;

/**
 * Compare this web app's API level with what the coordinator reports. A coordinator that predates
 * API levels reports none and counts as level 0.
 */
export function apiMismatch(
  serverLevel: number | undefined,
  serverMin: number | undefined,
  webLevel = WEB_API_LEVEL,
): ApiMismatch {
  if (webLevel < (serverMin ?? 0)) return "web_too_old";
  if (webLevel > (serverLevel ?? 0)) return "backend_too_old";
  return null;
}
