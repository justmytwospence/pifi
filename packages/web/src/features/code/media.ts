import { type MediaRef, mediaExtension, type TranscriptItem } from "@pifi/protocol";
import type { DocRef } from "./documents";

export function mediaUrl(sessionId: string, sha256: string, retry = 0): string {
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/media/${sha256}`;
  return retry > 0 ? `${base}?retry=${retry}` : base;
}

export function mediaFileName(m: MediaRef): string {
  return `image-${m.sha256.slice(0, 7)}.${mediaExtension(m.mimeType)}`;
}

export function mediaDocRef(m: MediaRef): DocRef {
  return { kind: "media", path: mediaFileName(m), media: m };
}

/** A tool or user item with images PiFi can show. */
export function hasMedia(item: TranscriptItem): boolean {
  return (item.kind === "tool" || item.kind === "user") && (item.data.media?.length ?? 0) > 0;
}
