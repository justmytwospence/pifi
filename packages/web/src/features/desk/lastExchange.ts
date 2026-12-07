import type { TranscriptItem } from "@pifi/protocol";

/** The newest question put to Ask PiFi (a user message, not a wake notice), for display. */
export function lastExchange(items: TranscriptItem[]): { question: string; since: number } | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind !== "user") continue;
    const text = item.data.text.replace(/^About \[[^\]]*\]\([^)]*\): /, "");
    return { question: text, since: item.order };
  }
  return null;
}
