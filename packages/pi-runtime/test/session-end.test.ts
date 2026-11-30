import { describe, expect, it } from "vitest";
import { sessionEndOf } from "../src/session-runtime.js";

const base = { failed: false, requested: false, started: true, code: 0 as number | null };

describe("sessionEndOf", () => {
  it("says how Pi ended", () => {
    expect(sessionEndOf({ ...base, failed: true })).toBe("crashed");
    expect(
      sessionEndOf({ ...base, requested: true, shutdown: { reason: "quit", signal: null } }),
    ).toBe("stopped");
    expect(sessionEndOf({ ...base, shutdown: { reason: "quit", signal: null } })).toBe("quit");
    expect(sessionEndOf({ ...base, shutdown: { reason: "quit", signal: "SIGHUP" } })).toBe(
      "signal",
    );
    for (const reason of ["new", "resume", "fork"])
      expect(sessionEndOf({ ...base, shutdown: { reason, signal: null } })).toBe("replaced");
    expect(sessionEndOf({ ...base, shutdown: { reason: "reload", signal: null } })).toBe("reload");
    expect(sessionEndOf({ ...base, shutdown: { reason: "other", signal: null } })).toBeNull();
    expect(sessionEndOf({ ...base, started: false })).toBe("crashed");
    expect(sessionEndOf(base)).toBeNull();
    expect(sessionEndOf({ ...base, code: 1 })).toBe("crashed");
  });
});
