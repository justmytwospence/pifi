import type { TranscriptItem } from "@pifi/protocol";

export function plainNoticeGroupKey(
  data: Extract<TranscriptItem, { kind: "notice" }>["data"],
): string | null {
  if (data.card || data.adapterId) return null;
  return `${data.level}\0${data.text}`;
}
