import { describe, expect, it } from "vitest";
import {
  contentRotation,
  heldAs,
  nextQuarter,
  normalizeAngle,
  phoneAngle,
  toQuarter,
  unrotatePoint,
} from "../src/lib/screenRotation";

describe("screen rotation", () => {
  it("normalizes and snaps angles", () => {
    expect(normalizeAngle(270)).toBe(-90);
    expect(normalizeAngle(-180)).toBe(180);
    expect(toQuarter(-180)).toBe(180);
    expect(toQuarter(260)).toBe(-90);
    expect(toQuarter(-0.1)).toBe(0);
  });

  it("reads how the phone is held", () => {
    const upright = phoneAngle(90, 0);
    expect(upright.angle).toBeCloseTo(0);
    expect(upright.flat).toBe(false);
    // Turned counterclockwise: the right side down.
    expect(phoneAngle(0, 90).angle).toBeCloseTo(90);
    expect(phoneAngle(0, -90).angle).toBeCloseTo(-90);
    expect(phoneAngle(2, 3).flat).toBe(true);
  });

  it("changes only near a side and never flat or upside down", () => {
    expect(heldAs(0, { angle: 80, flat: false })).toBe(90);
    expect(heldAs(0, { angle: 45, flat: false })).toBe(0);
    expect(heldAs(90, { angle: 45, flat: false })).toBe(90);
    expect(heldAs(90, { angle: 0, flat: true })).toBe(90);
    expect(heldAs(-90, { angle: 179, flat: false })).toBe(-90);
  });

  it("turns the content only by what the system did not", () => {
    // Rotation lock on: the screen stays portrait.
    expect(contentRotation(90, 0)).toBe(90);
    expect(contentRotation(-90, 0)).toBe(-90);
    // The system turned the screen too.
    expect(contentRotation(90, 90)).toBe(0);
    expect(contentRotation(-90, 270)).toBe(0);
    expect(contentRotation(0, 90)).toBe(-90);
  });

  it("turns a quarter at a time", () => {
    expect(nextQuarter(0)).toBe(90);
    expect(nextQuarter(90)).toBe(180);
    expect(nextQuarter(180)).toBe(-90);
    expect(nextQuarter(-90)).toBe(0);
  });

  it("maps screen points into a turned box", () => {
    const size = { w: 800, h: 400 };
    expect(unrotatePoint({ x: 0, y: 0 }, 90, size)).toEqual({ x: 400, y: 200 });
    // Turned clockwise, the box's right edge is at the bottom of the screen.
    const p = unrotatePoint({ x: 0, y: 100 }, 90, size);
    expect(p.x).toBeCloseTo(500);
    expect(p.y).toBeCloseTo(200);
    const q = unrotatePoint({ x: 30, y: -20 }, 0, size);
    expect(q).toEqual({ x: 430, y: 180 });
  });
});
