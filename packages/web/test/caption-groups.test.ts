import type { UINode } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { captionGroups } from "../src/components/intent/UINodeRenderer";

const seg: UINode = { t: "actions", layout: "segmented", actions: [{ id: "a", label: "A" }] };
const row: UINode = { t: "actions", actions: [{ id: "b", label: "B" }] };
const note: UINode = { t: "text", text: "note", tone: "muted" };
const plain: UINode = { t: "text", text: "plain" };

describe("captionGroups", () => {
  it("pairs a segmented control with the muted line after it", () => {
    expect(captionGroups([seg, note, seg, plain])).toEqual([[seg, note], [seg], [plain]]);
  });
  it("leaves other actions and lone lines alone", () => {
    expect(captionGroups([row, note, note])).toEqual([[row], [note], [note]]);
  });
});
