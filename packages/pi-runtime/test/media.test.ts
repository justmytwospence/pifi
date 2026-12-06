import { describe, expect, it } from "vitest";
import { imageRefs } from "../src/media.js";
import { ManagedSession } from "../src/session-runtime.js";
import { messagesToItems } from "../src/transcript.js";
import { mockProfile } from "./helpers.js";

const PNG = Buffer.from(
  Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4,
    0, 0, 0, 3,
  ]),
);
const b64 = PNG.toString("base64");
const block = { type: "image", data: b64, mimeType: "image/png" };

function sink() {
  const stored = new Map<string, Uint8Array>();
  return { stored, put: (sha: string, bytes: Uint8Array) => void stored.set(sha, bytes) };
}

describe("imageRefs", () => {
  it("stores an image and returns its ref", () => {
    const s = sink();
    const refs = imageRefs([{ type: "text", text: "x" }, block], s);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({
      mimeType: "image/png",
      bytes: PNG.length,
      width: 4,
      height: 3,
    });
    expect(Buffer.from(s.stored.get(refs[0]!.sha256)!)).toEqual(PNG);
  });
  it("accepts a data URL and dedupes", () => {
    const refs = imageRefs([block, { ...block, data: `data:image/png;base64,${b64}` }], sink());
    expect(refs).toHaveLength(1);
  });
  it("skips things that are not shown", () => {
    const svg = Buffer.from("<svg/>").toString("base64");
    expect(
      imageRefs(
        [
          { ...block, data: svg },
          { ...block, data: "" },
        ],
        sink(),
      ),
    ).toEqual([]);
    expect(imageRefs([block], undefined)).toEqual([]);
    expect(imageRefs("text", sink())).toEqual([]);
    expect(
      imageRefs([block], {
        put() {
          throw new Error("disk full");
        },
      }),
    ).toEqual([]);
  });
});

describe("items with media", () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "look" }, block] },
    { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read", arguments: {} }] },
    { role: "toolResult", toolCallId: "c1", toolName: "read", content: [block] },
  ];
  it("carries media when a sink is given", () => {
    const items = messagesToItems(messages, { sessionId: "s", media: sink() });
    const user = items[0] as any;
    const tool = items[1] as any;
    expect(user.data.images).toBe(1);
    expect(user.data.media).toHaveLength(1);
    expect(tool.data.media).toHaveLength(1);
  });
  it("carries none without one", () => {
    const items = messagesToItems(messages, { sessionId: "s" }) as any[];
    expect(items[0].data.media).toBeUndefined();
    expect(items[1].data.media).toBeUndefined();
  });
});

describe("ManagedSession images", () => {
  const make = () =>
    new ManagedSession({
      sessionId: "ses_img",
      cwd: "/tmp",
      title: "Img",
      profile: mockProfile,
      media: sink(),
    });
  const onEvent = (ms: ManagedSession, ev: unknown) =>
    (ms as unknown as { onEvent: (e: unknown) => void }).onEvent(ev);
  it("puts a tool result's images on the tool item", () => {
    const ms = make();
    const items: any[] = [];
    ms.on("item", (i) => items.push(i));
    onEvent(ms, { type: "tool_execution_start", toolCallId: "c", toolName: "read", args: {} });
    onEvent(ms, {
      type: "tool_execution_end",
      toolCallId: "c",
      toolName: "read",
      isError: false,
      result: { content: [block] },
    });
    expect(items.at(-1).data.media).toHaveLength(1);
  });
  it("puts a user message's images on the user item", () => {
    const ms = make();
    const items: any[] = [];
    ms.on("item", (i) => items.push(i));
    onEvent(ms, {
      type: "message_end",
      message: { role: "user", content: [{ type: "text", text: "a" }, block] },
    });
    expect(items[0].data).toMatchObject({ text: "a", images: 1 });
    expect(items[0].data.media).toHaveLength(1);
  });
});
