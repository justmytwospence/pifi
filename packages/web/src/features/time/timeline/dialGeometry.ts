/** Geometry of the Timeline's 24-hour dial: 0 at the top, clockwise. */
const TAU = Math.PI * 2;

/** The angle of instant `t` on a dial whose full turn is [from, from + span). */
export function angleOf(t: number, from: number, span: number): number {
  return (Math.max(0, Math.min(span, t - from)) / span) * TAU;
}

/** The point at angle `a` and radius `r` around (cx, cy). */
export function polar(cx: number, cy: number, r: number, a: number): [number, number] {
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
}

/** An SVG path for the arc from angle a0 to a1 at radius r, drawn clockwise. */
export function arcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const end = Math.min(a1, a0 + TAU - 0.001);
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, end);
  const f = (n: number) => n.toFixed(2);
  return `M${f(x0)} ${f(y0)}A${f(r)} ${f(r)} 0 ${end - a0 > Math.PI ? 1 : 0} 1 ${f(x1)} ${f(y1)}`;
}

/**
 * What a point is over: which ring (0 is the innermost) and how far round the dial (0 to 1,
 * from the top, clockwise). Null outside the rings.
 */
export function hitDial(
  x: number,
  y: number,
  cx: number,
  cy: number,
  inner: number,
  band: number,
  rings: number,
): { ring: number; frac: number } | null {
  const dx = x - cx;
  const dy = y - cy;
  const ring = Math.floor((Math.hypot(dx, dy) - inner) / band);
  if (ring < 0 || ring >= rings) return null;
  const a = Math.atan2(dx, -dy);
  return { ring, frac: (a < 0 ? a + TAU : a) / TAU };
}
