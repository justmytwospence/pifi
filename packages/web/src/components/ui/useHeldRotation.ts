import { useEffect, useState } from "react";
import { contentRotation, heldAs, phoneAngle, type Quarter } from "../../lib/screenRotation";

const KEY = "pifi.imageRotation";
/** A new way of holding the phone counts after this long, so a system rotation lands first. */
const SETTLE_MS = 350;

export type OrientationAccess = "granted" | "prompt" | "denied" | "unsupported";

type WithPermission = { requestPermission?: () => Promise<"granted" | "denied"> };

function permissionApi(): WithPermission["requestPermission"] | undefined {
  if (typeof DeviceOrientationEvent === "undefined") return undefined;
  const fn = (DeviceOrientationEvent as unknown as WithPermission).requestPermission;
  return typeof fn === "function" ? fn.bind(DeviceOrientationEvent) : undefined;
}

function stored(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
function store(v: "granted" | "denied"): void {
  try {
    localStorage.setItem(KEY, v);
  } catch {
    // private mode: ask again next time
  }
}

/** Whether the motion sensor can be read: iOS asks once (in a tap), other browsers do not. */
export function orientationAccess(): OrientationAccess {
  if (typeof window === "undefined" || typeof DeviceOrientationEvent === "undefined")
    return "unsupported";
  if (!window.matchMedia?.("(pointer: coarse)").matches) return "unsupported";
  if (!permissionApi()) return "granted";
  const s = stored();
  return s === "granted" ? "granted" : s === "denied" ? "denied" : "prompt";
}

/** Ask for the sensor. Call it straight from a tap: iOS refuses otherwise. */
export async function requestOrientationAccess(): Promise<boolean> {
  const ask = permissionApi();
  if (!ask) return true;
  try {
    const ok = (await ask()) === "granted";
    store(ok ? "granted" : "denied");
    return ok;
  } catch {
    return false;
  }
}

/**
 * The tap that opens an image renews the sensor on iOS, which may forget a grant between launches.
 * Only after the person allowed it once, so opening an image never shows a prompt by surprise.
 */
export function primeOrientationAccess(): void {
  if (orientationAccess() === "granted" && permissionApi()) void requestOrientationAccess();
}

function screenAngle(): number {
  const a = typeof screen !== "undefined" ? screen.orientation?.angle : undefined;
  if (typeof a === "number") return a;
  const legacy = (window as unknown as { orientation?: number }).orientation;
  return typeof legacy === "number" ? legacy : 0;
}

/**
 * How far to turn full-screen content so it stands upright the way the phone is held, even with
 * the system's rotation lock on: 0 when the system already turned the page. Null until the sensor
 * has said anything (desktops, or no access).
 */
export function useHeldRotation(enabled: boolean): Quarter | null {
  const [rotation, setRotation] = useState<Quarter | null>(null);
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    let held: Quarter = 0;
    let candidate: Quarter = 0;
    let seen = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const apply = () => setRotation(contentRotation(held, screenAngle()));
    const onOrientation = (e: DeviceOrientationEvent) => {
      if (e.beta === null || e.gamma === null) return;
      const next = heldAs(held, phoneAngle(e.beta, e.gamma));
      if (!seen) {
        seen = true;
        held = next;
        candidate = next;
        apply();
        return;
      }
      if (next === candidate) return;
      candidate = next;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        held = candidate;
        apply();
      }, SETTLE_MS);
    };
    const onScreen = () => {
      if (seen) apply();
    };
    window.addEventListener("deviceorientation", onOrientation);
    screen.orientation?.addEventListener?.("change", onScreen);
    window.addEventListener("orientationchange", onScreen);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("deviceorientation", onOrientation);
      screen.orientation?.removeEventListener?.("change", onScreen);
      window.removeEventListener("orientationchange", onScreen);
    };
  }, [enabled]);
  return enabled ? rotation : null;
}
