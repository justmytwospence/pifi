import { describe, expect, it } from "vitest";
import { parseEvidence } from "../src/bridge-wire.js";

describe("parseEvidence", () => {
  const ev = { k: "focus", at: 1, focused: true };
  it("returns the events of a valid frame", () => {
    expect(parseEvidence({ type: "evidence", v: 1, events: [ev] })).toEqual([ev]);
  });
  it("returns null for malformed frames", () => {
    expect(parseEvidence({ type: "evidence", v: 1, events: [{ k: "nope" }] })).toBeNull();
    expect(parseEvidence({ type: "evidence", v: 1, events: [] })).toBeNull();
    expect(parseEvidence(null)).toBeNull();
  });
  it("returns null for 65 events", () => {
    expect(
      parseEvidence({ type: "evidence", v: 1, events: Array.from({ length: 65 }, () => ev) }),
    ).toBeNull();
  });
});
