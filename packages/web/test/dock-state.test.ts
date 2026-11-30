import type { UINode } from "@switchyard/protocol";
import { describe, expect, it } from "vitest";
import {
  DOCK_DRAG_PX,
  defaultDockSize,
  dragDockSize,
  resolveDockSize,
  stepDockSize,
} from "../src/features/code/dockState";
import { interaction } from "./fixtures";

const plan: UINode = {
  t: "section",
  children: [
    { t: "markdown", text: `# Ship it\n\n${"Plan body sentence. ".repeat(40)}` },
    { t: "actions", actions: [{ id: "yes", label: "Approve" }] },
  ],
};
const form: UINode = {
  t: "form",
  formId: "f",
  fields: [{ kind: "select", name: "q", label: "Q", options: [{ value: "a", label: "A" }] }],
  submitLabel: "Send",
  cancelLabel: "Cancel",
};

describe("dock size", () => {
  it("opens at the adapter's hint, else full for a plan or document", () => {
    expect(defaultDockSize(interaction("a", { presentation: form, display: "full" }))).toBe("full");
    expect(defaultDockSize(interaction("a", { kind: "plan", display: "dock" }))).toBe("half");
    expect(defaultDockSize(interaction("a", { kind: "plan" }))).toBe("full");
    expect(defaultDockSize(interaction("a", { presentation: plan }))).toBe("full");
    expect(defaultDockSize(interaction("a", { presentation: form }))).toBe("half");
  });

  it("keeps the user's choice only for the dialogs pending when it was made", () => {
    const cur = interaction("a", { presentation: form });
    expect(resolveDockSize(undefined, null)).toBeNull();
    expect(resolveDockSize(cur, { value: "peek", ids: ["a"] })).toBe("peek");
    expect(resolveDockSize(cur, { value: "peek", ids: ["b"] })).toBe("half");
  });

  it("steps and clamps", () => {
    expect(stepDockSize("peek", -1)).toBe("peek");
    expect(stepDockSize("full", 1)).toBe("full");
    expect(stepDockSize("half", 1)).toBe("full");
    expect(stepDockSize("half", -1)).toBe("peek");
  });

  it("moves one size when a drag passes the threshold", () => {
    expect(DOCK_DRAG_PX).toBe(40);
    expect(dragDockSize("half", -39)).toBe("half");
    expect(dragDockSize("half", -40)).toBe("full");
    expect(dragDockSize("half", 40)).toBe("peek");
    expect(dragDockSize("full", -100)).toBe("full");
    expect(dragDockSize("peek", 100)).toBe("peek");
  });
});
