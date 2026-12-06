import { describe, expect, it } from "vitest";
import { HostCommand, imageInfo, MediaRef, TranscriptItem } from "../src/index.js";

const u8 = (...n: number[]) => Uint8Array.from(n);
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >> 8) & 255];
const text = (s: string) => [...s].map((c) => c.charCodeAt(0));

function png(w: number, h: number) {
  return u8(
    0x89,
    ...text("PNG"),
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...be32(13),
    ...text("IHDR"),
    ...be32(w),
    ...be32(h),
  );
}
function webp(tag: string, body: number[]) {
  return u8(...text("RIFF"), 0, 0, 0, 0, ...text("WEBP"), ...text(tag), 0, 0, 0, 0, ...body);
}

describe("imageInfo", () => {
  it("reads a PNG", () => {
    expect(imageInfo(png(640, 480))).toEqual({ mimeType: "image/png", width: 640, height: 480 });
  });
  it("reads a GIF", () => {
    const gif = u8(...text("GIF89a"), ...le16(30), ...le16(20), 0, 0);
    expect(imageInfo(gif)).toEqual({ mimeType: "image/gif", width: 30, height: 20 });
  });
  it("reads a JPEG after an APP0 segment", () => {
    const jpeg = u8(
      0xff,
      0xd8,
      0xff,
      0xe0,
      0x00,
      0x04,
      0x00,
      0x00,
      0xff,
      0xc0,
      0x00,
      0x0b,
      0x08,
      0x01,
      0x2c,
      0x01,
      0x90,
      0x01,
      0x01,
      0x11,
      0x00,
    );
    expect(imageInfo(jpeg)).toEqual({ mimeType: "image/jpeg", width: 400, height: 300 });
  });
  it("keeps a JPEG without a frame header, sizes unknown", () => {
    expect(imageInfo(u8(0xff, 0xd8, 0xff, 0xd9))).toEqual({
      mimeType: "image/jpeg",
      width: null,
      height: null,
    });
  });
  it("reads the three WebP flavours", () => {
    const vp8 = webp("VP8 ", [...new Array(6).fill(0), ...le16(321), ...le16(123)]);
    expect(imageInfo(vp8)).toEqual({ mimeType: "image/webp", width: 321, height: 123 });
    // VP8L: width 100, height 50 -> w-1 = 99, h-1 = 49
    const w = 99;
    const h = 49;
    const bits = w | (h << 14);
    const vp8l = webp("VP8L", [
      0x2f,
      bits & 255,
      (bits >> 8) & 255,
      (bits >> 16) & 255,
      (bits >> 24) & 255,
    ]);
    expect(imageInfo(vp8l)).toEqual({ mimeType: "image/webp", width: 100, height: 50 });
    const vp8x = webp("VP8X", [0, 0, 0, 0, ...[199, 0, 0], ...[99, 0, 0]]);
    expect(imageInfo(vp8x)).toEqual({ mimeType: "image/webp", width: 200, height: 100 });
  });
  it("rejects other bytes", () => {
    expect(imageInfo(png(1, 1).slice(0, 20))).toBeNull();
    expect(imageInfo(u8(...text("<svg xmlns='http://www.w3.org/2000/svg'/>")))).toBeNull();
  });
});

const sha = "a".repeat(64);
const ref = { sha256: sha, mimeType: "image/png", bytes: 10, width: 4, height: 3 };

describe("media schemas", () => {
  it("rejects a bad ref", () => {
    expect(MediaRef.safeParse(ref).success).toBe(true);
    expect(MediaRef.safeParse({ ...ref, sha256: "abc" }).success).toBe(false);
    expect(MediaRef.safeParse({ ...ref, mimeType: "image/svg+xml" }).success).toBe(false);
    expect(MediaRef.safeParse({ ...ref, bytes: 0 }).success).toBe(false);
  });
  it("keeps media on tool and user items", () => {
    const base = { id: "itm_1", sessionId: "ses_1", order: 0, at: "2026-01-01T00:00:00Z" };
    const user = TranscriptItem.parse({
      ...base,
      kind: "user",
      data: { text: "hi", media: [ref] },
    });
    expect(user.kind === "user" && user.data.media).toEqual([ref]);
    expect(TranscriptItem.safeParse({ ...base, kind: "user", data: { text: "hi" } }).success).toBe(
      true,
    );
    const tool = TranscriptItem.parse({
      ...base,
      kind: "tool",
      data: {
        toolCallId: "c",
        name: "read",
        status: "ok",
        args: {},
        summary: "read",
        output: "",
        startedAt: base.at,
        durationMs: null,
        card: null,
        adapterId: null,
        media: [ref],
      },
    });
    expect(tool.kind === "tool" && tool.data.media).toEqual([ref]);
  });
  it("parses media.read", () => {
    expect(HostCommand.safeParse({ type: "media.read", sha256: sha }).success).toBe(true);
    expect(HostCommand.safeParse({ type: "media.read", sha256: "A".repeat(64) }).success).toBe(
      false,
    );
  });
});
