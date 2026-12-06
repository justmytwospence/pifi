import { z } from "zod";

/** Images in the transcript: what an item carries (a reference) and how bytes are recognized. */

export const MEDIA_MAX_BYTES = 8 * 1024 * 1024;
export const MEDIA_MAX_PER_ITEM = 16;
export const SHA256_RE = /^[0-9a-f]{64}$/;
export const Sha256 = z.string().regex(SHA256_RE);

export const MEDIA_MIME_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const MediaMime = z.enum(MEDIA_MIME_TYPES);
export type MediaMime = z.infer<typeof MediaMime>;

/** An image of a transcript item; the coordinator serves its bytes by hash. */
export const MediaRef = z.object({
  sha256: Sha256,
  mimeType: MediaMime,
  bytes: z.number().int().min(1).max(MEDIA_MAX_BYTES),
  width: z.number().int().min(1).nullable(),
  height: z.number().int().min(1).nullable(),
});
export type MediaRef = z.infer<typeof MediaRef>;

export const MediaRefList = z.array(MediaRef).max(MEDIA_MAX_PER_ITEM);

/** `media.read` result. */
export const MediaReadResult = z.object({ mimeType: MediaMime, data: z.string() });
export type MediaReadResult = z.infer<typeof MediaReadResult>;

/** File extension for a media type: png, jpg, gif, webp. */
export function mediaExtension(mime: MediaMime): string {
  switch (mime) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
  }
}

export interface ImageInfo {
  mimeType: MediaMime;
  width: number | null;
  height: number | null;
}

const nz = (n: number): number | null => (n > 0 ? n : null);
const be16 = (b: Uint8Array, i: number) => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const le16 = (b: Uint8Array, i: number) => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
const be32 = (b: Uint8Array, i: number) =>
  (((b[i] ?? 0) << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0)) >>> 0;
const le24 = (b: Uint8Array, i: number) =>
  (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8) | ((b[i + 2] ?? 0) << 16);
const ascii = (b: Uint8Array, i: number, s: string) =>
  b.length >= i + s.length && [...s].every((c, k) => b[i + k] === c.charCodeAt(0));

function jpegInfo(b: Uint8Array): ImageInfo {
  let i = 2;
  while (i + 1 < b.length) {
    if (b[i] !== 0xff) {
      i += 1;
      continue;
    }
    const m = b[i + 1] ?? 0;
    if (m === 0xff) {
      i += 1;
      continue;
    }
    const sof = (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) || false;
    if (sof) {
      if (i + 9 > b.length) break;
      return { mimeType: "image/jpeg", width: nz(be16(b, i + 7)), height: nz(be16(b, i + 5)) };
    }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    i += 2 + be16(b, i + 2);
  }
  return { mimeType: "image/jpeg", width: null, height: null };
}

function webpInfo(b: Uint8Array): ImageInfo {
  const none: ImageInfo = { mimeType: "image/webp", width: null, height: null };
  if (ascii(b, 12, "VP8 ") && b.length >= 30) {
    return {
      mimeType: "image/webp",
      width: nz(le16(b, 26) & 0x3fff),
      height: nz(le16(b, 28) & 0x3fff),
    };
  }
  if (ascii(b, 12, "VP8L") && b.length >= 25) {
    const b0 = b[21] ?? 0;
    const b1 = b[22] ?? 0;
    const b2 = b[23] ?? 0;
    const b3 = b[24] ?? 0;
    return {
      mimeType: "image/webp",
      width: 1 + (((b1 & 0x3f) << 8) | b0),
      height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
    };
  }
  if (ascii(b, 12, "VP8X") && b.length >= 30) {
    return { mimeType: "image/webp", width: 1 + le24(b, 24), height: 1 + le24(b, 27) };
  }
  return none;
}

/** Type and pixel size from the first bytes; null when not PNG, JPEG, GIF or WebP. */
export function imageInfo(bytes: Uint8Array): ImageInfo | null {
  const b = bytes;
  if (
    b.length >= 24 &&
    b[0] === 0x89 &&
    ascii(b, 1, "PNG") &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  ) {
    return { mimeType: "image/png", width: nz(be32(b, 16)), height: nz(be32(b, 20)) };
  }
  if (b.length >= 10 && (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a"))) {
    return { mimeType: "image/gif", width: nz(le16(b, 6)), height: nz(le16(b, 8)) };
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8) return jpegInfo(b);
  if (b.length >= 16 && ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return webpInfo(b);
  return null;
}
