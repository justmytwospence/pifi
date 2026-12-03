import { describe, expect, it } from "vitest";
import { formatGenericStatus } from "../src/generic-status.js";

describe("formatGenericStatus", () => {
  it.each([
    ["permission-mode", "⏵⏵ yolo mode on (ctrl+y to cycle)", false, "Permission", "yolo mode on"],
    ["permission-prompting", "permission prompts: on", true, "Permission prompting", "prompts: on"],
    ["cache-guard", "cache 59:59", false, "Cache", "59:59"],
    ["lean-context", "lean: −12k tok", false, "Lean", "−12k tok"],
    ["workflow-mode", "workflow: plan (shift+tab to cycle)", false, "Workflow", "plan"],
    ["pi-ship", "ship: push…", false, "Ship", "push…"],
    ["x", "(ctrl+y to cycle)", false, "X", "(ctrl+y to cycle)"],
    ["permission-mode", "⏵⏵ auto mode on (alt+a to cycle)", false, "Permission", "auto mode on"],
  ])("%s %j", (key, raw, fullTitle, title, step) => {
    expect(formatGenericStatus(key, raw, fullTitle)).toEqual({ title, step });
  });

  it("strips terminal colour codes", () => {
    expect(formatGenericStatus("cache-guard", "\x1b[33mcache 59:59\x1b[0m")).toEqual({
      title: "Cache",
      step: "59:59",
    });
  });
});
