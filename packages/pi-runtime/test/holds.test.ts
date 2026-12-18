import { describe, expect, it } from "vitest";
import { holdsRelay } from "../src/bridge/holds.js";

function harness() {
  const handlers = new Map<string, (d: unknown) => void>();
  const sent: any[] = [];
  const relay = holdsRelay(
    {
      on: (c, h) => {
        handlers.set(c, h);
      },
    },
    (f) => {
      sent.push(f);
      return true;
    },
  );
  return {
    relay,
    sent,
    bg: (d: unknown) => handlers.get("herdr:background")?.(d),
    wait: (d: unknown) => handlers.get("herdr:waiting")?.(d),
    last: () => sent.at(-1)?.value,
  };
}

describe("holdsRelay", () => {
  it("counts holds by id", () => {
    const h = harness();
    h.bg({ active: true, label: "subagents", id: "a" });
    h.bg({ active: true, id: "b" });
    h.wait({ active: true, id: "w" });
    expect(h.sent.at(-1)).toEqual({
      type: "plugin_state",
      key: "pifi.holds",
      value: { background: 2, waiting: 1 },
    });
    h.bg({ active: false, id: "b" });
    expect(h.last()).toEqual({ background: 1, waiting: 1 });
    // An unknown id releases nothing and sends nothing.
    const n = h.sent.length;
    h.bg({ active: false, id: "nope" });
    expect(h.sent).toHaveLength(n);
    // Reconnect: the current counts are sent again.
    h.sent.length = 0;
    h.relay.flush();
    expect(h.sent).toEqual([
      { type: "plugin_state", key: "pifi.holds", value: { background: 1, waiting: 1 } },
    ]);
  });

  it("a release without an id ends the oldest", () => {
    const h = harness();
    h.bg({ active: true, id: "first" });
    h.bg({ active: true });
    h.bg({ active: false });
    expect(h.last()).toEqual({ background: 1, waiting: 0 });
    // The anonymous hold is what is left: releasing "first" by id finds nothing.
    const n = h.sent.length;
    h.bg({ active: false, id: "first" });
    expect(h.sent).toHaveLength(n);
    h.bg({ active: false });
    expect(h.sent.at(-1)).toEqual({ type: "plugin_state", key: "pifi.holds", value: undefined });
  });

  it("clears the key at zero", () => {
    const h = harness();
    h.wait({ active: true });
    h.wait({ active: false });
    expect(h.sent.at(-1)).toEqual({ type: "plugin_state", key: "pifi.holds", value: undefined });
    // Releases with nothing held, and junk payloads, send nothing.
    const n = h.sent.length;
    h.wait({ active: false });
    h.bg(null);
    h.bg("x");
    expect(h.sent).toHaveLength(n);
    // Nothing held: a reconnect sends nothing.
    h.sent.length = 0;
    h.relay.flush();
    expect(h.sent).toEqual([]);
  });
});
