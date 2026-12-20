import { afterEach, describe, expect, it } from "vitest";
import { platformFromUserAgent, postNative, shellFor } from "../src/native/native";

const SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1";

describe("platform", () => {
  it("is web in a phone browser", () => {
    expect(platformFromUserAgent(SAFARI)).toBe("web");
  });
  it("reads the app's user-agent suffix", () => {
    expect(platformFromUserAgent(`${SAFARI} PiFiApp/1.2 (ios)`)).toBe("ios");
    expect(platformFromUserAgent("Mozilla/5.0 (Linux; Android 17) PiFiApp/0.1 (android)")).toBe(
      "android",
    );
  });
  it("a native platform is the native shell, else the display mode decides", () => {
    expect(shellFor("ios", false)).toBe("native");
    expect(shellFor("web", true)).toBe("pwa");
    expect(shellFor("web", false)).toBe("browser");
  });
});

describe("postNative", () => {
  const g = globalThis as unknown as { window?: unknown };
  afterEach(() => {
    delete g.window;
  });
  it("is missing without the app", async () => {
    expect(await postNative({ type: "haptic" })).toEqual({ kind: "missing" });
  });
  it("returns the app's reply", async () => {
    g.window = { webkit: { messageHandlers: { pifi: { postMessage: async () => "shared" } } } };
    expect(await postNative({ type: "share" })).toEqual({ kind: "ok", reply: "shared" });
  });
  it("reports a rejection without throwing", async () => {
    g.window = {
      webkit: {
        messageHandlers: {
          pifi: {
            postMessage: async () => {
              throw new Error("no");
            },
          },
        },
      },
    };
    expect(await postNative({ type: "share" })).toEqual({ kind: "error" });
  });
});
