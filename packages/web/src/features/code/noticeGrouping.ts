import type { TranscriptItem } from "@pifi/protocol";
import { isMcpAttentionNotice } from "./mcpNotice";

export function plainNoticeGroupKey(
  data: Extract<TranscriptItem, { kind: "notice" }>["data"],
): string | null {
  if (data.card || data.adapterId) return null;
  return `${data.level}\0${isMcpAttentionNotice(data.text) ? "mcp-attention" : data.text}`;
}
