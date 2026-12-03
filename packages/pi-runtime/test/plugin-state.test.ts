import { describe, expect, it } from "vitest";
import { pluginStateRelay } from "../src/bridge/plugin-state.js";
import { parsePluginState } from "../src/bridge-wire.js";

function harness() {
  let handler: ((d: unknown) => void) | undefined;
  const sent: any[] = [];
  const relay = pluginStateRelay(
    {
      on: (_c, h) => {
        handler = h;
      },
    },
    (f) => {
      sent.push(f);
      return true;
    },
  );
  return { relay, sent, emit: (d: unknown) => handler?.(d) };
}

describe("pluginStateRelay", () => {
  it("sends, clears and flushes the latest values", () => {
    const h = harness();
    h.emit({ key: "a", value: { n: 1 } });
    h.emit({ key: "b", value: 2 });
    h.emit({ key: "b", value: undefined });
    expect(h.sent.at(-1)).toEqual({ type: "plugin_state", key: "b", value: undefined });
    h.sent.length = 0;
    h.relay.flush();
    expect(h.sent).toEqual([{ type: "plugin_state", key: "a", value: { n: 1 } }]);
  });

  it("drops bad keys and non-objects", () => {
    const h = harness();
    h.emit({ key: "Bad Key", value: 1 });
    h.emit({ key: 3, value: 1 });
    h.emit("x");
    h.emit(null);
    expect(h.sent).toEqual([]);
  });
});

describe("parsePluginState", () => {
  it("accepts a frame and rejects malformed or oversized ones", () => {
    expect(parsePluginState({ type: "plugin_state", key: "a", value: { x: 1 } })).toEqual({
      key: "a",
      value: { x: 1 },
    });
    expect(parsePluginState({ type: "plugin_state", key: "A" })).toBeNull();
    expect(
      parsePluginState({ type: "plugin_state", key: "a", value: "x".repeat(70 * 1024) }),
    ).toBeNull();
  });
});
