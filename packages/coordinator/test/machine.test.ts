import { describe, expect, it } from "vitest";
import { machineId } from "../src/machine.js";

describe("machineId", () => {
  it("is a stable 32-character hash on Linux and macOS", () => {
    const id = machineId();
    expect(machineId()).toBe(id);
    if (process.platform === "linux" || process.platform === "darwin") {
      expect(id).toMatch(/^[0-9a-f]{32}$/);
    } else {
      expect(id).toBeNull();
    }
  });
});
