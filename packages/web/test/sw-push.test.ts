import { describe, expect, it } from "vitest";
import { FALLBACK_PUSH, parsePushData, settledNotice } from "../src/swPush";

const json = (v: unknown) => ({
  json: () => v,
  text: () => JSON.stringify(v),
});
const text = (t: string) => ({
  json: (): unknown => {
    throw new SyntaxError("not json");
  },
  text: () => t,
});

describe("parsePushData timestamp and badge", () => {
  it("passes numbers through on show and clear and drops anything else", () => {
    expect(
      parsePushData(
        json({ type: "show", title: "t", body: "b", tag: "x", url: "/", timestamp: 5, badge: 2 }),
      ),
    ).toEqual({
      type: "show",
      title: "t",
      body: "b",
      tag: "x",
      url: "/",
      renotify: false,
      timestamp: 5,
      badge: 2,
    });
    expect(parsePushData(json({ type: "clear", tag: "x", badge: 0 }))).toEqual({
      type: "clear",
      tag: "x",
      badge: 0,
    });
    expect(parsePushData(json({ type: "clear", tag: "x", reason: "seen" }))).toEqual({
      type: "clear",
      tag: "x",
      reason: "seen",
    });
    expect(parsePushData(json({ type: "clear", tag: "x", reason: "other" }))).toEqual({
      type: "clear",
      tag: "x",
    });
    expect(
      parsePushData(
        json({
          type: "show",
          title: "t",
          body: "b",
          tag: "x",
          url: "/",
          timestamp: "5",
          badge: "2",
        }),
      ),
    ).toEqual({ type: "show", title: "t", body: "b", tag: "x", url: "/", renotify: false });
  });
});

describe("parsePushData", () => {
  it("shows the fallback when there is no data", () => {
    expect(parsePushData(null)).toEqual(FALLBACK_PUSH);
  });

  it("shows invalid JSON as plain text", () => {
    expect(parsePushData(text("Build finished"))).toEqual({
      ...FALLBACK_PUSH,
      body: "Build finished",
    });
    expect(parsePushData(text(""))).toEqual(FALLBACK_PUSH);
  });

  it("falls back for an unknown type or a malformed show", () => {
    expect(parsePushData(json({ type: "mystery" }))).toEqual(FALLBACK_PUSH);
    expect(parsePushData(json(null))).toEqual(FALLBACK_PUSH);
    expect(parsePushData(json({ type: "show", title: "t", body: 1, tag: "x", url: "/" }))).toEqual(
      FALLBACK_PUSH,
    );
    expect(parsePushData(json({ type: "clear" }))).toEqual(FALLBACK_PUSH);
  });

  it("parses a valid show and a clear", () => {
    expect(
      parsePushData(
        json({
          type: "show",
          title: "Q",
          body: "b",
          tag: "ses_1",
          url: "/code/ses_1",
          renotify: true,
        }),
      ),
    ).toEqual({
      type: "show",
      title: "Q",
      body: "b",
      tag: "ses_1",
      url: "/code/ses_1",
      renotify: true,
    });
    expect(parsePushData(json({ type: "clear", tag: "ses_1" }))).toEqual({
      type: "clear",
      tag: "ses_1",
    });
    expect(
      parsePushData(json({ type: "clear", tag: "ses_1", title: "T", body: "B", url: "/code/1" })),
    ).toEqual({ type: "clear", tag: "ses_1", title: "T", body: "B", url: "/code/1" });
  });
});

describe("settledNotice", () => {
  it("quietly shows the session's latest words under the same tag", () => {
    const n = settledNotice(
      "session-ses_1",
      { title: "Shop · Fruit", body: "Needs input: Pick a fruit", data: { url: "/code/ses_1" } },
      { title: "Shop · Fruit", body: "Picked a mango.", url: "/code/ses_1" },
    );
    expect(n.title).toBe("Shop · Fruit");
    expect(n.options).toEqual({
      tag: "session-ses_1",
      silent: true,
      renotify: false,
      body: "Picked a mango.",
      data: { url: "/code/ses_1", resolved: true },
    });
  });

  it("keeps what it said when the coordinator sends nothing new", () => {
    const n = settledNotice("t", { title: "Q", body: "b", data: { url: "/code/x" } }, {});
    expect(n.title).toBe("Q");
    expect(n.options.body).toBe("b");
    expect(n.options.data).toEqual({ url: "/code/x", resolved: true });
    const none = settledNotice("t", null, {});
    expect(none.title).toBe("PiFi");
    expect(none.options.data.url).toBe("/attention");
    expect(
      settledNotice("t", { title: "x", body: "", data: { url: 5 } }, {}).options.data.url,
    ).toBe("/attention");
  });

  it("never says Seen or Resolved", () => {
    const n = settledNotice("t", { title: "Q", body: "b", data: null }, {});
    expect(JSON.stringify(n)).not.toMatch(/Seen|Resolved|no longer needs you/);
  });
});
