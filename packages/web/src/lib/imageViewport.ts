/** Pure geometry for the image viewer: the image drawn at `scale` with its top-left at (x, y). */

export interface Size {
  w: number;
  h: number;
}
export interface Viewport {
  scale: number;
  x: number;
  y: number;
}
export interface Point {
  x: number;
  y: number;
}

export const MAX_SCALE = 8;

/** The scale that shows the whole image, never above 100%. */
export function fitScale(img: Size, box: Size): number {
  if (img.w <= 0 || img.h <= 0 || box.w <= 0 || box.h <= 0) return 1;
  return Math.min(1, box.w / img.w, box.h / img.h);
}

export function fitViewport(img: Size, box: Size): Viewport {
  const scale = fitScale(img, box);
  return { scale, x: (box.w - img.w * scale) / 2, y: (box.h - img.h * scale) / 2 };
}

function clampAxis(pos: number, imgLen: number, boxLen: number): number {
  if (imgLen <= boxLen) return (boxLen - imgLen) / 2;
  return Math.min(0, Math.max(boxLen - imgLen, pos));
}

export function clampViewport(v: Viewport, img: Size, box: Size): Viewport {
  const fit = fitScale(img, box);
  const scale = Math.min(Math.max(v.scale, fit), Math.max(MAX_SCALE, fit));
  return {
    scale,
    x: clampAxis(v.x, img.w * scale, box.w),
    y: clampAxis(v.y, img.h * scale, box.h),
  };
}

/** Zoom by `factor`, keeping the point `p` of the box where it is. */
export function zoomAt(v: Viewport, factor: number, p: Point, img: Size, box: Size): Viewport {
  const fit = fitScale(img, box);
  const scale = Math.min(Math.max(v.scale * factor, fit), Math.max(MAX_SCALE, fit));
  const k = scale / v.scale;
  return clampViewport({ scale, x: p.x - (p.x - v.x) * k, y: p.y - (p.y - v.y) * k }, img, box);
}

export function panBy(v: Viewport, dx: number, dy: number, img: Size, box: Size): Viewport {
  return clampViewport({ ...v, x: v.x + dx, y: v.y + dy }, img, box);
}

/** Double click or double tap: back to fit when zoomed in, else in on `p`. */
export function toggleZoom(v: Viewport, p: Point, img: Size, box: Size): Viewport {
  const fit = fitScale(img, box);
  if (v.scale > fit + 0.001) return fitViewport(img, box);
  const target = fit < 1 ? 1 : Math.min(2 * fit, Math.max(MAX_SCALE, fit));
  return zoomAt(v, target / v.scale, p, img, box);
}

/** A wheel event's zoom factor (above 1 zooms in when `deltaY` is negative). */
export function wheelFactor(deltaY: number, deltaMode: number): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(-px * 0.0015);
}

/** The box changed size (a turn from portrait to landscape): keep what was at its center there. */
export function resizeViewport(v: Viewport, img: Size, from: Size, to: Size): Viewport {
  if (from.w <= 0 || from.h <= 0) return fitViewport(img, to);
  const cx = (from.w / 2 - v.x) / v.scale;
  const cy = (from.h / 2 - v.y) / v.scale;
  return clampViewport(
    { scale: v.scale, x: to.w / 2 - cx * v.scale, y: to.h / 2 - cy * v.scale },
    img,
    to,
  );
}
