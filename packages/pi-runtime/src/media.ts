import { createHash } from "node:crypto";
import { imageInfo, MEDIA_MAX_BYTES, MEDIA_MAX_PER_ITEM, type MediaRef } from "@pifi/protocol";

/** Where the host keeps image bytes; must have stored them when `put` returns. */
export interface MediaSink {
  put(sha256: string, bytes: Uint8Array): void;
}

/** Refs for the image blocks of message or result content; stores each in `sink`. */
export function imageRefs(content: unknown, sink: MediaSink | undefined): MediaRef[] {
  if (!sink || !Array.isArray(content)) return [];
  const refs: MediaRef[] = [];
  for (const block of content) {
    if (refs.length >= MEDIA_MAX_PER_ITEM) break;
    if (!block || typeof block !== "object") continue;
    const b = block as { type?: unknown; data?: unknown };
    if (b.type !== "image" || typeof b.data !== "string") continue;
    const bytes = Buffer.from(b.data.replace(/^data:[^;,]+;base64,/, ""), "base64");
    if (bytes.length === 0 || bytes.length > MEDIA_MAX_BYTES) continue;
    const info = imageInfo(bytes);
    if (!info) continue;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (refs.some((r) => r.sha256 === sha256)) continue;
    try {
      sink.put(sha256, bytes);
    } catch {
      continue;
    }
    refs.push({
      sha256,
      mimeType: info.mimeType,
      bytes: bytes.length,
      width: info.width,
      height: info.height,
    });
  }
  return refs;
}
