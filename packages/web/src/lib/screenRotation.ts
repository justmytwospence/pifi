/**
 * Turning a full-screen image with the phone even when the system's rotation lock is on: the
 * motion sensor says how the phone is held, the screen says how the system drew the page, and the
 * difference is how far the image must turn to stand upright. Pure; the hook lives with its user.
 */

export type Quarter = 0 | 90 | 180 | -90;

/** Degrees in (-180, 180]. */
export function normalizeAngle(deg: number): number {
  let a = deg % 360;
  if (a <= -180) a += 360;
  if (a > 180) a -= 360;
  return a === 0 ? 0 : a;
}

export function toQuarter(deg: number): Quarter {
  const a = normalizeAngle(Math.round(deg / 90) * 90);
  return (a === -180 ? 180 : a + 0) as Quarter;
}

/**
 * How far the phone is turned in the plane of its screen, clockwise as seen from the front being
 * negative: 0 upright, 90 turned counterclockwise (right side down), -90 turned clockwise.
 * From `deviceorientation`'s beta and gamma; `flat` when it lies too flat to tell.
 */
export function phoneAngle(beta: number, gamma: number): { angle: number; flat: boolean } {
  const b = (beta * Math.PI) / 180;
  const g = (gamma * Math.PI) / 180;
  // Gravity in the phone's frame (x right, y toward the top): see the DeviceOrientation spec's
  // Z-X'-Y'' rotation.
  const gx = Math.sin(g) * Math.cos(b);
  const gy = -Math.sin(b);
  const gz = -Math.cos(g) * Math.cos(b);
  const angle = (Math.atan2(gx, -gy) * 180) / Math.PI;
  return { angle, flat: Math.abs(gz) > 0.85 };
}

const SNAP = 35;
const HOLDS: Quarter[] = [0, 90, -90];

/**
 * The way the phone is held, with hysteresis: it changes only within 35 degrees of a side, never
 * while the phone lies flat, and never upside down.
 */
export function heldAs(prev: Quarter, reading: { angle: number; flat: boolean }): Quarter {
  if (reading.flat) return prev;
  for (const q of HOLDS) {
    if (Math.abs(normalizeAngle(reading.angle - q)) <= SNAP) return q;
  }
  return prev;
}

/** How far to turn the page's content: the phone's turn the system did not already apply. */
export function contentRotation(held: Quarter, screenAngle: number): Quarter {
  return toQuarter(held - screenAngle);
}

/** The next manual turn: clockwise a quarter at a time. */
export function nextQuarter(q: Quarter): Quarter {
  return toQuarter(q + 90);
}

/**
 * A point on screen, relative to the center of a box drawn turned by `rotation` degrees
 * (clockwise, CSS), in the box's own coordinates.
 */
export function unrotatePoint(
  fromCenter: { x: number; y: number },
  rotation: number,
  size: { w: number; h: number },
): { x: number; y: number } {
  const t = (rotation * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const { x, y } = fromCenter;
  return { x: size.w / 2 + x * c + y * s, y: size.h / 2 - x * s + y * c };
}
