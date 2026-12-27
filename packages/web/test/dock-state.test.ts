import type { UINode } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { needsReader, requestFocus } from "../src/features/code/dockState";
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
const waiting = [{ id: "a" }, { id: "b" }];

describe("request focus", () => {
  it("shows the oldest request until one is chosen", () => {
    expect(requestFocus([], null, null)).toEqual({ state: "none" });
    expect(requestFocus(waiting, null, null)).toEqual({ state: "current", id: "a" });
    expect(requestFocus(waiting, null, "b")).toEqual({ state: "current", id: "b" });
    expect(requestFocus(waiting, "b", "a")).toEqual({ state: "current", id: "b" });
  });

  it("never puts another request in place of a missing one", () => {
    expect(requestFocus(waiting, "gone", null)).toEqual({ state: "stale", id: "gone" });
    expect(requestFocus([], "gone", null)).toEqual({ state: "stale", id: "gone" });
    expect(requestFocus(waiting, null, "gone")).toEqual({ state: "stale", id: "gone" });
  });

  it("forgets a shown request that closed with nothing else waiting", () => {
    expect(requestFocus([], null, "gone")).toEqual({ state: "none" });
  });
});

describe("the reader", () => {
  it("takes plans, long requests and the adapter's full hint", () => {
    expect(needsReader(interaction("a", { presentation: plan, display: "dock" }))).toBe(true);
    expect(needsReader(interaction("a", { presentation: form, display: "full" }))).toBe(true);
    expect(needsReader(interaction("a", { kind: "plan" }))).toBe(true);
    const long: UINode = { t: "code", text: "line\n".repeat(30) };
    expect(needsReader(interaction("a", { presentation: long }))).toBe(true);
  });

  it("leaves short confirmations and forms inline", () => {
    expect(needsReader(interaction("a", { presentation: form }))).toBe(false);
    expect(needsReader(interaction("a", { kind: "plan", display: "dock" }))).toBe(false);
    const confirm: UINode = {
      t: "confirm",
      message: "Run it?",
      confirmLabel: "Yes",
      cancelLabel: "No",
    };
    expect(needsReader(interaction("a", { presentation: confirm }))).toBe(false);
  });
});
