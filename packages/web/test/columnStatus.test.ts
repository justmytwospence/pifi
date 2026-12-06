import { describe, expect, it } from "vitest";
import { columnStatus } from "../src/features/workboard/columnStatus";

describe("columnStatus", () => {
  it("maps the stages to tones and keeps the column's own label", () => {
    const tones = ["not_started", "working", "in_review", "merged"].map(
      (id) => columnStatus({ id, label: `L-${id}` }).tone,
    );
    expect(tones).toEqual(["neutral", "info", "success", "accent"]);
    expect(columnStatus({ id: "working", label: "Doing" }).label).toBe("Doing");
  });
  it("treats any other column as neutral", () => {
    expect(columnStatus({ id: "o-Todo", label: "Todo" })).toMatchObject({
      tone: "neutral",
      label: "Todo",
    });
  });
});
