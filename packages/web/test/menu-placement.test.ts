import { describe, expect, it } from "vitest";
import { placeMenu } from "../src/components/ui/Menu";

const view = { left: 0, top: 0, width: 1000, height: 800 };
const trigger = { left: 80, right: 160, top: 100, bottom: 132 };
const start = { align: "start", side: "bottom" } as const;

describe("placeMenu", () => {
  it("opens at its trigger, inside the window", () => {
    const at = placeMenu(trigger, { width: 240, height: 200 }, view, start);
    expect(at).toMatchObject({ left: 80, top: 136, min: 8, max: 752, maxHeight: 448 });
    const end = placeMenu(trigger, { width: 240, height: 200 }, view, { ...start, align: "end" });
    // Starts off screen; the caller clamps it to `min`.
    expect(end.left).toBe(-80);
  });

  it("goes to the side with room, and scrolls when neither has enough", () => {
    const low = { ...trigger, top: 700, bottom: 732 };
    expect(placeMenu(low, { width: 240, height: 200 }, view, start).top).toBe(496);
    const short = { ...view, height: 300 };
    const at = placeMenu(trigger, { width: 240, height: 600 }, short, start);
    expect(at).toMatchObject({ top: 136, maxHeight: 156 });
  });

  it("never lets a window narrower than the menu push it past the left edge", () => {
    const at = placeMenu(trigger, { width: 320, height: 100 }, { ...view, width: 300 }, start);
    expect(at.max).toBe(at.min);
  });
});
