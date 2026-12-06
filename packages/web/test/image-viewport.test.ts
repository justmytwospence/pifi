import { describe, expect, it } from "vitest";
import {
  fitScale,
  fitViewport,
  MAX_SCALE,
  panBy,
  resizeViewport,
  toggleZoom,
  wheelFactor,
  zoomAt,
} from "../src/lib/imageViewport";

const big = { w: 2000, h: 1000 };
const small = { w: 100, h: 50 };
const box = { w: 400, h: 300 };

describe("image viewport", () => {
  it("fits without upscaling", () => {
    expect(fitScale(big, box)).toBeCloseTo(0.2);
    expect(fitScale(small, box)).toBe(1);
    expect(fitScale({ w: 0, h: 0 }, box)).toBe(1);
  });
  it("centers the fitted image", () => {
    const v = fitViewport(big, box);
    expect(v.x).toBeCloseTo(0);
    expect(v.y).toBeCloseTo((300 - 200) / 2);
    expect(fitViewport(small, box)).toEqual({ scale: 1, x: 150, y: 125 });
  });
  it("zooms about a point and clamps", () => {
    const v = fitViewport(big, box);
    const p = { x: 100, y: 150 };
    const before = { x: (p.x - v.x) / v.scale, y: (p.y - v.y) / v.scale };
    const z = zoomAt(v, 2, p, big, box);
    expect(z.scale).toBeCloseTo(0.4);
    expect((p.x - z.x) / z.scale).toBeCloseTo(before.x);
    expect(zoomAt(v, 1000, p, big, box).scale).toBe(MAX_SCALE);
    expect(zoomAt(v, 0.001, p, big, box).scale).toBeCloseTo(0.2);
  });
  it("never uncovers the box when panning a large image", () => {
    let v = zoomAt(fitViewport(big, box), 5, { x: 200, y: 150 }, big, box);
    v = panBy(v, 1e6, 1e6, big, box);
    expect(v.x).toBe(0);
    expect(v.y).toBe(0);
    v = panBy(v, -1e6, -1e6, big, box);
    expect(v.x).toBeCloseTo(box.w - big.w * v.scale);
    const s = panBy(fitViewport(small, box), 50, 50, small, box);
    expect(s).toEqual({ scale: 1, x: 150, y: 125 });
  });
  it("toggles between fit and zoomed", () => {
    const fit = fitViewport(big, box);
    const zoomed = toggleZoom(fit, { x: 200, y: 150 }, big, box);
    expect(zoomed.scale).toBe(1);
    expect(toggleZoom(zoomed, { x: 0, y: 0 }, big, box)).toEqual(fit);
    const s = toggleZoom(fitViewport(small, box), { x: 200, y: 150 }, small, box);
    expect(s.scale).toBe(2);
  });
  it("turns the wheel into a factor", () => {
    expect(wheelFactor(100, 0)).toBeLessThan(1);
    expect(wheelFactor(-100, 0)).toBeGreaterThan(1);
    expect(wheelFactor(1, 1)).toBeCloseTo(wheelFactor(16, 0));
  });
  it("keeps the center through a rotation", () => {
    const portrait = { w: 390, h: 844 };
    const landscape = { w: 844, h: 390 };
    const v = { scale: 1, x: 195 - 1000, y: 422 - 500 };
    const c = { x: (portrait.w / 2 - v.x) / v.scale, y: (portrait.h / 2 - v.y) / v.scale };
    const r = resizeViewport(v, big, portrait, landscape);
    expect(r.scale).toBe(1);
    expect((landscape.w / 2 - r.x) / r.scale).toBeCloseTo(c.x);
    expect((landscape.h / 2 - r.y) / r.scale).toBeCloseTo(c.y);
  });
  it("raises the scale to the new fit and fits from nothing", () => {
    const img = { w: 800, h: 800 };
    const wide = { w: 800, h: 800 };
    const tiny = { w: 100, h: 100 };
    const v = { scale: 0.125, x: 350, y: 350 };
    expect(resizeViewport(v, img, wide, tiny).scale).toBeCloseTo(0.125);
    expect(resizeViewport({ scale: 0.1, x: 0, y: 0 }, img, wide, wide).scale).toBeCloseTo(1);
    expect(resizeViewport(v, img, { w: 0, h: 0 }, tiny)).toEqual(fitViewport(img, tiny));
  });
});
