import { describe, expect, it } from "vitest";
import { piRefreshOf } from "../src/pi-refresh.js";

const base = { live: true, terminal: true, canReload: true };

describe("piRefreshOf", () => {
  it("is null when Pi is not live", () => {
    expect(piRefreshOf({ ...base, live: false })).toBeNull();
  });
  it("reloads a terminal Pi whose bridge can", () => {
    expect(piRefreshOf(base)).toBe("reload");
  });
  it("restarts a terminal Pi whose bridge cannot reload, and headless Pis", () => {
    expect(piRefreshOf({ ...base, canReload: false })).toBe("restart");
    expect(piRefreshOf({ ...base, terminal: false })).toBe("restart");
  });
});
